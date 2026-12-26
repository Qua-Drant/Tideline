// 下方五页（以及思索、指引）改了数据之后写回笔记。
// 原型的页面模块直接改内存里的 d（加任务、改日期、拖到别的清单……）。这里不去改原型的每一处写法，而是在每次操作之后
// 把 d 和上一次的快照逐条比一遍：哪条变了，就只把变了的属性写回那一篇笔记；新出现的建笔记；显式登记删除的（d.trash，见 trash.ts）移到回收站（Obsidian 的“删除”）。
// 写完由 Obsidian 的改动通知回到索引，模型重建，画面重画。比一遍几百条只要零点几毫秒（JSON 字符串比较）。
import {FOLDERS, linkName} from './index.ts';
import {splitFm, keepEol, newNote} from './frontmatter.ts';
import {CLASH, createSafeWrite, peek, whyOf} from './safe-write.ts';
import type {NewKind, Unwritten} from './unwritten.ts';
import {cleanTag} from './ideas.ts';
import type {EditResult} from './idea-edit.ts';
import type {
  EntityKind, Frontmatter, LibraryMeta, Model, ModelGoal, ModelIdea, ModelLibraryItem, ModelPerson, ModelProject, ModelStation, ModelTask, SavedViewFilter, Writer,
} from './types.ts';

/** 一条条目要写进笔记的正文部分：all 整篇正文、lead 开头一段、sections 某个二级标题下的内容、log 只追加的记录（人物的 ## 记录） */
export interface BodyParts { all?: string; lead?: string; sections?: Record<string, string>; log?: Record<string, string[]> }
/** persist 认得的条目：都有 id；标题在 title（人物在 name）；Zotero 导入的文献带 source */
interface Entity { id: string; title?: string; name?: string; source?: string; untitled?: true }
/** 每类条目怎么写回：放在哪个文件夹、属性怎么从 d 里的条目算出来、正文的哪些部分归它 */
interface Spec<T extends Entity> {
  folder: string;
  /** 标题在哪个键（默认 title） */
  nameKey?: 'name' | 'title';
  fm(x: T): Frontmatter;
  body(x: T): BodyParts;
}
/** 快照里的一条：标题、属性与正文（JSON 字符串用来比较，对象用来写）；想法另记原 source 用来判断它有没有改过 */
interface Snap { title: string | undefined; fm: string; body: string; fmObj: Frontmatter; bodyObj: BodyParts; source?: string }
/** capture() 的结果 */
type Capture = Record<EntityKind, Map<string, Snap>> & {config: string; configObj: Frontmatter; quarter: string; quarterObj: {text: string} & Frontmatter};
/** 任务、项目、目标、想法、文献、书籍里引用别的条目的键（renameRefs 换 id 用） */
type RefKey = 'projectId' | 'parentId' | 'peopleIds' | 'goalIds' | 'ideaIds' | 'literatureIds' | 'projectIds';
/** 给属性块写链接的函数（按 id 找条目，写成 [[文件名]]） */
type Links = (arr: Entity[], ids: string[] | undefined) => string[];

