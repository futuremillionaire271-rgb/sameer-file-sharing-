'use strict';

/**
 * A small, dependency-free QR Code encoder (byte mode, versions 1-10).
 *
 * Ten versions is far more than we need: version 10 at ECC level M holds ~213
 * bytes, and the URLs this tool produces are around 40. Keeping the tables
 * short keeps the whole encoder auditable in one screenful of data.
 *
 * Reference: ISO/IEC 18004.
 */

// ---------------------------------------------------------------------------
// GF(256) arithmetic, primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
// ---------------------------------------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);

{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

/** Generator polynomial for `degree` error correction codewords. */
function generatorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

/** Reed-Solomon error correction codewords for one data block. */
function rsEncode(data, ecLength) {
  const gen = generatorPoly(ecLength);
  const remainder = new Uint8Array(ecLength);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.copyWithin(0, 1);
    remainder[ecLength - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecLength; i++) {
        remainder[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return remainder;
}

// ---------------------------------------------------------------------------
// Version / error-correction tables
// ---------------------------------------------------------------------------

// version -> level -> [ecCodewordsPerBlock, [[blockCount, dataCodewords], ...]]
const RS_BLOCKS = {
  1: { L: [7, [[1, 19]]], M: [10, [[1, 16]]], Q: [13, [[1, 13]]], H: [17, [[1, 9]]] },
  2: { L: [10, [[1, 34]]], M: [16, [[1, 28]]], Q: [22, [[1, 22]]], H: [28, [[1, 16]]] },
  3: { L: [15, [[1, 55]]], M: [26, [[1, 44]]], Q: [18, [[2, 17]]], H: [22, [[2, 13]]] },
  4: { L: [20, [[1, 80]]], M: [18, [[2, 32]]], Q: [26, [[2, 24]]], H: [16, [[4, 9]]] },
  5: { L: [26, [[1, 108]]], M: [24, [[2, 43]]], Q: [18, [[2, 15], [2, 16]]], H: [22, [[2, 11], [2, 12]]] },
  6: { L: [18, [[2, 68]]], M: [16, [[4, 27]]], Q: [24, [[4, 19]]], H: [28, [[4, 15]]] },
  7: { L: [20, [[2, 78]]], M: [18, [[4, 31]]], Q: [18, [[2, 14], [4, 15]]], H: [26, [[4, 13], [1, 14]]] },
  8: { L: [24, [[2, 97]]], M: [22, [[2, 38], [2, 39]]], Q: [22, [[4, 18], [2, 19]]], H: [26, [[4, 14], [2, 15]]] },
  9: { L: [30, [[2, 116]]], M: [22, [[3, 36], [2, 37]]], Q: [20, [[4, 16], [4, 17]]], H: [24, [[4, 12], [4, 13]]] },
  10: { L: [18, [[2, 68], [2, 69]]], M: [26, [[4, 43], [1, 44]]], Q: [24, [[6, 19], [2, 20]]], H: [28, [[6, 15], [2, 16]]] },
};

const ALIGNMENT_CENTERS = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

// Format information uses this ordering, which is not L/M/Q/H.
const ECC_BITS = { L: 1, M: 0, Q: 3, H: 2 };
const MAX_VERSION = 10;

function dataCapacity(version, level) {
  const [, groups] = RS_BLOCKS[version][level];
  return groups.reduce((sum, [count, size]) => sum + count * size, 0);
}

// ---------------------------------------------------------------------------
// Bit buffer
// ---------------------------------------------------------------------------

class BitBuffer {
  constructor() {
    this.bytes = [];
    this.length = 0;
  }

  put(value, bits) {
    for (let i = bits - 1; i >= 0; i--) this.putBit(((value >>> i) & 1) === 1);
  }

  putBit(bit) {
    const index = this.length >>> 3;
    if (this.bytes.length <= index) this.bytes.push(0);
    if (bit) this.bytes[index] |= 0x80 >>> (this.length & 7);
    this.length++;
  }
}

// ---------------------------------------------------------------------------
// BCH codes for format and version information
// ---------------------------------------------------------------------------

const bitLength = (value) => (value === 0 ? 0 : 32 - Math.clz32(value));

function formatBits(level, mask) {
  const data = (ECC_BITS[level] << 3) | mask;
  let rest = data << 10;
  while (bitLength(rest) >= 11) rest ^= 0x537 << (bitLength(rest) - 11);
  return (((data << 10) | rest) ^ 0x5412) & 0x7fff;
}

function versionBits(version) {
  let rest = version << 12;
  while (bitLength(rest) >= 13) rest ^= 0x1f25 << (bitLength(rest) - 13);
  return (version << 12) | rest;
}

// ---------------------------------------------------------------------------
// Matrix construction
// ---------------------------------------------------------------------------

function createMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const set = (row, col, value) => {
    modules[row][col] = value ? 1 : 0;
    reserved[row][col] = 1;
  };

  const placeFinder = (row, col) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const onRing = (r === 0 || r === 6) && c >= 0 && c <= 6;
        const onSide = (c === 0 || c === 6) && r >= 0 && r <= 6;
        const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        set(rr, cc, onRing || onSide || inCore);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns.
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }

  // Alignment patterns, skipping the three that collide with finders.
  const centers = ALIGNMENT_CENTERS[version];
  const last = centers.length - 1;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      const row = centers[i];
      const col = centers[j];
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const edge = Math.max(Math.abs(r), Math.abs(c));
          set(row + r, col + c, edge !== 1);
        }
      }
    }
  }

  // Reserve the format information areas (values written after masking).
  for (let i = 0; i < 9; i++) {
    if (!reserved[i][8]) set(i, 8, 0);
    if (!reserved[8][i]) set(8, i, 0);
  }
  for (let i = 0; i < 8; i++) {
    set(size - 1 - i, 8, 0);
    set(8, size - 1 - i, 0);
  }
  set(size - 8, 8, 1); // The always-dark module.

  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      set(Math.floor(i / 3), (i % 3) + size - 11, 0);
      set((i % 3) + size - 11, Math.floor(i / 3), 0);
    }
  }

  return { size, modules, reserved };
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Zig-zag placement of the final bit stream, two columns at a time. */
function placeData(matrix, codewords) {
  const { size, modules, reserved } = matrix;
  let bitIndex = 0;
  let direction = -1;
  let row = size - 1;

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--; // The vertical timing pattern is not a data column.
    for (;;) {
      for (let offset = 0; offset < 2; offset++) {
        const c = col - offset;
        if (reserved[row][c]) continue;
        let bit = 0;
        if (bitIndex < codewords.length * 8) {
          bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
        }
        modules[row][c] = bit;
        bitIndex++;
      }
      row += direction;
      if (row < 0 || row >= size) {
        row -= direction;
        direction = -direction;
        break;
      }
    }
  }
}

