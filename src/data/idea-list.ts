// 想法页要用的计算：标签树、全文搜索、筛选、排序、星空点亮哪几颗、热力图按天按月的条数。
// 都是纯函数，不碰界面、不碰笔记；检查见 test/check-idea-list.mjs。
import {weekStart} from './dates.ts';
import {cleanTag} from './ideas.ts';
import type {ModelIdea} from './types.ts';

/** 这里用到的几项（没有标题的想法，title 只是文件名） */
export type IdeaRow = Pick<ModelIdea, 'id' | 'title' | 'body' | 'stage' | 'tags' | 'created' | 'untitled' | 'pinned'> & Partial<Pick<ModelIdea, 'review'>>;

const addDays = (d: string, n: number) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dayOf = (i: Pick<IdeaRow, 'created'>) => i.created.slice(0, 10);

// —— 标签 ——
/** 标签写成统一的层级路径：去掉 #、多余的空白和空的层级 */
export const tagPath = (t: string | null | undefined): string => cleanTag(t).split('/').map(s => s.trim()).filter(Boolean).join('/');
/** 这个标签是不是 root 或它下面的 */
export const underTag = (tag: string, root: string): boolean => tag === root || tag.startsWith(root + '/');
export const tagsOf = (i: Pick<IdeaRow, 'tags'>): string[] => [...new Set((i.tags || []).map(tagPath).filter(Boolean))];

