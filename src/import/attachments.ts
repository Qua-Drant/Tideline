// 导出包里的附件：路径只认“导出目录里的相对路径”，其余一律不读；文件名按内容取，不带原名。
import {FLOMO_DIR} from '../data/ideas.ts';

export const ATTACHMENT_DIR = FLOMO_DIR + '附件/';
export type AttachmentRef = {kind: 'local'; paths: string[]} | {kind: 'remote'; url: string} | {kind: 'unsafe'; why: string};
export type MediaKind = 'image' | 'audio' | 'other';

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'heic', 'heif', 'tif', 'tiff']), AUDIO = new Set(['mp3', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'aac', 'flac', 'amr', '3gp', 'caf']), OTHER = new Set(['mp4', 'mov', 'webm', 'mkv', 'pdf']);
const extOf = (path: string) => /\.([A-Za-z0-9]{1,10})$/.exec(path)?.[1].toLowerCase() ?? '';
export const mediaKind = (path: string): MediaKind => IMAGE.has(extOf(path)) ? 'image' : AUDIO.has(extOf(path)) ? 'audio' : 'other';
/** 附件在仓库里的位置：内容 sha256 的前 20 位；不常见的扩展名后面加 .bin，不会被当成笔记或网页打开 */
export function attachmentPath(sha: string, source: string): string{ const ext = extOf(source); return ATTACHMENT_DIR + sha.slice(0, 20) + (IMAGE.has(ext) || AUDIO.has(ext) || OTHER.has(ext) ? '.' + ext : ext ? `.${ext}.bin` : '.bin'); }

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;
/** 导出目录里的相对路径（/ 分隔）是否安全；安全返回空串，否则返回原因。压缩包的条目名也用它 */
export function unsafePath(path: string): string{
  if (!path) return '空路径';
  if (/[\p{Cc}]/u.test(path)) return '控制字符';
  if (path.includes('\\')) return '反斜杠';
  if (/^[a-zA-Z]:/.test(path)) return '盘符';
  if (path.startsWith('//')) return '网络路径';
  if (path.startsWith('/')) return '绝对路径';
  if (path.includes(':')) return '冒号（备用数据流）';
  for (const seg of path.split('/')) { if (seg === '..' || seg === '.') return '上级目录'; if (!seg) return '空的一级'; if (/[. ]$/.test(seg)) return '末尾是点或空格'; if (RESERVED.test(seg)) return '系统保留名'; }
  return '';
}
/** 笔记里的地址 → 导出目录里的候选路径（原样的、解码一次的），远程地址，或不安全 */
export function resolveRef(raw: string): AttachmentRef{
  const src = raw.trim(); if (/^https?:\/\/[^/]/i.test(src)) return {kind: 'remote', url: src};
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]+):/.exec(src.replace(/[\p{Cc}\s]/gu, '')); if (scheme) return {kind: 'unsafe', why: scheme[1].toLowerCase() + ': 地址'};
  const rel = src.replace(/^(\.\/)+/, ''); let decoded = rel;
  try { decoded = decodeURIComponent(rel); } catch { /* 不是合法的编码：只按原样找 */ }
  const paths = [...new Set([rel, decoded])];
  for (const p of paths) { const why = unsafePath(p); if (why) return {kind: 'unsafe', why}; }
  // 解码一次后仍藏着 ../、\、: 的（%252e%252e）：不再往下猜
  if (/%(2e|2f|5c|3a|00)/i.test(decoded)) return {kind: 'unsafe', why: '重复编码'};
  return {kind: 'local', paths};
}
