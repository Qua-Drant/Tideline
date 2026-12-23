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
/** 撤销一次保存要用的：写之前和写完之后的整篇原文；body、tags 是撤销后的正文和标签（标签没动过时是 null） */
export interface EditUndo { text: string; now: string; body: string; tags: string[] | null }
/** saved 已保存；changed 打开以后别处改过，没有写（theirs 是现在的正文）；missing 笔记不在了；failed 写入出错，笔记还是原样 */
export type EditResult = {state: 'saved'; body: string; /** 标签有变化时才有 */ tags: string[] | null; undo: EditUndo} | {state: 'changed'; theirs: string} | {state: 'missing'} | {state: 'failed'; error: unknown};
class Same extends Error {} // 从读写的回调里抛出：不用写，文件原样
class Changed extends Error { declare theirs: string; constructor(theirs: string){ super('正文在别处改过'); this.theirs = theirs; } }
const listOf = (v: unknown): string[] => (Array.isArray(v) ? v as unknown[] : v === undefined || v === null || v === '' ? [] : [v]).map(String);
const lf = (s: string) => s.replace(/\r\n/g, '\n');

/** before：打开编辑时的正文（索引里的样子：去掉首尾空白、换行是 LF）；after：改好的全文 */
export async function editIdea(writer: Writer, path: string, before: string, after: string): Promise<EditResult>{
  const want = lf(after).trim(); let original = '', written = '', tags: string[] | null = null, old: string[] | null = null;
  try {
    if (!writer.edit) throw new Error('这里不能改正文');
    const found = await writer.edit(path, text => {
      const {fm, body} = splitFm(text), core = body.trim(), now = lf(core), crlf = (body.includes('\n') ? body : fm).includes('\r\n'), eol = (s: string) => crlf ? s.replace(/\n/g, '\r\n') : s; // 换行跟正文走，正文里一个换行也没有才看属性块
      if (now !== before && now !== want) throw new Changed(now);
      const at = core ? body.indexOf(core) : body.length; original = text;
      return written = now === want ? text : (fm && !fm.endsWith('\n') ? fm + eol('\n') : fm) + body.slice(0, at) + eol(want) + (core ? body.slice(at + core.length) : eol('\n'));
    });
    if (!found) return {state: 'missing'};
    try {
      if (writtenForms(before).size || bodyTags(want).length) await writer.frontmatter(path, fm => { const have = listOf(fm.tags), next = syncTags(have, before, want); if (!next) throw new Same(); tags = next; old = have; if (next.length) fm.tags = next; else delete fm.tags; });
    } catch (error) { if (!(error instanceof Same)) {
      // 标签没写成：正文退回去，两边要么都改、要么都没改
      await writer.edit(path, text => text === written ? original : text).catch(() => false); throw error;
    } }
    // 标签由 Obsidian 重写了属性块：再读一遍，撤销时才认得出“还是刚才写的样子”
    let now = written; if (tags) await writer.edit(path, text => { now = text; throw new Same(); }).catch(() => false);
    return {state: 'saved', body: want, tags, undo: {text: original, now, body: before, tags: old}};
  } catch (error) {
    if (error instanceof Changed) return {state: 'changed', theirs: error.theirs};
    return writer.exists?.(path) === false ? {state: 'missing'} : {state: 'failed', error};
  }
}
/** 打算写的那一篇是不是已经在那里了，一字不差：直接看文件，不等索引 */
export async function landed(writer: Writer, to: {path: string; created: string; body: string}): Promise<boolean>{
  let yes = false; await writer.edit?.(to.path, text => { const {fm, body} = splitFm(text); yes = fm.includes(to.created) && lf(body).trim() === to.body.trim(); throw new Same(); }).catch(() => false); return yes;
}
/** 撤销刚才那次保存：文件还是写完时的样子才整篇还原，又改过就不动 */
export async function undoEdit(writer: Writer, path: string, undo: EditUndo): Promise<EditResult>{
  try {
    if (!writer.edit) throw new Error('这里不能改正文');
    const found = await writer.edit(path, text => { if (text !== undo.now) throw new Changed(lf(splitFm(text).body).trim()); return undo.text; });
    return found ? {state: 'saved', body: undo.body, tags: undo.tags, undo: {text: undo.now, now: undo.text, body: '', tags: null}} : {state: 'missing'};
  } catch (error) { return error instanceof Changed ? {state: 'changed', theirs: error.theirs} : {state: 'failed', error}; }
}