function applyMask(matrix, mask) {
  const { size, modules, reserved } = matrix;
  const fn = MASKS[mask];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && fn(r, c)) modules[r][c] ^= 1;
    }
  }
}

function writeFormat(matrix, level, mask) {
  const { size, modules } = matrix;
  const bits = formatBits(level, mask);
  for (let i = 0; i < 15; i++) {
    const bit = (bits >> i) & 1;
    if (i < 6) modules[i][8] = bit;
    else if (i < 8) modules[i + 1][8] = bit;
    else modules[size - 15 + i][8] = bit;

    if (i < 8) modules[8][size - 1 - i] = bit;
    else if (i < 9) modules[8][15 - i] = bit;
    else modules[8][14 - i] = bit;
  }
  modules[size - 8][8] = 1;
}

function writeVersion(matrix, version) {
  if (version < 7) return;
  const { size, modules } = matrix;
  const bits = versionBits(version);
  for (let i = 0; i < 18; i++) {
    const bit = (bits >> i) & 1;
    modules[Math.floor(i / 3)][(i % 3) + size - 11] = bit;
    modules[(i % 3) + size - 11][Math.floor(i / 3)] = bit;
  }
}

/** Lower is better; the spec's four penalty rules. */
function penalty(matrix) {
  const { size, modules } = matrix;
  let score = 0;

  // Rule 1: runs of five or more same-coloured modules in a row or column.
  for (let i = 0; i < size; i++) {
    for (const horizontal of [true, false]) {
      let run = 1;
      for (let j = 1; j < size; j++) {
        const prev = horizontal ? modules[i][j - 1] : modules[j - 1][i];
        const curr = horizontal ? modules[i][j] : modules[j][i];
        if (curr === prev) {
          run++;
        } else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
  }

  // Rule 2: 2x2 blocks of one colour.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with four light modules beside them.
  const A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (get, start) => {
    let hitA = true;
    let hitB = true;
    for (let k = 0; k < 11; k++) {
      const v = get(start + k);
      if (v !== A[k]) hitA = false;
      if (v !== B[k]) hitB = false;
    }
    return (hitA ? 1 : 0) + (hitB ? 1 : 0);
  };
  for (let i = 0; i < size; i++) {
    for (let j = 0; j <= size - 11; j++) {
      score += 40 * matches((k) => modules[i][k], j);
      score += 40 * matches((k) => modules[k][i], j);
    }
  }

  // Rule 4: deviation from an even split of dark and light modules.
  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark += modules[r][c];
  const ratio = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(ratio - 50) / 5) * 10;

  return score;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function encodeData(bytes, version, level) {
  const buffer = new BitBuffer();
  buffer.put(0b0100, 4); // Byte mode.
  buffer.put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) buffer.put(byte, 8);

  const capacity = dataCapacity(version, level);
  const capacityBits = capacity * 8;
  if (buffer.length > capacityBits) throw new Error('data does not fit');

  buffer.put(0, Math.min(4, capacityBits - buffer.length)); // Terminator.
  while (buffer.length % 8 !== 0) buffer.putBit(false);

  const data = buffer.bytes.slice();
  const padding = [0xec, 0x11];
  for (let i = 0; data.length < capacity; i++) data.push(padding[i % 2]);

  // Split into blocks, compute error correction, then interleave both.
  const [ecPerBlock, groups] = RS_BLOCKS[version][level];
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + size);
      offset += size;
      dataBlocks.push(block);
      ecBlocks.push(rsEncode(block, ecPerBlock));
    }
  }

  const result = [];
  const longest = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < longest; i++) {
    for (const block of dataBlocks) if (i < block.length) result.push(block[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of ecBlocks) result.push(block[i]);
  }
  return Uint8Array.from(result);
}

