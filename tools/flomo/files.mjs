// 迁移脚本用到的文件操作：散列、安全的目录、不覆盖的写入、跨盘移动、导出包（ZIP 或文件夹）。全部同步。
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {crc32, inflateRawSync} from 'node:zlib';
import {unsafePath} from '../../src/import/attachments.ts';
import {dataAt, readZip, ZIP_LIMITS} from '../../src/import/zip.ts';

/** 可以直接给使用者看的错误（不含笔记内容） */
export class FlomoError extends Error {}
export const stop = message => { throw new FlomoError(message); };
export const sha = data => createHash('sha256').update(data).digest('hex');
const norm = p => process.platform === 'win32' || process.platform === 'darwin' ? p.normalize('NFC').toLowerCase() : p;
/** inner 就是 outer，或在它里面（按真实路径） */
export const isInside = (inner, outer) => { const rel = path.relative(norm(outer), norm(inner)); return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)); };
/** 真实路径；末尾几级还不存在时，解析到存在的那一级再接上 */
export function realTarget(p){ let at = path.resolve(p), tail = ''; while (!fs.existsSync(at)) { const up = path.dirname(at); if (up === at) break; tail = path.join(path.basename(at), tail); at = up; } return path.join(fs.realpathSync.native(at), tail); }
export const lstat = p => fs.lstatSync(p, {throwIfNoEntry: false});

/** 走一遍文件夹（/ 分隔的相对路径，不跟随链接）。skipDots：跳过点开头的文件和文件夹（Obsidian 也不把它们当笔记） */
export function walkFiles(root, {skipDots = true} = {}){
  const out = [], go = (dir, rel) => { for (const e of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name < b.name ? -1 : 1)) {
    if (skipDots && e.name.startsWith('.')) continue; const r = rel ? `${rel}/${e.name}` : e.name, abs = path.join(dir, e.name);
    if (e.isSymbolicLink()) out.push({rel: r, abs, type: 'link'}); else if (e.isDirectory()) { out.push({rel: r, abs, type: 'dir'}); go(abs, r); } else out.push({rel: r, abs, type: e.isFile() ? 'file' : 'other'}); } };
  go(root, ''); return out;
}

/** 确认 root 下的 rel 每一级都是真的文件夹（不是符号链接、联接点），缺的就建；返回新建了哪些 */
export function ensureDir(root, rel, dry = false){
  const made = []; let at = root, r = '';
  for (const seg of rel.split('/').filter(Boolean)) { at = path.join(at, seg); r = r ? `${r}/${seg}` : seg; const s = lstat(at);
    if (!s) { if (dry) return made; fs.mkdirSync(at); made.push(r); } else if (s.isSymbolicLink()) stop(`“${r}”是符号链接或联接点，不往里写`); else if (!s.isDirectory()) stop(`“${r}”已经存在，而且不是文件夹`); }
  return made;
}

/** 从 root 到 rel（含它自己）有没有哪一级是符号链接或联接点；还不存在的不算 */
export function throughLink(root, rel){ let at = root; return rel.split('/').filter(Boolean).some(seg => { at = path.join(at, seg); return !!lstat(at)?.isSymbolicLink(); }); }

