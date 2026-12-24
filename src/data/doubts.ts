// 可能只写了一半、又说不准的笔记（safe-write.ts 的 doubts）：在页头下面列着，使用者点「知道了」才拿掉（ui/doubt-bar.ts）。
// 只存在这台设备上（Obsidian 的本机存储，每个仓库各一份），关掉潮线再打开还在；不进笔记、不进 data.json。
import type {Writer} from './types.ts';

export const DOUBTS_KEY = 'tideline-doubts';
interface Store { load(key: string): unknown; save(key: string, value: unknown): void }

export function createDoubts(store: Store, writer: Writer){
  /** 每一处写入还没说完的：all 是上次报的几篇，mine 是其中由它列上去的 */
  const told = new Map<object, {all: string[]; mine: string[]}>(), watchers = new Set<() => void>();
  let list: string[] = []; try { const raw = store.load(DOUBTS_KEY); if (Array.isArray(raw)) list = raw.filter((x): x is string => typeof x === 'string'); } catch { /* 读不出来当作没有 */ }
  function set(next: string[]){
    if (JSON.stringify(next) === JSON.stringify(list)) return; list = next;
    try { store.save(DOUBTS_KEY, list.length ? list : null); } catch { /* 存不下：这次打开期间照样列着 */ }
    for (const f of watchers) f();
  }
  return {
    all: (): string[] => [...list],
    /** by 这一处写入现在说不准的几篇，全部报上来。上次报过、这次弄清楚了的撤下去；done 表示不再改口，留着等使用者点 */
    report(by: object, paths: string[], done = false){
      const was = told.get(by) ?? {all: [], mine: []}, fresh = paths.filter(p => !was.all.includes(p) && !list.includes(p)), clear = was.mine.filter(p => !paths.includes(p)); told.delete(by);
      const others = [...told.values()].flatMap(x => x.all); if (!done && paths.length) told.set(by, {all: [...paths], mine: [...was.mine.filter(p => paths.includes(p)), ...fresh]});
      set([...list.filter(p => !clear.includes(p) || others.includes(p)), ...new Set(fresh)]);
    },
    /** 使用者看过了 */
    known(){ set([]); },
    /** 已经不在那里的不再列出来 */
    tidy(){ set(list.filter(p => writer.exists?.(p) !== false)); },
    /** 笔记或它所在的文件夹改了名 */
    move(from: string, to: string){
      const next = (p: string) => p === from || p.startsWith(from + '/') ? to + p.slice(from.length) : p; for (const x of told.values()) { x.all = x.all.map(next); x.mine = x.mine.map(next); }
      set([...new Set(list.map(next))]);
    },
    onChange(f: () => void): () => void{ watchers.add(f); return () => { watchers.delete(f); }; },
  };
}
export type Doubts = ReturnType<typeof createDoubts>;
