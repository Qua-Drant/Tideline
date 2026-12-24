// 还没写成笔记的新条目（任务、项目、人物、目标）：动笔之前把整条存在这台设备上（Obsidian 的本机存储，每个仓库各一份），写成了才删；不进笔记、不进 data.json。
// 没写成就关掉的，重开时由 ui/unwritten.ts 列出来，使用者点「写入」才写，不自动补写。
import {FOLDERS, linkName} from './index.ts';
import {splitFm} from './frontmatter.ts';
import {applyFm, BLANK, bodyText, cleanName, fits, newBody} from './persist.ts';
import type {BodyParts} from './persist.ts';
import {CLASH, createSafeWrite, peek, whyOf} from './safe-write.ts';
import type {Frontmatter, Writer} from './types.ts';

export const UNWRITTEN_KEY = 'tideline-unwritten';
export type NewKind = 'goals' | 'people' | 'projects' | 'tasks';
/** 一条还没写成的。fm、body 是要写的属性和正文，和平常写回时算出来的一样；at 是记下的时刻。
 *  to：属性里的链接各指向谁（和 fm 里的次序一样），是另一条的键（它也还没写成）或者笔记的路径；
 *  path：正要写成哪一篇，动笔时那里没有别的笔记；left：没写成时留在那里的内容 */
export interface Unwritten { kind: NewKind; title: string; at: string; fm: Frontmatter; body: BodyParts; to?: Record<string, string[]>; path?: string; left?: string }
/** 列出来时要知道的：写入会存成哪一篇，那里已经有同名的笔记时 clash 为真；needs 是要先写的几条；doubt 是上次可能写了一半、说不准的那一篇 */
export interface Plan { path: string; clash: boolean; needs: string[]; doubt?: string }
export type Landed = {state: 'written'; paths: string[]} | {state: 'failed'; why: string};
interface Store { load(key: string): unknown; save(key: string, value: unknown): void }

const FOLDER: Record<NewKind, string> = {goals: FOLDERS.goals, people: FOLDERS.people, projects: FOLDERS.projects, tasks: FOLDERS.tasks};
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
const isBody = (v: unknown): v is BodyParts => isObject(v) && (v.all === undefined || typeof v.all === 'string') && (v.lead === undefined || typeof v.lead === 'string')
  && (v.sections === undefined || (isObject(v.sections) && Object.values(v.sections).every(x => typeof x === 'string')))
  && (v.log === undefined || (isObject(v.log) && Object.values(v.log).every(isStrings)));
const isUnwritten = (v: unknown): v is Unwritten => isObject(v) && typeof v.kind === 'string' && Object.hasOwn(FOLDER, v.kind) && typeof v.title === 'string' && typeof v.at === 'string' && isObject(v.fm) && isBody(v.body)
  && (v.to === undefined || (isObject(v.to) && Object.values(v.to).every(isStrings))) && [v.path, v.left].every(s => s === undefined || typeof s === 'string');
