// 给导入用的 HTML 解析：只建“标签 + 属性 + 文字”的树，不碰浏览器 DOM，也不会执行或加载任何东西。
//   parseContent：笔记正文。导出文件不转义正文里碰巧写着的 <head>、<p 之类，所以只认会用到的那些标签，而且要写得完整、配得上对；其余一律当文字原样留下。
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
/** 开着的 <p> 有没有关：往后数，先遇到 </p> 就是有 */
const pCloses = (src: string, from: number): boolean => { const re = /<(\/?)p(?:\s[^<>]*)?>/gi; re.lastIndex = from; return re.exec(src)?.[1] === '/'; };
const itemNext = (src: string, from: number): boolean => /^\s*<li[\s>]/i.test(src.slice(from, from + 200));
/** 从 <ul>、<ol> 后面（from）数到它自己的结束标签，返回那里的位置；里面的列表项、段落配不上，或没有结束标签时是 0 */
function listEnd(src: string, from: number, list: string): number{
  const open = [list], re = /<(\/?)(ul|ol|li|p)(?:\s[^<>]*)?>/gi; re.lastIndex = from;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const tag = m[2].toLowerCase(), last = open[open.length - 1];
    if (m[1]) { if (tag === 'li' && last === 'p' && open[open.length - 2] === 'li' && !pCloses(src, re.lastIndex)) open.length -= 2; else if (tag === last) open.pop(); if (!open.length) return re.lastIndex; continue; }
    if (tag === 'li' ? last === 'ul' || last === 'ol' : last !== 'p') open.push(tag); else if (tag !== 'li' && tag !== 'p' && itemNext(src, re.lastIndex)) open[open.length - 1] = tag;
  }
  return 0;
}
/** 笔记正文 → 树。literal：当成文字留下的标签（只报标签名）。split：段落没有关、又来了一个 <p>，在这里断开（这个 <p> 也可能是正文里写着的字） */
export function parseContent(src: string, literal: (tag: string) => void, split: () => void = () => {}): HtmlElement{
  // owed：里面有几个 <p> 是自动结束的，它们的 </p> 后来出现时不算文字
  const root: HtmlElement = {tag: '', attrs: new Map(), kids: []}, stack: {el: HtmlElement; raw: string; owed: number}[] = [{el: root, raw: '', owed: 0}], top = () => stack[stack.length - 1].el, open = new RegExp(OPEN, 'y');
  const text = (raw: string) => { const t = htmlText(raw); if (t) top().kids.push(t); }, asText = (tag: string, raw: string) => { literal(tag); text(raw); };
  // 最上面那个标签一直没等到结束：它是文字，里面的内容归到外一层
  const giveUp = () => { const {el, raw} = stack.pop()!, kids = top().kids; literal(el.tag); kids.splice(kids.lastIndexOf(el), 1, htmlText(raw), ...el.kids); };
  const blockAt = (k: number) => { while (k > 0 && !BLOCK.has(stack[k].el.tag)) k--; return k; };
  // 结束第 k 个（一个 <p>）；里面没关的行内标签是文字
  const endP = (k: number) => { while (stack.length - 1 > k) giveUp(); stack.pop(); return stack[blockAt(k - 1)]; };
  // 段落里的 <ul>、<ol> 是不是真的列表：紧接着是 <li>，而且配得上结束标签。数过的列表（到 sure 为止）里面不用再数；连着很多次配不上就不再数，都当文字，免得故意写坏的内容拖很久
  let i = 0, sure = 0, tries = 100; const isList = (tag: string) => { if (!itemNext(src, i)) return false; if (i < sure) return true; const end = tries > 0 ? listEnd(src, i, tag) : 0; if (end) sure = end; else tries--; return end > 0; };
  while (i < src.length) {
    const at = src.indexOf('<', i); if (at < 0) { text(src.slice(i)); break; } text(src.slice(i, at));
    const close = /^<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>/.exec(src.slice(at, at + 64));
    if (close) {
      const tag = close[1].toLowerCase(), rest = src.slice(at + close[0].length); i = at + close[0].length;
      // 只越过没关的行内标签去找；中间隔着没关的段落、列表项等，就不是它的结束标签
      let k = stack.length - 1; while (k > 0 && stack[k].el.tag !== tag && !BLOCK.has(stack[k].el.tag)) k--;
      if (tag === 'li' && stack[k].el.tag === 'p' && stack[blockAt(k - 1)].el.tag === 'li' && !pCloses(src, i)) { endP(k); k = blockAt(k - 1); }
      if (k === 0 || stack[k].el.tag !== tag) { if (tag === 'p' && stack[k].owed) stack[k].owed--; else asText(tag, close[0]); continue; }
      if (tag === 'p' && !stack[blockAt(k - 1)].owed && !/^\s*(?:$|<(?!\/p\s*>))/.test(rest.slice(0, 200)) && /^[^<]*<\/p\s*>/.test(rest)) { asText(tag, close[0]); continue; }
      while (stack.length - 1 > k) giveUp(); stack.pop(); continue;
    }
    open.lastIndex = at; const m = open.exec(src); if (!m) { text('<'); i = at + 1; continue; }
    const tag = m[1].toLowerCase(), block = BLOCK.has(tag); i = open.lastIndex;
    const k = blockAt(stack.length - 1), around = stack[k].el.tag;
    // 段落没有关就来了列表或新的段落：段落到这里为止
    if (around === 'p' && (tag === 'p' || ((tag === 'ul' || tag === 'ol') && isList(tag)))) { endP(k).owed++; if (tag === 'p') split(); }
    // 此外，段落、标题里不会再有块；列表项只出现在列表里
    else if (!CONTENT.has(tag) || (block && LINE.has(around)) || (tag === 'li' && around !== 'ul' && around !== 'ol')) { asText(tag, m[0]); continue; }
    else if (tag === 'p') stack[k].owed = 0;
    const el: HtmlElement = {tag, attrs: readAttrs(m[2]), kids: []}; top().kids.push(el); if (!VOID.has(tag)) stack.push({el, raw: m[0], owed: 0});
  }
  while (stack.length > 1) giveUp(); return root;
}
