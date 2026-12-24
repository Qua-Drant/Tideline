// 想法卡片里的附件：图片最多露四张，点开放大、左右翻；录音和其他文件是一个链接。
// 附件只从仓库里取（idea-text.ts 已经挡掉仓库外的路径和远程图片），打不开时写明，不留空框。
import {HOST} from '../host.ts';
import {h, setNodes, replaceWithNodes} from '../draw/dom.ts';
import {fileLink} from './idea-text.ts';
import type {IdeaTextHooks, Media} from './idea-text.ts';
import type {CompassView} from '../view.ts';

const SHOWN = 4;

export function createIdeaMedia(view: CompassView){
  const $ = (s: string) => HOST.querySelector(s) as HTMLElement | null, photoBox = () => $('#idea-photo');
  const pictures = new Map<string, Media[]>(); // 每张卡片里的图片，按出现的先后
  let shown: {id: string; n: number} | null = null;

  /** 画一张卡片的正文要用的 */
  function hooks(id: string): Required<IdeaTextHooks>{
    const list: Media[] = []; pictures.set(id, list);
    return {src: path => view.plugin.media?.(path, id)?.src ?? null, media: group => {
      const pics = group.filter(m => m.kind === 'image' && m.src), from = list.length; list.push(...pics);
      return [pics.length ? photos(id, pics, from) : null, group.filter(m => !pics.includes(m)).map(m => !m.src ? h('p', {class: 'idea-media-missing'}, '找不到附件：' + m.name) : h('p', null, fileLink(m)))];
    }};
  }
  const photos = (id: string, pics: Media[], from: number) => h('div', {class: 'idea-photos', 'data-n': Math.min(SHOWN, pics.length)}, pics.slice(0, SHOWN).map((m, k) =>
    h('button', {type: 'button', 'data-photo': from + k, 'data-fk': `ph${from + k}:${id}`, 'aria-label': `放大图片 ${k + 1}，共 ${pics.length} 张${m.alt ? '：' + m.alt : ''}`},
      h('img', {src: m.src, alt: m.alt, loading: 'lazy', decoding: 'async', draggable: 'false'}), k === SHOWN - 1 && pics.length > SHOWN ? h('span', {class: 'idea-photo-more', 'aria-hidden': 'true'}, `还有 ${pics.length - SHOWN} 张`) : null)));
  // 图片的加载失败事件不冒泡，在捕获阶段接
  HOST.addEventListener('error', (e: Event) => { const el = e.target as HTMLElement; if (el.localName === 'img' && el.closest('.idea-photos')) replaceWithNodes(el, () => h('span', {class: 'idea-photo-bad'}, '图片打不开')); }, true);

  // —— 放大 ——
  function open(id: string, at: number){
    const list = pictures.get(id) ?? [], box = photoBox(); if (!box || !list.length) return;
    const n = (at + list.length) % list.length, m = list[n], one = list.length < 2; shown = {id, n}; box.hidden = false;
    setNodes(box, () => [h('img', {src: m.src, alt: m.alt || '图片'}), h('div', null, h('button', {type: 'button', 'data-action': 'idea-photo-prev', disabled: one, 'aria-label': '上一张'}, '‹'), h('span', null, `${m.alt ? m.alt + '\u3000' : ''}${n + 1} / ${list.length}`),
      h('button', {type: 'button', 'data-action': 'idea-photo-next', disabled: one, 'aria-label': '下一张'}, '›'), h('button', {type: 'button', class: 'text-button', 'data-action': 'idea-photo-close'}, '关上'))]);
    HOST.root!.toggleAttribute('data-idea-photo', true); box.querySelector<HTMLElement>('[data-action="idea-photo-close"]')!.focus({preventScroll: true});
  }
  function step(by: number, keep = false){ if (!shown) return; open(shown.id, shown.n + by); if (keep) $(`#idea-photo [data-action="idea-photo-${by > 0 ? 'next' : 'prev'}"]`)?.focus({preventScroll: true}); }
  function close(): boolean{
    const box = photoBox(); if (!box || !shown) return false; const {id, n} = shown; shown = null; box.hidden = true; box.replaceChildren(); HOST.root?.removeAttribute('data-idea-photo');
    // 焦点回到点开的那张；它收在“还有 N 张”里时，回到露着的最后一张
    const all = [...HOST.querySelectorAll('#idea-list [data-photo]')].filter((b): b is HTMLElement => (b as HTMLElement).dataset.fk!.endsWith(':' + id)); (all.filter(b => Number(b.dataset.photo) <= n).pop() ?? all[0])?.focus({preventScroll: true}); return true;
  }
  /** 放大时的按键：Esc 关，左右翻，Tab 只在这几个按钮里走 */
  function key(e: KeyboardEvent): boolean{
    const box = photoBox(); if (!shown || !box) return false;
    if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'Tab') { const all = [...box.querySelectorAll('button')].filter(b => !b.disabled), k = all.indexOf(box.doc.activeElement as HTMLButtonElement); all[(k + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus(); } else return false;
    return true;
  }
  /** 想法换了编号 */
  function moved(from: string, to: string){ const list = pictures.get(from); if (list) { pictures.delete(from); pictures.set(to, list); } if (shown?.id === from) shown.id = to; }
  return {hooks, moved, open, step, close, key, get shown(){ return !!shown; }};
}
export type IdeaMedia = ReturnType<typeof createIdeaMedia>;