export const TMP = '.tideline-flomo-tmp';
/** 写一个新文件：先在仓库里的临时文件夹写完整，再放到位。已有同名文件时抛错，不覆盖；中途断电也不会留下半个文件 */
export function writeNew(root, rel, data){
  const to = path.join(root, ...rel.split('/')), tmp = path.join(root, TMP, sha(rel).slice(0, 24)); ensureDir(root, TMP); fs.rmSync(tmp, {force: true});
  const fd = fs.openSync(tmp, 'wx'); try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.linkSync(tmp, to); fs.unlinkSync(tmp); }
  catch (e) { // 有的文件系统（exFAT、部分云盘）不支持硬链接：确认没有同名文件后改名过去
    if (e.code === 'EEXIST' || lstat(to)) { fs.rmSync(tmp, {force: true}); stop('要写的位置已经有别的文件，没有覆盖'); } fs.renameSync(tmp, to); }
}
/** 整个换掉一个已有文件的内容（先写临时文件再改名） */
export function replaceFile(root, rel, data){ const to = path.join(root, ...rel.split('/')), tmp = path.join(root, TMP, 'replace'); if (throughLink(root, rel)) stop(`“${rel}”在符号链接或联接点里，不往里写`); ensureDir(root, TMP); fs.rmSync(tmp, {force: true}); const fd = fs.openSync(tmp, 'wx'); try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } fs.renameSync(tmp, to); }
/** 删掉临时文件夹：只删里面的文件，不进里面的文件夹；它要是换成了符号链接或联接点，就不碰 */
export function clearTmp(root){ const dir = path.join(root, TMP); if (!lstat(dir)?.isDirectory()) return; for (const e of fs.readdirSync(dir, {withFileTypes: true})) if (e.isFile()) fs.unlinkSync(path.join(dir, e.name)); if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); }
/** 把 root 下的 rel 移到 box 下的同一位置，不覆盖；两边的每一级都要是真的文件夹。跨盘时先复制完整、核对，再删原件；上次停在删原件之前的，这次接着删 */
export function moveFile(root, box, rel){
  const from = path.join(root, ...rel.split('/')), to = path.join(box, ...rel.split('/')), copied = () => sha(fs.readFileSync(from)) === sha(fs.readFileSync(to)); if (throughLink(root, rel)) stop('要移走的文件在符号链接或联接点里，没有动');
  fs.mkdirSync(box, {recursive: true}); ensureDir(box, rel.slice(0, rel.lastIndexOf('/'))); if (lstat(to)) { if (!lstat(to).isFile() || !copied()) stop('隔离目录里已经有同名文件，没有覆盖'); fs.unlinkSync(from); return; }
  try { fs.renameSync(from, to); } catch (e) { if (e.code !== 'EXDEV') throw e; const part = to + '.part'; fs.rmSync(part, {force: true}); fs.copyFileSync(from, part, fs.constants.COPYFILE_EXCL); fs.renameSync(part, to); if (!copied()) { fs.rmSync(to); stop('移动时复制出的内容不一致，原件没有动'); } fs.unlinkSync(from); }
}

// —— 导出包 ——
const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$|^__MACOSX\//i;
/** 打开导出包。files：相对路径（NFC）→ {size, read()}；每次读都重新核对 */
export function openExport(input, limits = ZIP_LIMITS){
  const top = lstat(path.resolve(input)); if (!top) stop('找不到导出包'); if (top.isSymbolicLink()) stop('导出包是符号链接或联接点，请给它的真实位置');
  const files = new Map(), add = (rel, file) => { const key = rel.normalize('NFC'); if (files.has(key)) stop('导出包里有重名的文件'); files.set(key, file); };
  if (top.isDirectory()) {
    const root = fs.realpathSync.native(input); let total = 0, count = 0;
    for (const f of walkFiles(root, {skipDots: false})) { if (JUNK.test(f.rel)) continue; if (f.type === 'link' || f.type === 'other') stop('导出文件夹里有符号链接、联接点或特殊文件'); const why = unsafePath(f.rel); if (why) stop(`导出文件夹里有不安全的文件名（${why}）`);
      if (f.type === 'dir') continue; const {size} = fs.statSync(f.abs); total += size; if (++count > limits.entries || total > limits.total) stop('导出文件夹太大'); add(f.rel, {size, read: () => { if (lstat(f.abs)?.isFile() !== true) stop('读取时文件变了'); return fs.readFileSync(f.abs); }}); }
    return {root, files, close() {}};
  }
  if (!top.isFile()) stop('导出包不是文件，也不是文件夹');
  const fd = fs.openSync(input, 'r'), read = (at, length) => { const b = Buffer.alloc(length); let got = 0; while (got < length) { const n = fs.readSync(fd, b, got, length - got, at + got); if (!n) break; got += n; } return b.subarray(0, got); };
  try {
    for (const e of readZip(top.size, read, limits)) { if (JUNK.test(e.name)) continue; add(e.name, {size: e.size, read: () => { const raw = read(dataAt(e, read), e.packed); let data; try { data = e.method ? inflateRawSync(raw, {maxOutputLength: Math.max(1, e.size)}) : raw; } catch { stop('压缩包不能用：有文件解压失败，或实际大小和目录里写的不一样'); } if (data.length !== e.size || crc32(data) !== e.crc) stop('压缩包不能用：有文件的校验和不对，可能没下载完整'); return data; }}); }
  } catch (e) { fs.closeSync(fd); throw e instanceof FlomoError ? e : new FlomoError(e.message); }
  return {root: fs.realpathSync.native(input), files, close() { fs.closeSync(fd); }};
}
