// 给导入用的 HTML 解析：只建“标签 + 属性 + 文字”的树，不碰浏览器 DOM，也不会执行或加载任何东西。
//   parseContent：笔记正文。导出文件不转义正文里碰巧写着的 <head>、<p 之类，所以只认会用到的那些标签，而且要写得完整、配得上对；其余一律当文字原样留下。有的 <p> 没有关，见 findLoose。
//   parseHtml：正文以外的部分（附件区、页头）。宽松，认不认得的标签都建节点，由调用方数出来。
// 笔记的边界不靠建树，由 flomo.ts 按位置切。
import {htmlAttr, htmlText} from '../ai/html-text.ts';

export type HtmlNode = HtmlElement | string;
export interface HtmlElement { tag: string; attrs: Map<string, string>; kids: HtmlNode[] }

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
// 里面的 < 不是标签：一直读到对应的结束标签；RAW 的字符引用也不解码
const RAW = new Set(['script', 'style', 'iframe', 'xmp', 'noembed', 'noframes', 'noscript']), RCDATA = new Set(['textarea', 'title']);
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'div', 'dl', 'dd', 'dt', 'fieldset', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
export const isBlock = (tag: string): boolean => BLOCK.has(tag);

const ATTR = /[\s/]*([^\s=>/][^\s=>/]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;

export function parseHtml(src: string): HtmlElement{
  const root: HtmlElement = {tag: '', attrs: new Map(), kids: []}, stack = [root], top = () => stack[stack.length - 1];
  const text = (s: string, raw = false) => { if (!s) return; const t = raw ? s.replace(/\r\n?/g, '\n').replace(/\0/g, '') : htmlText(s), k = top().kids, last = k[k.length - 1]; if (!t) return; if (typeof last === 'string') k[k.length - 1] = last + t; else k.push(t); };
  // 开了没关的 p、li：遇到下一个同级的块就收掉（不跨过外层的 div 等）
  const closeImplied = (tag: string) => {
    if (BLOCK.has(tag)) for (let i = stack.length - 1; i > 0 && (stack[i].tag === 'p' || !BLOCK.has(stack[i].tag)); i--) if (stack[i].tag === 'p') { stack.length = i; break; }
    if (tag === 'li') for (let i = stack.length - 1; i > 0 && !['ul', 'ol', 'div'].includes(stack[i].tag); i--) if (stack[i].tag === 'li') { stack.length = i; break; }
  };
  let i = 0; const lower = src.toLowerCase();
  while (i < src.length) {
    const at = src.indexOf('<', i); if (at < 0) { text(src.slice(i)); break; }
    text(src.slice(i, at));
    if (src.startsWith('<!--', at)) { const end = src.indexOf('-->', at + 4); i = end < 0 ? src.length : end + 3; continue; }
    if (src[at + 1] === '!' || src[at + 1] === '?') { const end = src.indexOf('>', at); i = end < 0 ? src.length : end + 1; continue; }
    const m = /^<(\/?)([a-zA-Z][^\s/>]*)/.exec(src.slice(at, at + 128));
    if (!m) { text('<'); i = at + 1; continue; }
    const tag = m[2].toLowerCase(); i = at + m[0].length;
    const attrs = new Map<string, string>();
    while (i < src.length) {
      ATTR.lastIndex = i; const a = ATTR.exec(src);
      if (!a) break;
      i = ATTR.lastIndex; const name = a[1].toLowerCase(); if (!attrs.has(name)) attrs.set(name, htmlAttr(a[2] ?? a[3] ?? a[4] ?? ''));
    }
    const end = src.indexOf('>', i), selfClose = src[end - 1] === '/'; i = end < 0 ? src.length : end + 1;
    if (m[1]) { for (let k = stack.length - 1; k > 0; k--) if (stack[k].tag === tag) { stack.length = k; break; } continue; }
    closeImplied(tag);
    const el: HtmlElement = {tag, attrs, kids: []}; top().kids.push(el);
    if (VOID.has(tag) || (selfClose && !BLOCK.has(tag) && !RAW.has(tag))) continue;
    if (RAW.has(tag) || RCDATA.has(tag)) { const stop = lower.indexOf('</' + tag, i), to = stop < 0 ? src.length : stop; stack.push(el); text(src.slice(i, to), RAW.has(tag)); stack.pop(); const gt = src.indexOf('>', to); i = stop < 0 || gt < 0 ? src.length : gt + 1; continue; }
    stack.push(el);
  }
  return root;
}

export const classesOf = (el: HtmlElement): string[] => (el.attrs.get('class') || '').split(/\s+/).filter(Boolean);
export function textOf(node: HtmlNode): string{ if (typeof node === 'string') return node; let s = ''; for (const k of node.kids) s += textOf(k); return s; }
/** 深度优先走一遍；回调返回 false 就不再往里走 */
export function walk(el: HtmlElement, fn: (el: HtmlElement) => boolean | void){ for (const k of el.kids) if (typeof k !== 'string' && fn(k) !== false) walk(k, fn); }

// —— 正文 ——
/** 一个写得完整的开始标签；没写完的（<p 后面直接是正文）配不上 */
const OPEN = '<([a-zA-Z][a-zA-Z0-9:-]*)((?:\\s+[^\\s"\'<>/=]+(?:\\s*=\\s*(?:"[^"]*"|\'[^\']*\'|[^\\s"\'=<>`]+))?)*)\\s*/?>';
export interface Tag { tag: string; at: number; end: number; attrs: Map<string, string> }
const readAttrs = (raw: string): Map<string, string> => { const out = new Map<string, string>(); for (const a of raw.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+)))?/g)) { const name = a[1].toLowerCase(); if (!out.has(name)) out.set(name, htmlAttr(a[2] ?? a[3] ?? a[4] ?? '')); } return out; };
/** 从 from 起第一个带某个类的开始标签 */
export function findTag(src: string, from: number, name: string): Tag | null{
  const re = new RegExp(OPEN, 'g'); re.lastIndex = from;
  for (let m = re.exec(src); m; m = re.exec(src)) if (m[2].includes(name)) { const attrs = readAttrs(m[2]); if ((attrs.get('class') || '').split(/\s+/).includes(name)) return {tag: m[1].toLowerCase(), at: m.index, end: re.lastIndex, attrs}; }
  return null;
}
const LINE = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']); // 里面只能有行内的内容
const CONTENT = new Set([...LINE, 'ul', 'ol', 'li', 'blockquote', 'pre', 'hr', 'br', 'div', 'section', 'article', 'figure', 'span', 'a', 'b', 'strong', 'i', 'em', 'u', 'ins', 's', 'del', 'strike', 'mark', 'highlight', 'font', 'code', 'sub', 'sup', 'small', 'label', 'input', 'img', 'audio', 'video', 'source']);
// 没有关的 <p>。先把正文里的 <p>、<li>、<ul>、<ol> 数一遍，只标出真的没关的；其余的段落照写的来，里面的 <ul>、<p> 都是文字。
type Kind = 'p' | 'li' | 'ul' | 'ol';
/** item：列表的开始标签后面紧接着 <li>。mate：配成一对的那一个，没有是 -1；<p> 只和 </p> 数，列表照 HTML 的规则（越过没关的 <p>）。odd：到这里为止，列表多出来的结束标签、没有结束标签就被越过的，一共几处 */
interface Mark { tag: Kind; close: boolean; at: number; item: boolean; mate: number; odd: number }
/** 开着的标签：open 从外到里（marks 里的序号），where 是每一种各在 open 的第几个 */
class Nest {
  readonly open: number[] = []; readonly where: Record<Kind, number[]> = {p: [], li: [], ul: [], ol: []}; readonly marks: Mark[];
  constructor(marks: Mark[], open: number[] = []){ this.marks = marks; for (const i of open) this.push(i); }
  push(i: number){ this.where[this.marks[i].tag].push(this.open.length); this.open.push(i); }
  last(tag: Kind): number{ const w = this.where[tag]; return w.length ? w[w.length - 1] : -1; }
  cut(to: number){ while (this.open.length > to) this.where[this.marks[this.open.pop()!].tag].pop(); }
}
function marksOf(src: string): Mark[]{
  const marks: Mark[] = [], n = new Nest(marks), ps: number[] = [], re = new RegExp('</([a-zA-Z][a-zA-Z0-9:-]*)\\s*>|' + OPEN, 'g'); let end = 0;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const tag = (m[1] ?? m[2]).toLowerCase(), close = m[1] !== undefined, i = marks.length, last = marks[i - 1];
    if ((tag !== 'p' && tag !== 'li' && tag !== 'ul' && tag !== 'ol') || (close && m[0].length > 64)) continue;
    if (last && !close && tag === 'li' && !src.slice(end, m.index).trim()) last.item = !last.close && (last.tag === 'ul' || last.tag === 'ol');
    const x: Mark = {tag, close, at: m.index, item: false, mate: -1, odd: 0}, j = n.last(tag); marks.push(x); end = re.lastIndex;
    if (!close) { n.push(i); if (tag === 'p') ps.push(i); continue; }
    if (tag === 'p') { x.mate = ps.pop() ?? -1; if (x.mate >= 0) marks[x.mate].mate = i; if (j >= 0 && n.open[j] === x.mate) n.cut(j); continue; }
    if (j < 0) { x.odd = 1; continue; }
    x.mate = n.open[j]; marks[x.mate].mate = i; for (let k = j + 1; k < n.open.length; k++) if (marks[n.open[k]].tag !== 'p') marks[n.open[k]].odd = 1; n.cut(j);
  }
  let sum = 0; for (const x of marks) x.odd = sum += x.odd; return marks;
}
/** 照 open 这个样子从第 from 个往后数。clean：到外面的列表都配上、又来了新的内容为止，列表一处都没错；found：目标 want 后来有自己的结束标签。关上了的段落里面不算 */
function tally(marks: Mark[], open: number[], from: number, want = -1): {clean: boolean; found: boolean}{
  const n = new Nest(marks, open); let clean = true, found = false;
  // 第 to 层起收掉；里面的列表没有结束标签就是错，段落里写着的（开始标签在 from 以后）除外
  const cut = (to: number, inP: boolean) => { for (let k = to + 1; k < n.open.length; k++) if (marks[n.open[k]].tag !== 'p' && !(inP && n.open[k] >= from)) clean = false; n.cut(to); };
  for (let i = from; i < marks.length && (clean || want >= 0) && !found; i++) {
    const {tag, close} = marks[i]; if (!close) { if (clean && !n.open.length) return {clean, found}; n.push(i); continue; }
    const j = n.last(tag), p = n.last('p'); if (tag === 'p') { if (j >= 0) cut(j, true); continue; }
    if (p > j && marks[n.open[p]].mate > i) continue;
    if (j < 0) { clean = false; continue; }
    if (n.open[j] === want) found = true; cut(j, false);
  }
  return {clean: clean && n.open.length === n.where.p.length, found};
}
/** 都按位置记。loose：没有关的 <p>（里面有没关的 <p>，外面那个也算）；real：真的列表；cross：要越过没关的 <p> 才配得上的 </li>、</ul>、</ol>；late：没关的 <p> 后来多出来的 </p>，值是那个 <p> */
interface Loose { loose: Set<number>; real: Set<number>; cross: Set<number>; late: Map<number, number> }
function findLoose(src: string, unsure: () => void): Loose{
  const marks = marksOf(src), n = new Nest(marks), {open, where} = n, out: Loose = {loose: new Set(), real: new Set(), cross: new Set(), late: new Map()};
  // 往后数要花时间：总共数到 budget 为止，再有分不清的就当文字，免得故意写坏的内容拖很久
  let budget = 4e6; const spend = (i: number): boolean => { budget -= 2 * (marks.length - i + open.length); if (budget < 0) unsure(); return budget >= 0; };
  // marked：开着的 <p> 里，最外面几个已经记成没有关。kept：判定关上了的 <p> 在 open 的第几个，没有是 -1。owing：前一段没有关、由它结束的列表，在 open 的第几个
  let marked = 0, kept = -1; const owing: number[] = [];
  const mark = () => { for (; marked < where.p.length; marked++) out.loose.add(marks[open[where.p[marked]]].at); };
  const cut = (to: number) => { n.cut(to); marked = Math.min(marked, where.p.length); if (to <= kept) kept = -1; while (owing.length && owing[owing.length - 1] >= to) owing.pop(); };
  // 第 i 个结束标签配得上第 j 层，中间隔着的段落（第 p 层）后来也有 </p>（own）：它是不是段落里写着的字
  const isText = (i: number, j: number, p: number, own: number): boolean => {
    // 前面有一段没关、由外面的列表结束，这个 </p> 可能是它的：列表本来就都配得上，就不是字
    if (owing.length) { const list = marks[open.find(k => marks[k].tag !== 'p')!]; return (list.mate < 0 || marks[list.mate].odd !== list.odd) && tally(marks, open.slice(0, p), own + 1).clean; }
    // 直接套着它的那一层后来照样配得上，就是字；配不上，也要不当字时一处都不错，才不是字
    let near = p - 1; while (marks[open[near]].tag === 'p') near--;
    return near > j || tally(marks, open.slice(0, p), own + 1, open[near]).found || !tally(marks, open.slice(0, j), i + 1).clean;
  };
  marks.forEach((x, i) => {
    const top = open.length - 1, j = n.last(x.tag), p = n.last('p'), prev = marks[i - 1];
    if (!x.close) {
      // 后面没有 </p> 的段落，到新的 <p> 或真的列表为止
      if (p >= 0 && p === top && marks[open[p]].mate < 0 && (x.tag === 'p' || (x.item && x.mate >= 0))) { mark(); cut(p); if (x.tag !== 'p') owing.push(p); }
      n.push(i); return;
    }
    if (x.tag === 'p') {
      if (j < 0) { if (x.mate >= 0 && (!prev.close || prev.tag !== 'p' || out.late.has(prev.at))) out.late.set(x.at, marks[x.mate].at); return; }
      // 段落里写着的列表只有开始标签：是文字；除非后面有结束标签越过这一段来配它
      let list = j + 1; while (list < open.length && !marks[open[list]].item) list++;
      const crossed = list < open.length && spend(i) && !tally(marks, open.slice(0, j), i + 1).clean && tally(marks, [...open.slice(0, j), ...open.slice(list)], i + 1).clean; if (crossed) mark();
      if (marked === where.p.length) out.late.set(x.at, marks[open[j]].at); if (!crossed) cut(j); return;
    }
    if (j < 0) return;
    if (p > j) {
      // 中间隔着开着的 <p>。配的是写着的 <li>（不直接在列表里）、<ul>（后面不是 <li>）时，这个也是字
      if (j < kept || !(x.tag === 'li' ? j > 0 && /l$/.test(marks[open[j - 1]].tag) : marks[open[j]].item)) return;
      const own = marked === where.p.length ? -1 : marks[open[p]].mate;
      if (own > i && (!spend(i) || isText(i, j, p, own))) { kept = p; return; }
      mark(); out.cross.add(x.at);
    }
    const o = marks[open[j]]; if (o.item) out.real.add(o.at); cut(j);
  });
  mark(); return out;
}
/** 笔记正文 → 树。literal：当成文字留下的标签（只报标签名）。split：有一个 <p> 没有关，自动在这里断开；或者写得太乱，分不清就当了文字 */
export function parseContent(src: string, literal: (tag: string) => void, split: () => void = () => {}): HtmlElement{
  const root: HtmlElement = {tag: '', attrs: new Map(), kids: []}, stack: {el: HtmlElement; raw: string; at: number}[] = [{el: root, raw: '', at: -1}], top = () => stack[stack.length - 1].el, open = new RegExp(OPEN, 'y');
  const text = (raw: string) => { const t = htmlText(raw); if (t) top().kids.push(t); }, asText = (tag: string, raw: string) => { literal(tag); text(raw); };
  // 第 k 个里面还开着的标签一直没等到结束：它们是文字，里面的内容归到第 k 个。开着的总是外一层的最后一个，所以从外往里一次收完，不逐层搬
  const giveUp = (k: number) => { const kids = stack[k].el.kids; for (let j = stack.length - 1; j > k; j--) literal(stack[j].el.tag); for (const {el, raw} of stack.splice(k + 1)) { kids.pop(); kids.push(htmlText(raw)); for (const kid of el.kids) kids.push(kid); } };
  const blockAt = (k: number) => { while (k > 0 && !BLOCK.has(stack[k].el.tag)) k--; return k; };
  // 断开过的 <p>；它后来的 </p> 不算文字
  const {loose, real, cross, late} = findLoose(src, split), ended = new Set<number>(), extra = (at: number) => ended.has(late.get(at) ?? -1);
  // 收掉第 k 个和它里面的：没关的 <p> 在这里断开，没关的行内标签是文字
  const endAt = (k: number) => { for (;;) { giveUp(Math.max(blockAt(stack.length - 1), k - 1)); if (stack.length <= k) return; const {el, at} = stack.pop()!; if (el.tag === 'p') { ended.add(at); split(); } } };
  let i = 0, spare = 0; // spare：段落里多出来的 <p>，它对应的 </p> 也是文字
  while (i < src.length) {
    const at = src.indexOf('<', i); if (at < 0) { text(src.slice(i)); break; } text(src.slice(i, at));
    const close = /^<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>/.exec(src.slice(at, at + 64));
    if (close) {
      const tag = close[1].toLowerCase(), rest = src.slice(at + close[0].length); i = at + close[0].length;
      // 只越过没关的行内标签去找；中间隔着没关的段落、列表项等，就不是它的结束标签
      let k = stack.length - 1; while (k > 0 && stack[k].el.tag !== tag && (!BLOCK.has(stack[k].el.tag) || (cross.has(at) && /^(?:p|li|ul|ol)$/.test(stack[k].el.tag)))) k--;
      if (tag === 'p' && extra(at)) continue;
      if (k === 0 || stack[k].el.tag !== tag) { asText(tag, close[0]); continue; }
      if (tag === 'p' && !/^\s*(?:$|<(?!\/p\s*>))/.test(rest.slice(0, 200)) && (spare > 0 || /^[^<]*<\/p\s*>/.test(rest))) { if (spare) spare--; asText(tag, close[0]); continue; }
      if (cross.has(at)) endAt(k + 1); giveUp(k); stack.pop(); continue;
    }
    open.lastIndex = at; const m = open.exec(src); if (!m) { text('<'); i = at + 1; continue; }
    const tag = m[1].toLowerCase(), block = BLOCK.has(tag); i = open.lastIndex;
    let k = blockAt(stack.length - 1);
    // 段落没有关就来了新的段落或真的列表：段落到这里为止
    if (stack[k].el.tag === 'p' && loose.has(stack[k].at) && (tag === 'p' || real.has(at))) { endAt(k); k = blockAt(k - 1); }
    const around = stack[k].el.tag;
    // 段落、标题里不会再有块；列表项只出现在列表里
    if (!CONTENT.has(tag) || (block && LINE.has(around)) || (tag === 'li' && around !== 'ul' && around !== 'ol')) { if (tag === 'p') spare++; asText(tag, m[0]); continue; }
    const el: HtmlElement = {tag, attrs: readAttrs(m[2]), kids: []}; top().kids.push(el); if (!VOID.has(tag)) stack.push({el, raw: m[0], at});
  }
  giveUp(0); return root;
}
