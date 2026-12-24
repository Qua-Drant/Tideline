// 写入出错时，笔记可能原样没动，可能只写了一半，也可能其实写全了。这里每次出错都马上看一眼：写全了就算写成；写了一半的放回动笔前的样子，再把错报上去。
// 所以报了错就等于没写，再写一次不会多出一份。当场放不回去的（磁盘还没好）记在 halves 里，下次写这一篇时从动笔前的样子写起；那时内容又变过的是别人写的，不动它。
import {splitFm} from './frontmatter.ts';
import type {Frontmatter, Writer} from './types.ts';

export const CLASH = '同名的笔记已经在那里了';
/** 没写成的原因，给使用者看 */
export function whyOf(e: unknown): string{
  const raw = e instanceof Error ? e.message : String(e);
  return (e as {code?: unknown} | null)?.code === 'EEXIST' || /already exists|\bEEXIST\b|已存在/i.test(raw) ? CLASH : raw || '写入出错';
}
/** 笔记现在的全文；没有这篇、读不出来都是 undefined */
export async function peek(writer: Writer, path: string): Promise<string | undefined>{
  let now: string | undefined; await writer.edit?.(path, cur => { now = cur; throw new Error('只看一眼，不写'); }).catch(() => undefined); return now;
}

/** left 是出错后看到的全文，当时读不出来就没有；from 是动笔前的全文，原来没有这篇就没有；to 是要写成的全文，说不准的没有 */
interface Half { left?: string; from?: string; to?: string }
/** 现在的内容是不是自己留下的那半份。当时没读出来的（盘掉线了）按样子认：是要写的那篇的开头；写属性时断掉的，属性块没收尾，或者正文少了后面一截。原来没有这篇的，正文是全的也算 */
function ours(cur: string, {left, from, to}: Half): boolean{
  if (left !== undefined) return cur === left; if (cur === from) return false; if (to?.startsWith(cur)) return true; if (to !== undefined && from !== undefined) return false;
  const {fm, body} = splitFm(cur), whole = splitFm(from ?? to).body; return !fm ? '---'.startsWith(cur.slice(0, 3)) : whole.startsWith(body) && (from === undefined || body !== whole);
}

export function createSafeWrite(writer: Writer){
  const halves = new Map<string, Half>(), clashes = new Set<string>(), here = (path: string) => !!writer.exists?.(path);
  async function restore(path: string, half: Half){
    if (half.from !== undefined) await writer.edit?.(path, cur => ours(cur, half) ? half.from! : cur); else { const cur = await peek(writer, path); if (cur === undefined || ours(cur, half)) await writer.trash(path); }
    halves.delete(path);
  }
  /** 记下留在那里的半份，马上试着放回去；放不回去就留着记录 */
  async function undo(path: string, half: Half){ halves.set(path, half); await restore(path, half).catch(() => undefined); }

  async function create(path: string, text: string): Promise<void>{
    const half = halves.get(path), mine = half && here(path), fresh = !here(path);
    try {
      if (!(mine && await writer.edit?.(path, cur => { if (!ours(cur, half)) throw new Error(CLASH); return text; }))) await writer.create(path, text);
      halves.delete(path);
    } catch (e) {
      if (whyOf(e) === CLASH) { halves.delete(path); clashes.add(path); throw e; }
      const now = await peek(writer, path); if (now === text) { halves.delete(path); return; }
      if ((fresh || mine) && here(path) && (now === undefined || text.startsWith(now))) await undo(path, {left: now, to: text});
      throw e;
    }
  }
  return {
    /** 这个路径不能用来新建笔记：已经有了（自己留下的半份不算），或者上次报过同名 */
    taken: (path: string): boolean => clashes.has(path) || (here(path) && !halves.has(path)),
    /** 当场没放回去的那几篇 */
    left: (): string[] => [...halves.keys()],
    /** 这一篇上次没放回去的话，再放一次；还放不回去就报错 */
    async mend(path: string){ const half = halves.get(path); if (half) await restore(path, half); },
    create,
    /** 新建一篇，连属性一起写成才算 */
    async make(path: string, text: string, fn: (fm: Frontmatter) => void){
      await create(path, text);
      try { await writer.frontmatter(path, fn); } catch (e) { if (here(path)) await undo(path, {left: await peek(writer, path), to: text}); throw e; }
    },
    /** 给已有的笔记写属性 */
    async props(path: string, fn: (fm: Frontmatter) => void){
      const half = halves.get(path); if (half) await restore(path, half);
      const from = await peek(writer, path);
      try { await writer.frontmatter(path, fn); } catch (e) { const now = await peek(writer, path); if (from !== undefined && now !== from && here(path)) await undo(path, {left: now, from}); throw e; }
    },
    /** 改正文：fn 从动笔前的全文算出新的全文 */
    async body(path: string, fn: (text: string) => string, init = ''){
      const had = here(path), half = halves.get(path); let from: string | undefined, to: string | undefined;
      try { await writer.body(path, s => { from = half && ours(s, half) ? half.from ?? init : s; to = fn(from); return to; }, init); halves.delete(path); }
      catch (e) {
        const now = await peek(writer, path), back = half ? half.from : had ? from : undefined;
        if (now !== undefined && now === to) { halves.delete(path); return; }
        if (now === undefined) { if (here(path) && (to !== undefined || !had)) halves.set(path, {from: back, to: to ?? init}); } // 读不出来：下次再认
        else if (had ? now !== from && to?.startsWith(now) : (to ?? init).startsWith(now)) await undo(path, {left: now, from: back});
        throw e;
      }
    },
  };
}
