// 写入出错时，笔记可能原样没动，可能只写了一半，也可能其实写全了。这里每次出错都马上看一眼：写全了就算写成；写了一半的放回动笔前的样子，再把错报上去。
// 移走、放回只认一条：现在的内容和出错后亲眼看到的那半份逐字相同。当时没读出来的、现在读不出来的、后来变过的都不碰，宁可多留半份：再写时换个名字，并告诉使用者哪里可能留着（doubts）。
// 当时没读出来的，过后读到的正好已经写全，就算写成（done），不再写一遍。
import {splitFm} from './frontmatter.ts';
import type {Frontmatter, Writer} from './types.ts';

export const CLASH = '同名的笔记已经在那里了';
const LOOK = '只看一眼，不写';
/** 没写成的原因，给使用者看 */
export function whyOf(e: unknown): string{
  const raw = e instanceof Error ? e.message : String(e);
  return (e as {code?: unknown} | null)?.code === 'EEXIST' || /already exists|\bEEXIST\b|已存在/i.test(raw) ? CLASH : raw || '写入出错';
}
/** 说不准的几篇，给使用者看；没有就是空的 */
export const doubtText = (paths: string[]): string => paths.length ? paths.map(p => `「${p}」`).join('、') + '可能只写了一半，请打开看一眼' : '';
/** 笔记现在的全文；没有这篇、读不出来都是 undefined */
export async function peek(writer: Writer, path: string): Promise<string | undefined>{
  let now: string | undefined; await writer.edit?.(path, cur => { now = cur; throw new Error(LOOK); }).catch(() => undefined); return now;
}

/** 没收拾好的一篇。left 是出错后看到的全文，当时没读出来就没有；from 是动笔前的全文，原来没有这篇就没有。
 *  whole 看现在的内容是不是已经写全，done 是写全了要记的账；unread 是现在读不出来，told 是已经告诉过使用者 */
interface Half { left?: string; from?: string; whole?: (cur: string) => boolean; done?: () => void; unread?: boolean; told?: boolean }
/** 出错后马上看到的内容，像不像把 base 改到一半：属性块没收尾，或者正文是 base 的正文、它的前面一截。不像的是别人正好放进来的 */
const cutFrom = (now: string, base: string) => { const {fm, body} = splitFm(now); return fm ? splitFm(base).body.startsWith(body) : '---'.startsWith(now.slice(0, 3)); };

