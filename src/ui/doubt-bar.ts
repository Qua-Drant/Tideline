// 页头下面的提醒条：可能只写了一半的笔记，一篇一个「打开」；不会自己消失，点「知道了」才收起。底下几秒就换掉的提示（#feedback）不说这件事。
import {h, setNodes} from '../draw/dom.ts';
import type {CompassView} from '../view.ts';
import type CompassPlugin from '../main.ts';

/** 页头下面的两样都放在这里：提醒条，和上次没写成的清单（ui/unwritten.ts） */
export const noticesShell = () => h('div', {id: 'notices'}, h('div', {id: 'doubt-bar', class: 'hand-popup', role: 'region', 'aria-label': '可能只写了一半的笔记', 'aria-live': 'polite', hidden: true}, h('div', {class: 'doubt-body'})));

export function createDoubtBar({view, plugin}: {view: CompassView; plugin: CompassPlugin}){
  const {root} = view, store = plugin.doubts; let drawn = '';
  function render(){
    const paths = store.all(), sig = JSON.stringify(paths), bar = root.querySelector<HTMLElement>('#doubt-bar'); if (!bar || sig === drawn) return; drawn = sig;
    const inside = bar.contains(root.doc.activeElement); bar.hidden = !paths.length;
    setNodes(bar.querySelector('.doubt-body')!, () => paths.length ? [h('p', null, `${paths.length > 1 ? `这 ${paths.length} 篇` : '这一篇'}可能只写了一半`, h('span', null, '，请打开看一眼')),
      h('ul', null, paths.map(p => h('li', null, h('span', null, p.replace(/\.md$/, '')), h('button', {type: 'button', class: 'text-button', 'data-doubt-open': p, 'aria-label': `打开「${p}」`}, '打开')))),
      h('button', {type: 'button', class: 'text-button', 'data-doubt-known': ''}, '知道了')] : null);
    view.frames(); if (inside) (bar.querySelector<HTMLElement>('button') ?? root.querySelector<HTMLElement>('#capture-toggle'))?.focus({preventScroll: true});
  }
  view.registerDomEvent(root, 'click', e => {
    const b = (e.target as Element).closest<HTMLElement>('#doubt-bar button'); if (!b) return; e.stopPropagation();
    if (b.dataset.doubtOpen !== undefined) plugin.writer.open?.(b.dataset.doubtOpen); else store.known();
  }, {capture: true});
  view.register(store.onChange(render)); render();
}