/**
 * Encode `text` and return the QR symbol as a 2D array of 0/1 rows.
 *
 * @param {string} text
 * @param {{ level?: 'L'|'M'|'Q'|'H', version?: number }} [options]
 */
function encode(text, options = {}) {
  const level = options.level || 'M';
  if (!RS_BLOCKS[1][level]) throw new Error(`unknown error correction level: ${level}`);

  const bytes = Buffer.from(String(text), 'utf8');

  let version = options.version;
  if (version == null) {
    for (let v = 1; v <= MAX_VERSION; v++) {
      const headerBits = 4 + (v < 10 ? 8 : 16);
      if (headerBits + bytes.length * 8 <= dataCapacity(v, level) * 8) {
        version = v;
        break;
      }
    }
  }
  if (!version) {
    throw new Error(
      `${bytes.length} bytes is too long for this encoder (max ${dataCapacity(MAX_VERSION, level)} at level ${level})`,
    );
  }

  const codewords = encodeData(bytes, version, level);

  // Build the symbol once per mask and keep the lowest-penalty candidate.
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const matrix = createMatrix(version);
    placeData(matrix, codewords);
    applyMask(matrix, mask);
    writeFormat(matrix, level, mask);
    writeVersion(matrix, version);
    const score = penalty(matrix);
    if (!best || score < best.score) best = { score, matrix };
  }

  return {
    version,
    level,
    size: best.matrix.size,
    modules: best.matrix.modules.map((row) => Array.from(row)),
  };
}

module.exports = { encode };
