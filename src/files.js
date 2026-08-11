'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Expand the paths given on the command line into a flat list of files.
 * Directories are walked recursively and keep their relative layout, so
 * `qrdrop send photos/` produces names like `photos/holiday/beach.jpg`.
 *
 * @returns {Array<{ name: string, absolute: string, size: number }>}
 */
function collectFiles(inputs) {
  const files = [];
  const seen = new Set();

  const walk = (absolute, name) => {
    const stat = fs.statSync(absolute);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(absolute).sort()) {
        walk(path.join(absolute, entry), `${name}/${entry}`);
      }
      return;
    }
    if (!stat.isFile()) return; // Sockets, fifos and devices are not shareable.
    if (seen.has(absolute)) return;
    seen.add(absolute);
    files.push({ name, absolute, size: stat.size });
  };

  for (const input of inputs) {
    const absolute = path.resolve(input);
    if (!fs.existsSync(absolute)) throw new Error(`no such file or directory: ${input}`);
    walk(absolute, path.basename(absolute));
  }

  if (files.length === 0) throw new Error('nothing to send (no files found in the given paths)');
  return files;
}

/**
 * Turn a client-supplied filename into something safe to write inside `dir`.
 * Strips any directory component, control characters and leading dots so an
 * upload can never escape the target directory or write a hidden dotfile.
 */
function safeName(raw) {
  let name = path.basename(String(raw || '').replace(/\\/g, '/'));
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\x00-\x1f\x7f]/g, '').replace(/^\.+/, '').trim();
  if (!name || name === '.' || name === '..') name = 'upload';
  return name.slice(0, 200);
}

/** A path inside `dir` that does not exist yet, adding " (2)", " (3)" as needed. */
function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let candidate = path.join(dir, name);
  for (let i = 2; fs.existsSync(candidate); i++) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
  }
  return candidate;
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

function formatSize(bytes) {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = value < 10 && unit > 0 ? 1 : 0;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

module.exports = { collectFiles, safeName, uniquePath, formatSize };
