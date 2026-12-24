// 导入笔记的 HTML → Markdown。原则：原文的每个字都留下；只有认得的格式变成 Markdown 记号，
// 原文里碰巧是 Obsidian / Markdown / Templater / Dataview 语法的文字一律转义成普通文字（规则见 docs/笔记格式.md“从 flomo 导入的想法”）。
import {isBlock} from './html.ts';
import type {HtmlElement, HtmlNode} from './html.ts';

type Mark = 'u' | 'b' | 'i' | 's' | 'h';
interface Run { text: string; marks: Set<Mark>; href?: string; code?: boolean }
type Block = {t: 'p'; runs: Run[]; level?: number} | {t: 'list'; start: number | null; items: Item[]} | {t: 'quote'; kids: Block[]} | {t: 'hr'};
/** done：任务列表里的一项有没有做完；普通列表没有 */
interface Item { kids: Block[]; done?: boolean }
/** 转换时交给调用方的事：图片（附件）写成什么，以及各种要进报告的计数 */
export interface ConvertHooks {
  /** 图片等媒体：正文里不写，由调用方放到笔记末尾 */
  media(el: HtmlElement): void;
  /** 不认得的标签（文字照留） */
  unknown(el: HtmlElement): void;
  /** 链接地址不是 http / https / mailto：只留文字 */
  droppedLink(href: string): void;
}