/** 属性块读成键和值，只认一行一个值、一行一项的写法（潮线自己写的都是这样）；有别的写法就说不准，返回 null */
function flat(fm: string): Record<string, string | string[]> | null{
  const out: Record<string, string | string[]> = {}; let key = '';
  for (const line of fm.split(/\r?\n/).slice(1, -2)) {
    const item = /^\s*- (.*)$/.exec(line), pair = /^([^\s:#"'[{-][^:]*):(?: (.*))?$/.exec(line), raw = (item?.[1] ?? pair?.[2] ?? '').trim(); let v = raw;
    if (!item && !pair) return null; if (/^[[{|>&*!%@`#-]|: | #/.test(raw.replace(/^(["']).*\1$/, ''))) return null;
    if (/^".*"$/.test(raw)) { try { v = String(JSON.parse(raw)); } catch { return null; } } else if (/^'.*'$/.test(raw)) v = raw.slice(1, -1).replaceAll("''", "'");
    if (pair) out[key = pair[1]] = v; else if (!key || (out[key] && !Array.isArray(out[key]))) return null; else out[key] = [...(out[key] || []), v];
  }
  return out;
}
/** 是不是已经写全：正文和 base 的一样，属性正好是在 base 上改好的样子。只看内容，不经过写入接口 */
const full = (base: string | undefined, fn: (fm: Frontmatter) => void) => (cur: string): boolean => {
  const now = splitFm(cur), old = splitFm(base), have = flat(now.fm), want: Frontmatter | null = flat(old.fm), text = (fm: Frontmatter) => JSON.stringify(Object.keys(fm).sort().map(k => [k, Array.isArray(fm[k]) ? fm[k].map(String) : String(fm[k])]));
  if (base === undefined || !have || !want || now.body !== old.body) return false; fn(want); return text(have) === text(want);
};

export function createSafeWrite(writer: Writer){
  const halves = new Map<string, Half>(), clashes = new Set<string>(), unsure = new Set<string>(), here = (path: string) => !!writer.exists?.(path);
  /** 看到过的那半份换成 text（没有就移到回收站）：还是那样才动，变过的不动，读不出来的先记着 */
  async function restore(path: string, half: Half, text = half.from){
    let cur: string | undefined;
    if (text === undefined) { cur = await peek(writer, path); if (cur !== undefined && cur === half.left) await writer.trash(path); }
    else await writer.edit?.(path, now => { cur = now; if (now !== half.left) throw new Error(LOOK); return text; }).catch(async e => { if (cur === undefined || cur !== half.left) return; const left = await peek(writer, path); half.left = left !== undefined && (left === cur || text.startsWith(left)) ? left : undefined; throw e; }); // 放回时又写坏了：记下新留下的样子
    half.unread = cur === undefined; if (!half.unread || !here(path)) halves.delete(path);
  }
  /** 记下留在那里的半份，马上试着放回去；放不回去就留着记录 */
  async function undo(path: string, half: Half){ halves.set(path, half); await restore(path, half).catch(() => undefined); }
  /** 上次没收拾好的一篇，再收拾一次；reuse 表示还要接着写它，先不移走。当时没读出来的只看不动：没写进去的不用管，写全了的记账，别的告诉使用者 */
  async function mend(path: string, reuse = false){
    const half = halves.get(path); if (!half) return;
    if (half.left !== undefined) { if (!reuse) return restore(path, half); const cur = await peek(writer, path); half.unread = cur === undefined; if (!here(path) || (cur !== undefined && cur !== half.left)) halves.delete(path); return; }
    if (here(path)) { const cur = await peek(writer, path); if (cur === undefined) return; if (cur !== half.from) { if (half.whole?.(cur)) half.done?.(); else if (!half.told) unsure.add(path); } }
    halves.delete(path);
  }
  function clash(path: string, e: unknown): never{ halves.delete(path); clashes.add(path); throw e; }

  /** 建一篇。自己留下、看到过的半份可以接着用 */
  async function create(path: string, text: string): Promise<void>{
    const half = halves.get(path), mine = half?.left !== undefined && here(path), fresh = !here(path);
    try {
      if (!(mine && half.left !== text && await writer.edit?.(path, cur => { if (cur !== half.left) throw new Error(CLASH); return text; }))) await writer.create(path, text);
      halves.delete(path);
    } catch (e) {
      if (whyOf(e) === CLASH) clash(path, e);
      const now = await peek(writer, path); if (now === text) { halves.delete(path); return; }
      if ((fresh || mine) && here(path)) { if (now === undefined) halves.set(path, {}); else if (text.startsWith(now) || now === half?.left) await undo(path, {left: now}); else unsure.add(path); }
      throw e;
    }
  }
  return {
    /** 这个路径不能用来新建笔记：已经有了（自己留下、看到过的半份不算），或者上次报过同名 */
    taken(path: string): boolean{ const half = halves.get(path); return clashes.has(path) || (here(path) && (half?.left === undefined || !!half.unread)); },
    /** 当场没收拾好的那几篇 */
    left: (): string[] => [...halves.keys()],
    /** 可能留着半份、又说不准的那几篇；said 为真表示这次告诉使用者了，以后不再说 */
    doubts(said = false): string[]{
      const open = [...halves].filter(([p, x]) => !x.told && here(p) && (x.left === undefined || x.unread)), out = [...new Set([...unsure, ...open.map(([p]) => p)])];
      if (said) { unsure.clear(); for (const [, x] of open) x.told = true; } return out;
    },
    mend,
    /** 新建一篇，连属性一起写成才算。reuse：没写成时只退回刚建好的样子，下次接着用；不再写了由 mend 收走 */
    async make(path: string, text: string, fn: (fm: Frontmatter) => void, done?: () => void, reuse = false){
      let mine = false; await create(path, text);
      try { await writer.frontmatter(path, fm => { if (Object.keys(fm).length) throw new Error(CLASH); mine = true; fn(fm); }); } // 刚建的没有属性；有的是正好同步进来的同名笔记
      catch (e) {
        if (whyOf(e) === CLASH) clash(path, e);
        if (here(path)) { const now = await peek(writer, path); if (now === undefined) halves.set(path, {whole: full(text, fn), done}); else if (now !== text && !(cutFrom(now, text) && (mine || !splitFm(now).fm))) unsure.add(path); else if (!reuse) await undo(path, {left: now});
          else { const half = {left: now}; halves.set(path, half); if (now !== text) await restore(path, half, text).catch(() => undefined); if (!halves.has(path)) halves.set(path, {left: text}); } }
        throw e;
      }
    },
    /** 给已有的笔记写属性 */
    async props(path: string, fn: (fm: Frontmatter) => void, done?: () => void){
      const half = halves.get(path); if (half?.left !== undefined) { await restore(path, half); if (halves.has(path)) throw new Error('这一篇现在读不出来'); }
      const from = await peek(writer, path); let ran = false;
      try { await writer.frontmatter(path, fm => { ran = true; fn(fm); }); }
      catch (e) {
        if (ran && here(path)) { const now = await peek(writer, path);
          if (now === undefined) halves.set(path, {from, whole: full(from, fn), done}); else if (now !== from) { if (from !== undefined && cutFrom(now, from)) await undo(path, {left: now, from}); else unsure.add(path); } }
        throw e;
      }
    },
    /** 改正文：fn 从动笔前的全文算出新的全文。原来没有这篇就先按 init 建 */
    async body(path: string, fn: (text: string) => string, init = '', done?: () => void){
      const had = here(path), half = halves.get(path); let was: string | undefined, back: string | undefined, to: string | undefined;
      try { await writer.body(path, s => { const again = half?.left === s; was = s; back = again ? half.from : had || s !== init ? s : undefined; to = fn(again ? half.from ?? init : s); return to; }, init); halves.delete(path); }
      catch (e) {
        if (!here(path) || (had && to === undefined)) throw e; // 没建出来，或者还没读到就出错了：什么都没写
        const now = await peek(writer, path); if (now !== undefined && now === to) { halves.delete(path); return; }
        if (now === undefined) halves.set(path, {from: back ?? init, whole: cur => cur === to, done});
        else if (now !== half?.left && (now !== was || back === undefined)) { if (now === init || (to ?? init).startsWith(now)) await undo(path, {left: now, from: back}); else unsure.add(path); }
        throw e;
      }
    },
  };
}
