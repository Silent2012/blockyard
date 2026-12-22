import zlib from 'node:zlib';

/** Minimal reader for Java Edition NBT, enough to look inside level.dat. */
export function parseNbt(buf) {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  let o = 0;
  const str = () => {
    const n = buf.readUInt16BE(o);
    o += 2 + n;
    return buf.toString('utf8', o - n, o);
  };
  const num = (fn, n) => {
    const v = buf[fn](o);
    o += n;
    return v;
  };
  const skip = (size) => {
    const n = num('readInt32BE', 4);
    o += n * size;
    return null;
  };
  const read = (type, depth) => {
    if (depth > 512) throw new Error('NBT too deep');
    switch (type) {
      case 1: return num('readInt8', 1);
      case 2: return num('readInt16BE', 2);
      case 3: return num('readInt32BE', 4);
      case 4: return num('readBigInt64BE', 8);
      case 5: return num('readFloatBE', 4);
      case 6: return num('readDoubleBE', 8);
      case 7: return skip(1);
      case 8: return str();
      case 9: {
        const t = num('readUInt8', 1);
        const n = num('readInt32BE', 4);
        const list = [];
        for (let i = 0; i < n; i++) list.push(t === 0 ? null : read(t, depth + 1));
        return list;
      }
      case 10: {
        const obj = {};
        for (;;) {
          const t = num('readUInt8', 1);
          if (t === 0) return obj;
          const key = str();
          obj[key] = read(t, depth + 1);
        }
      }
      case 11: return skip(4);
      case 12: return skip(8);
      default: throw new Error('Bad NBT');
    }
  };
  if (num('readUInt8', 1) !== 10) throw new Error('Not NBT');
  str();
  return read(10, 0);
}
