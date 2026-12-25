// 可能只写了一半、又说不准的笔记（safe-write.ts 的 doubts）：在页头下面列着，使用者点「知道了」才拿掉（ui/doubt-bar.ts）。
// 只存在这台设备上（Obsidian 的本机存储，每个仓库各一份），关掉潮线再打开还在；不进笔记、不进 data.json。
import type {Writer} from './types.ts';

export const DOUBTS_KEY = 'tideline-doubts';
interface Store { load(key: string): unknown; save(key: string, value: unknown): void }

export function createDoubts(store: Store, writer: Writer){
  /** 每一处写入上次报的几篇；auto 是仅由未说完的写入列上去、各处都弄清楚后可自动撤下的 */
  const told = new Map<object, string[]>(), auto = new Set<string>(), watchers = new Set<() => void>();
  let list: string[] = []; try { const raw = store.load(DOUBTS_KEY); if (Array.isArray(raw)) list = raw.filter((x): x is string => typeof x === 'string'); } catch { /* 读不出来当作没有 */ }
  function set(next: string[]){
    if (JSON.stringify(next) === JSON.stringify(list)) return; list = next;
    try { store.save(DOUBTS_KEY, list.length ? list : null); } catch { /* 存不下：这次打开期间照样列着 */ }
    for (const f of watchers) f();
  }
  return {
    all: (): string[] => [...list],
    /** by 这一处写入现在说不准的几篇，全部报上来。上次报过、各处都弄清楚了的撤下去；done 表示不再改口，留着等使用者点 */
    report(by: object, paths: string[], done = false){
      const was = told.get(by) ?? [], fresh = paths.filter(p => !was.includes(p) && !list.includes(p)), dropped = was.filter(p => !paths.includes(p)); told.delete(by);
      if (done) { for (const p of paths) auto.delete(p); } else { for (const p of fresh) auto.add(p); if (paths.length) told.set(by, [...paths]); }
      const active = new Set([...told.values()].flat()), clear = dropped.filter(p => auto.has(p) && !active.has(p)); for (const p of clear) auto.delete(p);
      set([...list.filter(p => !clear.includes(p)), ...new Set(fresh)]);
    },
    /** 使用者看过了 */
    known(){ auto.clear(); set([]); },
    /** 已经不在那里的不再列出来；gone 是刚删除的路径（含文件夹前缀） */
    tidy(gone?: string){
      const keep = (p: string) => (!gone || (p !== gone && !p.startsWith(gone + '/'))) && writer.exists?.(p) !== false;
      for (const p of [...auto]) if (!keep(p)) auto.delete(p);
      set(list.filter(keep));
    },
    /** 笔记或它所在的文件夹改了名 */
    move(from: string, to: string){
      const next = (p: string) => p === from || p.startsWith(from + '/') ? to + p.slice(from.length) : p;
      for (const [k, xs] of told) told.set(k, xs.map(next));
      const moved = [...auto].map(next); auto.clear(); for (const p of moved) auto.add(p);
      set([...new Set(list.map(next))]);
    },
    onChange(f: () => void): () => void{ watchers.add(f); return () => { watchers.delete(f); }; },
  };
}
export type Doubts = ReturnType<typeof createDoubts>;