const baseOf = (path: string) => path.split('/').pop()!.replace(/\.md$/, '');
/** 属性是不是一样：不看键的先后 */
const sorted = (v: unknown): unknown => v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.map(sorted) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
/** parse 读属性块（Obsidian 的 parseYaml） */
export function createUnwritten(store: Store, writer: Writer, parse: (yaml: string) => unknown){
  // 正在写的一条归那个潮线页管，不算没写成的；只记在内存里，重开就没有了
  const owners = new Map<string, object>(), landing = new Map<string, number>(), watchers = new Set<() => void>(), safe = createSafeWrite(writer), here = (path: string) => !!writer.exists?.(path);
  let queue: Promise<unknown> = Promise.resolve();
  const read = (): Map<string, Unwritten> => { let raw: unknown = null; try { raw = store.load(UNWRITTEN_KEY); } catch { /* 读不出来当作没有 */ }
    return new Map(isObject(raw) ? Object.entries(raw).filter((e): e is [string, Unwritten] => isUnwritten(e[1])) : []); };
  /** 返回有没有存下 */
  const write = (all: Map<string, Unwritten>): boolean => { try { store.save(UNWRITTEN_KEY, all.size ? Object.fromEntries(all) : null); return true; } catch { return false; } };
  const tell = () => { for (const f of watchers) f(); };
  const put = (key: string, x: Unwritten) => { const all = read(); all.set(key, x); return write(all); };
  /** 不用再留着了。写成了的带上路径：别的几条里指向它的链接跟着换成这篇笔记 */
  function forget(key: string, path?: string){
    owners.delete(key); const all = read(); if (!all.delete(key)) return;
    if (path) for (const [k, x] of all) if (x.to && Object.values(x.to).some(l => l.includes(key))) all.set(k, {...x, to: Object.fromEntries(Object.entries(x.to).map(([f, l]) => [f, l.map(t => t === key ? path : t)]))});
    write(all); tell();
  }
  /** 要写的属性：链接照现在的样子写。指向的那条已经丢弃的，不写这个链接 */
  function wanted(x: Unwritten, all: Map<string, Unwritten>): Frontmatter{
    const raw = {...x.fm}, fm: Frontmatter = {};
    for (const [k, ids] of Object.entries(x.to ?? {})) {
      const list = Array.isArray(raw[k]) ? raw[k] as unknown[] : [raw[k]], out = list.flatMap((t, i) => { const id = ids[i]; return !id ? [t] : !id.includes('/') ? all.has(id) ? [t] : [] : here(id) && linkName(t) !== baseOf(id) ? [`[[${baseOf(id)}]]`] : [t]; });
      raw[k] = Array.isArray(raw[k]) ? out : out[0] ?? null;
    }
    applyFm(fm, raw, {}); return fm;
  }
  /** 上次正要写的那一篇现在怎么样：没有；写全了；是没写成时看到的那半份，逐字相同；说不准（含现在读不出来的），不碰它。
   *  写全了：属性块收了尾、每一项都和要写的相同，不多不少（怎么排版由 Obsidian 定，所以读出来比）；正文逐字节相同 */
  async function look(x: Unwritten, all: Map<string, Unwritten>): Promise<'none' | 'whole' | 'half' | 'unsure'>{
    if (!x.path || !here(x.path)) return 'none';
    const cur = await peek(writer, x.path); if (cur === undefined) return 'unsure'; if (cur === x.left) return 'half';
    const {fm, body} = splitFm(cur); let have: unknown; try { have = parse(fm.replace(/^---[ \t]*\r?\n|---[ \t]*\r?\n?$/g, '')) ?? {}; } catch { return 'unsure'; }
    return fm.endsWith('\n') && !fm.includes('\r') && body === await bodyText(x.body) && same(have, wanted(x, all)) ? 'whole' : 'unsure';
  }
  const named = (x: Unwritten) => !!x.path && fits(x.path, x.title);
  /** 找一个能用的名字 */
  const freeFrom = (x: Unwritten): string => { const base = `${FOLDER[x.kind]}/${cleanName(x.title)}`; let path = base + '.md', n = 2; while (safe.taken(path)) path = `${base} ${n++}.md`; return path; };
  /** 要先写的几条（它的链接指向的、也还没写成的），连同它自己，排好先后 */
  function chain(key: string, all: Map<string, Unwritten>, seen = new Set<string>()): string[]{
    const x = all.get(key); if (!x || seen.has(key)) return []; seen.add(key);
    return [...Object.values(x.to ?? {}).flat().flatMap(k => k.includes('/') ? [] : chain(k, all, seen)), key];
  }
  /** 写一条，返回写成的路径。上次那一篇说不准的，另写以前先交给 doubt：这次写成写不成，都要告诉使用者 */
  async function one(key: string, doubt: (path: string) => void): Promise<string>{
    const all = read(), x = all.get(key)!, want = wanted(x, all), seen = await look(x, all);
    if (seen === 'whole') { forget(key, x.path); return x.path!; }
    if (seen === 'unsure') doubt(x.path!); if (seen === 'half') { safe.own(x.path!, x.left!); if (!named(x)) await safe.mend(x.path!); } // 没写成以后又改过标题的，换成新标题重写
    for (let path = named(x) && !safe.taken(x.path!) ? x.path! : freeFrom(x), tries = 0; ; path = freeFrom(x)) {
      put(key, {...x, path, left: undefined}); let left: string | undefined, made = false;
      try { await safe.make(path, BLANK, fm => applyFm(fm, want, {})); made = true; await newBody(writer, safe, path, x.body, now => { left = now; }); forget(key, path); return path; }
      catch (e) {
        if (whyOf(e) === CLASH && tries++ < 20) continue;
        if (!made) { const now = await peek(writer, path); if (safe.holds(path, now)) left = now; } put(key, here(path) ? {...x, path, left} : x); throw e;
      }
    }
  }
  /** 一条一条排着做：连点两下、两个潮线页各点一下，都只写一份 */
  const inLine = <T>(run: () => Promise<T>): Promise<T> => { const next = queue.then(run, run); queue = next.catch(() => undefined); return next; };
  const open = (key: string) => !owners.has(key);
  return {
    /** 没写成、又不在别的页面手里的 */
    all: (): [string, Unwritten][] => [...read()].filter(([k]) => open(k)),
    get: (key: string): Unwritten | null => read().get(key) ?? null,
    /** 存下（或更新）by 这个页面新建的一条；存不下时返回 false */
    put(key: string, x: Unwritten, by: object): boolean{ owners.set(key, by); return put(key, x); },
    /** 写成了（带上路径），或者使用者自己撤掉了 */
    drop: forget,
    /** 这个页面关了：它手里没写成的，列出来 */
    free(by: object){ for (const [k, who] of [...owners]) if (who === by) owners.delete(k); tell(); },
    busy: (key: string): boolean => (landing.get(key) ?? 0) > 0,
    onChange(f: () => void): () => void{ watchers.add(f); return () => { watchers.delete(f); }; },
    /** 上次其实写成了、没来得及删的，不再列出来 */
    tidy: () => inLine(async () => { for (const [k, x] of read()) if (open(k) && x.path && await look(x, read()) === 'whole') forget(k, x.path); }),
    async plan(key: string): Promise<Plan | null>{ const all = read(), x = all.get(key); if (!x) return null;
      const seen = await look(x, all), path = named(x) && seen !== 'unsure' ? x.path! : freeFrom(x); return {path, clash: baseOf(path) !== cleanName(x.title), needs: chain(key, all).slice(0, -1), ...(seen === 'unsure' ? {doubt: x.path!} : null)}; },
    /** 写入一条；它指向的项目、人物、目标、上级任务也没写成的，先写那几条，链接才对。正在写的再点不算。可能留着半份、又说不准的那几篇交给 doubt */
    async land(key: string, doubt: (path: string) => void): Promise<Landed | null>{
      const all = read(); if ((landing.get(key) ?? 0) > 0 || !open(key) || !all.has(key)) return null;
      const keys = chain(key, all); for (const k of keys) landing.set(k, (landing.get(k) ?? 0) + 1); tell();
      return inLine(async (): Promise<Landed | null> => { const paths: string[] = []; let at = key;
        try { for (at of chain(key, read())) paths.push(await one(at, doubt)); return paths.length ? {state: 'written', paths} : null; }
        catch (e) { console.error('[潮线] 没写成的再写一次，又没写成', e); const x = read().get(at); return {state: 'failed', why: (at === key || !x ? '' : `要先写「${x.title || '未命名'}」：`) + whyOf(e)}; }
      }).finally(() => { for (const k of keys) { const n = (landing.get(k) ?? 1) - 1; if (n > 0) landing.set(k, n); else landing.delete(k); } tell(); });
    },
    /** 丢弃一条：上次留下的半份，还是没写成时看到的那样才移到回收站；别的都不动，返回可能留着半份的那一篇 */
    discard: (key: string): Promise<string[]> => inLine(async () => { const all = read(), x = all.get(key); if (!x || !open(key)) return [];
      const seen = await look(x, all); if (seen === 'half') { safe.own(x.path!, x.left!); await safe.mend(x.path!).catch(() => undefined); }
      forget(key); return seen === 'unsure' || (seen === 'half' && here(x.path!)) ? [x.path!] : []; }),
    /** 笔记或它所在的文件夹改了名 */
    move(from: string, to: string){ const all = read(), next = (p: string) => p === from || p.startsWith(from + '/') ? to + p.slice(from.length) : p; let moved = false;
      for (const [k, x] of all) { const y = {...x, ...(x.path ? {path: next(x.path)} : null), ...(x.to ? {to: Object.fromEntries(Object.entries(x.to).map(([f, l]) => [f, l.map(next)]))} : null)}; if (JSON.stringify(y) !== JSON.stringify(x)) { all.set(k, y); moved = true; } }
      if (moved) write(all); },
  };
}
export type UnwrittenStore = ReturnType<typeof createUnwritten>;
