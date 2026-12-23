// 在卡片里改一条想法的正文：文末的附件先收起来、保存时原样接回；只换正文，不碰文件名和别的属性；
// 正文里加了、删了 #标签 时，属性 tags 跟着加减。写之前在同一次读写里和打开时的正文比一遍，别处改过就不写。
import {splitFm} from './frontmatter.ts';
import {tagMarks, tagPath} from './idea-list.ts';
import type {Writer} from './types.ts';

// —— 文末的附件 ——
const EMBED = /^(?:!\[\[[^[\]\n|#]+\.(?!md\s*(?:[\]|#]))\w{1,5}(?:[|#][^[\]\n]*)?\]\]\s*)+$/i;
/** 正文分成能改的文字和文末连着的附件行（连同中间的空行）。text + tail 就是原文；夹在正文中间的附件留在 text 里 */
export function splitTail(body: string): {text: string; tail: string}{
  const lines = body.split('\n'); let at = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) { const s = lines[i].trim(); if (!s) continue; if (!EMBED.test(s)) break; at = i; }
  if (at === lines.length) return {text: body, tail: ''};
  const head = lines.slice(0, at).join('\n').trimEnd(); return {text: head, tail: body.slice(head.length)};
}
/** 改好的文字接回附件。tail 原样；原来没有文字的，中间空一行 */
export function joinTail(text: string, tail: string): string{
  const s = text.replace(/\r\n?/g, '\n').trim(); if (!tail) return s;
  return !s ? tail.trimStart() : s + (/^\s*\n/.test(tail) ? '' : '\n\n') + tail;
}

// —— 标签 ——
// 代码、[[链接]] 里的 # 不是标签
const tagText = (body: string) => body.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|$(?![\s\S]))/gm, '\n').replace(/`[^`\n]+`/g, '``').replace(/!?\[\[[^\]\n]*\]\]/g, '[]');
/** 正文里的 #标签（层级路径，去重） */
export const bodyTags = (body: string): string[] => [...new Set(tagMarks(tagText(body)).map(m => m.path))];
// 导入时，Obsidian 不认的字在属性里换成了 -（#a.b → a-b，规则见 docs/笔记格式.md），删掉正文里的原文时也要认得
function writtenForms(body: string): Set<string>{
  const out = new Set(bodyTags(body));
  for (const [, , raw] of tagText(body).matchAll(/(^|\s)#([^\s#]+)/g)) for (const s of [raw, raw.split(/[，。；！？、,;!?()（）]/)[0]]) {
    const p = s.normalize('NFKC').split('/').map(x => x.replace(/[^\p{L}\p{N}\p{M}\p{Extended_Pictographic}\u200D_-]+/gu, '-').replace(/^-+|-+$/g, '')).filter(Boolean).join('/');
    if (p) out.add(/^[\d/]+$/.test(p) ? '_' + p : p);
  }
  return out;
}
/** 属性 tags 该变成什么：正文里新写的加上，从正文里删掉的去掉，只写在属性里的不动。没有变化返回 null */
export function syncTags(tags: readonly string[], before: string, after: string): string[] | null{
  const had = writtenForms(before), has = writtenForms(after), old = new Set(bodyTags(before)), out = tags.filter(t => { const p = tagPath(t); return !had.has(p) || has.has(p); });
  for (const t of bodyTags(after)) if (!old.has(t) && !out.some(x => tagPath(x) === t)) out.push(t);
  return out.length === tags.length && out.every((t, i) => t === tags[i]) ? null : out;
}

// —— 写回 ——
/** saved 已保存；changed 打开以后别处改过，没有写（theirs 是现在的正文）；missing 笔记不在了；failed 写入出错，笔记还是原样 */
export type EditResult = {state: 'saved'; body: string; /** 标签有变化时才有 */ tags: string[] | null} | {state: 'changed'; theirs: string} | {state: 'missing'} | {state: 'failed'; error: unknown};
class Same extends Error {} // 从 frontmatter 的回调里抛出：标签没变，就不重写属性块
class Changed extends Error { declare theirs: string; constructor(theirs: string){ super('正文在别处改过'); this.theirs = theirs; } }
const listOf = (v: unknown): string[] => (Array.isArray(v) ? v as unknown[] : v === undefined || v === null || v === '' ? [] : [v]).map(String);
const lf = (s: string) => s.replace(/\r\n/g, '\n');

/** before：打开编辑时的正文（索引里的样子：去掉首尾空白、换行是 LF）；after：改好的全文 */
export async function editIdea(writer: Writer, path: string, before: string, after: string): Promise<EditResult>{
  const want = lf(after).trim(); let original = '', written = '', tags: string[] | null = null;
  try {
    if (!writer.edit) throw new Error('这里不能改正文');
    const found = await writer.edit(path, text => {
      const {fm, body} = splitFm(text), core = body.trim(), now = lf(core); if (now !== before && now !== want) throw new Changed(now);
      const at = core ? body.indexOf(core) : body.length; original = text;
      return written = now === want ? text : (fm && !fm.endsWith('\n') ? fm + '\n' : fm) + body.slice(0, at) + (body.includes('\r\n') || (!core && fm.includes('\r\n')) ? want.replace(/\n/g, '\r\n') : want) + (core ? body.slice(at + core.length) : '\n');
    });
    if (!found) return {state: 'missing'};
    try {
      if (writtenForms(before).size || bodyTags(want).length) await writer.frontmatter(path, fm => { const next = syncTags(listOf(fm.tags), before, want); if (!next) throw new Same(); tags = next; if (next.length) fm.tags = next; else delete fm.tags; });
    } catch (error) { if (!(error instanceof Same)) {
      // 标签没写成：正文退回去，两边要么都改、要么都没改
      await writer.edit(path, text => text === written ? original : text).catch(() => false); throw error;
    } }
    return {state: 'saved', body: want, tags};
  } catch (error) {
    if (error instanceof Changed) return {state: 'changed', theirs: error.theirs};
    return writer.exists?.(path) === false ? {state: 'missing'} : {state: 'failed', error};
  }
}
