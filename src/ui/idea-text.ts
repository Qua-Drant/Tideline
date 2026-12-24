// 想法正文（Markdown）→ 节点。段落、列表、引用、代码、表格，加上 Obsidian 的 [[链接]]、![[附件]]、==高亮== 和 #标签。
// 正文可能来自导入或别的程序，按不可信处理：
//   - 不解析 HTML：除了成对的 <u>，标签一律当文字显示；
//   - 链接只认 http、https、mailto，其余（javascript:、file:、obsidian: ……）只留文字；
//   - 远程图片不加载，换成可点的链接；
//   - 仓库里的附件只收相对路径，带盘符、协议、开头斜杠、.. 或隐藏文件夹的一律不找；真正的地址由调用方在仓库里找到以后给出。
import {Lexer, marked} from '../draw/proto/vendor/marked.mjs';
import {decodeRefs} from '../ai/html-text.ts';
import {findHits, tagMarks} from '../data/idea-list.ts';
import {frag, h} from '../draw/dom.ts';
import type {Child} from '../draw/dom.ts';

/** marked 的记号里用到的几项（marked 是第三方 JS，没有类型声明） */
interface Token {
  type: string; raw?: string; text?: string; tokens?: Token[]; href?: string | null; ordered?: boolean; start?: number | ''; checked?: boolean;
  items?: Token[]; header?: Token[]; rows?: Token[][];
}
export type MediaKind = 'image' | 'file';
/** 正文里嵌的一个附件。src 是能直接放进 img 的地址，仓库里找不到时是 null */
export interface Media { kind: MediaKind; path: string; name: string; alt: string; src: string | null }
export interface IdeaTextHooks {
  /** 在仓库里找这个路径，返回能显示的地址；没有返回 null */
  src(path: string): string | null;
  /** 连着的几个附件怎么画；不给就用最简单的样子 */
  media?(group: Media[]): Child;
}

const IMAGE = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg|heic)$/i;
export const kindOfMedia = (path: string): MediaKind => IMAGE.test(path) ? 'image' : 'file';
const isMedia = (path: string) => /\.\w{1,5}$/.test(path) && !/\.md$/i.test(path);
/** 不是图片的附件：一个链接，点了交给 Obsidian 打开。导入的录音用内容指纹当文件名，那样的名字不显示 */
export const fileLink = (m: Media): Child => h('button', {type: 'button', class: 'idea-note-link', 'data-note-link': m.path}, m.alt || (/^[0-9a-f]{16,}\.(?:mp3|m4a|wav|ogg|oga|opus|flac|aac|amr|3gp)$/i.test(m.name) ? '录音' : m.name));
/** 附件路径：只收仓库里的相对路径，别的返回 null。带冒号的一律不收：盘符、协议，还有 Windows 上“文件名:流” */
export function vaultPath(raw: string): string | null{
  const p = raw.split('|')[0].split('#')[0].trim();
  if (!p || p.length > 1000 || p.includes('\\') || p.startsWith('/') || p.includes(':') || [...p].some(c => c < ' ')) return null;
  return p.split('/').some(s => !s || s.startsWith('.')) ? null : p;
}
const decoded = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };
export const safeLink = (href: string | null | undefined): string | null => { const url = String(href ?? '').trim(); return /^(?:https?:\/\/|mailto:)[^\s]+$/i.test(url) ? url : null; };

/** 行内的一段：节点或文字；mark 是 == 或 <u> </u>，等着配对；media 是附件；br 是换行 */
type Piece = {node: Child} | {mark: '==' | '<u>' | '</u>'; open: boolean; close: boolean} | {media: Media} | {br: true};

