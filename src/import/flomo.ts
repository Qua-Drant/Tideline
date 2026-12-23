// flomo 导出包 → 潮线的想法笔记（约定见 docs/笔记格式.md“从 flomo 导入的想法”）。纯函数：不读写文件、不联网、不碰浏览器 DOM，迁移脚本和插件共用。
// 导出包的结构取自公开说明，不是取自真实文件：<用户名>的笔记.html 里每条是 div.memo > div.time + div.content + div.files，附件在 file/ 目录，时间写到秒，没有笔记编号。
//   https://github.com/iBlinkQ/Flomo2Obsidian/blob/main/PROJECT_SPEC.md（“Flomo 导出结构”）
//   https://help.flomoapp.com/basic/storage.html
// 与说明不符的地方不猜：条数对不上就整包拒绝，认不出的结构留下文字并把标签名、类名数出来。
import {FLOMO_DIR, firstSentence, head} from '../data/ideas.ts';
import {attachmentPath, mediaKind, resolveRef} from './attachments.ts';
import type {MediaKind} from './attachments.ts';
import {classesOf, hasClass, isBlock, parseHtml, textOf, walk} from './html.ts';
import type {HtmlElement, HtmlNode} from './html.ts';
import {escapeText, safeHref, toMarkdown} from './markdown.ts';
import {sha256} from './sha256.ts';

export interface Memo { /** 在导出里的次序，从 1 起 */ index: number; time: string; content: HtmlNode[]; files: HtmlElement[]; /** .time / .content / .files 之外的文字 */ extra: HtmlNode[]; unknown: Map<string, number> }
export interface ExportDoc {
  memos: Memo[];
  /** 源文件里数到的 .memo 个数（不经过建树），必须等于 memos + problems */
  declared: number;
  problems: {index: number; why: string}[];
  /** 笔记之外的结构：标签名.类名 → 次数 */
  outside: Map<string, number>;
}
export interface Attachment { sha: string; /** 导出目录里的路径 */ from: string; /** 仓库里的路径 */ to: string; kind: MediaKind }
export interface Draft {
  index: number; time: string; fingerprint: string; tags: string[]; body: string; stem: string; attachments: Attachment[];
  /** 找不到的附件、不安全的地址（原因）、远程地址 */
  missing: string[]; unsafe: string[]; remote: string[];
  counts: {tagsConverted: number; tagsSuspect: number; refs: number; droppedLinks: number; empty: number}; unknown: Map<string, number>;
}
/** 导出目录里的一个附件：sha 是内容的 sha256 */
export type Lookup = (paths: string[]) => {path: string; sha: string} | null;

