/**
 * Dependency-free QR encoder (byte mode, versions 1-10) used to draw the
 * pairing code. Pure and deterministic, so it runs during SSR and the code is
 * in the HTML before any JavaScript executes.
 *
 * Verified against the zxing-cpp decoder across every version and error
 * correction level it supports.
 */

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

const gfMul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function generatorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: number[], ecLength: number): Uint8Array {
  const gen = generatorPoly(ecLength);
  const remainder = new Uint8Array(ecLength);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.copyWithin(0, 1);
    remainder[ecLength - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecLength; i++) remainder[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return remainder;
}

type Level = "L" | "M" | "Q" | "H";
type Blocks = [number, Array<[number, number]>];

const RS_BLOCKS: Record<number, Record<Level, Blocks>> = {
  1: { L: [7, [[1, 19]]], M: [10, [[1, 16]]], Q: [13, [[1, 13]]], H: [17, [[1, 9]]] },
  2: { L: [10, [[1, 34]]], M: [16, [[1, 28]]], Q: [22, [[1, 22]]], H: [28, [[1, 16]]] },
  3: { L: [15, [[1, 55]]], M: [26, [[1, 44]]], Q: [18, [[2, 17]]], H: [22, [[2, 13]]] },
  4: { L: [20, [[1, 80]]], M: [18, [[2, 32]]], Q: [26, [[2, 24]]], H: [16, [[4, 9]]] },
  5: {
    L: [26, [[1, 108]]],
    M: [24, [[2, 43]]],
    Q: [18, [[2, 15], [2, 16]]],
    H: [22, [[2, 11], [2, 12]]],
  },
  6: { L: [18, [[2, 68]]], M: [16, [[4, 27]]], Q: [24, [[4, 19]]], H: [28, [[4, 15]]] },
  7: {
    L: [20, [[2, 78]]],
    M: [18, [[4, 31]]],
    Q: [18, [[2, 14], [4, 15]]],
    H: [26, [[4, 13], [1, 14]]],
  },
  8: {
    L: [24, [[2, 97]]],
    M: [22, [[2, 38], [2, 39]]],
    Q: [22, [[4, 18], [2, 19]]],
    H: [26, [[4, 14], [2, 15]]],
  },
  9: {
    L: [30, [[2, 116]]],
    M: [22, [[3, 36], [2, 37]]],
    Q: [20, [[4, 16], [4, 17]]],
    H: [24, [[4, 12], [4, 13]]],
  },
  10: {
    L: [18, [[2, 68], [2, 69]]],
    M: [26, [[4, 43], [1, 44]]],
    Q: [24, [[6, 19], [2, 20]]],
    H: [28, [[6, 15], [2, 16]]],
  },
};

const ALIGNMENT: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

const ECC_BITS: Record<Level, number> = { L: 1, M: 0, Q: 3, H: 2 };
const MAX_VERSION = 10;

const dataCapacity = (version: number, level: Level) =>
  RS_BLOCKS[version][level][1].reduce((sum, [count, size]) => sum + count * size, 0);

class BitBuffer {
  bytes: number[] = [];
  length = 0;

  put(value: number, bits: number) {
    for (let i = bits - 1; i >= 0; i--) this.putBit(((value >>> i) & 1) === 1);
  }

  putBit(bit: boolean) {
    const index = this.length >>> 3;
    if (this.bytes.length <= index) this.bytes.push(0);
    if (bit) this.bytes[index] |= 0x80 >>> (this.length & 7);
    this.length++;
  }
}

const bitLength = (value: number) => (value === 0 ? 0 : 32 - Math.clz32(value));

function formatBits(level: Level, mask: number) {
  const data = (ECC_BITS[level] << 3) | mask;
  let rest = data << 10;
  while (bitLength(rest) >= 11) rest ^= 0x537 << (bitLength(rest) - 11);
  return (((data << 10) | rest) ^ 0x5412) & 0x7fff;
}

function versionBits(version: number) {
  let rest = version << 12;
  while (bitLength(rest) >= 13) rest ^= 0x1f25 << (bitLength(rest) - 13);
  return (version << 12) | rest;
}

type Matrix = { size: number; modules: Uint8Array[]; reserved: Uint8Array[] };

function createMatrix(version: number): Matrix {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const set = (row: number, col: number, value: boolean | number) => {
    modules[row][col] = value ? 1 : 0;
    reserved[row][col] = 1;
  };

  const finder = (row: number, col: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const ring = (r === 0 || r === 6) && c >= 0 && c <= 6;
        const side = (c === 0 || c === 6) && r >= 0 && r <= 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        set(rr, cc, ring || side || core);
      }
    }
  };

  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }

  const centers = ALIGNMENT[version];
  const last = centers.length - 1;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          set(centers[i] + r, centers[j] + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
        }
      }
    }
  }

  for (let i = 0; i < 9; i++) {
    if (!reserved[i][8]) set(i, 8, 0);
    if (!reserved[8][i]) set(8, i, 0);
  }
  for (let i = 0; i < 8; i++) {
    set(size - 1 - i, 8, 0);
    set(8, size - 1 - i, 0);
  }
  set(size - 8, 8, 1);

  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      set(Math.floor(i / 3), (i % 3) + size - 11, 0);
      set((i % 3) + size - 11, Math.floor(i / 3), 0);
    }
  }

  return { size, modules, reserved };
}

