// 造测试用的 ZIP（含故意写坏的）。每个条目：name（文字或字节）、data，其余都是可选的“坏法”：
// store 不压缩、utf8:false 不标 UTF-8、unicode 写 Unicode Path 扩展字段、mode Unix 权限位、flags / method 覆盖、local 本地头用别的名字、claim 谎报大小、overlap 指向第一个条目的数据、pad 本地头多带几个字节的扩展字段、skew 本地头谎报扩展字段的长度、by 打包的系统（默认 3，Unix）、attrs 外部属性
import {crc32, deflateRawSync} from 'node:zlib';

export function makeZip(list){
  const parts = [], dir = []; let at = 0;
  for (const e of list) {
    const name = Buffer.from(e.name), data = Buffer.from(e.data), packed = e.store ? data : deflateRawSync(data), crc = crc32(data), size = e.claim ?? data.length, flags = (e.flags ?? 0) | (e.utf8 === false ? 0 : 0x800), method = e.method ?? (e.store ? 0 : 8);
    let extra = Buffer.alloc(0); if (e.unicode) { const u = Buffer.from(e.unicode); extra = Buffer.alloc(9 + u.length); extra.writeUInt16LE(0x7075, 0); extra.writeUInt16LE(5 + u.length, 2); extra[4] = 1; extra.writeUInt32LE(crc32(name), 5); u.copy(extra, 9); }
    const local = Buffer.from(e.local ?? name), h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(flags, 6); h.writeUInt16LE(method, 8); h.writeUInt32LE(crc, 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(size, 22); h.writeUInt16LE(local.length, 26); h.writeUInt16LE(e.skew ?? e.pad ?? 0, 28);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c[4] = 20; c[5] = e.by ?? 3; c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(method, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(name.length, 28); c.writeUInt16LE(extra.length, 30); c.writeUInt32LE(e.attrs ?? ((e.mode ?? 0x81A4) << 16) >>> 0, 38); c.writeUInt32LE(e.overlap ? 0 : at, 42);
    const pad = Buffer.alloc(e.pad ?? 0); parts.push(h, local, pad, packed); at += 30 + local.length + pad.length + packed.length; dir.push(c, name, extra);
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length, 8); end.writeUInt16LE(list.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, end]);
}
