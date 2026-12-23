// 没保存的正文修改：只存在这台设备上（Obsidian 的本机存储），不进笔记、不进 data.json。关掉再打开还在；
// 笔记改名、移动时跟着走；笔记被删了也留着，直到使用者自己处理。
export const DRAFTS_KEY = 'tideline-idea-drafts';
/** before：开始改时的正文，保存时用来比对；text：编辑框里的字；tail：收起来的文末附件；at：最后一次改动的时间；
 *  fresh：还没有笔记的一条（刚记下的），键不是路径；里面是记下时选的标签和时间；
 *  to：正要写成哪一篇、写的是什么。写成了、却没来得及删草稿就关掉的，重开时靠它认出来 */
export interface IdeaDraft { before: string; text: string; tail: string; at: number; fresh?: {tags: string[]; created: string}; to?: DraftTarget }
export interface DraftTarget { path: string; created: string; body: string }
interface Store { load(key: string): unknown; save(key: string, value: unknown): void }

const isDraft = (v: unknown): v is IdeaDraft => { const x = v as Partial<IdeaDraft> | null; return !!x && typeof x === 'object' && typeof x.before === 'string' && typeof x.text === 'string' && typeof x.tail === 'string' && typeof x.at === 'number' && (x.fresh === undefined || (Array.isArray(x.fresh?.tags) && typeof x.fresh.created === 'string')) && (x.to === undefined || [x.to?.path, x.to?.created, x.to?.body].every(s => typeof s === 'string')); };

export function createDrafts(store: Store){
  const movers = new Set<(from: string, to: string) => void>();
  // 正在写成笔记的、正开着编辑框的一条，归那个页面管；别的潮线页不把它算作没存的，免得存出两篇。只记在内存里，重开就没有了
  const owners = new Map<string, object>(), waiting = new Map<object, () => void>();
  // 每次都从存储里读：开着两个潮线页时，两边看到的是同一份
  const read = (): Map<string, IdeaDraft> => { let raw: unknown = null; try { raw = store.load(DRAFTS_KEY); } catch { /* 读不出来当作没有 */ }
    return new Map(raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw).filter((e): e is [string, IdeaDraft] => isDraft(e[1])) : []); };
  /** 返回有没有存下；存不下时界面要告诉使用者 */
  const write = (all: Map<string, IdeaDraft>): boolean => { try { store.save(DRAFTS_KEY, all.size ? Object.fromEntries(all) : null); return true; } catch { return false; } };
  return {
    all: read,
    get: (path: string): IdeaDraft | null => read().get(path) ?? null,
    set(path: string, draft: IdeaDraft): boolean{ const all = read(); all.set(path, draft); return write(all); },
    drop(path: string): boolean{ owners.delete(path); const all = read(); return !all.delete(path) || write(all); },
    /** 笔记或它所在的文件夹改了名 */
    move(from: string, to: string): boolean{ const all = read(); let moved = false;
      for (const [p, x] of [...all]) {
        const next = (id: string) => id === from || id.startsWith(from + '/') ? to + id.slice(from.length) : id, aim = x.to && next(x.to.path); if (next(p) === p && aim === x.to?.path) continue;
        all.delete(p); all.set(next(p), x.to ? {...x, to: {...x.to, path: aim!}} : x); moved = true;
      }
      const ok = !moved || write(all); for (const f of movers) f(from, to); return ok; },
    /** 改名时也告诉开着的编辑框。返回取消登记的函数 */
    onMove(f: (from: string, to: string) => void): () => void{ movers.add(f); return () => { movers.delete(f); }; },
    /** 由 by 这个页面管；已经归别的页面时返回 false */
    claim(key: string, by: object): boolean{ if ((owners.get(key) ?? by) !== by) return false; owners.set(key, by); return true; },
    owned: (key: string): boolean => owners.has(key),
    /** 不再管了：草稿还在的话，让别的页面重新看一眼 */
    free(key: string, by: object){ if (owners.get(key) !== by) return; owners.delete(key); if (read().has(key)) for (const [who, look] of waiting) if (who !== by) look(); },
    onFree(by: object, look: () => void): () => void{ waiting.set(by, look); return () => { waiting.delete(by); }; },
  };
}
export type IdeaDrafts = ReturnType<typeof createDrafts>;
