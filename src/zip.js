'use strict';

const fs = require('fs');
const { Readable } = require('stream');

/**
 * A minimal streaming ZIP writer (stored, i.e. no compression).
 *
 * Compression is deliberately skipped: the payload is usually photos and video
 * that are already compressed, and storing lets us start streaming immediately
 * without buffering anything to disk. Sizes and CRCs are emitted after each
 * entry in a data descriptor, which is what lets this stream at all.
 */

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(chunk, seed = 0) {
  let crc = ~seed >>> 0;
  for (let i = 0; i < chunk.length; i++) {
    crc = CRC_TABLE[(crc ^ chunk[i]) & 0xff] ^ (crc >>> 8);
  }
  return ~crc >>> 0;
}

/** MS-DOS date/time, the only timestamp format the base ZIP header has. */
function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

const ZIP64_LIMIT = 0xfffffffe;

/**
 * Stream `files` as a ZIP archive.
 * @param {Array<{ name: string, absolute: string, size: number }>} files
 * @returns {Readable}
 */
function createZipStream(files) {
  const central = [];
  let offset = 0;

  async function* generate() {
    for (const file of files) {
      const nameBuf = Buffer.from(file.name, 'utf8');
      const { time, date } = dosDateTime(new Date());
      const localOffset = offset;

      // Flag bit 3: sizes and CRC follow the data. Bit 11: the name is UTF-8.
      const flags = 0x0008 | 0x0800;

      // Whether this entry needs zip64 has to be decided *before* the local
      // header goes out, because a reader uses the presence of the zip64 extra
      // field here to know whether the trailing descriptor holds 4- or 8-byte
      // sizes. The stat size is the only estimate available at this point.
      const big = file.size > ZIP64_LIMIT || localOffset > ZIP64_LIMIT;

      // Sizes are still unknown, so the zip64 extra field carries zeros; it is
      // present purely to mark the descriptor as the 8-byte form.
      const localExtra = Buffer.alloc(big ? 20 : 0);
      if (big) {
        localExtra.writeUInt16LE(0x0001, 0);
        localExtra.writeUInt16LE(16, 2);
      }

      const local = Buffer.alloc(30 + nameBuf.length + localExtra.length);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(45, 4); // Version needed (4.5, for zip64).
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(0, 8); // Method: stored.
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(0, 14); // CRC, in the descriptor.
      local.writeUInt32LE(0, 18); // Compressed size, in the descriptor.
      local.writeUInt32LE(0, 22); // Uncompressed size, in the descriptor.
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(localExtra.length, 28);
      nameBuf.copy(local, 30);
      localExtra.copy(local, 30 + nameBuf.length);
      yield local;
      offset += local.length;

      let crc = 0;
      let written = 0;
      const source = fs.createReadStream(file.absolute);
      for await (const chunk of source) {
        crc = crc32(chunk, crc);
        written += chunk.length;
        yield chunk;
      }
      offset += written;

      // Zip64 descriptors use 8-byte sizes; the 32-bit form keeps older unzip
      // tools happy, so it stays in use until the file genuinely needs zip64.
      const descriptor = Buffer.alloc(big ? 24 : 16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      if (big) {
        descriptor.writeBigUInt64LE(BigInt(written), 8);
        descriptor.writeBigUInt64LE(BigInt(written), 16);
      } else {
        descriptor.writeUInt32LE(written, 8);
        descriptor.writeUInt32LE(written, 12);
      }
      yield descriptor;
      offset += descriptor.length;

      central.push({ name: nameBuf, crc, size: written, offset: localOffset, time, date, flags, big });
    }

    // Central directory.
    const directoryOffset = offset;
    for (const entry of central) {
      const needsZip64 = entry.big; // Must match what the local header committed to.
      const extra = needsZip64 ? Buffer.alloc(28) : Buffer.alloc(0);
      if (needsZip64) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(24, 2);
        extra.writeBigUInt64LE(BigInt(entry.size), 4);
        extra.writeBigUInt64LE(BigInt(entry.size), 12);
        extra.writeBigUInt64LE(BigInt(entry.offset), 20);
      }

      const header = Buffer.alloc(46 + entry.name.length + extra.length);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(45, 4); // Version made by.
      header.writeUInt16LE(45, 6); // Version needed.
      header.writeUInt16LE(entry.flags, 8);
      header.writeUInt16LE(0, 10); // Method: stored.
      header.writeUInt16LE(entry.time, 12);
      header.writeUInt16LE(entry.date, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(needsZip64 ? 0xffffffff : entry.size, 20);
      header.writeUInt32LE(needsZip64 ? 0xffffffff : entry.size, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt16LE(extra.length, 30);
      header.writeUInt16LE(0, 32); // File comment length.
      header.writeUInt16LE(0, 34); // Disk number.
      header.writeUInt16LE(0, 36); // Internal attributes.
      header.writeUInt32LE(0, 38); // External attributes.
      header.writeUInt32LE(needsZip64 ? 0xffffffff : entry.offset, 42);
      entry.name.copy(header, 46);
      extra.copy(header, 46 + entry.name.length);
      yield header;
      offset += header.length;
    }

    const directorySize = offset - directoryOffset;
    const needsZip64 = directoryOffset > ZIP64_LIMIT || central.length > 0xfffe;

    if (needsZip64) {
      const record = Buffer.alloc(56);
      record.writeUInt32LE(0x06064b50, 0);
      record.writeBigUInt64LE(BigInt(44), 4); // Size of the rest of this record.
      record.writeUInt16LE(45, 12);
      record.writeUInt16LE(45, 14);
      record.writeUInt32LE(0, 16);
      record.writeUInt32LE(0, 20);
      record.writeBigUInt64LE(BigInt(central.length), 24);
      record.writeBigUInt64LE(BigInt(central.length), 32);
      record.writeBigUInt64LE(BigInt(directorySize), 40);
      record.writeBigUInt64LE(BigInt(directoryOffset), 48);
      yield record;

      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeUInt32LE(0, 4);
      locator.writeBigUInt64LE(BigInt(offset), 8);
      locator.writeUInt32LE(1, 16);
      yield locator;
    }

    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(needsZip64 ? 0xffff : central.length, 8);
    end.writeUInt16LE(needsZip64 ? 0xffff : central.length, 10);
    end.writeUInt32LE(needsZip64 ? 0xffffffff : directorySize, 12);
    end.writeUInt32LE(needsZip64 ? 0xffffffff : directoryOffset, 16);
    end.writeUInt16LE(0, 20); // Comment length.
    yield end;
  }

  return Readable.from(generate());
}

module.exports = { createZipStream, crc32 };
