'use strict';
// Minimal binary property list (bplist00) reader: enough for macOS Notification Center records.

function readUInt(buf, off, size) {
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + buf[off + i];
  return v;
}

function parseBplist(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 40 || buf.toString('ascii', 0, 8) !== 'bplist00') throw new Error('not a binary plist');
  const t = buf.length - 32;
  const offsetSize = buf[t + 6];
  const refSize = buf[t + 7];
  const numObjects = readUInt(buf, t + 8, 8);
  const topObject = readUInt(buf, t + 16, 8);
  const tableOffset = readUInt(buf, t + 24, 8);
  if (numObjects > 1e6) throw new Error('plist too large');
  const offsets = new Array(numObjects);
  for (let i = 0; i < numObjects; i++) offsets[i] = readUInt(buf, tableOffset + i * offsetSize, offsetSize);

  const cache = new Map();
  const depth = { n: 0 };

  function lengthAt(off, low) {
    if (low !== 0xf) return { len: low, start: off + 1 };
    const marker = buf[off + 1];
    const size = 1 << (marker & 0xf);
    return { len: readUInt(buf, off + 2, size), start: off + 2 + size };
  }

  function obj(ref) {
    if (cache.has(ref)) return cache.get(ref);
    if (++depth.n > 2000) throw new Error('plist nesting too deep');
    const off = offsets[ref];
    const marker = buf[off];
    const hi = marker >> 4;
    const low = marker & 0xf;
    let v;
    switch (hi) {
      case 0x0:
        v = low === 0x8 ? false : low === 0x9 ? true : null;
        break;
      case 0x1: {
        const size = 1 << low;
        v = size === 8 ? Number(buf.readBigInt64BE(off + 1)) : readUInt(buf, off + 1, size);
        break;
      }
      case 0x2:
        v = low === 2 ? buf.readFloatBE(off + 1) : buf.readDoubleBE(off + 1);
        break;
      case 0x3:
        v = new Date((buf.readDoubleBE(off + 1) + 978307200) * 1000); // seconds since 2001-01-01
        break;
      case 0x4: {
        const { len, start } = lengthAt(off, low);
        v = buf.subarray(start, start + len);
        break;
      }
      case 0x5: {
        const { len, start } = lengthAt(off, low);
        v = buf.toString('latin1', start, start + len);
        break;
      }
      case 0x6: {
        const { len, start } = lengthAt(off, low);
        const s = Buffer.alloc(len * 2);
        for (let i = 0; i < len; i++) s.writeUInt16LE(buf.readUInt16BE(start + i * 2), i * 2);
        v = s.toString('utf16le');
        break;
      }
      case 0x8:
        v = { uid: readUInt(buf, off + 1, low + 1) };
        break;
      case 0xa:
      case 0xc: {
        const { len, start } = lengthAt(off, low);
        v = [];
        cache.set(ref, v);
        for (let i = 0; i < len; i++) v.push(obj(readUInt(buf, start + i * refSize, refSize)));
        break;
      }
      case 0xd: {
        const { len, start } = lengthAt(off, low);
        v = {};
        cache.set(ref, v);
        for (let i = 0; i < len; i++) {
          const k = obj(readUInt(buf, start + i * refSize, refSize));
          v[String(k)] = obj(readUInt(buf, start + (len + i) * refSize, refSize));
        }
        break;
      }
      default:
        v = null;
    }
    depth.n--;
    cache.set(ref, v);
    return v;
  }
  return obj(topObject);
}

module.exports = { parseBplist };
