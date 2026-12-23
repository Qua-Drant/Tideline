// 没保存的正文修改：只存在这台设备上（Obsidian 的本机存储），不进笔记、不进 data.json。关掉再打开还在；
// 笔记改名、移动时跟着走；笔记被删了也留着，直到使用者自己处理。
export const DRAFTS_KEY = 'tideline-idea-drafts';
/** before：开始改时的正文，保存时用来比对；text：编辑框里的字；tail：收起来的文末附件；at：最后一次改动的时间；
 *  fresh：还没有笔记的一条（刚记下、没能写成），键不是路径；里面是记下时选的标签和时间 */
export interface IdeaDraft { before: string; text: string; tail: string; at: number; fresh?: {tags: string[]; created: string} }
interface Store { load(key: string): unknown; save(key: string, value: unknown): void }

const isDraft = (v: unknown): v is IdeaDraft => { const x = v as Partial<IdeaDraft> | null; return !!x && typeof x === 'object' && typeof x.before === 'string' && typeof x.text === 'string' && typeof x.tail === 'string' && typeof x.at === 'number' && (x.fresh === undefined || (Array.isArray(x.fresh?.tags) && typeof x.fresh.created === 'string')); };

export function createDrafts(store: Store){
  const movers = new Set<(from: string, to: string) => void>();
  // 每次都从存储里读：开着两个潮线页时，两边看到的是同一份
  const read = (): Map<string, IdeaDraft> => { let raw: unknown = null; try { raw = store.load(DRAFTS_KEY); } catch { /* 读不出来当作没有 */ }
    return new Map(raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw).filter((e): e is [string, IdeaDraft] => isDraft(e[1])) : []); };
  /** 返回有没有存下；存不下时界面要告诉使用者 */
  const write = (all: Map<string, IdeaDraft>): boolean => { try { store.save(DRAFTS_KEY, all.size ? Object.fromEntries(all) : null); return true; } catch { return false; } };
  return {
    all: read,
    get: (path: string): IdeaDraft | null => read().get(path) ?? null,
    set(path: string, draft: IdeaDraft): boolean{ const all = read(); all.set(path, draft); return write(all); },
    drop(path: string): boolean{ const all = read(); return !all.delete(path) || write(all); },
    /** 笔记或它所在的文件夹改了名 */
    move(from: string, to: string): boolean{ const all = read(); let moved = false;
      for (const [p, x] of [...all]) if (p === from || p.startsWith(from + '/')) { all.delete(p); all.set(to + p.slice(from.length), x); moved = true; }
      const ok = !moved || write(all); for (const f of movers) f(from, to); return ok; },
    /** 改名时也告诉开着的编辑框。返回取消登记的函数 */
    onMove(f: (from: string, to: string) => void): () => void{ movers.add(f); return () => { movers.delete(f); }; },
  };
}
export type IdeaDrafts = ReturnType<typeof createDrafts>;
