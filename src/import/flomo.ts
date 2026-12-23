// flomo 导出包 → 潮线的想法笔记（约定见 docs/笔记格式.md“从 flomo 导入的想法”）。纯函数：不读写文件、不联网、不碰浏览器 DOM，迁移脚本和插件共用。
// 导出包的结构：一个网页文件和附件目录 file/。每条笔记是 <div class="memo" data-tags="[…]">，里面依次是 div.time（到秒）、div.content、div.files；标签在 data-tags 里（JSON 数组），没有笔记编号。
// 列表是 ul[data-list-layout] > li > p。正文里碰巧写着的标签文字（如 <head>）没有转义，所以不能整页建树，要按这三段的位置切。公开说明：
//   https://github.com/iBlinkQ/Flomo2Obsidian/blob/main/PROJECT_SPEC.md（“Flomo 导出结构”）
//   https://help.flomoapp.com/basic/storage.html
// 不猜：有一条的边界、时间或标签认不准就整包拒绝，并说出是哪一条；认不出的结构留下文字，把标签名、类名数出来。
import {FLOMO_DIR, firstSentence, head} from '../data/ideas.ts';
import {attachmentPath, mediaKind, resolveRef} from './attachments.ts';
import type {MediaKind} from './attachments.ts';
import {classesOf, findTag, isBlock, parseContent, parseHtml, textOf, walk} from './html.ts';
import type {HtmlElement, HtmlNode, Tag} from './html.ts';
import {escapeText, marksOf, safeHref, toMarkdown} from './markdown.ts';
import {sha256} from './sha256.ts';

