// Minimal ZIP STORE reader/writer for this app's own lossless backups.
// No compression, dependencies, path extraction, or executable archive content.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = (n & 1) ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const value of bytes) crc = table[(crc ^ value) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
const header = size => { const bytes = new Uint8Array(size); return [bytes, new DataView(bytes.buffer)]; };

export function makeZip(entries) {
  if (entries.length > 65535) throw new Error('Zu viele Dateien für eine Sicherung.');
  const parts = [], directory = [];
  let offset = 0, directorySize = 0;
  for (const [path, data] of entries) {
    const filename = encoder.encode(path);
    if (filename.length > 65535 || offset + data.length + filename.length + 30 > 0xffffffff) {
      throw new Error('Die Sicherung überschreitet die unterstützte ZIP-Grösse.');
    }
    const crc = crc32(data);
    const [local, l] = header(30);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x800, true);
    l.setUint32(14, crc, true); l.setUint32(18, data.length, true); l.setUint32(22, data.length, true);
    l.setUint16(26, filename.length, true);
    parts.push(local, filename, data);
    const [central, c] = header(46);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true);
    c.setUint16(8, 0x800, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, filename.length, true); c.setUint32(42, offset, true);
    directory.push(central, filename);
    directorySize += central.length + filename.length;
    offset += local.length + filename.length + data.length;
  }
  if (offset + directorySize > 0xffffffff) throw new Error('Die Sicherung ist zu gross.');
  const [end, e] = header(22);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
  e.setUint32(12, directorySize, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}

export function readZip(bytes) {
  const fail = () => { throw new Error('Beschädigte oder nicht unterstützte Ausmass-ZIP-Sicherung.'); };
  if (!(bytes instanceof Uint8Array) || bytes.length < 22) return fail();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  if (view.getUint32(end, true) !== 0x06054b50 || view.getUint16(end + 4, true) ||
      view.getUint16(end + 6, true) || view.getUint16(end + 20, true)) return fail();
  const count = view.getUint16(end + 10, true), size = view.getUint32(end + 12, true);
  let cursor = view.getUint32(end + 16, true);
  const directoryStart = cursor;
  if (view.getUint16(end + 8, true) !== count || cursor + size !== end) return fail();
  const files = new Map();
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) return fail();
    const flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true), length = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true), extra = view.getUint16(cursor + 30, true);
    const comment = view.getUint16(cursor + 32, true), local = view.getUint32(cursor + 42, true);
    if (flags !== 0x800 || method !== 0 || view.getUint32(cursor + 20, true) !== length ||
        cursor + 46 + nameLength + extra + comment > end || local + 30 > directoryStart) return fail();
    const path = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (files.has(path) || !/^(workspace\.json|(photos|plans|notes)\/[a-zA-Z0-9-]{1,80})$/.test(path)) return fail();
    if (view.getUint32(local, true) !== 0x04034b50 || view.getUint16(local + 6, true) !== flags ||
        view.getUint16(local + 8, true) !== method || view.getUint32(local + 14, true) !== crc ||
        view.getUint32(local + 18, true) !== length || view.getUint32(local + 22, true) !== length) return fail();
    const localNameLength = view.getUint16(local + 26, true), localExtra = view.getUint16(local + 28, true);
    const start = local + 30 + localNameLength + localExtra;
    if (start + length > directoryStart || decoder.decode(bytes.subarray(local + 30, local + 30 + localNameLength)) !== path) return fail();
    const data = bytes.subarray(start, start + length);
    if (crc32(data) !== crc) return fail();
    files.set(path, data);
    cursor += 46 + nameLength + extra + comment;
  }
  if (cursor !== end || !files.has('workspace.json')) return fail();
  return files;
}