const link = (t: string | null | undefined) => t ? `[[${t}]]` : null;
/** 链接里写的名称：笔记实际的文件名（还没定路径的新条目退回标题或名字） */
const fileName = (x: Entity | undefined): string | null => !x ? null : x.id.includes('/') ? baseOf(x.id) : x.title || x.name || null;
// 里程碑写回：title/state 之外，这一站在笔记里手写的其余字段（extra，只来自笔记）原样带上；页面在内存里插值的参考日期（st.date）不写
const milestoneOut = (s: ModelStation) => ({title: s.title, state: s.state, ...s.extra});
/** 新建的任务、项目里的链接：哪个属性，由条目的哪个键来，指向哪一类 */
const NEW_REFS: Partial<Record<NewKind, Record<string, [RefKey, NewKind]>>> = {tasks: {project: ['projectId', 'projects'], parent: ['parentId', 'tasks'], people: ['peopleIds', 'people']}, projects: {goals: ['goalIds', 'goals'], people: ['peopleIds', 'people']}};
/** 新笔记的开头：空的属性块 */
export const BLANK = '---\n---\n';
const NEW_KINDS: NewKind[] = ['goals', 'people', 'projects', 'tasks'];
/** 按差量写回的链接列表键：哪一类条目的哪个键，链接指向哪一类条目 */
const LINK_KEYS: Partial<Record<EntityKind, Record<string, EntityKind>>> = {projects: {goals: 'goals', people: 'people', ideas: 'ideas', literature: 'literature'}, tasks: {people: 'people'}, literature: {projects: 'projects'}, books: {projects: 'projects'}};
/** 一个链接列表键的差量合并：cur 笔记里现在的值，want / had 模型这次与上次算出的链接。返回新数组，没变化返回 undefined */
type Merge = (cur: unknown, want: string[], had: string[]) => unknown[] | undefined;
/** 标题里能用作文件名的部分 */
export const cleanName = (s: unknown) => String(s).replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '未命名';
// 以下几个改正文的函数：属性块按 frontmatter.ts 切出来原样保留；CRLF 的文件先转成 LF 处理、再按原样写回（keepEol）
const lf = (s: string | null | undefined) => String(s ?? '').replace(/\r\n/g, '\n');
// 正文里替换（或新增）一个二级标题下的内容
export const setSection = (text: string, title: string, content: string): string => keepEol(text, s => {
  const {fm, body} = splitFm(s), m = new RegExp('^##\\s+' + title + '\\s*$', 'm').exec(body), c = lf(content);
  const block = c.trim() ? `## ${title}\n${c.trim()}\n` : '';
  if (!m) return block ? fm + body.replace(/\n*$/, '') + (body.trim() ? '\n\n' : '') + block : s;
  const rest = body.slice(m.index + m[0].length), end = rest.search(/^##\s/m), after = end < 0 ? '' : rest.slice(end);
  return fm + body.slice(0, m.index) + block + (after ? '\n' + after : '');
});
// 正文开头（第一个标题之前）的第一段
const setLead =(text: string, para: string): string => keepEol(text, s => {
  const {fm, body} = splitFm(s), i = body.search(/^#{1,6}\s/m), head = i < 0 ? body : body.slice(0, i), tail = i < 0 ? '' : body.slice(i);
  const parts = head.trim() ? head.trim().split(/\n\s*\n/) : []; if (para) parts[0] = lf(para); else parts.shift();
  return fm + (parts.length ? parts.join('\n\n') + '\n' : '') + (tail ? (parts.length ? '\n' : '') + tail : '');
});
export const setBody = (text: string, body: string): string => keepEol(text, s => splitFm(s).fm + (body ? lf(body).replace(/\n*$/, '\n') : ''));

// 每类实体：存在哪个文件夹、属性怎么从 d 里的条目算出来、正文的哪些部分归它
function specs(d: Model, prev?: Map<string, Snap>, moved?: Map<Entity, string>): Record<EntityKind, Spec<Entity>>{
  const file = (arr: Entity[], id: string | null | undefined) => fileName(arr.find(x => x.id === id));
  const links: Links = (arr, ids) => (ids || []).map(id => link(file(arr, id))).filter(Boolean) as string[];
  // 想法的来源记的是名字：只在新建或来源本身改动时按活跃项目/目标解析成文件名（优先保留活跃精确文件名），未改动的既有想法不动
  const live = [...d.projects.filter(p => p.status !== 'archived'), ...d.goals.filter(g => g.status !== 'done')];
  const origin = (t: string) => live.some(x => x.id.includes('/') && baseOf(x.id) === t) ? t : fileName(live.find(x => x.title === t)) || t;
  const ideaSource = (i: ModelIdea) => {
    if (!prev) return i.source ? link(i.source) : null;
    const was = prev.get(moved?.get(i) ?? i.id);
    if (was && (i.source || undefined) === was.source) return was.fmObj.source ?? null;
    return i.source ? link(origin(i.source)) : null;
  };
  return {
    // 0.8：目标（放在最前：新目标的笔记先建好，项目里的链接再指过去）（每周计划投入、状态、截止日期；正文不归插件管）
    goals: {folder: FOLDERS.goals, fm: (g: ModelGoal) => ({planned: g.planned || 0, status: g.status && g.status !== 'active' ? g.status : null, due: g.due || null,
      resume: g.status === 'paused' ? g.resumeDate || null : null, completed: g.status === 'done' ? g.completed || null : null}), body: () => ({})},
    // 0.9：人物（放在任务、项目之前：新人物的笔记先建好，链接再指过去）。initial 头像字、cadence 每隔几天联系；正文只管 ## 记录
    people: {folder: FOLDERS.people, nameKey: 'name', fm: (p: ModelPerson) => ({initial: p.initial, cadence: p.cadence || null}), body: (p: ModelPerson) => ({log: {'记录': (p.history || []).map(h => `- ${h.date ? h.date + ' ' : ''}${h.text}`)}})},
    tasks: {folder: FOLDERS.tasks, fm: (t: ModelTask) => ({status: t.status, scheduled: t.date || null, project: t.projectId ? link(file(d.projects, t.projectId)) : null, list: t.listId || null,
      people: links(d.people, t.peopleIds), priority: t.priority || 'medium', discuss: t.discuss || null, repeat: t.repeat || null, focus: t.focus || null, completed: t.status === 'done' ? t.completed || null : null,
      order: Number.isFinite(t.order) ? t.order : null, parent: t.parentId ? link(file(d.tasks, t.parentId)) : null, pinned: t.pinned ? true : null,
      tags: t.example ? [...new Set(['example', ...(t.tags || [])])] : (t.tags || []), time: t.time || null, remind: t.time && t.remind ? t.remind : null, mode: t.mode === 'checklist' ? 'checklist' : null, comments: t.comments || []}),
      body: (t: ModelTask) => ({all: t.markdown ?? t.description ?? ''})},
    projects: {folder: FOLDERS.projects, fm: (p: ModelProject) => ({status: p.status, due: p.due || null, resume: p.resume || null, completed: p.completed || null, goals: links(d.goals, p.goalIds), people: links(d.people, p.peopleIds),
      ideas: links(d.ideas, p.ideaIds), literature: links(d.literature, p.literatureIds), milestones: (p.stations || []).map(milestoneOut)}),
      body: (p: ModelProject) => ({lead: p.description || ''})},
    ideas: {folder: FOLDERS.ideas, fm: (i: ModelIdea) => ({stage: i.stage, review: i.review || null, tags: i.tags?.length ? [...new Set([i.tag, ...i.tags].filter(Boolean))] : i.tag ? [i.tag] : [], source: ideaSource(i), created: i.created || null, untitled: i.untitled || null, pinned: i.pinned || null}),
      body: (i: ModelIdea) => ({all: i.body || ''})},
    literature: {folder: FOLDERS.literature, fm: (x: ModelLibraryItem) => libFm(d, 'literature', x, links), body: (x: ModelLibraryItem) => libBody(d, 'literature', x)},
    books: {folder: FOLDERS.books, fm: (x: ModelLibraryItem) => libFm(d, 'book', x, links), body: (x: ModelLibraryItem) => libBody(d, 'book', x)},
  };
}
function libFm(d: Model, kind: string, x: ModelLibraryItem, links: Links): Frontmatter{ const m: Partial<LibraryMeta> = d.libraryMeta?.[kind + '|' + x.id] || {};
  return {stage: x.stage, read: x.readDate || null, projects: links(d.projects, x.projectIds), favorite: m.fav || null, progress: m.progress ?? null, keywords: m.keywords || []}; }
function libBody(d: Model, kind: string, x: ModelLibraryItem): BodyParts{ const m: Partial<LibraryMeta> = d.libraryMeta?.[kind + '|' + x.id] || {}; return {lead: x.conclusion || '', sections: {'笔记': m.note || ''}}; }

const snap = (v: unknown) => JSON.stringify(v);
const baseOf = (id: string) => String(id).split('/').pop()!.replace(/\.md$/, '');
/** 这个路径是不是按这个标题起的名（同名时后面带编号） */
export const fits = (path: string, title: string): boolean => { const base = baseOf(path), name = cleanName(title); return base === name || (base.startsWith(name + ' ') && /^\d+$/.test(base.slice(name.length + 1))); };

/** mergeLinks 的可选项：names 一条链接的所有名称；keep 不许动的原值；spelled 与 memo 记住删掉的原写法，加回来时用 */
interface MergeOptions { names?: (l: string) => Set<string>; keep?: (raw: unknown) => boolean; spelled?: Map<string, string>; memo?: string }
/** 链接列表的差量合并：cur 是笔记里现在的值，只动 had 与 want 之间变了的那几条，其余原值与顺序不动。没变化返回 undefined */
export function mergeLinks(cur: unknown, want: string[], had: string[], {names = l => new Set([linkName(l) || '']), keep = () => false, spelled = new Map(), memo = ''}: MergeOptions = {}): unknown[] | undefined{
  const hits = (l: string) => { const s = names(l); return (r: unknown) => typeof r === 'string' && s.has(linkName(r) || '') && !keep(r); };
  const list: unknown[] = Array.isArray(cur) ? [...cur as unknown[]] : cur === undefined || cur === null || cur === '' ? [] : [cur];
  let changed = false;
  for (const l of had) if (!want.includes(l)) { const m = hits(l); for (let i = list.length - 1; i >= 0; i--) if (m(list[i])) { if (spelled.size > 500) spelled.clear(); spelled.set(memo + l, String(list[i])); list.splice(i, 1); changed = true; } }
  // 两次都有的链接换了先后：在它们原来占的几个位置上按 want 排，别的原值不挪
  const both = want.filter(l => had.includes(l)), at = both.map(l => list.findIndex(hits(l)));
  if (snap(both) !== snap(had.filter(l => want.includes(l))) && !at.includes(-1) && new Set(at).size === at.length) {
    const moved = at.map(i => list[i]); [...at].sort((a, b) => a - b).forEach((i, k) => { if (list[i] !== moved[k]) { list[i] = moved[k]; changed = true; } });
  }
  want.forEach((l, i) => {
    if (had.includes(l) || list.some(hits(l))) return;
    // 放在 want 里它后面第一条已在笔记里的链接之前；都没有就放到最后
    let at = -1; for (let j = i + 1; j < want.length && at < 0; j++) at = list.findIndex(hits(want[j]));
    const value = spelled.get(memo + l) ?? l; spelled.delete(memo + l);
    if (at < 0) list.push(value); else list.splice(at, 0, value);
    changed = true;
  });
  return changed ? list : undefined;
}

// Z1：LINK_KEYS 里的链接列表（项目的目标、人物、想法、文献，任务的人物，文献与书籍的项目）不整表重写，只增删这次变了的那几条链接。
// 笔记里解析不到的链接（改过名的、指向别处的、已删掉的、没加引号成了嵌套数组的）、纯文本、别名与路径写法、原有顺序都原样留着；单个字符串的值只在真有增删时才变成数组。
// 认一条原值是不是指向某个条目：按链接里的名称（去掉 [[ ]]、别名、标题锚点、路径）比对这个条目的文件名（Zotero 文献的文件名是 citekey，也认标题）。
// 删掉的原值记下原写法（spelled），5 秒撤销加回来时按原写法、原位置放回。
// keep：调用方要求原样留着的原值，既不当成某个条目的链接，也不删（MCP 用它护住没有返回给调用方的链接）。
function linkMerges(d: Model, kind: EntityKind, path: string, spelled: Map<string, string>, keep?: KeepLink): Record<string, Merge>{
  const keys = LINK_KEYS[kind] || {}, out: Record<string, Merge> = {};
  for (const [key, target] of Object.entries(keys)) {
    const arr = (d[target] || []) as Entity[], memo = path + '\0' + key + '\0';
    // 指向同一条目的所有名称：链接本身的名称（就是文件名），Zotero 文献另有标题。别的条目只认文件名：刚新建的和原来那篇同名时，标题一样，是两条
    const names = (l: string) => { const n = linkName(l) || '', s = new Set([n]); for (const x of arr) if (x.source === 'zotero' && x.title && baseOf(x.id) === n) s.add(x.title); return s; };
    out[key] = (cur, want, had) => mergeLinks(cur, want, had, {names, keep: r => !!keep?.(path, key, r), spelled, memo});
  }
  return out;
}

/** 写回时必须原样留着的链接原值：哪一篇笔记、哪个属性、原值 */
type KeepLink = (path: string, key: string, raw: unknown) => boolean;
/** 写一次可能要做的几件事（按顺序做，失败的记下路径） */
interface Job { path: string; run(): Promise<unknown> }
/** 还没写成笔记的想法：why 是没写成的原因，正在写时是空的；left 是断掉时自己留在那里的内容（可能是空文件），不能确定是自己留的就没有这一项 */
export interface Unmade { why: string; left?: string }

// 写进配置的想法标签：只在导入的想法里出现、配置里原来也没有的不写。思索页会把所有想法的标签并进 d.ideaTags，而且统一成 cleanTag 的写法，所以按那种写法比；配置里原有的照原来的写法和次序留着
function ownIdeaTags(d: Model): string[]{
  const all = [...(d.ideaTags || [])], old = d.configIdeaTags; if (!old) return all;
  const names = (of: ModelIdea[]) => new Set(of.flatMap(i => [i.tag, ...(i.tags || [])]).map(cleanTag));
  const mine = names(d.ideas.filter(i => !i.imported)), theirs = names(d.ideas.filter(i => i.imported)), had = new Set(old.map(cleanTag)), now = new Set(all.map(cleanTag));
  return [...old.filter(t => !cleanTag(t) || now.has(cleanTag(t))), ...[...now].filter(t => t && !had.has(t) && (mine.has(t) || !theirs.has(t)))];
}

/** 想法的编号换了、写成了笔记时告诉页面：页面上挂着的编号和草稿要跟上（ui/ideas.ts） */
export interface IdeaNews { moved?: (from: string, to: string) => void; made?: (path: string) => void }

/** 新建的任务、项目、人物、目标在写成笔记以前，整条先存在别处（unwritten.ts）。put 在动笔之前调用；drop 是写成了（带上路径），或者使用者自己撤掉了 */
export interface EntryKeeper { put(key: string, x: Unwritten): boolean | void; drop(key: string, path?: string): void }
/** 还没写成笔记的新条目：存在 entries 里的键、上次存的样子；left 是没写成时看到的、自己留在那里的内容 */
interface Fresh { kind: NewKind; key: string; saved: string; left?: string }
let serial = 0;

export function createPersist(writer: Writer, {keep, entries, ...news}: IdeaNews & {entries?: EntryKeeper; keep?: KeepLink} = {}){
  let last: Capture | null = null; // {kind: Map(id → {fm, body, title})}
  const spelled = new Map<string, string>(); // 差量写回时删掉的链接原写法（见 linkMerges）
  // 新想法的 id 在动笔之前就换成了路径，所以“有没有写成笔记”看这里（路径 → 还没写成的），不看 id。写成了、不再写了就拿掉
  const unmade = new Map<string, Unmade>();
  /** 新想法一次写成：建笔记、写属性、写正文不分开。left 是上次断掉时自己留下的内容，还是那样才接着写 */
  async function makeIdea(path: string, a: Snap, made: () => void, left: string | undefined){
    const fm: Frontmatter = {}; applyFm(fm, a.fmObj, {}); const text = newNote(fm, a.bodyObj.all ?? '');
    try {
      if (!writer.exists?.(path)) await writer.create(path, text);
      else if (left === undefined || !await writer.edit?.(path, cur => { if (cur !== left) throw new Error(CLASH); return text; })) throw new Error(CLASH);
      unmade.delete(path); made();
    } catch (e) {
      const why = whyOf(e);
      // 只有这时候认得出半份是自己留的：动笔前那里没有笔记（或者是自己上次留的），不是同名，断掉后马上就在。过后才出现的一律不算
      const now = why !== CLASH && writer.exists?.(path) ? await peek(writer, path) : undefined;
      unmade.set(path, {why, ...(now !== undefined && (now === left || text.startsWith(now)) ? {left: now} : null)}); throw e;
    }
  }
  /** 不再写的想法留下的半份：还是断掉时那样才移到回收站，有人动过就留着 */
  async function sweep(path: string, left: string){ if (await peek(writer, path) === left) await writer.trash(path); unmade.delete(path); }
  const fresh = new Map<string, Fresh>(); // 现在的 id → 还没写成的新条目
  const rename = (d: Model, x: Entity, to: string) => { const from = x.id, f = fresh.get(from); renameRefs(d, from, to); x.id = to; if (f) { fresh.delete(from); fresh.set(to, f); } };
  const landed = (path: string) => { const f = fresh.get(path); if (f) { fresh.delete(path); entries?.drop(f.key, path); } };
  /** 还没有路径的就是新建的 */
  const track = (d: Model) => { for (const kind of NEW_KINDS) for (const x of d[kind] as Entity[]) if (!x.id.includes('/') && !fresh.has(x.id)) fresh.set(x.id, {kind, key: `${kind}-${Date.now().toString(36)}-${(serial++).toString(36)}`, saved: ''}); };
  /** 把还没写成的新条目存下来：没变的不重存，已经不在模型里的（使用者撤掉了）拿掉 */
  function stash(d: Model){
    track(d); if (!entries || !fresh.size) return; const S = specs(d);
    for (const [id, f] of fresh) {
      const x = (d[f.kind] as Entity[]).find(y => y.id === id); if (!x) { entries.drop(f.key); f.saved = ''; continue; }
      // 链接的先后和 specs 里写出来的一样：找不到文件名的不算
      const to = Object.fromEntries(Object.entries(NEW_REFS[f.kind] ?? {}).map(([k, [ref, kind]]) => [k, [(x as Partial<Record<RefKey, string | string[] | null>>)[ref] ?? []].flat().filter(r => (d[kind] as Entity[]).some(y => y.id === r && fileName(y))).map(r => fresh.get(r)?.key ?? r)]));
      const entry: Unwritten = {kind: f.kind, title: (f.kind === 'people' ? x.name : x.title) ?? '', at: `${d.clock.date} ${d.clock.time}`, fm: S[f.kind].fm(x), body: S[f.kind].body(x), to, ...(id.includes('/') ? {path: id} : null), ...(f.left === undefined ? null : {left: f.left})};
      const now = snap({...entry, at: ''}); if (now !== f.saved && entries.put(f.key, entry) !== false) f.saved = now;
    }
  }
  // 人物的 ## 记录只往后添，重写一遍就会多一行；新条目写成了也不该再写。所以人物和新条目写成一步就记进旧快照（别的笔记没写成时，下次不再写它），写到一半的先放回去（safe-write.ts）
  const safe = createSafeWrite(writer);
  /** 笔记改名：没改成就退回原来的编号，下次再改，不会在新名字下另建一篇；改成了，旧快照也跟着换编号，下次不会把整份再写一遍 */
  async function move(d: Model, kind: EntityKind, x: Entity, from: string, to: string, title: unknown, previous: Capture){
    try { await writer.rename(from, to); } catch (e) { if (writer.exists?.(from) !== false || !writer.exists(to)) { rename(d, x, from); if (kind === 'ideas') news.moved?.(to, from); throw e; } }
    safe.moved(from, to); const was = previous[kind].get(from)!; previous[kind].delete(from); previous[kind].set(to, {...was, title: title as Snap['title']});
  }
  /** 新条目换个名字另写。renamed 记着原来的编号和名字，新名字也没写成时退回去：那一篇读得出来以后还认得 */
  const renamed = new Map<string, {id: string; name: string}>();
  function another(d: Model, kind: NewKind, x: Entity){
    const key = kind === 'people' ? 'name' : 'title', was = renamed.get(x.id) ?? {id: x.id, name: x[key] as string}, {id} = x, base = was.id.replace(/\.md$/, ''); let n = 2; while (safe.taken(`${base} ${n}.md`) || (d[kind] as Entity[]).some(p => p.id === `${base} ${n}.md`)) n++;
    const to = `${base} ${n}.md`; rename(d, x, to); x[key] = baseOf(to); renamed.delete(id); renamed.set(to, was);
  }
  function capture(d: Model, prev?: Capture, moved?: Map<Entity, string>): Capture{ const S = specs(d, prev?.ideas, moved), out = {} as Capture;
    for (const [kind, s] of Object.entries(S) as [EntityKind, Spec<Entity>][]) { out[kind] = new Map(); for (const x of (d[kind] || []) as Entity[]) { const fmObj = s.fm(x), bodyObj = s.body(x); out[kind].set(x.id, {title: x[s.nameKey || 'title'], fm: snap(fmObj), body: snap(bodyObj), fmObj, bodyObj, ...(kind === 'ideas' ? {source: x.source || undefined} : null)}); } }
    out.config = snap(configOf(d)); out.configObj = configOf(d); out.quarter = snap(quarterOf(d)); out.quarterObj = quarterOf(d);
    return out; }
  const configOf = (d: Model) => ({lists: d.lists.map(l => ({title: l.title, archived: !!l.archived})), views: d.savedViews.map(v => ({title: v.title, filter: filterOut(d, v.filter)})), ideaTags: ownIdeaTags(d)});
  const quarterOf = (d: Model) => ({wheel: Object.fromEntries((d.review?.wheel || []).filter(w => w.value != null).map(w => [w.id, w.value])),
    harvest: (d.review?.quarter?.harvest || []).map(([title, done]) => ({title, done})), experiments: (d.review?.quarter?.experiments || []).map(([title, done, trend]) => ({title, done, trend})), text: d.review?.quarterText || ''});
  return {
    // 模型刚从笔记建好时调用：以此为准
    reset(d: Model){ last = capture(d); fresh.clear(); },
    /** 每次操作之后马上调用：新建的条目先存一份，关得再快也不丢 */
    stash,
    // 这条想法还没有写成笔记（正在写，或者没写成）时返回它；写成了、或者本来就有笔记时是 null
    unmade(id: string): Unmade | null { const x = unmade.get(id); return x && (!x.why || !last?.ideas.has(id)) ? x : null; },
    /** 可能留着半份、又说不准的笔记，要告诉使用者（safe-write.ts） */
    doubts: (said = false): string[] => safe.doubts(said),
    // 模型里有没有还没写回的改动（与上次快照逐项比较：条目、标题、属性、正文、配置、季度）。按索引重建模型之前用它判断会不会冲掉刚做的修改
    // hold：撤销期内删掉的条目（快照里留着、模型里已经拿掉）不算改动
    pending(d: Model, {hold}: {hold?: Set<string>} = {}): boolean{
      if (!last) return false;
      const now = capture(d, last);
      if (now.config !== last.config || now.quarter !== last.quarter) return true;
      for (const kind of Object.keys(specs(d)) as EntityKind[]) {
        const a = now[kind], b = last[kind];
        for (const [id, x] of a) { const y = b.get(id); if (!y || y.title !== x.title || y.fm !== x.fm || y.body !== x.body) return true; }
        for (const id of b.keys()) if (!a.has(id) && !hold?.has(id)) return true;
      }
      return false;
    },
    // 一条想法的正文（和正文里的标签）已经由 idea-edit.ts 写进笔记：模型和快照一起换成新的，下一次 commit 不会再写一遍
    adopt(d: Model, id: string, r: EditResult & {state: 'saved'}){
      const idea = d.ideas.find(i => i.id === id); if (!idea) return;
      idea.body = r.body; if (r.tags) { idea.tags = r.tags; idea.tag = r.tags[0] || null; }
      const was = last?.ideas.get(id); if (was) { const s = specs(d).ideas, now = s.body(idea), fm = r.tags ? {...was.fmObj, tags: s.fm(idea).tags} : was.fmObj; last!.ideas.set(id, {...was, body: snap(now), bodyObj: now, fm: snap(fm), fmObj: fm}); }
    },
    // 每次操作之后调用：把变化写回笔记。返回写了几处
    // 删除只认 d.trash 里登记过的 id（P2-10，trash.ts）
    // hold：刚删掉、撤销纸条还在的 id。它们先不进回收站，快照里也留着，纸条消失后下一次 commit 再删
    async commit(d: Model, {hold}: {hold?: Set<string>} = {}): Promise<number>{
      if (!last) { last = capture(d); return 0; }
      const base = last, made = (path: string) => { const f = fresh.get(path); return !f || base[f.kind].has(path); }; track(d);
      for (const path of safe.left()) await safe.mend(path, !made(path) && (d[fresh.get(path)!.kind] as Entity[]).some(x => x.id === path)).catch(() => undefined); // 上次其实写成了的，先记进旧快照，下面就不再写
      for (const kind of NEW_KINDS) for (const x of d[kind] as Entity[]) if (x.id.includes('/') && fresh.has(x.id)) {
        const {id} = x; if (made(id)) { if (!safe.unclear(id)) continue; base[kind].delete(id); } // 属性写好了，正文说不准写成什么样：不接着写它，整篇另写
        if (!fits(id, (kind === 'people' ? x.name : x.title) ?? '')) { const f = fresh.get(id)!; f.left = undefined; renamed.delete(id); rename(d, x, f.key); } // 没写成以后改过标题的，按新标题重新起名；留下的半份在下面收走
        else if (safe.taken(id)) another(d, kind, x); // 上次那篇不能接着用的，先换好名字，别处的链接才指向新的这篇
      }
      const previous = last, S = specs(d), jobs: Job[] = [], trash = d.trash ??= new Set(), trashed = new Set<string>(), kept = new Set<string>();
      // 先定下这次新建与改名的实际路径，再建快照并比较：引用它们的笔记直接按最终文件名写出链接
      const claimed = new Set<string>(), created = new Set<Entity>(), moved = new Map<Entity, string>(), movedFrom = new Set<string>();
      for (const [kind, s] of Object.entries(S) as [EntityKind, Spec<Entity>][]) {
        const before = previous[kind], nameKey = s.nameKey || 'title';
        for (const x of (d[kind] || []) as Entity[]) {
          const id = x.id, title = x[nameKey], b = before.get(id);
          if (!b) { // 新条目：先定路径，id 换成路径（界面状态里引用旧 id 的地方一并换掉）
            // 想法另外要避开：模型里别的想法占着的路径，和上次撞了名的；自己留下半份的地方可以接着用
            const idea = kind === 'ideas', taken = (p: string) => claimed.has(p) || (idea ? d.ideas.some(y => y !== x && y.id === p) || unmade.get(p)?.why === CLASH || (unmade.get(p)?.left === undefined && !!writer.exists?.(p)) : safe.taken(p));
            let path = id.includes('/') ? id : `${s.folder}/${cleanName(title)}.md`, n = 2;
            if (!id.includes('/') || idea) while (taken(path)) path = `${s.folder}/${cleanName(title)} ${n++}.md`;
            claimed.add(path); created.add(x); rename(d, x, path); if (idea && id !== path) news.moved?.(id, path); // 在动笔之前就说：正在写、没写成的时候，页面上的按钮也要认得
            continue;
          }
          // Zotero 导进来的文献不改文件名（Zotero Integration 按 citekey 找回这篇笔记）；没有标题的想法，文件名不跟着内容变
          if (title !== b.title && id.includes('/') && x.source !== 'zotero' && !x.untitled) { const to = `${s.folder}/${cleanName(title)}.md`; if (to !== id && !claimed.has(to) && !writer.exists?.(to)) { claimed.add(to); moved.set(x, id); movedFrom.add(id); rename(d, x, to); if (kind === 'ideas') news.moved?.(id, to); } }
        }
      }
      const now = capture(d, previous, moved);
      for (const [kind, s] of Object.entries(S) as [EntityKind, Spec<Entity>][]) {
        const before = previous[kind], after = now[kind];
        for (const x of (d[kind] || []) as Entity[]) {
          const path = x.id, a = after.get(path)!;
          if (created.has(x)) {
            if (kind === 'ideas') { const left = unmade.get(path)?.left; unmade.set(path, {why: ''}); jobs.push({path, run: () => makeIdea(path, a, () => { previous.ideas.set(path, a); news.made?.(path); }, left)}); continue; } // 写成的记进旧快照：这次别的笔记失败，下次也不会再写它
            const f = fresh.get(path);
            if (f) { const put = (at: Capture, y: Snap) => { at[kind].set(path, y); if (y.body === a.body) landed(path); }, props = {...a, body: snap({}), bodyObj: {}}; jobs.push({path, run: async () => {
              try { await safe.make(path, BLANK, fm => applyFm(fm, a.fmObj, {}, linkMerges(d, kind, path, spelled, keep)), () => put(last!, props), true); }
              catch (e) { const was = renamed.get(path), now = await peek(writer, path); f.left = safe.holds(path, now) ? now : undefined;
                if (was && !writer.exists?.(path)) { rename(d, x, was.id); x[s.nameKey || 'title'] = was.name; renamed.delete(path); } throw e; } // 换的名字也没写成：退回原来的编号，那一篇读得出来时还认得
              renamed.delete(path); put(previous, props);
              await newBody(writer, safe, path, a.bodyObj, left => { f.left = left; }, () => put(last!, a));
              put(previous, a);
            }}); continue; }
            jobs.push({path, run: () => writer.create(path, BLANK).then(() => writer.frontmatter(path, fm => applyFm(fm, a.fmObj, {}, linkMerges(d, kind, path, spelled, keep))).then(() => writeBody((p, fn) => writer.body(p, fn), path, a.bodyObj, null)))});
            continue;
          }
          const from = moved.get(x), b = before.get(from ?? path)!;
          const f = fresh.get(path), own = kind === 'people' || !!f; // 人物，和写了一部分的新条目：写成一步记一步
          // 别的笔记重写一遍结果相同，不用记。这次有改名的例外：链接已经写成新名字，名字又改了回来时，要认得出写回来
          const wrote = (part: Partial<Snap>, at = previous) => { if (!own && !moved.size) return; const y = {...at[kind].get(x.id)!, ...part}; at[kind].set(x.id, y); if (y.fm === a.fm && y.body === a.body) landed(x.id); };
          const guard = async (run: () => Promise<void>) => { try { await run(); } catch (e) { if (f) { const now = await peek(writer, x.id); f.left = now === f.left || safe.holds(x.id, now) ? now : undefined; } throw e; } };
          if (from) jobs.push({path: from, run: () => move(d, kind, x, from, path, a.title, previous)});
          // 改名没成的编号退回去了（move），所以动笔时再看 x.id
          if (a.fm !== b.fm) jobs.push({path, run: async () => { const fn = (fm: Frontmatter) => applyFm(fm, a.fmObj, b.fmObj, linkMerges(d, kind, x.id, spelled, keep)); const part = {fm: a.fm, fmObj: a.fmObj, source: a.source};
            // 写没写进去说不准的那几个属性，旧快照里当作不知道，下次照模型再写一遍（改回原样的也写）
            const redo = () => { const was = last![kind].get(x.id); if (was) last![kind].set(x.id, {...was, fm: '', fmObj: {...was.fmObj, ...Object.fromEntries(Object.keys(a.fmObj).filter(k => snap(a.fmObj[k]) !== snap(b.fmObj[k])).map(k => [k, undefined]))}}); };
            await guard(() => own ? safe.props(x.id, fn, redo) : writer.frontmatter(x.id, fn)); wrote(part); }});
          if (a.body !== b.body) jobs.push({path, run: async () => { const part = {body: a.body, bodyObj: a.bodyObj};
            // 书和文献的正文分两处写，写成一处就记一处
            const step = (y: BodyParts) => { const bodyObj = {...previous[kind].get(x.id)!.bodyObj, ...y}; wrote({body: snap(bodyObj), bodyObj}); };
            await guard(() => writeBody((p, fn) => own ? safe.body(p, fn, '', () => wrote(part, last!)) : writer.body(p, fn), x.id, a.bodyObj, b.bodyObj, own ? undefined : step)); wrote(part); }});
        }
        // P2-10：只删显式登记过的（d.trash，见 trash.ts），且不在撤销期（hold）里。只是从数组里消失、没登记的不删笔记，快照里也留着
        if (kind === 'tasks' || kind === 'goals' || kind === 'people') for (const id of before.keys()) {
          if (after.has(id) || movedFrom.has(id)) continue;
          if (id.includes('/') && trash.has(id) && !hold?.has(id)) { trashed.add(id); jobs.push({path: id, run: () => writer.trash(id)}); }
          else kept.add(id);
        }
      }
      // 没删的消失条目（撤销期里的、没登记的）留在快照里：不当成新条目，也不丢掉它们的旧值
      const keepHeld = (snapshot: Capture) => { for (const id of kept) for (const k of ['tasks', 'goals', 'people'] as const) if (previous[k].has(id) && !snapshot[k].has(id)) snapshot[k].set(id, previous[k].get(id)!); return snapshot; };
      // 登记了但快照里没有的（还没写成笔记就撤销了的新条目），或已经回到模型里的，不再留在队列里
      const present = (id: string) => (['tasks', 'goals', 'people'] as const).some(k => now[k].has(id));
      for (const id of [...trash]) if (!trashed.has(id) && !hold?.has(id) && (present(id) || !(['tasks', 'goals', 'people'] as const).some(k => previous[k].has(id)))) trash.delete(id);
      for (const [path, {left}] of unmade) if (!jobs.some(j => j.path === path)) { if (left !== undefined && writer.exists?.(path)) jobs.push({path, run: () => sweep(path, left)}); else unmade.delete(path); }
      for (const path of safe.left()) if (!safe.taken(path) && !jobs.some(j => j.path === path)) jobs.push({path, run: () => safe.mend(path)});
      if (now.config !== previous.config) jobs.push({path: FOLDERS.config, run: async () => { await writer.frontmatter(FOLDERS.config, fm => applyFm(fm, now.configObj, previous.configObj)); if (moved.size) { previous.config = now.config; previous.configObj = now.configObj; } }});
      if (now.quarter !== last.quarter) { const q = `${FOLDERS.quarters}/${d.clock.date.slice(0, 4)}-Q${Math.floor((Number(d.clock.date.slice(5, 7)) - 1) / 3) + 1}.md`, {text, ...fmA} = now.quarterObj, {text: textB, ...fmB} = last.quarterObj;
        const done = (y: Capture['quarterObj']) => { if (moved.size) { previous.quarter = snap(y); previous.quarterObj = y; } };
        jobs.push({path: q, run: async () => { await writer.frontmatter(q, fm => applyFm(fm, fmA, fmB)); done({...fmA, text: textB}); if (text !== textB) { await writer.body(q, s => setLead(s, text)); done(now.quarterObj); } }}); }
      if (!jobs.length) { last = keepHeld(now); return 0; }
      stash(d); // 在动笔之前
      last = keepHeld(now);
      const failed: string[] = [];
      for (const j of jobs) { try { await j.run(); } catch (e) { failed.push(j.path); console.error('[潮线] 写回失败', j.path, e); } }
      if (failed.length) { stash(d); last = previous; throw new Error('写回失败：' + failed.join('、')); } // 删除失败的仍留在队列里，下次重试
      for (const id of trashed) trash.delete(id);
      return jobs.length;
    },
  };
}
// 只改变了的键：值为 null / 空数组就删掉这个属性。merge 里的链接列表键按差量合并（linkMerges），合并后一项不剩才删键
export function applyFm(fm: Frontmatter, want: Frontmatter, had: Frontmatter | null | undefined, merge: Record<string, Merge> = {}){
  for (const [k, v] of Object.entries(want)) { if (snap(v) === snap(had?.[k])) continue;
    if (merge[k]) { const out = merge[k](fm[k], (v || []) as string[], (had?.[k] || []) as string[]); if (out) { if (out.length) fm[k] = out; else delete fm[k]; } continue; }
    if (v === null || v === undefined || (Array.isArray(v) && !v.length)) delete fm[k]; else fm[k] = v; }
}
/** step：每写成一处就收到这一处 */
async function writeBody(write: (path: string, fn: (text: string) => string) => Promise<void>, path: string, want: BodyParts, had: BodyParts | null, step?: (part: BodyParts) => void){
  if (want.all !== undefined && want.all !== had?.all) { await write(path, s => setBody(s, want.all!)); step?.({all: want.all}); }
  if (want.lead !== undefined && want.lead !== had?.lead) { await write(path, s => setLead(s, want.lead!)); step?.({lead: want.lead}); }
  const sections = {...had?.sections}; for (const [t, v] of Object.entries(want.sections || {})) if (v !== sections[t]) { await write(path, s => setSection(s, t, v)); sections[t] = v; step?.({sections: {...sections}}); }
  for (const [t, v] of Object.entries(want.log || {})) if (snap(v) !== snap(had?.log?.[t])) await write(path, s => editLog(s, t, had?.log?.[t] || [], v));
}
/** 属性写好了的新笔记，接着写正文。没写成时 left 收到留在那里的内容：只认动笔前那样，或者出错后看到的那半份；别的可能是别人刚放进来的，不认 */
export async function newBody(writer: Writer, safe: ReturnType<typeof createSafeWrite>, path: string, body: BodyParts, left: (now: string | undefined) => void, done?: () => void): Promise<void>{
  const was = await peek(writer, path);
  try { await writeBody((p, fn) => safe.body(p, fn, '', done), path, body, null); }
  catch (e) { const now = await peek(writer, path); left(now === was || safe.holds(path, now) ? now : undefined); throw e; }
}
/** 新笔记写完以后正文是什么样 */
export async function bodyText(body: BodyParts): Promise<string>{ let text = BLANK; await writeBody((_, fn) => { text = fn(text); return Promise.resolve(); }, '', body, null); return splitFm(text).body; }
// 0.9 人物的 ## 记录：只在列表末尾追加（或撤销时去掉刚加的那几行），这一节里使用者自己写的段落、空行原样留着
const editLog =(text: string, title: string, before: string[], after: string[]): string => keepEol(text, s => editLogLF(s, title, before, after));
function editLogLF(text: string, title: string, before: string[], after: string[]): string{
  const appended = after.length >= before.length && before.every((l, i) => l === after[i]), removed = before.length > after.length && after.every((l, i) => l === before[i]);
  if (!appended && !removed) return setSection(text, title, after.join('\n'));
  const {fm, body} = splitFm(text), m = new RegExp('^##\\s+' + title + '\\s*$', 'm').exec(body);
  if (appended) {
    const add = after.slice(before.length); if (!add.length) return text;
    if (!m) return fm + body.replace(/\n*$/, '') + (body.trim() ? '\n\n' : '') + `## ${title}\n${add.join('\n')}\n`;
    const start = m.index + m[0].length, rest = body.slice(start), end = rest.search(/^##\s/m), sec = end < 0 ? rest : rest.slice(0, end), tail = end < 0 ? '' : rest.slice(end);
    const kept = sec.replace(/\s*$/, '');
    return fm + body.slice(0, start) + (kept ? kept + '\n' : '\n') + add.join('\n') + '\n' + (tail ? '\n' + tail : '');
  }
  if (!m) return text;
  const start = m.index + m[0].length, rest = body.slice(start), end = rest.search(/^##\s/m), sec = end < 0 ? rest : rest.slice(0, end), tail = end < 0 ? '' : rest.slice(end);
  const lines = sec.split('\n'); for (const l of before.slice(after.length).reverse()) { const i = lines.lastIndexOf(l); if (i >= 0) lines.splice(i, 1); }
  return fm + body.slice(0, start) + lines.join('\n') + tail;
}
function renameRefs(d: Model, from: string, to: string){
  if (from === to) return;
  for (const [k, v] of Object.entries(d.ui)) { if (v === from) d.ui[k] = to; else if (v && typeof v === 'object' && (v as {id?: unknown}).id === from) (v as {id?: unknown}).id = to; }
  // 任务、项目、目标、想法、文献、书籍里引用别的条目的键（单个 id 或 id 数组）
  for (const arr of [d.tasks, d.projects, d.goals, d.ideas, d.literature, d.books] as Partial<Record<RefKey, string | string[] | null>>[][]) for (const x of arr || []) for (const key of ['projectId', 'parentId', 'peopleIds', 'goalIds', 'ideaIds', 'literatureIds', 'projectIds'] as const) {
    if (x[key] === from) x[key] = to; else if (Array.isArray(x[key])) x[key] = x[key].map(y => y === from ? to : y); }
  for (const v of d.savedViews || []) if (v.filter?.id === from) v.filter.id = to;
  if (d.libraryMeta) for (const kind of ['literature', 'book']) { const k = kind + '|' + from; if (k in d.libraryMeta) { d.libraryMeta[kind + '|' + to] = d.libraryMeta[k]; delete d.libraryMeta[k]; } }
}
function filterOut(d: Model, f: SavedViewFilter){
  const t = (arr: Entity[]) => link(fileName(arr.find(x => x.id === f.id)));
  return f.kind === 'project' ? {kind: 'project', project: t(d.projects)} : f.kind === 'person' ? {kind: 'person', person: t(d.people)} : f.kind === 'list' ? {kind: 'list', list: f.id} : {kind: f.kind};
}
