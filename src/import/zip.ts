// 只读的 ZIP 目录解析（PKWARE APPNOTE 6.3.x）。纯函数：读字节由调用方给，解压也由调用方做（脚本用 zlib，插件用 DecompressionStream）。
// 凡是不寻常的写法（加密、ZIP64、分卷、符号链接、重名、重叠、可疑路径）都拒绝，不猜。
import {unsafePath} from './attachments.ts';

export interface ZipEntry { name: string; size: number; packed: number; /** 0 = 原样，8 = deflate */ method: number; crc: number; header: number; raw: Uint8Array }
export interface ZipLimits { entries: number; total: number }
export type ReadAt = (at: number, length: number) => Uint8Array;
export const ZIP_LIMITS: ZipLimits = {entries: 200000, total: 16 * 2 ** 30};

const TABLE = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
export function crc32(b: Uint8Array, seed = 0): number{ let c = ~seed; for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const fail = (why: string): never => { throw new Error('压缩包不能用：' + why); };

// 名字的编码：UTF-8 标志 → Unicode Path 扩展字段（校验和对得上才用）→ 恰好是合法 UTF-8 → GBK（国内压缩软件常不标）
function decodeName(raw: Uint8Array, extra: Uint8Array, utf8: boolean): string{
  const strict = (enc: string, b: Uint8Array) => { try { return new TextDecoder(enc, {fatal: true, ignoreBOM: true}).decode(b); } catch { return null; } };
  if (!utf8) for (let i = 0; i + 4 <= extra.length;) { const v = view(extra), id = v.getUint16(i, true), len = v.getUint16(i + 2, true); if (id === 0x7075 && len > 5 && i + 4 + len <= extra.length && v.getUint32(i + 5, true) === crc32(raw)) { const s = strict('utf-8', extra.subarray(i + 9, i + 4 + len)); if (s !== null) return s; } i += 4 + len; }
  return strict('utf-8', raw) ?? (utf8 ? null : strict('gbk', raw)) ?? fail('有文件名的编码认不出');
}

/** 读目录。返回普通文件（文件夹和 macOS 的 __MACOSX 附属文件不算） */
export function readZip(size: number, read: ReadAt, limits: ZipLimits = ZIP_LIMITS): ZipEntry[]{
  const tailAt = Math.max(0, size - 65557), tail = read(tailAt, size - tailAt), tv = view(tail); let e = tail.length - 22;
  while (e >= 0 && !(tv.getUint32(e, true) === 0x06054b50 && e + 22 + tv.getUint16(e + 20, true) === tail.length)) e--;
  if (e < 0) fail('找不到目录，文件可能没下载完整');
  const count = tv.getUint16(e + 10, true), length = tv.getUint32(e + 12, true), start = tv.getUint32(e + 16, true);
  if (count === 0xFFFF || length === 0xFFFFFFFF || start === 0xFFFFFFFF) fail('是 ZIP64 格式。请先解压，再用解压后的文件夹');
  if (tv.getUint16(e + 4, true) || tv.getUint16(e + 6, true) || tv.getUint16(e + 8, true) !== count) fail('是分卷压缩包');
  if (count > limits.entries) fail(`条目太多（${count}，上限 ${limits.entries}）`);
  if (start + length > tailAt + e) fail('目录的位置不对');
  const dir = read(start, length), v = view(dir), out: ZipEntry[] = [], seen = new Set<string>(); let at = 0, total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > dir.length || v.getUint32(at, true) !== 0x02014b50) fail('目录损坏');
    const by = v.getUint8(at + 5), flags = v.getUint16(at + 8, true), method = v.getUint16(at + 10, true), crc = v.getUint32(at + 16, true), packed = v.getUint32(at + 20, true), full = v.getUint32(at + 24, true);
    const n = v.getUint16(at + 28, true), x = v.getUint16(at + 30, true), c = v.getUint16(at + 32, true), attrs = v.getUint32(at + 38, true), header = v.getUint32(at + 42, true);
    if (at + 46 + n + x + c > dir.length) fail('目录损坏');
    const raw = dir.slice(at + 46, at + 46 + n), extra = dir.subarray(at + 46 + n, at + 46 + n + x); at += 46 + n + x + c;
    if (flags & 0x2041) fail('有加密的文件');
    if (packed === 0xFFFFFFFF || full === 0xFFFFFFFF || header === 0xFFFFFFFF) fail('是 ZIP64 格式。请先解压，再用解压后的文件夹');
    const name = decodeName(raw, extra, (flags & 0x800) !== 0), folder = name.endsWith('/'), type = by === 3 || by === 19 ? (attrs >>> 16) & 0xF000 : 0;
    const why = unsafePath(folder ? name.slice(0, -1) : name); if (why) fail(`有不安全的路径（${why}）`);
    // Windows 打的包（MS-DOS、NTFS、VFAT）用属性位 0x400 标链接和联接点
    if ((type && type !== 0x8000 && type !== 0x4000) || ([0, 10, 14].includes(by) && attrs & 0x400)) fail('有符号链接或特殊文件');
    const key = name.normalize('NFC').toLowerCase(); if (seen.has(key)) fail('有重名的文件'); seen.add(key);
    if (folder) { if (full) fail('目录损坏'); continue; }
    if (method !== 0 && method !== 8) fail(`有不支持的压缩方式（${method}）`);
    if (method === 0 && packed !== full) fail('目录损坏');
    total += full; if (total > limits.total) fail(`解压后太大（上限 ${Math.round(limits.total / 2 ** 20)} MB）`);
    if (!/^__MACOSX\//.test(name)) out.push({name, size: full, packed, method, crc, header, raw});
  }
  // 几个条目共用一段数据是压缩炸弹的写法。数据从哪里开始以本地头为准：它的扩展字段可以和目录里的不一样长
  let end = 0; for (const x of [...out].sort((a, b) => a.header - b.header)) { if (x.header < end) fail('条目的数据重叠'); end = dataAt(x, read) + x.packed; if (end > start) fail('目录的位置不对'); }
  return out;
}
/** 条目的数据在文件里的位置；本地头的文件名必须和目录里的一致 */
export function dataAt(entry: ZipEntry, read: ReadAt): number{
  const h = read(entry.header, 30), v = view(h); if (h.length < 30 || v.getUint32(0, true) !== 0x04034b50) return fail('文件头损坏');
  const n = v.getUint16(26, true), name = read(entry.header + 30, n); if (n !== entry.raw.length || name.some((b, i) => b !== entry.raw[i])) return fail('文件头和目录里的名字不一致');
  return entry.header + 30 + n + v.getUint16(28, true);
}
