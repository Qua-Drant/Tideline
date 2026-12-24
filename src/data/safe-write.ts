// 写入出错时，笔记可能原样没动，可能只写了一半，也可能其实写全了。这里每次出错都马上看一眼：写全了就算写成；写了一半的放回动笔前的样子，再把错报上去。
// 移走、放回只认一条：现在的内容和出错后亲眼看到的那半份逐字相同。当时没读出来的、现在读不出来的、后来变过的都不碰，宁可多留半份：再写时换个名字，并告诉使用者哪里可能留着（doubts）。
// 当时没读出来的，过后读到的和要写的逐字节相同，才算写成（done），不再写一遍；差一个字节都当没写全，照说不准的处理。给已有的笔记写属性，写完是什么样由 Obsidian 定，证明不了，一律再写一次。
import {newNote, splitFm} from './frontmatter.ts';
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
 *  whole 看现在的内容和要写的是不是逐字节相同，done 是写全了要记的账，redo 是证明不了时要记的账（下次再写一遍）；unread 是现在读不出来，told 是已经告诉过使用者 */
interface Half { left?: string; from?: string; whole?: (cur: string) => boolean; done?: () => void; redo?: () => void; unread?: boolean; told?: boolean }
/** 出错后马上看到的内容，像不像把 base 改到一半：属性块没收尾，或者正文是 base 的正文、它的前面一截。不像的是别人正好放进来的 */
const cutFrom = (now: string, base: string) => { const {fm, body} = splitFm(now); return fm ? splitFm(base).body.startsWith(body) : '---'.startsWith(now.slice(0, 3)); };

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
    if (here(path)) { const cur = await peek(writer, path); if (cur === undefined) { half.redo?.(); return; } if (cur !== half.from) { if (half.done && half.whole?.(cur)) half.done(); else { half.redo?.(); if (!half.told) unsure.add(path); } } }
    halves.delete(path);
  }
  function clash(path: string, e: unknown): never{ halves.delete(path); clashes.add(path); throw e; }

  /** 建一篇。自己留下、看到过的半份可以接着用 */
  async function create(path: string, text: string): Promise<void>{
    const half = halves.get(path), mine = half?.left !== undefined && here(path), fresh = !here(path);
    try {
      if (!(mine && await writer.edit?.(path, cur => { if (cur !== half.left) throw new Error(CLASH); return text; }))) await writer.create(path, text);
      halves.delete(path);
    } catch (e) {
      if (whyOf(e) === CLASH) clash(path, e);
      const now = await peek(writer, path); if (now === text) { halves.delete(path); return; }
      if ((fresh || mine) && here(path)) { if (now === undefined) halves.set(path, {}); else if (text.startsWith(now) || now === half?.left) await undo(path, {left: now}); else unsure.add(path); }
      throw e;
    }
  }
  /** 新建的一篇写全了是什么样。写法和 Obsidian 的对不上时就不相同，宁可多写一篇 */
  const noted = (text: string, fn: (fm: Frontmatter) => void) => (cur: string): boolean => { const fm: Frontmatter = {}; fn(fm); return cur === newNote(fm, splitFm(text).body); };
  return {
    /** 这个路径不能用来新建笔记：已经有了（自己留下、看到过的半份不算），或者上次报过同名 */
    taken(path: string): boolean{ const half = halves.get(path); return clashes.has(path) || (here(path) && (half?.left === undefined || !!half.unread)); },
    /** 上次打开时留在这里的半份，那时看到的是 left：现在还是那样的话，可以接着写，也可以 mend 收走 */
    own(path: string, left: string){ halves.set(path, {left}); },
    /** now 是不是自己留在这里、看到过的那半份 */
    holds: (path: string, now: string | undefined): boolean => now !== undefined && halves.get(path)?.left === now,
    /** 说不准的一篇：看不出写全了没有 */
    unclear: (path: string): boolean => unsure.has(path),
    /** 笔记改了名，说不准的记录跟着走 */
    moved(from: string, to: string){ if (unsure.delete(from)) unsure.add(to); const half = halves.get(from); if (half && halves.delete(from)) halves.set(to, half); },
    /** 当场没收拾好的那几篇 */
    left: (): string[] => [...halves.keys()],
    /** 可能留着半份、又说不准的那几篇；said 为真表示这次告诉使用者了，以后不再说 */
    doubts(said = false): string[]{
      const open = [...halves].filter(([p, x]) => !x.told && here(p) && (x.left === undefined || x.unread)), out = [...new Set([...unsure, ...open.map(([p]) => p)])];
      if (said) { unsure.clear(); for (const [, x] of open) x.told = true; } return out;
    },
    mend,
    /** 以前没写成的那几次不再当作现在要写的：过后读到其实写全了，也只说明在哪一篇 */
    disown(): void{ for (const half of halves.values()) half.done = undefined; },
    /** 新建一篇，连属性一起写成才算。reuse：没写成时只退回刚建好的样子，下次接着用；不再写了由 mend 收走 */
    async make(path: string, text: string, fn: (fm: Frontmatter) => void, done?: () => void, reuse = false){
      let mine = false; await create(path, text);
      const cur = await peek(writer, path); if (cur !== undefined && cur !== text) clash(path, new Error(CLASH)); // 挡住同步落入的无属性块纯文本笔记（即使 create 未抛错）
      try { await writer.frontmatter(path, fm => { if (Object.keys(fm).length) throw new Error(CLASH); mine = true; fn(fm); }); } // 刚建的没有属性；有的是正好同步进来的同名笔记
      catch (e) {
        if (whyOf(e) === CLASH) clash(path, e);
        if (here(path)) { const now = await peek(writer, path); if (now === undefined) halves.set(path, {whole: noted(text, fn), done}); else if (now !== text && !(cutFrom(now, text) && (mine || !splitFm(now).fm))) unsure.add(path); else if (!reuse) await undo(path, {left: now});
          else { const half = {left: now}; halves.set(path, half); if (now !== text) await restore(path, half, text).catch(() => undefined); if (!halves.has(path)) halves.set(path, {left: text}); } }
        throw e;
      }
    },
    /** 给已有的笔记写属性。写没写进去证明不了时记 redo */
    async props(path: string, fn: (fm: Frontmatter) => void, redo?: () => void){
      const half = halves.get(path); if (half?.left !== undefined) { await restore(path, half); if (halves.has(path)) throw new Error('这一篇现在读不出来'); }
      const from = await peek(writer, path); let ran = false;
      try { await writer.frontmatter(path, fm => { ran = true; fn(fm); }); }
      catch (e) {
        if (ran && here(path)) { const now = await peek(writer, path);
          if (now === undefined) halves.set(path, {from, redo}); else if (now !== from) { if (from !== undefined && cutFrom(now, from)) await undo(path, {left: now, from}); else unsure.add(path); } }
        throw e;
      }
    },
    /** 改正文：fn 从动笔前的全文算出新的全文。原来没有这篇就先按 init 建 */
    async body(path: string, fn: (text: string) => string, init = '', done?: () => void){
      const had = here(path), half = halves.get(path); let was: string | undefined, back: string | undefined, to: string | undefined;
      // 上次写进去了什么，有时到这里才看得到：和动笔前的不一样就告诉使用者，下面会换掉那条记录
      const seen = (s: string) => { if (half && half.left === undefined && !half.told && s !== half.from) unsure.add(path); };
      try { await writer.body(path, s => { seen(s); const again = half?.left === s; was = s; back = again ? half.from : had || s !== init ? s : undefined; to = fn(again ? half.from ?? init : s); return to; }, init); halves.delete(path); }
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
