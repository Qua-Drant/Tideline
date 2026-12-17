// 改尺寸过渡中的“跟手”（ui/resize-settle.ts 的 live）：每帧只做便宜的事，不重画；尺寸停下后的整页重画挂上新风景时 reset()。
// ① 风景：#scenery 按上次重画时的纸面尺寸画着（viewBox + 固定宽高），纸面变宽变窄时会露白或伸出纸外。过渡中用 CSS scale 把它伸缩到此刻的纸面，
//    纸边和风景一起走。scale 是独立的变换属性，不碰过场（r37）写的 transform；只重绘这一层，不引起重排。
// ② 手绘框：框的 <svg> 是 100% 宽高 + viewBox，默认等比缩放（meet），元素变宽变窄时旧框缩在中间、够不着边。过渡中临时改成 preserveAspectRatio="none"
//    跟着元素拉伸；reset() 改回去，静止时的画面与原来逐位相同（重画只换尺寸变了的框）。
// ③ “还有 N 项”的标记是按旧版式量好的位置，过渡中先隐去（根上 data-resizing，container.css），整页重画后照常放。
// ④ 停下后的整页重画把伸缩过的旧风景换成按新尺寸画的：fade() 允许时（动效没关、不在换页过场里），旧风景留一份副本盖在上面淡出，
//    新风景一开始就是足墨（两张同时半透明会整页发淡），不再一下子跳成另一张。副本不带 id（夜航配色见 container.css 的 .resize-fade），淡完就摘掉。
export type LiveBox = {width: number; height: number; scroll: boolean};

const FRAMES = 'svg.hand-popup-frame, svg.hand-button-frame';
export const RESIZE_FADE_MS = 180;

export function createResizeLive(root: HTMLElement, box: () => LiveBox, fade: () => boolean = () => false){
  let on = false, ghost: Element | null = null;
  const stretched: Element[] = [];
  const scenery = () => root.querySelector<SVGSVGElement>('#scenery');
  const drop = () => { ghost?.remove(); ghost = null; };
  return {
    get active(){ return on; },
    track(){
      const svg = scenery(), w0 = Number(svg?.dataset.w), h0 = Number(svg?.dataset.h);
      if (!svg || !(w0 > 0 && h0 > 0)) return;
      if (!on) {
        on = true; drop(); root.setAttribute('data-resizing', '');
        for (const f of root.querySelectorAll(FRAMES)) if (!f.hasAttribute('preserveAspectRatio')) { f.setAttribute('preserveAspectRatio', 'none'); stretched.push(f); }
      }
      // 窄视图里纸会上下滚动（view.ts 的 sheetBox），风景的高是内容高：只伸缩宽
      const b = box(), sx = b.width / w0, sy = b.scroll ? 1 : Math.max(b.height, 1) / h0;
      svg.style.setProperty('scale', `${+sx.toFixed(4)} ${+sy.toFixed(4)}`);
    },
    // 新风景挂上之前调（view.ts 的 showScene）：这时 #scenery 里还是伸缩着的旧风景
    reset(){
      if (!on) return;
      on = false; root.removeAttribute('data-resizing');
      for (const f of stretched) f.removeAttribute('preserveAspectRatio');
      stretched.length = 0;
      const svg = scenery();
      if (!svg) return;
      if (fade()) {
        const copy = svg.cloneNode(true) as SVGSVGElement;
        copy.removeAttribute('id'); copy.classList.add('resize-fade');
        svg.after(copy); ghost = copy;
        const out = copy.animate([{opacity: 1}, {opacity: 0}], {duration: RESIZE_FADE_MS, easing: 'ease-out'});
        out.onfinish = out.oncancel = () => { if (ghost === copy) drop(); else copy.remove(); };
      }
      svg.style.removeProperty('scale');
    },
    cancel: drop,
  };
}