const bump = (m: Map<string, number>, k: string) => { m.set(k, (m.get(k) || 0) + 1); };
const nameOf = (el: HtmlElement) => [el.tag, ...classesOf(el)].join('.');

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/** 到秒的时间，照抄字面值；不是真实存在的时刻就返回 null */
export function readTime(raw: string): string | null{
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(raw.trim()); if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number), leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return mo >= 1 && mo <= 12 && d >= 1 && d <= DAYS[mo - 1] + (mo === 2 && leap ? 1 : 0) && h < 24 && mi < 60 && s < 60 ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}` : null;
}

// 不建树，直接在源文件里数带 memo 类的标签
function countMemos(html: string): number{ let n = 0; for (const m of html.matchAll(/<[a-zA-Z][^\s>/]*(?:\s[^>]*?)?\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) if ((m[1] ?? m[2] ?? m[3]).split(/\s+/).includes('memo')) n++; return n; }

export function parseExport(html: string): ExportDoc{
  const doc: ExportDoc = {memos: [], declared: countMemos(html), problems: [], outside: new Map()}; let index = 0;
  walk(parseHtml(html), el => { if (!hasClass(el, 'memo')) { if (classesOf(el).length) bump(doc.outside, nameOf(el)); return true; }
    index++; const memo = readMemo(el, index); if (typeof memo === 'string') doc.problems.push({index, why: memo}); else doc.memos.push(memo); return false; });
  return doc;
}
/** 可以导入吗：条数对得上，而且至少有一条 */
export const exportError = (doc: ExportDoc): string => !doc.declared ? '没有找到任何笔记（div.memo）：这不是认得的 flomo 导出文件' : doc.declared !== doc.memos.length + doc.problems.length ? `源文件里有 ${doc.declared} 条笔记，只解析出 ${doc.memos.length + doc.problems.length} 条` : '';

function readMemo(el: HtmlElement, index: number): Memo | string{
  const memo: Memo = {index, time: '', content: [], files: [], extra: [], unknown: new Map()}; let raw: string | null = null, times = 0;
  const known = (x: HtmlElement) => ['time', 'content', 'files'].some(c => hasClass(x, c));
  const go = (list: HtmlNode[]) => { for (const n of list) {
    if (typeof n === 'string') { if (n.trim()) { bump(memo.unknown, '（笔记里没有标签的文字）'); memo.extra.push(n); } continue; }
    if (hasClass(n, 'time')) { times++; raw ??= textOf(n); continue; }
    if (hasClass(n, 'content')) { memo.content.push(...n.kids); continue; }
    if (hasClass(n, 'files')) { memo.files.push(n); continue; }
    let inner = false; walk(n, x => { if (known(x)) inner = true; }); bump(memo.unknown, nameOf(n)); if (inner) go(n.kids); else memo.extra.push(n);
  } };
  go(el.kids);
  if (times !== 1 || raw === null) return times ? '有多个时间' : '没有时间';
  const time = readTime(raw); if (!time) return '时间不是“年-月-日 时:分:秒”';
  memo.time = time; return memo;
}

// —— 指纹 ——
const ALIAS: Record<string, string> = {strong: 'b', em: 'i', del: 's', strike: 's', ins: 'u'}, KEEP = new Set(['p', 'br', 'hr', 'ul', 'ol', 'li', 'b', 'i', 'u', 's', 'mark', 'code', 'pre', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
// 规范化后的原始内容：只留有意义的标签、文字和链接地址，空白并成一个，标签两侧的空白不算。只看原文，和生成的 Markdown 无关；改这里就要换版本号
function canon(nodes: HtmlNode[]): string{
  let out = ''; const go = (list: HtmlNode[]) => { for (const n of list) {
    if (typeof n === 'string') { out += n.replace(/&/g, '&amp;').replace(/</g, '&lt;'); continue; }
    const t = ALIAS[n.tag] ?? n.tag, href = t === 'a' ? n.attrs.get('href')?.trim() : undefined;
    if (href !== undefined) out += `<a ${href.replace(/&/g, '&amp;').replace(/</g, '&lt;')}>`; else if (KEEP.has(t)) out += `<${t}>`; else if (n.attrs.has('src')) out += '<media>';
    go(n.kids); if (href !== undefined) out += '</a>'; else if (KEEP.has(t) && t !== 'br' && t !== 'hr') out += `</${t}>`;
  } };
  go(nodes); return out.replace(/\s+/g, ' ').replace(/ ?(<\/?(?:p|br|hr|ul|ol|li|pre|blockquote|h[1-6])>) ?/g, '$1').trim();
}
export const FINGERPRINT = /^v1-[0-9a-f]{32}$/;

// —— 标签 ——
// Obsidian 的标签只认字母、数字、附加符号、emoji、_、-、/，而且不能只有数字
const BAD_TAG = /[^\p{L}\p{N}\p{M}\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Emoji_Modifier}\u200d_-]+/gu;
export function toTag(raw: string): string{
  const t = raw.normalize('NFC').split('/').map(s => s.replace(BAD_TAG, '-').replace(/-{2,}/g, m => raw.includes(m) ? m : '-').replace(/^-+|-+$/g, '')).filter(Boolean).join('/');
  return t && /^[\p{N}/]+$/u.test(t) ? '_' + t : t;
}
const plainLines = (nodes: HtmlNode[]): string => nodes.map(n => typeof n === 'string' ? n : n.tag === 'br' ? '\n' : isBlock(n.tag) ? '\n' + plainLines(n.kids) + '\n' : plainLines(n.kids)).join('');
function readTags(nodes: HtmlNode[]): {tags: string[]; converted: number; suspect: number}{
  const text = plainLines(nodes).replace(/(?:https?:\/\/|www\.)[^\s<>"]+/gi, ' '), tags = new Map<string, string>(); let converted = 0;
  for (const m of text.matchAll(/(?<=^|\s|#)#([^\s#]+)/g)) {
    const raw = m[1].replace(/[，。；：！？、,;!?"'“”‘’（）()【】《》<>…].*$/u, '').replace(/[.:]+$/, ''), tag = toTag(raw); if (!tag) continue;
    if (tag !== raw) converted++; const key = tag.toLowerCase(); if (!tags.has(key)) tags.set(key, tag);
  }
  // # 紧贴在别的字后面：原文多半不是标签，不猜，只数出来
  return {tags: [...tags.values()], converted, suspect: [...text.matchAll(/[^\s#&/\w]#[^\s#]/g)].length};
}

// —— 文件名 ——
const bytes = (s: string) => new TextEncoder().encode(s).length;
/** 首句 → 能放进文件名和链接的几个字 */
export function nameHead(sentence: string, max = 16, maxBytes = 90): string{
  const clean = sentence.normalize('NFC').replace(/[\\/:*?"<>|#^[\]]|(?!\u200d)[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  for (let n = max; n > 0; n--) { const s = head(clean, n).replace(/[. \u200d]+$/, ''); if (bytes(s) <= maxBytes) return s; }
  return '';
}
/** 文件名（不带 .md）；short：整条路径太长时只留这么多字 */
export function noteStem(time: string, body: string, short = 16): string{ const at = time.replace(/:/g, ''), name = nameHead(firstSentence(body), short); return name && name !== nameHead(time) ? `${at} ${name}` : at; }
export const noteDir = (time: string): string => `${FLOMO_DIR}${time.slice(0, 4)}/`;

// —— 一条笔记 ——
export function draftMemo(memo: Memo, lookup: Lookup): Draft{
  const d: Draft = {index: memo.index, time: memo.time, fingerprint: '', tags: [], body: '', stem: '', attachments: [], missing: [], unsafe: [], remote: [], counts: {tagsConverted: 0, tagsSuspect: 0, refs: 0, droppedLinks: 0, empty: 0}, unknown: new Map(memo.unknown)};
  // 附件（和放不进来的附件的说明）统一放在正文末尾，各占一段；同一个附件只放一次
  const marks: string[] = [], tail: string[] = [], put = (md: string) => { if (!tail.includes(md)) tail.push(md); };
  const attach = (src: string, label: string) => { const ref = resolveRef(src);
    if (ref.kind === 'remote') { d.remote.push(ref.url); marks.push('remote:' + ref.url); put(`[${label}](${safeHref(ref.url) ?? ''})`); return; }
    if (ref.kind === 'unsafe') { d.unsafe.push(ref.why); marks.push('unsafe:' + src.trim()); put(`（${label}没有导入：${escapeText(ref.why)}）`); return; }
    const hit = lookup(ref.paths); if (!hit) { d.missing.push(ref.paths[0]); marks.push('missing:' + ref.paths[0]); put(`（${label}缺失）`); return; }
    const a: Attachment = {sha: hit.sha, from: hit.path, to: attachmentPath(hit.sha, hit.path), kind: mediaKind(hit.path)}; if (!d.attachments.some(x => x.to === a.to)) d.attachments.push(a); marks.push(hit.sha); put(`![[${a.to}]]`); };
  const label = (el: HtmlElement) => el.tag === 'img' ? '图片' : el.tag === 'audio' ? '音频' : '附件';
  const media = (el: HtmlElement) => { if (!['img', 'audio', 'video', 'source'].includes(el.tag)) bump(d.unknown, nameOf(el)); const src = el.attrs.get('src') ?? el.attrs.get('data'); if (src?.trim()) attach(src, label(el)); };
  const hooks = {media, unknown: (el: HtmlElement) => bump(d.unknown, nameOf(el)), droppedLink: () => { d.counts.droppedLinks++; }};
  const parts = [toMarkdown(memo.content, hooks), toMarkdown(memo.extra, hooks)];
  for (const box of memo.files) {
    // 附件区里指向附件的链接也是附件；其余文字（如语音转写）留在正文里
    const files = (list: HtmlNode[]): HtmlNode[] => list.map(n => { if (typeof n === 'string') return n; const href = n.tag === 'a' ? n.attrs.get('href') : undefined;
      if (href && !safeHref(href) && resolveRef(href).kind === 'local') { attach(href, '附件'); return {tag: 'span', attrs: new Map<string, string>(), kids: files(n.kids)}; }
      return {...n, kids: files(n.kids)}; });
    const kids = files(box.kids); if (plainLines(kids).trim()) bump(d.unknown, '（附件区里的文字）'); parts.push(toMarkdown(kids, hooks));
  }
  parts.push(...tail);
  d.body = parts.filter(Boolean).join('\n\n');
  const all = [...memo.content, ...memo.extra], text = plainLines(all), t = readTags(all); d.tags = t.tags; d.counts.tagsConverted = t.converted; d.counts.tagsSuspect = t.suspect;
  // 指向别的 flomo 笔记的链接（flomoapp.com/…memo_id=…）：照原样留着，只数出来
  walk({tag: '', attrs: new Map(), kids: all}, el => { if (el.tag === 'a' && /flomoapp\.com\/\S*memo_id=/i.test(el.attrs.get('href') || '') && !/memo_id=/i.test(textOf(el))) d.counts.refs++; }); d.counts.refs += [...text.matchAll(/flomoapp\.com\/[^\s"']*memo_id=/gi)].length;
  if (!d.body) d.counts.empty = 1;
  d.fingerprint = 'v1-' + sha256(JSON.stringify([memo.time, [canon(all), canon(memo.files.flatMap(f => f.kids))].filter(Boolean).join('|'), marks.sort()])).slice(0, 32);
  d.stem = noteStem(memo.time, d.body); return d;
}
/** 整篇笔记。值一律用双引号（JSON 字符串就是合法的 YAML 双引号字符串） */
export const renderNote = (d: Draft): string => `---\nuntitled: true\ncreated: "${d.time}"\n${d.tags.length ? `tags: [${d.tags.map(t => JSON.stringify(t)).join(', ')}]\n` : ''}flomo: "${d.fingerprint}"\n---\n${d.body}${d.body ? '\n' : ''}`;
