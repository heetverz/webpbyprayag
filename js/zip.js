/* Minimal ZIP reader and writer for the browser (no libraries).
   Reader: stored (0) and deflate (8) entries, ZIP64, UTF-8 and CP437 names.
   Writer: stored entries (WebP is already compressed), ZIP64 when the archive
   passes 4 GB or 65,535 entries. The output is a Blob made of the entry Blobs,
   so the browser doesn't have to hold the whole archive in memory. */
(function () {
  'use strict';
  const W = window.WebpApp = window.WebpApp || {};

  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  function decodeName(bytes, isUtf8) {
    if (isUtf8) return new TextDecoder('utf-8').decode(bytes);
    try { return utf8.decode(bytes); } catch (e) { /* not UTF-8 */ }
    let s = '';
    for (const b of bytes) s += b < 128 ? String.fromCharCode(b) : CP437[b - 128];
    return s;
  }

  const u16 = (v, o) => v.getUint16(o, true);
  const u32 = (v, o) => v.getUint32(o, true);
  const u64 = (v, o) => v.getUint32(o, true) + v.getUint32(o + 4, true) * 4294967296;

  /** A source is { name, size, read(offset, length) -> Promise<Uint8Array> }. */
  W.fileSource = (file) => ({
    name: file.name, size: file.size,
    read: async (o, n) => new Uint8Array(await file.slice(o, o + n).arrayBuffer())
  });

  async function openZip(src) {
    if (src.size < 22) throw new Error('This isn\'t a ZIP file, or it is empty.');
    const tailLen = Math.min(src.size, 65535 + 22);
    const tailAt = src.size - tailLen;
    const tail = await src.read(tailAt, tailLen);
    const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (u32(tv, i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('This isn\'t a ZIP file, or the ZIP is damaged.');
    let count = u16(tv, e + 10), cdSize = u32(tv, e + 12), cdAt = u32(tv, e + 16);
    if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdAt === 0xFFFFFFFF) {
      const loc = e - 20;
      if (loc >= 0 && u32(tv, loc) === 0x07064b50) {
        const z64At = u64(tv, loc + 8);
        const z = await src.read(z64At, 56);
        const zv = new DataView(z.buffer, z.byteOffset, z.byteLength);
        if (u32(zv, 0) !== 0x06064b50) throw new Error('The ZIP is damaged (bad ZIP64 record).');
        count = u64(zv, 32); cdSize = u64(zv, 40); cdAt = u64(zv, 48);
      }
    }
    const cd = await src.read(cdAt, cdSize);
    const v = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
    const entries = [];
    let p = 0;
    for (let k = 0; k < count && p + 46 <= cd.length; k++) {
      if (u32(v, p) !== 0x02014b50) throw new Error('The ZIP is damaged (bad file list).');
      const flags = u16(v, p + 8), method = u16(v, p + 10);
      const time = u16(v, p + 12), date = u16(v, p + 14), crc = u32(v, p + 16);
      let csize = u32(v, p + 20), usize = u32(v, p + 24);
      const nl = u16(v, p + 28), xl = u16(v, p + 30), cl = u16(v, p + 32);
      let offset = u32(v, p + 42);
      let name = decodeName(cd.subarray(p + 46, p + 46 + nl), !!(flags & 0x800));
      let x = p + 46 + nl; const xEnd = x + xl;
      while (x + 4 <= xEnd) {
        const id = u16(v, x), len = u16(v, x + 2); let q = x + 4;
        if (id === 0x0001) {
          if (usize === 0xFFFFFFFF) { usize = u64(v, q); q += 8; }
          if (csize === 0xFFFFFFFF) { csize = u64(v, q); q += 8; }
          if (offset === 0xFFFFFFFF) { offset = u64(v, q); }
        } else if (id === 0x7075 && len > 5) { // Info-ZIP Unicode path
          name = new TextDecoder('utf-8').decode(cd.subarray(x + 9, x + 4 + len));
        }
        x += 4 + len;
      }
      p = xEnd + cl;
      name = name.replace(/\\/g, '/');
      entries.push({ name, dir: name.endsWith('/'), flags, method, crc, csize, usize, offset, time, date });
    }
    return { src, entries };
  }

  /** Read one entry's bytes (checks the CRC). */
  async function readEntry(zip, en) {
    if (en.flags & 1) throw new Error('This file in the ZIP is password-protected.');
    if (en.method !== 0 && en.method !== 8) throw new Error('This file in the ZIP uses an unsupported compression (method ' + en.method + ').');
    const h = await zip.src.read(en.offset, 30);
    const hv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    if (u32(hv, 0) !== 0x04034b50) throw new Error('The ZIP is damaged at this file.');
    const start = en.offset + 30 + u16(hv, 26) + u16(hv, 28);
    const raw = await zip.src.read(start, en.csize);
    let data = raw;
    if (en.method === 8) {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (crc32(data) !== en.crc) throw new Error('The ZIP is damaged at this file (checksum mismatch).');
    return data;
  }

  function dosTime(d) {
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      date: (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
  }

  /** files: [{ name, blob, crc }] -> Blob of a ZIP archive (stored entries). */
  function buildZip(files) {
    const enc = new TextEncoder();
    const { time, date } = dosTime(new Date());
    const parts = [], central = [];
    let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const size = f.blob.size;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
      h.setUint16(8, 0, true); h.setUint16(10, time, true); h.setUint16(12, date, true);
      h.setUint32(14, f.crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true);
      h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(h.buffer, name, f.blob);
      const big = off >= 0xFFFFFFFF;
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, big ? 45 : 20, true); c.setUint16(6, big ? 45 : 20, true);
      c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, date, true);
      c.setUint32(16, f.crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true);
      c.setUint16(28, name.length, true); c.setUint16(30, big ? 12 : 0, true);
      c.setUint32(42, big ? 0xFFFFFFFF : off, true);
      central.push(c.buffer, name);
      if (big) {
        const x = new DataView(new ArrayBuffer(12));
        x.setUint16(0, 0x0001, true); x.setUint16(2, 8, true);
        x.setUint32(4, off % 4294967296, true); x.setUint32(8, Math.floor(off / 4294967296), true);
        central.push(x.buffer);
      }
      off += 30 + name.length + size;
    }
    const cdAt = off;
    const cdSize = central.reduce((t, b) => t + b.byteLength, 0);
    const z64 = files.length >= 0xFFFF || cdAt >= 0xFFFFFFFF || cdSize >= 0xFFFFFFFF;
    const tail = [];
    if (z64) {
      const r = new DataView(new ArrayBuffer(56));
      const set64 = (o, n) => { r.setUint32(o, n % 4294967296, true); r.setUint32(o + 4, Math.floor(n / 4294967296), true); };
      r.setUint32(0, 0x06064b50, true); set64(4, 44); r.setUint16(12, 45, true); r.setUint16(14, 45, true);
      set64(24, files.length); set64(32, files.length); set64(40, cdSize); set64(48, cdAt);
      const l = new DataView(new ArrayBuffer(20));
      const at = cdAt + cdSize;
      l.setUint32(0, 0x07064b50, true); l.setUint32(8, at % 4294967296, true); l.setUint32(12, Math.floor(at / 4294967296), true); l.setUint32(16, 1, true);
      tail.push(r.buffer, l.buffer);
    }
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, z64 ? 0xFFFF : files.length, true); e.setUint16(10, z64 ? 0xFFFF : files.length, true);
    e.setUint32(12, z64 ? 0xFFFFFFFF : cdSize, true); e.setUint32(16, z64 ? 0xFFFFFFFF : cdAt, true);
    tail.push(e.buffer);
    return new Blob(parts.concat(central, tail), { type: 'application/zip' });
  }

  W.ZipLib = { crc32, openZip, readEntry, buildZip };
})();