const MASKS: Array<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function placeData(matrix: Matrix, codewords: Uint8Array) {
  const { size, modules, reserved } = matrix;
  let bitIndex = 0;
  let direction = -1;
  let row = size - 1;

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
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

function writeFormat(matrix: Matrix, level: Level, mask: number) {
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

function writeVersion(matrix: Matrix, version: number) {
  if (version < 7) return;
  const { size, modules } = matrix;
  const bits = versionBits(version);
  for (let i = 0; i < 18; i++) {
    const bit = (bits >> i) & 1;
    modules[Math.floor(i / 3)][(i % 3) + size - 11] = bit;
    modules[(i % 3) + size - 11][Math.floor(i / 3)] = bit;
  }
}

function penalty(matrix: Matrix) {
  const { size, modules } = matrix;
  let score = 0;

  for (let i = 0; i < size; i++) {
    for (const horizontal of [true, false]) {
      let run = 1;
      for (let j = 1; j < size; j++) {
        const prev = horizontal ? modules[i][j - 1] : modules[j - 1][i];
        const curr = horizontal ? modules[i][j] : modules[j][i];
        if (curr === prev) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
  }

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  const A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (get: (k: number) => number, start: number) => {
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

  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark += modules[r][c];
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;

  return score;
}

function encodeData(bytes: Uint8Array, version: number, level: Level): Uint8Array {
  const buffer = new BitBuffer();
  buffer.put(0b0100, 4);
  buffer.put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) buffer.put(byte, 8);

  const capacity = dataCapacity(version, level);
  const capacityBits = capacity * 8;
  if (buffer.length > capacityBits) throw new Error("qr: data does not fit");

  buffer.put(0, Math.min(4, capacityBits - buffer.length));
  while (buffer.length % 8 !== 0) buffer.putBit(false);

  const data = buffer.bytes.slice();
  const padding = [0xec, 0x11];
  for (let i = 0; data.length < capacity; i++) data.push(padding[i % 2]);

  const [ecPerBlock, groups] = RS_BLOCKS[version][level];
  const dataBlocks: number[][] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + size);
      offset += size;
      dataBlocks.push(block);
      ecBlocks.push(rsEncode(block, ecPerBlock));
    }
  }

  const result: number[] = [];
  const longest = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < longest; i++) {
    for (const block of dataBlocks) if (i < block.length) result.push(block[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) for (const block of ecBlocks) result.push(block[i]);
  return Uint8Array.from(result);
}

export type QrResult = { version: number; size: number; modules: number[][] };

export function encodeQr(text: string, level: Level = "M"): QrResult {
  const bytes = new TextEncoder().encode(text);

  let version = 0;
  for (let v = 1; v <= MAX_VERSION; v++) {
    if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= dataCapacity(v, level) * 8) {
      version = v;
      break;
    }
  }
  if (!version) throw new Error("qr: text is too long to encode");

  const codewords = encodeData(bytes, version, level);

  let best: { score: number; matrix: Matrix } | null = null;
  for (let mask = 0; mask < 8; mask++) {
    const matrix = createMatrix(version);
    placeData(matrix, codewords);
    const fn = MASKS[mask];
    for (let r = 0; r < matrix.size; r++) {
      for (let c = 0; c < matrix.size; c++) {
        if (!matrix.reserved[r][c] && fn(r, c)) matrix.modules[r][c] ^= 1;
      }
    }
    writeFormat(matrix, level, mask);
    writeVersion(matrix, version);
    const score = penalty(matrix);
    if (!best || score < best.score) best = { score, matrix };
  }

  const chosen = best!.matrix;
  return {
    version,
    size: chosen.size,
    modules: chosen.modules.map((row) => Array.from(row)),
  };
}

/** SVG path data for the dark modules, plus the padded viewBox size. */
export function qrPath(text: string, quietZone = 3): { d: string; size: number } {
  const { modules } = encodeQr(text);
  let d = "";
  for (let y = 0; y < modules.length; y++) {
    for (let x = 0; x < modules.length; x++) {
      if (modules[y][x]) d += `M${x + quietZone} ${y + quietZone}h1v1h-1z`;
    }
  }
  return { d, size: modules.length + quietZone * 2 };
}
