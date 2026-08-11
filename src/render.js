'use strict';

const { encode } = require('./qr');

const QUIET_ZONE = 4; // Modules of light margin required by the spec.

const BLACK = '\x1b[38;5;16m';
const WHITE = '\x1b[38;5;231m';
const BG_BLACK = '\x1b[48;5;16m';
const BG_WHITE = '\x1b[48;5;231m';
const RESET = '\x1b[0m';

/** Expand the symbol with its quiet zone so scanners can lock on. */
function withQuietZone(modules) {
  const width = modules.length + QUIET_ZONE * 2;
  const blank = () => new Array(width).fill(0);
  const rows = [];
  for (let i = 0; i < QUIET_ZONE; i++) rows.push(blank());
  for (const row of modules) {
    rows.push([...new Array(QUIET_ZONE).fill(0), ...row, ...new Array(QUIET_ZONE).fill(0)]);
  }
  for (let i = 0; i < QUIET_ZONE; i++) rows.push(blank());
  return rows;
}

/**
 * Render for a terminal using half-block characters, so one text row carries
 * two module rows and the code stays small enough to scan off a laptop screen.
 *
 * Colours are always emitted: a QR code drawn with the terminal's own palette
 * would come out inverted on a dark theme, and many scanners refuse that.
 */
function renderTerminal(text, options = {}) {
  const { modules } = encode(text, { level: options.level || 'M' });
  const rows = withQuietZone(modules);
  if (rows.length % 2 === 1) rows.push(new Array(rows[0].length).fill(0));

  const lines = [];
  for (let y = 0; y < rows.length; y += 2) {
    let line = '';
    for (let x = 0; x < rows[y].length; x++) {
      const top = rows[y][x];
      const bottom = rows[y + 1][x];
      // '▀' paints its upper half in the foreground colour, lower half in the
      // background colour, so one character encodes two modules.
      line += (top ? BLACK : WHITE) + (bottom ? BG_BLACK : BG_WHITE) + '▀';
    }
    lines.push(line + RESET);
  }
  return lines.join('\n');
}

/** Chunkier rendering for terminals that render half-blocks badly. */
function renderTerminalLarge(text, options = {}) {
  const { modules } = encode(text, { level: options.level || 'M' });
  return withQuietZone(modules)
    .map((row) => row.map((m) => (m ? BG_BLACK + '  ' : BG_WHITE + '  ')).join('') + RESET)
    .join('\n');
}

/** Standalone SVG, handy for showing the code on a second screen. */
function renderSvg(text, options = {}) {
  const { modules } = encode(text, { level: options.level || 'M' });
  const size = modules.length + QUIET_ZONE * 2;

  // One path of rectangles keeps the file small and renders crisply at any size.
  let path = '';
  for (let y = 0; y < modules.length; y++) {
    for (let x = 0; x < modules.length; x++) {
      if (modules[y][x]) path += `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`;
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"`,
    ` width="${options.width || 320}" height="${options.width || 320}"`,
    ' shape-rendering="crispEdges" role="img" aria-label="QR code">',
    `<rect width="${size}" height="${size}" fill="#ffffff"/>`,
    `<path d="${path}" fill="#000000"/>`,
    '</svg>',
  ].join('');
}

module.exports = { renderTerminal, renderTerminalLarge, renderSvg };