const MARKS: Record<string, Mark> = {b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', ins: 'u', s: 's', del: 's', strike: 's', mark: 'h', highlight: 'h'};
const PLAIN = new Set(['span', 'font', 'div', 'p', 'section', 'article', 'a', 'br', 'label', 'input']), MEDIA = new Set(['img', 'audio', 'video', 'source', 'iframe', 'object', 'embed']);
const ORDER: Mark[] = ['u', 'h', 's', 'b', 'i'], TOKEN: Record<Mark, [string, string]> = {u: ['<u>', '</u>'], h: ['==', '=='], s: ['~~', '~~'], b: ['**', '**'], i: ['*', '*']};

/** 这个标签带来的行内格式：按标签名，或 span、font 上的类名和样式（真实文件里用哪种写法没有核实，常见的都认） */
export function marksOf(el: HtmlElement): Mark[]{
  if (MARKS[el.tag]) return [MARKS[el.tag]]; if (el.tag !== 'span' && el.tag !== 'font') return [];
  const out: Mark[] = [], cls = el.attrs.get('class') || '', style = new Map((el.attrs.get('style') || '').toLowerCase().split(';').map(x => { const i = x.indexOf(':'); return [x.slice(0, i).trim(), x.slice(i + 1).trim()]; }));
  const back = style.get('background-color') ?? style.get('background'), line = `${style.get('text-decoration') ?? ''} ${style.get('text-decoration-line') ?? ''}`;
  if (/(^|[\s_-])(highlight|highlighted|mark)(\s|$)/i.test(cls) || (back && !/^(transparent|none|initial|inherit|unset|rgba\(.*,\s*0\s*\))/.test(back))) out.push('h');
  if (/(^|[\s_-])bold(\s|$)/i.test(cls) || /^(bold|bolder|[6-9]00)\b/.test(style.get('font-weight') ?? '')) out.push('b');
  if (style.get('font-style') === 'italic') out.push('i'); if (line.includes('underline')) out.push('u'); if (line.includes('line-through')) out.push('s'); return out;
}

/** 只放行这三种地址；控制字符和空白先去掉再认协议（浏览器也是这样认的） */
export function safeHref(raw: string): string | null{
  // 控制字符和空白先去掉（浏览器认协议时也这样）
  const x = raw.replace(/[\p{Cc}\s]/gu, ''); if (!/^(https?:\/\/[^/]|mailto:[^/])/i.test(x)) return null;
  return x.replace(/%(?![0-9a-fA-F]{2})/g, '%25').replace(/[()<>[\]\\`|"^{}*$~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).replace(/==/g, '=%3D');
}

// —— 树 → 块 ——
function blocks(nodes: HtmlNode[], hooks: ConvertHooks): Block[]{
  const out: Block[] = []; let runs: Run[] = [];
  const flush = (level?: number) => { const all = level ? [runs] : splitBlank(runs); runs = []; for (const one of all) { const r = trimRuns(one); if (r.length) out.push(level ? {t: 'p', runs: r, level} : {t: 'p', runs: r}); } };
  const push = (text: string, marks: Set<Mark>, href?: string, code?: boolean) => {
    const last = runs[runs.length - 1];
    if (last && last.href === href && !!last.code === !!code && last.marks.size === marks.size && [...marks].every(m => last.marks.has(m))) last.text += text; else runs.push({text, marks, ...(href ? {href} : {}), ...(code ? {code} : {})}); };
  const go = (list: HtmlNode[], marks: Set<Mark>, href?: string, code?: boolean) => { for (const n of list) {
    if (typeof n === 'string') { push(n, marks, href, code); continue; }
    const tag = n.tag;
    if (tag === 'br') { push('\n', marks, href, code); continue; }
    if (tag === 'hr') { flush(); out.push({t: 'hr'}); continue; }
    if (MEDIA.has(tag)) { hooks.media(n); go(n.kids, marks, href, code); continue; }
    if (tag === 'ul' || tag === 'ol') { flush(); const start = tag === 'ol' || /order|number|decimal/i.test((n.attrs.get('data-list-layout') || '').replace(/unordered/i, '')) ? Math.max(0, parseInt(n.attrs.get('start') || '1', 10) || 1) : null; const items = listItems(n, hooks); if (items.some(it => it.kids.length)) out.push({t: 'list', start, items}); continue; }
    if (tag === 'blockquote') { flush(); const kids = blocks(n.kids, hooks); if (kids.length) out.push({t: 'quote', kids}); continue; }
    if (/^h[1-6]$/.test(tag)) { flush(); go(n.kids, marks, href, code); flush(Number(tag[1])); continue; }
    if (tag === 'code') { go(n.kids, new Set(), href, true); continue; }
    // 行内代码里不再套别的格式
    const more = marksOf(n); if (more.length) { go(n.kids, code ? marks : new Set([...marks, ...more]), href, code); continue; }
    if (tag === 'a' && n.attrs.has('href')) { const raw = n.attrs.get('href')!, ok = safeHref(raw); if (!ok) hooks.droppedLink(raw); go(n.kids, marks, ok ?? href, code); continue; }
    if (!PLAIN.has(tag)) hooks.unknown(n);
    if (isBlock(tag)) { flush(); go(n.kids, marks, href, code); flush(); } else go(n.kids, marks, href, code);
  } };
  go(nodes, new Set()); flush(); return out;
}
// 直接放在 ul / ol 里、不在 li 里的内容也收进来：文字归到上一项，嵌套的列表也归到上一项
function listItems(el: HtmlElement, hooks: ConvertHooks): Item[]{
  const items: Item[] = [], tasks = /task|todo|check/i.test((el.attrs.get('data-list-layout') || '') + (el.attrs.get('data-type') || ''));
  for (const n of el.kids) {
    if (typeof n === 'string') { if (n.trim()) items.push({kids: blocks([n], hooks)}); continue; }
    if (n.tag === 'li') { const box = checkbox(n), done = n.attrs.get('data-checked'); items.push({kids: blocks(n.kids, hooks), ...(tasks || box || done !== undefined ? {done: done !== undefined ? done !== 'false' : !!box?.attrs.has('checked')} : {})}); continue; }
    const more = blocks([n], hooks); if (more.length) { if (items.length) items[items.length - 1].kids.push(...more); else items.push({kids: more}); }
  }
  return items;
}
// 列表项开头的复选框（不算子列表里的）
function checkbox(el: HtmlElement): HtmlElement | null{ for (const k of el.kids) { if (typeof k === 'string') { if (k.trim()) return null; continue; } if (k.tag === 'input') return k.attrs.get('type')?.toLowerCase() === 'checkbox' ? k : null; if (k.tag === 'ul' || k.tag === 'ol') return null; const c = checkbox(k); if (c || k.kids.length) return c; } return null; }
// 连着两个换行就是另起一段（格式记号不能跨段）
function splitBlank(runs: Run[]): Run[][]{
  const joined: Run[][] = [[]];
  for (const r of runs) {
    // 空行可能落在两段文字的接缝上：前一段以换行结尾、这一段以换行开头
    const last = joined[joined.length - 1].at(-1); if (last && /\n[ \t]*$/.test(last.text) && /^[ \t]*\n/.test(r.text)) joined.push([]);
    r.text.split(/\n[ \t]*(?:\n[ \t]*)+/).forEach((t, k) => { if (k) joined.push([]); joined[joined.length - 1].push({...r, text: t}); }); }
  return joined;
}
// 段落首尾的空白去掉（换行连同它两边的缩进）；整段只有空白就没有这一段
function trimRuns(runs: Run[]): Run[]{
  const r = runs.map(x => ({...x}));
  while (r.length) { r[0].text = r[0].text.replace(/^[ \t\n\f]+/, ''); if (r[0].text) break; r.shift(); }
  while (r.length) { const z = r[r.length - 1]; z.text = z.text.replace(/\s+$/, ''); if (z.text) break; r.pop(); }
  return r;
}

// —— 段落 → Markdown ——
const PUNCT = /[\p{P}\p{S}]/u, SPACE = /\s/;
const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
// 原文里裸写的网址：前后是空白、又没有会被当成记号的字符时原样留着，其余写成 [网址](网址)——直接转义会把反斜杠带进网址里
const URL_TEXT = /(?:https?:\/\/|www\.)[A-Za-z0-9\-._~:/?#@!&+,;=%'$*]+/gi, URL_RAW = /^[A-Za-z0-9\-._:/?#@!&+,;=%']+$/;
function splitUrls(runs: Run[]): Run[]{
  return runs.flatMap(r => { if (r.href || r.code) return [r];
    const out: Run[] = []; let at = 0;
    for (const m of r.text.matchAll(URL_TEXT)) { const href = safeHref(/^www/i.test(m[0]) ? 'http://' + m[0] : m[0]); if (!href) continue; if (m.index > at) out.push({...r, text: r.text.slice(at, m.index)}); out.push({...r, text: m[0], href}); at = m.index + m[0].length; }
    if (at < r.text.length) out.push({...r, text: r.text.slice(at)}); return out; });
}

/** 一段文字（可以有换行）逐字转义。返回和 s 等长的数组，每项是那个字的写法 */
function escapeChars(s: string, marked: boolean): string[]{
  const out: string[] = new Array<string>(s.length), many = (c: string) => marked || s.indexOf(c) !== s.lastIndexOf(c);
  const stars = many('*'), tildes = many('~'), dollars = s.indexOf('$') !== s.lastIndexOf('$');
  const lastRef = Math.max(s.lastIndexOf(']('), s.lastIndexOf(']['), s.lastIndexOf(']:'));
  for (let i = 0; i < s.length; i++) {
    const c = s[i], p = s[i - 1], n = s[i + 1]; let esc = false;
    switch (c) {
      case '\\': esc = n === undefined || n === '\n' || /[!-/:-@[-`{-~]/.test(n); break;
      case '`': esc = true; break;
      case '*': esc = stars; break;
      case '~': esc = tildes; break;
      case '$': esc = dollars; break;
      case '_': esc = marked || !(isWord(p) && isWord(n)); break;
      case '=': esc = p === '=' || (marked && n === undefined); break;
      case '%': esc = p === '%' || p === '<'; break;
      case '[': esc = p === '[' || n === '^' || n === '!' || i < lastRef; break;
      case '<': esc = n === undefined || /[a-zA-Z/!?]/.test(n); break;
      case '&': esc = /^&#?\w+;/.test(s.slice(i, i + 40)); break;
      case '^': esc = n === '[' || ((p === undefined || SPACE.test(p)) && /^\^[A-Za-z0-9-]+[ \t]*(\n|$)/.test(s.slice(i, i + 80))); break;
    }
    out[i] = esc ? '\\' + c : c;
  }
  // 行首：标题、引用、方括号（脚注、链接定义、任务框）、列表、分隔线、表格的分隔行、缩进代码
  for (let at = 0, end = 0; at <= s.length; at = end + 1) {
    end = s.indexOf('\n', at); if (end < 0) end = s.length;
    let i = at; while (i < end && (s[i] === ' ' || s[i] === '\t')) { out[i] = s[i] === '\t' ? '\u00a0\u00a0' : '\u00a0'; i++; }
    const line = s.slice(i, end), hit = (k: number) => { if (out[k].length === 1) out[k] = '\\' + s[k]; }; let m: RegExpExecArray | null;
    if (/^(#{1,6}(\s|$)|[>[|]|[-+*]([ \t]|$)|[-_*=]+[ \t]*$|[|:-][ \t|:-]*-[ \t|:-]*$|([-_*][ \t]*){3,}$)/.test(line)) hit(i);
    else if ((m = /^\d{1,9}(?=[.)]([ \t]|$))/.exec(line))) hit(i + m[0].length);
  }
  return out;
}

// 格式记号紧挨着的字：空白一律移到记号外；另一侧贴着文字时标点也移出去，否则 CommonMark 不认（“**你好，**世界”）
const loose = (c: string | undefined) => c === undefined || SPACE.test(c) || PUNCT.test(c);
function trimMarks(runs: Run[]): Run[]{
  const out: Run[] = [];
  runs.forEach((r, k) => {
    if (!r.marks.size) { out.push(r); return; }
    const prev = runs[k - 1] as Run | undefined, next = runs[k + 1] as Run | undefined;
    const shared = (o: Run | undefined) => new Set([...r.marks].filter(m => o?.marks.has(m))), left = shared(prev), right = shared(next); let a = 0, b = r.text.length;
    const drop = (c: string, side: string | undefined) => SPACE.test(c) || (!r.code && !loose(side) && PUNCT.test(c));
    // 链接是一个整体，记号写在方括号外面；外侧贴着文字时放不下记号，就不写
    if (r.href) { const l = left.size < r.marks.size && !loose(prev?.text.at(-1)), n = right.size < r.marks.size && !loose(next?.text[0]); out.push({...r, marks: l ? n ? new Set([...left].filter(m => right.has(m))) : left : n ? right : r.marks}); return; }
    if (left.size < r.marks.size) while (a < b && drop(r.text[a], prev?.href ? ')' : prev?.text.at(-1))) a++;
    if (right.size < r.marks.size) while (b > a && drop(r.text[b - 1], next?.href ? '[' : next?.text[0])) b--;
    if (a) out.push({...r, text: r.text.slice(0, a), marks: left}); if (b > a) out.push({...r, text: r.text.slice(a, b)}); if (b < r.text.length) out.push({...r, text: r.text.slice(b), marks: right});
  });
  return out.filter(r => r.text);
}
function normalize(runs: Run[]): Run[]{
  // 移走一段的首尾以后，旁边那段可能又露出空白或标点，所以再来几遍
  let res = runs; for (let k = 0; k < 4; k++) res = trimMarks(res);
  // 粗体、斜体在同一处一收一开（粗体紧接斜体）时星号会混在一起；前面贴着文字、后面是标点时记号不认：新开始的那种不写，只留文字
  const star = (m: Mark) => m === 'b' || m === 'i'; let open: Mark[] = [], before: string | undefined;
  for (const r of res) {
    let keep = 0; while (keep < open.length && r.marks.has(open[keep])) keep++;
    const kept = open.slice(0, keep), closed = open.slice(keep), added = ORDER.filter(m => r.marks.has(m) && !kept.includes(m)), clash = closed.some(star) && added.some(star);
    const fits = !clash && (closed.length > 0 || loose(before) || !(r.href || PUNCT.test(r.text[0]))); if (!fits) r.marks = new Set(kept);
    before = r.href ? ')' : r.text.at(-1); open = fits ? [...kept, ...added] : kept;
  }
  return res;
}
// 一个链接里的几段并成一段：整个链接都有的格式留着，只有其中几个字有的不留
function joinLinks(runs: Run[]): Run[]{
  const out: Run[] = [];
  for (const r of runs) { const p = out[out.length - 1]; if (r.href && p?.href === r.href) out[out.length - 1] = {text: p.text + r.text, href: r.href, marks: new Set([...p.marks].filter(m => r.marks.has(m)))}; else out.push(r); }
  return out;
}
// 行内代码：里面有反引号、换行、Templater 标记，或会被 Dataview 当成行内查询的，改成普通文字
const codeSafe = (t: string) => !!t.trim() && !/[`\n]|<%|%%|\[\[/.test(t) && !/^\s*\$?=/.test(t);

function inline(source: Run[]): string{
  // 段落里另有反引号时不写行内代码，免得配错对
  const ticks = source.some(r => !r.code && r.text.includes('`'));
  const runs = normalize(joinLinks(splitUrls(source.map(r => r.code && (ticks || !codeSafe(r.text)) ? {...r, code: false} : r)))), marked = runs.some(r => r.marks.size > 0);
  const full = runs.map(r => r.text).join(''), chars = escapeChars(full, marked || runs.length > 1); let out = '', at = 0, open: Mark[] = [];
  const setMarks = (want: Set<Mark>) => { let keep = 0; while (keep < open.length && want.has(open[keep])) keep++;
    for (const m of open.slice(keep).reverse()) out += TOKEN[m][1]; open = open.slice(0, keep); for (const m of ORDER) if (want.has(m) && !open.includes(m)) { out += TOKEN[m][0]; open.push(m); } };
  for (const r of runs) {
    const end = at + r.text.length; setMarks(r.marks);
    if (r.href && !marked && URL_RAW.test(r.text) && !/%%|==|&#?\w+;/.test(r.text) && (r.href === r.text || r.href === 'http://' + r.text) && (!at || SPACE.test(full[at - 1])) && (end === full.length || SPACE.test(full[end]))) out += r.text;
    else if (r.code && !r.href) out += '`' + r.text + '`';
    else {
      // 链接文字里不能再有裸的方括号；一段末尾的反斜杠会吃掉后面的记号；链接前面的感叹号会把它变成图片，方括号会凑成 [[
      if (r.href) { const p = chars[at - 1]; if ((p === '!' || p === '[') && out.endsWith(p)) out = out.slice(0, -1) + '\\' + p; out += '['; }
      for (let i = at; i < end; i++) { const e = chars[i]; out += (r.href && (e === '[' || e === ']' || (e === '(' && full[i - 1] === ']'))) || (e === '\\' && i === end - 1) ? '\\' + e : e; }
      if (r.href) out += `](${r.href})`;
    }
    at = end;
  }
  setMarks(new Set()); return out;
}

const indent = (s: string, pad: string) => s.split('\n').map((l, i) => i && l ? pad + l : l).join('\n');
function render(list: Block[], inItem = false): string{
  const parts: string[] = [];
  list.forEach((b, k) => {
    if (b.t === 'p') { let s = inline(b.runs); if (b.level) s = '#'.repeat(b.level) + ' ' + s.replace(/\n/g, ' ');
      parts.push(s); }
    else if (b.t === 'hr') parts.push('***');
    else if (b.t === 'quote') parts.push(render(b.kids).split('\n').map(l => l ? '> ' + l : '>').join('\n'));
    else { let n = b.start ?? 0, other = false; for (let j = k - 1; j >= 0; j--) { const p = list[j]; if (p.t !== 'list' || (p.start === null) !== (b.start === null)) break; other = !other; } // 紧挨着的两个列表换一种记号，否则会并成一个
      parts.push(b.items.flatMap(it => { const mark = b.start === null ? (other ? '* ' : '- ') : `${n++}${other ? ')' : '.'} `, pad = ' '.repeat(Math.max(4, mark.length)); const box = it.done === undefined ? '' : it.done ? '[x] ' : '[ ] '; return it.kids.length ? [mark + box + indent(render(it.kids, true), pad)] : []; }).join('\n')); }
  });
  // 列表项里：第一段后面直接跟子列表时不空行，读起来还是一项
  return parts.reduce((s, p, k) => k === 0 ? p : s + (inItem && list[k].t === 'list' && k === 1 ? '\n' : '\n\n') + p, '');
}

/** 一条笔记的内容 → Markdown */
export const toMarkdown = (nodes: HtmlNode[], hooks: ConvertHooks): string => render(blocks(nodes, hooks));
/** 一段纯文字 → 转义过的 Markdown（占位说明、链接文字用） */
export const escapeText = (s: string): string => inline([{text: s, marks: new Set()}]);
