// 宽松的 HTML 解析：只建一棵“标签 + 属性 + 文字”的树给导入用，不碰浏览器 DOM，也不会执行或加载任何东西。
// 不追求和浏览器逐字一致；结构对不上时由 flomo.ts 的计数核对拦下（条数不等就拒绝导入）。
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
export const hasClass = (el: HtmlElement, name: string): boolean => classesOf(el).includes(name);
export function textOf(node: HtmlNode): string{ if (typeof node === 'string') return node; let s = ''; for (const k of node.kids) s += textOf(k); return s; }
/** 深度优先走一遍；回调返回 false 就不再往里走 */
export function walk(el: HtmlElement, fn: (el: HtmlElement) => boolean | void){ for (const k of el.kids) if (typeof k !== 'string' && fn(k) !== false) walk(k, fn); }