const WIKI = /(!?)\[\[([^[\]\n]+)\]\]/g;
function words(text: string, start: boolean): Child[]{
  const out: Child[] = []; let at = 0;
  for (const m of tagMarks(text, start)) { out.push(text.slice(at, m.at), h('button', {type: 'button', class: 'idea-inline-tag', 'data-idea-tag-filter': m.path}, text.slice(m.at, m.end))); at = m.end; }
  out.push(text.slice(at)); return out;
}
// 一段普通文字：先认 [[ ]]，再认 ==，剩下的认标签
function textPieces(raw: string, start: boolean, hooks: IdeaTextHooks): Piece[]{
  const text = decodeRefs(raw), out: Piece[] = [];
  const marks = (s: string, first: boolean) => { let at = 0;
    for (const m of s.matchAll(/=+/g)) { if (m[0].length !== 2) continue; const before = s[m.index - 1], after = s[m.index + 2];
      if (m.index > at) out.push({node: words(s.slice(at, m.index), first && at === 0)}); out.push({mark: '==', open: after === undefined || !/\s/.test(after), close: before === undefined || !/\s/.test(before)}); at = m.index + 2; }
    if (at < s.length) out.push({node: words(s.slice(at), first && at === 0)}); };
  let at = 0;
  for (const m of text.matchAll(WIKI)) {
    if (m.index > at) marks(text.slice(at, m.index), start && at === 0); at = m.index + m[0].length;
    const [target, ...alias] = m[2].split('|'), path = vaultPath(m[2]), label = alias.join('|').trim() || target.trim();
    if (!path) out.push({node: m[0]}); // 仓库外的、只有 #标题 的：照原样显示成文字
    else if (m[1] && isMedia(path)) out.push({media: mediaOf(path, /^\d+(?:x\d+)?$/.test(alias.join('|').trim()) ? '' : alias.join('|').trim(), hooks)});
    else out.push({node: h('button', {type: 'button', class: 'idea-note-link', 'data-note-link': path}, label)});
  }
  if (at < text.length) marks(text.slice(at), start && at === 0);
  return out;
}
function mediaOf(path: string, alt: string, hooks: IdeaTextHooks): Media{ const name = path.split('/').pop()!; return {kind: kindOfMedia(path), path, name, alt: alt || '', src: hooks.src(path)}; }
const webLink = (url: string, ...kids: Child[]) => h('a', {class: 'idea-web-link', href: url, target: '_blank', rel: 'noopener noreferrer'}, ...kids);
// 行内记号。link：已经在链接里了，里面不再套链接和按钮
function pieces(tokens: Token[], hooks: IdeaTextHooks, link = false): Piece[]{
  const out: Piece[] = [];
  tokens.forEach((k, n) => { const start = n === 0 || tokens[n - 1].type === 'br', inner = () => solid(pieces(k.tokens ?? [], hooks, link), hooks);
    switch (k.type) {
      case 'br': out.push({br: true}); break;
      case 'escape': out.push({node: k.text ?? ''}); break;
      case 'strong': case 'em': case 'del': out.push({node: h(k.type, null, inner())}); break;
      case 'codespan': out.push({node: h('code', null, k.text ?? '')}); break;
      case 'checkbox': out.push({node: h('input', {type: 'checkbox', disabled: true, checked: !!k.checked, 'aria-label': k.checked ? '已完成' : '未完成'})}, {node: ' '}); break;
      case 'html': { const t = String(k.text ?? ''); if (/^<u>$/i.test(t)) out.push({mark: '<u>', open: true, close: false}); else if (/^<\/u>$/i.test(t)) out.push({mark: '</u>', open: false, close: true}); else out.push({node: t}); break; }
      case 'link': { const url = link ? null : safeLink(k.href), kids = solid(pieces(k.tokens ?? [], hooks, true), hooks); out.push({node: url ? webLink(url, kids) : kids}); break; }
      case 'image': { const url = link ? null : safeLink(k.href), path = url ? null : vaultPath(decoded(String(k.href ?? ''))), alt = String(k.text ?? '').trim();
        if (path && isMedia(path)) out.push({media: mediaOf(path, alt, hooks)}); else { const label = `[图片${alt ? '：' + alt : ''}]`; out.push({node: url && /^https?:/i.test(url) ? webLink(url, label) : label}); }
        break; }
      default: if (k.tokens) out.push(...pieces(k.tokens, hooks, link)); else if (link) out.push({node: decodeRefs(k.text ?? '')}); else out.push(...textPieces(k.text ?? k.raw ?? '', start, hooks));
    } });
  return out;
}
// 配好 == 和 <u>，把一串片段变成节点；配不上的记号照原样显示。附件在这里只能是一个名字（它在加粗、链接之类的里面）
function solid(list: Piece[], hooks: IdeaTextHooks): Child[]{
  const out: Child[] = [];
  for (let i = 0; i < list.length; i++) { const p = list[i];
    if ('node' in p) out.push(p.node); else if ('br' in p) out.push(h('br')); else if ('media' in p) out.push(`[${p.media.alt || p.media.name}]`);
    else { const want = p.mark === '==' ? '==' : '</u>', end = p.open && p.mark !== '</u>' ? list.findIndex((x, j) => j > i + 1 && 'mark' in x && x.mark === want && x.close) : -1;
      if (end < 0) out.push(p.mark); else { const kids = solid(list.slice(i + 1, end), hooks); out.push(p.mark === '==' ? h('span', {class: 'idea-marked'}, kids) : h('u', null, kids)); i = end; } } }
  return out;
}
const plainMedia = (group: Media[]): Child => group.map(m => !m.src ? h('p', {class: 'idea-media-missing'}, `找不到附件：${m.name}`)
  : m.kind === 'image' ? h('img', {src: m.src, alt: m.alt || '图片', loading: 'lazy', decoding: 'async', draggable: 'false'}) : fileLink(m));