export interface TagMark { /** # 在文字里的位置 */ at: number; end: number; path: string }
/** 文字里的 #标签：前面是开头或空白；到不能用在标签里的字为止。整个是数字的按约定前面加 _（见 docs/笔记格式.md）。start：这段文字是不是一行的开头 */
export function tagMarks(text: string, start = true): TagMark[]{
  const out: TagMark[] = [];
  for (const m of text.matchAll(/(^|\s)#([\p{L}\p{N}\p{M}\p{Extended_Pictographic}\u200D_/-]+)/gu)) {
    if (!m[1] && m.index === 0 && !start) continue;
    const raw = m[2].replace(/\/+$/, ''), path = tagPath(raw), at = m.index + m[1].length; if (path) out.push({at, end: at + 1 + raw.length, path: /^[\d/]+$/.test(path) ? '_' + path : path});
  }
  return out;
}

/** 去掉只写着标签的行：这些标签已经列在卡片第一行，不用再显示一遍。代码块里的不动 */
export function withoutTagLines(body: string, tags: readonly string[]): string{
  if (!tags.length || !body.includes('#')) return body;
  const own = new Set(tags.map(tagPath)), lines = body.split('\n'); let fence = '';
  const kept = lines.filter(l => {
    const f = /^\s*(`{3,}|~{3,})/.exec(l)?.[1]; if (f && (!fence || f.startsWith(fence))) { fence = fence ? '' : f; return true; } if (fence) return true;
    const marks = tagMarks(l); if (!marks.length || !marks.every(m => own.has(m.path))) return true;
    let at = 0, rest = ''; for (const m of marks) { rest += l.slice(at, m.at); at = m.end; } return !!(rest + l.slice(at)).trim();
  });
  return kept.length === lines.length ? body : kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export interface TagNode { path: string; /** 最后一层的名字 */ name: string; /** 有几条想法带它或它下面的标签（一条只算一次） */ count: number; kids: TagNode[] }
/** 标签树：父标签没人直接用也会出现；extra 是配置里有、还没有想法用的标签。条数多的在前，一样多按名字 */
export function tagTree(ideas: readonly Pick<IdeaRow, 'tags'>[], extra: readonly string[] = []): TagNode[]{
  const all = new Map<string, TagNode>(), roots: TagNode[] = [];
  const node = (path: string): TagNode => {
    const hit = all.get(path); if (hit) return hit;
    const cut = path.lastIndexOf('/'), x: TagNode = {path, name: path.slice(cut + 1), count: 0, kids: []}; all.set(path, x);
    (cut < 0 ? roots : node(path.slice(0, cut)).kids).push(x); return x;
  };
  for (const t of extra) { const p = tagPath(t); if (p) node(p); }
  for (const i of ideas) {
    const paths = new Set<string>(); for (const t of tagsOf(i)) for (let at = t.length; at > 0; at = t.lastIndexOf('/', at - 1)) paths.add(t.slice(0, at));
    for (const p of paths) node(p).count++;
  }
  const names = new Intl.Collator('zh'), sort = (list: TagNode[]) => { list.sort((a, b) => b.count - a.count || names.compare(a.name, b.name)); for (const x of list) sort(x.kids); };
  sort(roots); return roots;
}
export interface TagLine { node: TagNode; depth: number; open: boolean }
/** 标签树现在要列出的行。find 不空时只留找到的，和通向它们的上层（自动展开） */
export function tagLines(roots: readonly TagNode[], open: ReadonlySet<string>, find = ''): TagLine[]{
  const q = find.trim().replace(/^#/, '').toLowerCase(), out: TagLine[] = [];
  const has = (n: TagNode): boolean => n.path.toLowerCase().includes(q) || n.kids.some(has);
  const walk = (list: readonly TagNode[], depth: number) => { for (const node of list) {
    if (q && !has(node)) continue;
    const on = node.kids.length > 0 && (q ? node.kids.some(has) : open.has(node.path)); out.push({node, depth, open: on}); if (on) walk(node.kids, depth + 1);
  } };
  walk(roots, 0); return out;
}

// —— 全文搜索 ——
// 转义的标点（\*、\[ ……）先换到私用区，去掉 Markdown 记号以后再换回来
const hide = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => String.fromCharCode(0xE000 + c.charCodeAt(0))), show = (s: string) => s.replace(/[\uE021-\uE07E]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xE000));
const PAIRS: [RegExp, string][] = [[/(\*{1,3})(?=\S)(.*?[^\s*])\1/g, '$2'], [/(^|[^\p{L}\p{N}])(_{1,3})(?=\S)(.*?[^\s_])\2(?![\p{L}\p{N}])/gu, '$1$3'], [/~~(?=\S)(.*?\S)~~/g, '$1'], [/==(?=\S)(.*?\S)==/g, '$1'], [/<u>(.*?)<\/u>/g, '$1']];
/** 正文里看得见的文字：去掉 Markdown 记号和附件那几行，换行留着 */
export function plainText(body: string): string{
  const out: string[] = [];
  for (const line of hide(body).split('\n')) {
    let s = line.replace(/!\[\[[^\]\n]*\]\]/g, '').replace(/\[\[(?:[^\]|\n]*\|)?([^\]\n]*)\]\]/g, '$1').replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
      .replace(/^\s*(?:(?:>|#{1,6}(?=\s)|[-+*](?=\s)|\d{1,9}[.)](?=\s)|\[[ xX]\](?=\s))\s*)+/, '');
    if (s !== line && !s.trim()) continue;
    for (const [re, to] of PAIRS) s = s.replace(re, to);
    out.push(s.replace(/`+/g, ''));
  }
  return show(out.join('\n')).trim();
}
/** 搜索框里的词：空白隔开，都要有 */
export const queryTerms = (q: string | null | undefined): string[] => [...new Set(String(q ?? '').trim().split(/\s+/).filter(Boolean))];
// 查有没有和标出位置用同一个式子，结果才不会对不上（先转小写再找位置，遇到 İ 这类字会错位）
const termRe = (t: string) => new RegExp(t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'giu');
/** 词在文字里的位置 [起, 止)，按先后排，挨着和重叠的并成一段 */
export function findHits(text: string, terms: readonly string[]): [number, number][]{
  const all: [number, number][] = []; for (const t of terms) for (const m of text.matchAll(termRe(t))) all.push([m.index, m.index + m[0].length]);
  all.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const out: [number, number][] = [];
  for (const [a, b] of all) { const last = out[out.length - 1]; if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]); }
  return out;
}
/** 搜的是标题（有标题的才算，没有标题的 title 只是文件名）和正文里显示出来的字。按 id 记住去掉记号后的文字，正文没变就不重算 */
export function createSearchText(): (i: IdeaRow) => string{
  const memo = new Map<string, {title: string; body: string; tags: string; text: string}>();
  return i => { const title = i.untitled ? '' : i.title, tags = i.tags.join('\n'), hit = memo.get(i.id); if (hit && hit.body === i.body && hit.title === title && hit.tags === tags) return hit.text;
    const text = (title ? title + '\n' : '') + plainText(withoutTagLines(i.body, tagsOf(i))); memo.set(i.id, {title, body: i.body, tags, text}); return text; };
}

