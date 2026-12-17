// 只走“看得见”的文字：遇到滚动区里整个落在可见范围之外的子元素，整棵子树跳过。
// 风景的文字遮罩、“还有 N 项”的整行收尾都要逐行量文字；长清单（几百行）里绝大多数行在滚动区外，不必量。
// visit(textNode, clipRect) —— clipRect 是这段文字所在的、各层滚动区可见范围的交集。
// 第 3c 期：转 TypeScript；树遍历器建在 root 所在的 document 里。

/** 可见范围（视口坐标） */
export interface Clip { top: number; bottom: number; left: number; right: number }

const CLIPS = /(auto|scroll|hidden|clip)/;

export function walkVisible(root: Element, visit: (text: Text, clip: Clip | null) => void): void{
  const clips = new Map<Element, Clip | null>(); // 元素 → 它里面内容的可见范围
  // 若 root 自身就是带裁剪的滚动区（如 more.ts 直接传 .cargo-manifest），必须把 root 自己也纳入裁剪，避免 500 行离屏项全量遍历
  let rootClip: Clip | null = null;
  if (root.scrollHeight > root.clientHeight + 1 || root.scrollWidth > root.clientWidth + 1) {
    const st = getComputedStyle(root);
    if (CLIPS.test(st.overflowY) || CLIPS.test(st.overflowX)) {
      const r = root.getBoundingClientRect();
      rootClip = {top: r.top, bottom: r.bottom, left: r.left, right: r.right};
    }
  }
  clips.set(root, rootClip);
  const clipOf = (el: Element | null): Clip | null => {
    if (!el) return null;
    if (clips.has(el)) return clips.get(el)!;
    let c = clipOf(el.parentElement);
    if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) {
      const r = el.getBoundingClientRect(), mine = {top: r.top, bottom: r.bottom, left: r.left, right: r.right};
      c = c ? {top: Math.max(c.top, mine.top), bottom: Math.min(c.bottom, mine.bottom), left: Math.max(c.left, mine.left), right: Math.min(c.right, mine.right)} : mine;
    }
    clips.set(el, c); return c;
  };
  const walk = (el: Element) => {
    const c = clipOf(el);
    const monotonic = !!c && el.classList.contains('cargo-manifest');
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        if (child.textContent!.trim()) visit(child as Text, c);
      } else if (child.nodeType === 1) {
        const ce = child as Element & {hidden?: boolean};
        if (ce.hidden || ce.tagName === 'svg' || ce.tagName === 'SCRIPT' || ce.tagName === 'STYLE') continue;
        if (c) {
          const r = ce.getBoundingClientRect();
          if (monotonic && r.top > c.bottom) break;
          if (r.bottom < c.top || r.top > c.bottom || r.right < c.left || r.left > c.right) continue;
        }
        walk(ce);
      }
    }
  };
  walk(root);
}
