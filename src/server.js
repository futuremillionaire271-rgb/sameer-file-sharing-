'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { EventEmitter } = require('events');

const { createZipStream } = require('./zip');
const { downloadPage, uploadPage, notFoundPage } = require('./ui');
const { safeName, uniquePath } = require('./files');
const { renderSvg } = require('./render');

const MIME = {
  '.txt': 'text/plain', '.md': 'text/plain', '.csv': 'text/csv', '.json': 'application/json',
  '.pdf': 'application/pdf', '.zip': 'application/zip', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.heic': 'image/heic', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
};

const contentType = (name) => MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';

/** RFC 5987 encoding so non-ASCII filenames survive the trip. */
function contentDisposition(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Parse a single-range `bytes=` header. Returns null when it is unusable. */
function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec((header || '').trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return null;

  let start;
  let end;
  if (rawStart === '') {
    // A suffix range: the last N bytes.
    const length = Number(rawEnd);
    if (length === 0) return null;
    start = Math.max(0, size - length);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end };
}

/**
 * Create the sharing server.
 *
 * @param {object} options
 * @param {'send'|'receive'} options.mode
 * @param {Array} [options.files]      Files to offer in send mode.
 * @param {string} [options.target]    Directory uploads are written to.
 * @param {boolean} [options.twoWay]   Also accept uploads while sending.
 * @returns {EventEmitter & { listen, close, url, token, path }}
 */
function createServer(options) {
  const { mode, files = [], target, twoWay = false } = options;
  const events = new EventEmitter();

  // A random token keeps the share off the reach of anyone who merely guesses
  // the port. It is not a password: whoever sees the QR code gets the files.
  const token = options.token || crypto.randomBytes(9).toString('base64url');
  const prefix = mode === 'send' ? `/s/${token}` : `/r/${token}`;
  const acceptsUploads = mode === 'receive' || twoWay;

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  };

  const sendHtml = (res, status, html) =>
    send(res, status, html, { 'Content-Type': 'text/html; charset=utf-8' });

  function serveFile(req, res, file) {
    let stat;
    try {
      stat = fs.statSync(file.absolute);
    } catch {
      return sendHtml(res, 404, notFoundPage());
    }

    const range = parseRange(req.headers.range, stat.size);
    if (req.headers.range && !range && /^bytes=/.test(req.headers.range.trim())) {
      return send(res, 416, '', { 'Content-Range': `bytes */${stat.size}` });
    }

    const start = range ? range.start : 0;
    const end = range ? range.end : Math.max(0, stat.size - 1);
    const length = stat.size === 0 ? 0 : end - start + 1;

    const headers = {
      'Content-Type': contentType(file.name),
      'Content-Disposition': contentDisposition(path.basename(file.name)),
      'Content-Length': length,
      'Accept-Ranges': 'bytes',
      'Last-Modified': stat.mtime.toUTCString(),
    };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;

    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD') return res.end();

    // An empty file has no stream to pipe, but it is still a completed
    // transfer as far as the caller (and --once) is concerned.
    if (stat.size === 0) {
      res.end();
      events.emit('done', { name: file.name, size: 0, ms: 0 });
      return undefined;
    }

    const started = Date.now();
    const stream = fs.createReadStream(file.absolute, { start, end });
    stream.pipe(res);

    events.emit('start', { name: file.name, size: length, partial: Boolean(range) });
    stream.on('error', () => res.destroy());
    res.on('close', () => {
      stream.destroy();
      const complete = res.writableEnded;
      events.emit(complete ? 'done' : 'abort', {
        name: file.name,
        size: length,
        ms: Date.now() - started,
      });
    });
    return undefined;
  }

  function serveZip(res, req) {
    const stamp = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDisposition(`qrdrop-${stamp}.zip`),
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') return res.end();

    const started = Date.now();
    const stream = createZipStream(files);
    stream.pipe(res);
    events.emit('start', { name: 'all files (zip)', size: null });
    stream.on('error', () => res.destroy());
    res.on('close', () => {
      stream.destroy();
      events.emit(res.writableEnded ? 'done' : 'abort', {
        name: 'all files (zip)',
        size: null,
        ms: Date.now() - started,
      });
    });
    return undefined;
  }

  function receiveUpload(req, res, url) {
    const name = safeName(url.searchParams.get('name') || 'upload');
    const started = Date.now();
    let received = 0;

    // Write to a temporary name first so a cancelled upload never looks like a
    // finished file. The random suffix keeps two uploads of the same name from
    // writing over each other's scratch file; the real name is only chosen at
    // the very end, once the bytes are safely on disk.
    const temporary = path.join(target, `.qrdrop-${crypto.randomBytes(6).toString('hex')}.part`);
    const out = fs.createWriteStream(temporary);

    events.emit('upload-start', { name });

    // Either branch below can fire first depending on how the socket dies, so
    // the first one to arrive wins and the other becomes a no-op.
    let settled = false;

    const fail = (message) => {
      if (settled) return;
      settled = true;
      out.destroy();
      fs.rm(temporary, { force: true }, () => {});
      events.emit('upload-abort', { name, error: message });
      if (!res.headersSent) send(res, 500, message);
      else res.destroy();
    };

    req.on('data', (chunk) => {
      received += chunk.length;
    });
    // A phone that wanders out of Wi-Fi range closes the socket without ever
    // ending the stream; `readableEnded` is what tells the two cases apart.
    req.on('close', () => {
      if (!req.readableEnded) fail('connection lost before the file finished');
    });
    req.on('error', (error) => fail(error.message));
    out.on('error', (error) => fail(error.message));

    req.pipe(out);
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      // Pick the final name now rather than up front, so concurrent uploads of
      // the same name cannot both settle on it.
      let destination;
      try {
        destination = uniquePath(target, name);
        fs.renameSync(temporary, destination);
      } catch (error) {
        settled = false;
        return fail(error.message);
      }
      events.emit('upload-done', {
        name: path.basename(destination),
        size: received,
        ms: Date.now() - started,
      });
      return send(res, 200, 'ok', { 'Content-Type': 'text/plain' });
    });
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const route = url.pathname;

    if (route === '/favicon.ico') return send(res, 204, '');

    // Bare root is a friendly nudge rather than a 404, since people do type it.
    if (route === '/' || route === `/s` || route === `/r`) {
      return sendHtml(res, 404, notFoundPage());
    }

    // The token must match a whole path segment: `/s/abc` must not be reachable
    // as `/s/abcdef`.
    if (route !== prefix && !route.startsWith(`${prefix}/`)) {
      return sendHtml(res, 404, notFoundPage());
    }
    const rest = route.slice(prefix.length);

    if ((rest === '' || rest === '/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const html =
        mode === 'send'
          ? downloadPage({ files, base: prefix, twoWay })
          : uploadPage({ base: prefix, target });
      return sendHtml(res, 200, html);
    }

    if (rest === '/qr.svg' && req.method === 'GET') {
      return send(res, 200, renderSvg(instance.url, { width: 360 }), {
        'Content-Type': 'image/svg+xml',
      });
    }

    if (rest === '/up' && req.method === 'PUT') {
      if (!acceptsUploads) return send(res, 405, 'uploads are not enabled');
      return receiveUpload(req, res, url);
    }

    if (mode === 'send' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (rest === '/zip') return serveZip(res, req);

      const match = /^\/f\/(\d+)$/.exec(rest);
      if (match) {
        const file = files[Number(match[1])];
        if (!file) return sendHtml(res, 404, notFoundPage());
        return serveFile(req, res, file);
      }
    }

    return sendHtml(res, 404, notFoundPage());
  });

  // Phones drop off Wi-Fi constantly; without this, half-open sockets pile up.
  server.keepAliveTimeout = 30_000;
  server.headersTimeout = 35_000;
  server.on('clientError', (error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  const instance = Object.assign(events, {
    token,
    path: prefix,
    url: '',
    listen(port, host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve(server.address());
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      });
    },
  });

  return instance;
}

module.exports = { createServer, parseRange, contentDisposition };