// —— 筛选与排序 ——
export interface IdeaFilter { tag?: string | null; /** YYYY-MM-DD */ date?: string | null; query?: string }
/** 标签（含它下面的）、日期、搜索词都满足的想法，次序不变 */
export function filterIdeas<T extends IdeaRow>(ideas: readonly T[], f: IdeaFilter, textOf: (i: T) => string = createSearchText()): T[]{
  const tag = tagPath(f.tag), res = queryTerms(f.query).map(t => new RegExp(termRe(t).source, 'iu'));
  return ideas.filter(i => (!f.date || dayOf(i) === f.date) && (!tag || tagsOf(i).some(t => underTag(t, tag))) && (!res.length || res.every(re => re.test(textOf(i)))));
}
/** 置顶的在前，其余从新到旧；同一时刻的保持原来的先后 */
export const orderIdeas = <T extends IdeaRow>(ideas: readonly T[]): T[] => [...ideas].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (a.created < b.created ? 1 : a.created > b.created ? -1 : 0));

// —— 星空 ——
export const LIT_DAYS = 30, LIT_MAX = 48;
/** 天上亮哪几颗：近 30 天记下的、待回顾的，和发展中、已成形的；超过 48 颗时先留待回顾的，再留新的。从旧到新 */
export function litIdeas<T extends IdeaRow>(ideas: readonly T[], today: string): T[]{
  const from = addDays(today, 1 - LIT_DAYS), newer = (a: T, b: T) => a.created < b.created ? 1 : a.created > b.created ? -1 : a.id < b.id ? -1 : 1;
  return ideas.filter(i => i.review || dayOf(i) >= from || i.stage === 'growing' || i.stage === 'ready').sort((a, b) => Number(!!b.review) - Number(!!a.review) || newer(a, b)).slice(0, LIT_MAX).sort((a, b) => newer(b, a));
}
/** 星星能落的位置：横向是页宽的几分之几，纵向是像素。按 Halton 数列取，彼此隔开，按钮不会盖住别的星 */
export const STAR_SPOTS: readonly (readonly [number, number])[] = (() => {
  const halton = (v: number, base: number) => { let r = 0, f = 1; while (v) { f /= base; r += f * (v % base); v = Math.floor(v / base); } return r; }, out: [number, number][] = [];
  for (let n = 1; out.length < LIT_MAX * 1.5; n++) { const x = .055 + halton(n, 2) * .73, y = 40 + halton(n, 3) * 149; if (out.every(([a, b]) => Math.max(Math.abs(a - x) * 800, Math.abs(b - y)) >= 14)) out.push([x, y]); }
  return out;
})();
const hash = (s: string) => { let h = 2166136261; for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 16777619); return h >>> 0; };
/** 每颗星落在第几个位置：由笔记自己的 id 定，占了就往后找。before 是上次的结果，还亮着的不动，所以增减一条不会让别的星换地方 */
export function placeStars(ids: readonly string[], before: ReadonlyMap<string, number> = new Map()): Map<string, number>{
  const out = new Map<string, number>(), taken = new Set<number>(), size = STAR_SPOTS.length;
  for (const id of ids) { const at = before.get(id); if (at !== undefined && at < size && !taken.has(at)) { out.set(id, at); taken.add(at); } }
  for (const id of ids.slice(0, size)) { if (out.has(id)) continue; let at = hash(id) % size; while (taken.has(at)) at = (at + 1) % size; out.set(id, at); taken.add(at); }
  return out;
}

// —— 热力图 ——
export interface HeatCounts { /** YYYY-MM-DD → 条数 */ days: Map<string, number>; /** YYYY-MM → 条数 */ months: Map<string, number>; /** 有想法的最早一年；没有想法时是 null */ first: number | null }
export function heatCounts(ideas: readonly Pick<IdeaRow, 'created'>[]): HeatCounts{
  const days = new Map<string, number>(), months = new Map<string, number>(); let first: number | null = null;
  for (const i of ideas) { const d = dayOf(i); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    days.set(d, (days.get(d) || 0) + 1); const m = d.slice(0, 7); months.set(m, (months.get(m) || 0) + 1); const y = Number(d.slice(0, 4)); if (first === null || y < first) first = y; }
  return {days, months, first};
}
/** 某一年十二个月各有几条 */
export const yearMonths = (c: HeatCounts, year: number): number[] => Array.from({length: 12}, (_, m) => c.months.get(`${year}-${String(m + 1).padStart(2, '0')}`) || 0);
/** 热力图 13 周从哪个周一开始：不选月份就是到本周为止；选了月份从那个月开始，但不越过本周 */
export function heatStart(today: string, month?: string | null): string{ const latest = addDays(weekStart(today), -84), at = month ? weekStart(month + '-01') : latest; return at > latest ? latest : at; }