export interface Memo {
  /** 在导出里的次序，从 1 起 */
  index: number; time: string; /** data-tags 里的标签；没有这个属性时是 null */ tags: string[] | null; content: HtmlNode[]; files: HtmlNode[];
  /** 三段之外的内容 */
  extra: HtmlNode[]; unknown: Map<string, number>; /** 没有关的 <p> 自动断开了几处；写得太乱、分不清就当了文字的也算 */ splits: number;
}
export interface ExportDoc {
  memos: Memo[];
  /** 另数一遍的 .memo 个数，必须等于 memos 加 problems */
  declared: number;
  /** 认不准的笔记，有一条就不能导入。time：读到的时间 */
  problems: {index: number; time: string; why: string}[];
  /** 笔记之外的结构：标签名.类名 → 次数 */
  outside: Map<string, number>;
  /** 页头自己写的“导出 N 条”；没有、或说法不止一个时是 null */
  said: number | null;
}
export interface Attachment { sha: string; /** 导出目录里的路径 */ from: string; /** 仓库里的路径 */ to: string; kind: MediaKind }
export interface Draft {
  index: number; time: string; fingerprint: string; tags: string[]; body: string; stem: string; attachments: Attachment[];
  /** 找不到的附件、不安全的地址（原因）、远程地址 */
  missing: string[]; unsafe: string[]; remote: string[];
  counts: {tagsConverted: number; tagsSuspect: number; refs: number; droppedLinks: number; empty: number; /** 见 Memo.splits */ splits: number}; unknown: Map<string, number>;
  /** 正文有几个字（不算空白 / 算上空白，都不算换行），有没有列表、加粗、高亮、网址 */
  stats: {chars: number; spaced: number; list: boolean; bold: boolean; highlight: boolean; url: boolean};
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

// 换一种更松的写法另数一遍带 memo 类的标签，和下面切出来的条数互相核对
function countMemos(html: string): number{ let n = 0; for (const m of html.matchAll(/<[a-zA-Z][^\s<>/]*\s(?:[^<>"']|"[^"]*"|'[^']*')*?class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/g)) if ((m[1] ?? m[2] ?? m[3]).split(/\s+/).includes('memo')) n++; return n; }

export function parseExport(html: string): ExportDoc{
  const doc: ExportDoc = {memos: [], declared: countMemos(html), problems: [], outside: new Map(), said: null}; let from = 0, index = 0;
  const outside = (src: string) => { const tree = parseHtml(src); walk(tree, el => { if (classesOf(el).length) bump(doc.outside, nameOf(el)); }); return tree; };
  for (let at = findTag(html, 0, 'memo'); at; ) {
    // 下一条从下一个带 memo 类的标签算起：正文里也写着这样的标签时，两边都认不准，会报出来
    const next = findTag(html, at.end, 'memo'), body = html.slice(at.end, next?.at ?? html.length), tree = outside(html.slice(from, at.at)); index++;
    if (index === 1) doc.said = saidCount(tree); else if (plainLines(tree.kids).trim()) bump(doc.outside, '（两条笔记之间的文字）');
    const memo = hidden(html.slice(from, at.at)) ? {time: '', why: '在注释或脚本里，边界认不准'} : readMemo(at, body, index);
    if ('why' in memo) { doc.problems.push({index, ...memo}); from = next?.at ?? html.length; } else { doc.memos.push(memo.memo); from = at.end + memo.length; }
    at = next;
  }
  outside(html.slice(from)); return doc;
}
// 前面有没关的注释、脚本、样式：这条笔记其实不会显示
const hidden = (before: string): boolean => /<!--(?![\s\S]*-->)|<(script|style|title|textarea)\b(?![\s\S]*<\/\1)/i.test(before);
function saidCount(head: HtmlElement): number | null{ const all = [...plainLines(head.kids).matchAll(/(?:导出了?|共|总计|合计)\s*(\d[\d,]*)\s*(?:条|篇|memos?\b)/gi)]; return all.length === 1 ? Number(all[0][1].replace(/,/g, '')) : null; }
/** 能不能导入；不能时说明原因，带上是第几条、什么时间，不带内容 */
export function exportError(doc: ExportDoc): string{
  if (!doc.declared) return '没有找到任何笔记（div.memo）：这不是认得的 flomo 导出文件';
  if (doc.problems.length) return doc.problems.slice(0, 20).map(p => `第 ${p.index} 条（${p.time || '没读到时间'}）：${p.why}`).join('；') + (doc.problems.length > 20 ? `；另有 ${doc.problems.length - 20} 条` : '');
  return doc.declared === doc.memos.length ? '' : `源文件里有 ${doc.declared} 条笔记，只解析出 ${doc.memos.length} 条`;
}

/** src：从笔记的开始标签之后，到下一条笔记之前。length：这条笔记在 src 里占多长 */
function readMemo(at: Tag, src: string, index: number): {memo: Memo; length: number} | {time: string; why: string}{
  const closeOf = (tag: string, from: number) => { const re = new RegExp(`</${tag}\\s*>`, 'gi'); re.lastIndex = from; const m = re.exec(src); return m ? {at: m.index, end: re.lastIndex} : null; };
  const t = findTag(src, 0, 'time'), content = t && findTag(src, t.end, 'content'), timeEnd = t && closeOf(t.tag, t.end), raw = t && timeEnd ? textOf(parseHtml(src.slice(t.end, timeEnd.at))).trim() : '', time = readTime(raw) ?? '', no = (why: string) => ({time, why});
  if (!t || !timeEnd) return no('没有时间'); if (!time) return no('时间不是“年-月-日 时:分:秒”'); if (!content || content.at < timeEnd.end) return no('没有正文，边界认不准');
  if (findTag(src.slice(timeEnd.end, content.at), 0, 'time')) return no('有多个时间');
  // 正文到“紧接着附件区的那个结束标签”为止；这样的地方必须正好一处
  const ends: {at: number; files: Tag}[] = []; for (let f = findTag(src, content.end, 'files'); f; f = findTag(src, f.end, 'files')) { const m = new RegExp(`</${content.tag}\\s*>\\s*$`, 'i').exec(src.slice(content.end, f.at)); if (m) ends.push({at: content.end + m.index, files: f}); }
  if (ends.length !== 1) return no('正文到哪里结束认不准（里面可能写着和导出文件一样的标签）');
  // 附件区和整条笔记的结尾：同名标签开几个、关几个
  const [{at: contentEnd, files}] = ends, same = new RegExp(`<(/?)${at.tag}\\b[^>]*>`, 'gi'); let depth = files.tag === at.tag ? 2 : 1, filesEnd = files.tag === at.tag ? null : closeOf(files.tag, files.end), end = -1; same.lastIndex = files.end;
  for (let m = same.exec(src); m && end < 0; m = same.exec(src)) { depth += m[1] ? -1 : 1; if (depth === 1 && !filesEnd) filesEnd = {at: m.index, end: same.lastIndex}; if (!depth) end = m.index; }
  if (!filesEnd || end < filesEnd.end) return no('没有正常结束，边界认不准');
  const memo: Memo = {index, time, tags: null, content: [], files: parseHtml(src.slice(files.end, filesEnd.at)).kids, extra: [], unknown: new Map(), splits: 0};
  memo.content = parseContent(src.slice(content.end, contentEnd), tag => bump(memo.unknown, `<${HTML_TAGS.has(tag) ? tag : '其他'}>（当成文字）`), () => { memo.splits++; }).kids;
  for (const [a, b] of [[0, t.at], [timeEnd.end, content.at], [filesEnd.end, end]]) for (const n of parseHtml(src.slice(a, b)).kids) { if (typeof n === 'string') { if (!n.trim()) continue; bump(memo.unknown, '（笔记里没有标签的文字）'); } else bump(memo.unknown, nameOf(n)); memo.extra.push(n); }
  const list = at.attrs.get('data-tags'); if (list !== undefined) { let v: unknown; try { v = JSON.parse(list); } catch { v = null; } if (!Array.isArray(v) || !v.every(x => typeof x === 'string')) return no('标签（data-tags）解析不了'); memo.tags = v; }
  return {memo, length: src.indexOf('>', end) + 1};
}
// 报告里只写出这些标签名：别的可能是正文里的字
const HTML_TAGS = new Set('html head body title meta link base style script noscript template iframe object embed svg math canvas form button select option textarea table thead tbody tfoot tr td th caption col colgroup p div span a b strong i em u ins s del strike mark font code pre ul ol li dl dt dd blockquote h1 h2 h3 h4 h5 h6 section article header footer nav main aside details summary figure sub sup small label'.split(' '));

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
// 标签以 data-tags 为准，正文里的 #标签 只留着、不另算；没有 data-tags 时才从正文里找
function readTags(nodes: HtmlNode[], given: string[] | null): {tags: string[]; converted: number; suspect: number}{
  const found = textTags(nodes); if (!given) return found;
  const tags = new Map<string, string>(); let converted = 0;
  for (const x of given) { const raw = x.trim().replace(/^#/, ''), tag = toTag(raw); if (!tag) continue; if (tag !== raw) converted++; if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag); }
  return {tags: [...tags.values()], converted, suspect: found.suspect + found.tags.filter(t => !tags.has(t.toLowerCase())).length};
}
function textTags(nodes: HtmlNode[]): {tags: string[]; converted: number; suspect: number}{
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
  const d: Draft = {index: memo.index, time: memo.time, fingerprint: '', tags: [], body: '', stem: '', attachments: [], missing: [], unsafe: [], remote: [], counts: {tagsConverted: 0, tagsSuspect: 0, refs: 0, droppedLinks: 0, empty: 0, splits: memo.splits}, unknown: new Map(memo.unknown), stats: {chars: 0, spaced: 0, list: false, bold: false, highlight: false, url: false}};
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
  {
    // 附件区里指向附件的链接也是附件；其余文字（如语音转写）留在正文里
    const files = (list: HtmlNode[]): HtmlNode[] => list.map(n => { if (typeof n === 'string') return n; const href = n.tag === 'a' ? n.attrs.get('href') : undefined;
      if (href && !safeHref(href) && resolveRef(href).kind === 'local') { attach(href, '附件'); return {tag: 'span', attrs: new Map<string, string>(), kids: files(n.kids)}; }
      return {...n, kids: files(n.kids)}; });
    const kids = files(memo.files); if (plainLines(kids).trim()) bump(d.unknown, '（附件区里的文字）'); parts.push(toMarkdown(kids, hooks));
  }
  parts.push(...tail);
  d.body = parts.filter(Boolean).join('\n\n');
  const all = [...memo.content, ...memo.extra], text = plainLines(all), t = readTags(all, memo.tags); d.tags = t.tags; d.counts.tagsConverted = t.converted; d.counts.tagsSuspect = t.suspect;
  // 指向别的 flomo 笔记的链接（flomoapp.com/…memo_id=…）：照原样留着，只数出来
  walk({tag: '', attrs: new Map(), kids: all}, el => { if (el.tag === 'a' && /flomoapp\.com\/\S*memo_id=/i.test(el.attrs.get('href') || '') && !/memo_id=/i.test(textOf(el))) d.counts.refs++; }); d.counts.refs += [...text.matchAll(/flomoapp\.com\/[^\s"']*memo_id=/gi)].length;
  if (!d.body) d.counts.empty = 1;
  const s = d.stats; s.chars = [...text.replace(/\s+/g, '')].length; s.spaced = [...text.replace(/[\n\r]+/g, '').trim()].length; s.url = /https?:\/\//i.test(text);
  walk({tag: '', attrs: new Map(), kids: all}, el => { if (el.tag === 'ul' || el.tag === 'ol') s.list = true; if (el.tag === 'a' && /^\s*https?:/i.test(el.attrs.get('href') || '')) s.url = true; for (const m of marksOf(el)) if (m === 'b') s.bold = true; else if (m === 'h') s.highlight = true; });
  d.fingerprint = 'v1-' + sha256(JSON.stringify([memo.time, [canon(all), canon(memo.files)].filter(Boolean).join('|'), marks.sort()])).slice(0, 32);
  d.stem = noteStem(memo.time, d.body); return d;
}
/** 整篇笔记。值一律用双引号（JSON 字符串就是合法的 YAML 双引号字符串） */
export const renderNote = (d: Draft): string => `---\nuntitled: true\ncreated: "${d.time}"\n${d.tags.length ? `tags: [${d.tags.map(t => JSON.stringify(t)).join(', ')}]\n` : ''}flomo: "${d.fingerprint}"\n---\n${d.body}${d.body ? '\n' : ''}`;
