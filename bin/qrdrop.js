#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const { createServer } = require('../src/server');
const { collectFiles, formatSize } = require('../src/files');
const { renderTerminal, renderTerminalLarge } = require('../src/render');
const { localAddresses, bestAddress } = require('../src/net');

const DEFAULT_PORT = 4000;

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;

const USAGE = `
${bold('qrdrop')} — send files between devices on the same Wi-Fi by scanning a QR code

${bold('Usage')}
  qrdrop send <file|folder>...   Share files; the other device scans and downloads
  qrdrop receive [folder]        Show an upload page; the other device sends to you
  qrdrop <file|folder>...        Shorthand for "send"

${bold('Options')}
  -p, --port <n>     Port to listen on (default ${DEFAULT_PORT}, picks a free one if taken)
  -H, --host <ip>    Advertise this address instead of the detected one
      --two-way      In send mode, also accept files back (saved to the cwd)
      --once         Stop after the first completed transfer
      --timeout <m>  Stop automatically after m minutes
      --big          Draw a chunkier QR code, for terminals with small fonts
      --url-only     Print just the URL, no QR code
  -h, --help         Show this help
`;

function parseArgs(argv) {
  const options = { port: DEFAULT_PORT, paths: [] };
  let mode = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      return next;
    };

    switch (arg) {
      // Only the first bare verb is a mode; after that it is a filename, so
      // `qrdrop send receive.txt` still sends a file called receive.txt.
      case 'send': case 'receive': case 'recv':
        if (mode || options.paths.length) { options.paths.push(arg); break; }
        mode = arg === 'send' ? 'send' : 'receive';
        break;
      case '-p': case '--port': options.port = Number(value()); break;
      case '-H': case '--host': options.host = value(); break;
      case '--two-way': options.twoWay = true; break;
      case '--once': options.once = true; break;
      case '--timeout': options.timeout = Number(value()); break;
      case '--big': options.big = true; break;
      case '--url-only': options.urlOnly = true; break;
      case '-h': case '--help': options.help = true; break;
      default:
        if (arg.startsWith('-') && arg !== '-') throw new Error(`unknown option: ${arg}`);
        options.paths.push(arg);
    }
  }

  // No verb given: paths mean "send", nothing means "receive".
  options.mode = mode || (options.paths.length ? 'send' : 'receive');
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error(`invalid port: ${options.port}`);
  }
  if (options.timeout !== undefined && !(options.timeout > 0)) {
    throw new Error('--timeout needs a positive number of minutes');
  }
  return options;
}

/** Listen on `port`, stepping to nearby ports if it is already in use. */
async function listen(server, port, attempts = 12) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await server.listen(port === 0 ? 0 : port + i, '0.0.0.0');
    } catch (error) {
      const busy = error.code === 'EADDRINUSE' || error.code === 'EACCES';
      if (!busy || i === attempts - 1) throw error;
    }
  }
  throw new Error('could not find a free port');
}

function rate(bytes, ms) {
  if (!bytes || !ms) return '';
  const perSecond = (bytes / (ms / 1000));
  return ` at ${formatSize(perSecond)}/s`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  let files = [];
  let target = process.cwd();

  if (options.mode === 'send') {
    if (options.paths.length === 0) {
      throw new Error('nothing to send — give me a file or folder, e.g. qrdrop send photo.jpg');
    }
    files = collectFiles(options.paths);
  } else {
    target = path.resolve(options.paths[0] || process.cwd());
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
    if (!fs.statSync(target).isDirectory()) throw new Error(`not a directory: ${target}`);
    fs.accessSync(target, fs.constants.W_OK);
  }

  const server = createServer({
    mode: options.mode,
    files,
    target,
    twoWay: options.twoWay,
  });

  const address = await listen(server, options.port);
  const host = options.host || bestAddress();
  const url = `http://${host}:${address.port}${server.path}`;
  server.url = url;

  // ---- Banner -------------------------------------------------------------
  const lines = [''];
  if (options.mode === 'send') {
    const total = files.reduce((sum, f) => sum + f.size, 0);
    lines.push(bold(`Sharing ${files.length} file${files.length === 1 ? '' : 's'} (${formatSize(total)})`));
    for (const file of files.slice(0, 8)) {
      lines.push(dim(`  ${file.name}  ${formatSize(file.size)}`));
    }
    if (files.length > 8) lines.push(dim(`  ... and ${files.length - 8} more`));
  } else {
    lines.push(bold('Ready to receive'));
    lines.push(dim(`  files will be saved to ${target}`));
  }
  process.stdout.write(`${lines.join('\n')}\n\n`);

  if (!options.urlOnly) {
    const draw = options.big ? renderTerminalLarge : renderTerminal;
    process.stdout.write(`${draw(url)}\n\n`);
  }

  process.stdout.write(`  ${bold(url)}\n`);
  process.stdout.write(dim('  Scan the code with the other device\'s camera, or open that link.\n'));

  const others = localAddresses().filter((a) => a.address !== host);
  if (others.length) {
    const alternates = others.map((a) => `http://${a.address}:${address.port}${server.path}`);
    process.stdout.write(dim(`  If it will not connect, try: ${alternates.join('  ')}\n`));
  }
  process.stdout.write(dim('  Press Ctrl+C to stop.\n\n'));

  // ---- Live transfer log --------------------------------------------------
  let finished = 0;
  const stop = async (message) => {
    if (message) process.stdout.write(`\n${message}\n`);
    await server.close();
    process.exit(0);
  };

  server.on('start', (e) => {
    process.stdout.write(dim(`  → sending ${e.name}${e.partial ? ' (resumed)' : ''}\n`));
  });
  server.on('done', (e) => {
    finished++;
    const size = e.size ? ` ${formatSize(e.size)}` : '';
    process.stdout.write(green(`  ✓ sent ${e.name}${size}${rate(e.size, e.ms)}\n`));
    if (options.once) stop('Done.');
  });
  server.on('abort', (e) => {
    process.stdout.write(red(`  ✗ transfer of ${e.name} stopped before it finished\n`));
  });
  server.on('upload-start', (e) => {
    process.stdout.write(dim(`  ← receiving ${e.name}\n`));
  });
  server.on('upload-done', (e) => {
    finished++;
    process.stdout.write(green(`  ✓ saved ${e.name} ${formatSize(e.size)}${rate(e.size, e.ms)}\n`));
    if (options.once) stop('Done.');
  });
  server.on('upload-abort', (e) => {
    process.stdout.write(red(`  ✗ upload of ${e.name} failed: ${e.error}\n`));
  });

  if (options.timeout) {
    setTimeout(() => stop(`Stopped after ${options.timeout} minutes.`), options.timeout * 60_000);
  }

  const shutdown = () => stop(`Stopped. ${finished} transfer${finished === 1 ? '' : 's'} completed.`);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  process.stderr.write(red(`\nqrdrop: ${error.message}\n`));
  if (error.code === 'EACCES') {
    process.stderr.write(dim('Try a port above 1024, for example --port 4000.\n'));
  }
  process.exit(1);
});
