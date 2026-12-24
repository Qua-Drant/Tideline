// 长列表的局部更新：没变的节点原样留着，只换变了的几个。
export interface KeyedItem { key: string; /** 画面由哪些内容决定；和上次一样就不重建 */ sig: string; node(): HTMLElement }
const drawn = new WeakMap<Node, {key: string; sig: string}>();

/** 让 box 里正好是 items 这些节点、按这个次序。held 里的节点即使内容变了也不重建、不挪动（正在里面打字）。返回新建了几个 */
export function syncList(box: HTMLElement, items: readonly KeyedItem[], held: ReadonlySet<string> = new Set()): number{
  const have = new Map<string, HTMLElement>(), want = new Set(items.map(i => i.key)); let built = 0;
  for (const n of Array.from(box.childNodes)) { const x = drawn.get(n); if (x && want.has(x.key) && !have.has(x.key)) have.set(x.key, n as HTMLElement); else n.remove(); }
  let at = box.firstChild;
  for (const i of items) {
    let node = have.get(i.key); const stay = !!node && held.has(i.key);
    if (!node || (!stay && drawn.get(node)!.sig !== i.sig)) { const fresh = i.node(); built++; drawn.set(fresh, {key: i.key, sig: i.sig}); if (node) { if (at === node) at = fresh; node.replaceWith(fresh); } node = fresh; }
    // 正在打字的节点一挪就会丢焦点：改成把挡在它前面的挪到后面去
    if (stay) while (at && at !== node) { const next: ChildNode | null = at.nextSibling; box.append(at); at = next; }
    if (at === node) at = node.nextSibling; else box.insertBefore(node, at);
  }
  return built;
}
/** 条目换了编号：节点不动，只把记着的键换掉，下次重画还认得它 */
export function rekey(box: HTMLElement, from: string, to: string): void{ for (const n of Array.from(box.childNodes)) { const x = drawn.get(n); if (x?.key === from) x.key = to; } }
/** 重画 box 里的东西时不丢焦点：重画前焦点在带 data-fk 的控件上，重画后回到同名的那个（输入框连光标位置一起） */
export function keepFocus(box: HTMLElement, run: () => void): void{
  const now = () => box.ownerDocument.activeElement as HTMLTextAreaElement | null, a = now(), key = a && box.contains(a) ? a.dataset.fk : undefined, from = key ? a!.selectionStart : null, to = key ? a!.selectionEnd : null;
  run(); if (!key || now() === a) return;
  const b = [...box.querySelectorAll<HTMLTextAreaElement>('[data-fk]')].find(x => x.dataset.fk === key); if (!b) return;
  b.focus({preventScroll: true}); if (typeof from === 'number') b.setSelectionRange(from, to);
}