// 一段行内内容 → 段落；中间夹着附件就在那里断开，连着的附件并成一组
function flow(tokens: Token[], hooks: IdeaTextHooks, wrap: (kids: Child[]) => Child): Child[]{
  const out: Child[] = []; let line: Piece[] = [], group: Media[] = [];
  const blank = (p: Piece) => 'br' in p || ('node' in p && Array.isArray(p.node) && p.node.every(x => typeof x === 'string' && !x.trim()));
  const text = () => { while (line.length && blank(line[0])) line.shift(); while (line.length && blank(line[line.length - 1])) line.pop(); if (line.length) out.push(wrap(solid(line, hooks))); line = []; };
  const files = () => { if (group.length) out.push((hooks.media || plainMedia)(group)); group = []; };
  for (const p of pieces(tokens, hooks)) { if ('media' in p) { text(); group.push(p.media); } else { if (group.length && blank(p)) continue; files(); line.push(p); } }
  text(); files(); return out;
}
const para = (kids: Child[]): Child => h('p', null, kids);
function blocks(tokens: Token[], hooks: IdeaTextHooks): Child[]{
  return tokens.flatMap((k): Child[] => { switch (k.type) {
    case 'space': case 'def': return [];
    case 'hr': return [h('hr')];
    case 'heading': return flow(k.tokens ?? [], hooks, kids => h('p', {class: 'idea-heading'}, h('strong', null, kids)));
    case 'code': return [h('pre', null, h('code', null, k.text ?? ''))];
    case 'blockquote': return [h('blockquote', null, blocks(k.tokens ?? [], hooks))];
    case 'list': { const items = (k.items ?? []).map(i => h('li', null, blocks(i.tokens ?? [], hooks))); return [k.ordered ? h('ol', {start: k.start && k.start !== 1 ? k.start : null}, items) : h('ul', null, items)]; }
    case 'table': { const row = (cells: Token[], tag: 'th' | 'td') => h('tr', null, cells.map(c => h(tag, null, solid(pieces(c.tokens ?? [], hooks), hooks)))); return [h('table', null, h('thead', null, row(k.header ?? [], 'th')), h('tbody', null, (k.rows ?? []).map(r => row(r, 'td'))))]; }
    case 'html': return [para(String(k.text ?? '').trim().split('\n').flatMap((l, n) => n ? [h('br'), l] : [l]))];
    case 'text': return flow(k.tokens ?? [k], hooks, kids => h('span', null, kids)); // 紧凑列表里的文字，不包成段落
    case 'checkbox': return solid(pieces([k], hooks), hooks);
    default: return flow(k.tokens ?? [k], hooks, para);
  } });
}
/** 正文 → 节点，放进调用方的容器里。解析出错（嵌套几千层之类）时整篇当文字显示，不让一条坏笔记弄坏整页 */
export function ideaNodes(body: string, hooks: IdeaTextHooks): Child[]{
  try { return blocks(Lexer.lex(body, {...marked.defaults, async: false, gfm: true, breaks: true}) as Token[], hooks); } catch { return body.split(/\n{2,}/).map(p => h('p', null, p)); }
}

const BREAKS = new Set(['p', 'li', 'pre', 'blockquote', 'td', 'th', 'br', 'hr', 'ul', 'ol', 'table']);
/** 把命中的字包上 <mark>。一个词跨着加粗或链接也能标全；不跨段落 */
export function markHits(root: Node, terms: readonly string[]): number{
  if (!terms.length) return 0; let run: Text[] = [], count = 0;
  const paint = () => { const nodes = run; run = []; if (!nodes.length) return; const hits = findHits(nodes.map(n => n.data).join(''), terms); count += hits.length; if (!hits.length) return; let at = 0;
    for (const n of nodes) { const s = n.data, from = at; at += s.length; const mine = hits.filter(([a, b]) => a < at && b > from); if (!mine.length) continue; const out: Child[] = []; let k = 0;
      for (const [a, b] of mine) { const x = Math.max(0, a - from), y = Math.min(s.length, b - from); if (x > k) out.push(s.slice(k, x)); out.push(h('mark', null, s.slice(x, y))); k = y; }
      if (k < s.length) out.push(s.slice(k)); n.replaceWith(frag(out)); } };
  const walk = (n: Node) => { for (const c of Array.from(n.childNodes)) { if (c.nodeType === 3) { run.push(c as Text); continue; } const edge = BREAKS.has((c as Element).localName); if (edge) paint(); walk(c); if (edge) paint(); } };
  walk(root); paint(); return count;
}
