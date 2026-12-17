// 改尺寸后的重画：过渡中先跟手，尺寸停下来再整页画一次。
// 展开、收起 Obsidian 侧栏或拖分隔条时，视图宽度每一帧都在变；一次整页重画（DOM、风景、手绘框）要十几到上百毫秒，逐帧重画会把侧栏动画拖成几帧一跳。
// 所以分两层：每报一次新尺寸先调 live（只做便宜的事，见 ui/resize-live.ts：风景按此刻的纸面伸缩、手绘框随元素拉伸；版式本身由 CSS 实时排），
// 尺寸连着 RESIZE_QUIET_FRAMES 个动画帧不再变，就在下一帧的动画帧回调里排整页重画（约 50ms）。数动画帧而不是计时：过渡中某一帧拖长时不会被误判成停下，停下后也不必多等。
// 视图刚露出来（上一次量到的尺寸是 0）或刚藏起来时照旧马上排：切到这个标签页不该先看到旧版式。
// 动画帧挂在视图此刻所在的窗口上（win()）：视图在弹出窗口里、主窗口最小化时，主窗口的动画帧会停。
export const RESIZE_QUIET_FRAMES = 2;

type Frames = {requestAnimationFrame(fn: (t: number) => void): number; cancelAnimationFrame(id: number): void};
type Hooks = {run(): void; live?(width: number, height: number): void};

export function createResizeSettle(win: () => Frames, hooks: Hooks, quietFrames = RESIZE_QUIET_FRAMES){
  let raf = 0, quiet = 0, changed = false, owner: Frames | null = null, width = 0, height = 0;
  const stop = () => { if (raf) owner?.cancelAnimationFrame(raf); raf = 0; owner = null; };
  const settle = () => { stop(); hooks.run(); };
  // 每个动画帧看一次上一帧里尺寸变没变（ResizeObserver 在同一帧的动画帧回调之后才报，这一帧变没变要到下一帧才知道）
  const tick = () => { raf = 0; if (changed) { changed = false; quiet = 0; } else quiet++; if (quiet >= quietFrames) settle(); else raf = owner!.requestAnimationFrame(tick); };
  return {
    // ResizeObserver 每报一次新尺寸调一次
    resized(w: number, h: number){
      const shown = width > 0 && height > 0;
      width = w; height = h;
      if (!shown || !(w > 0 && h > 0)) { settle(); return; }
      const at = win();
      if (owner !== at) stop();
      owner = at; changed = true;
      hooks.live?.(w, h);
      raf ||= at.requestAnimationFrame(tick);
    },
    cancel: stop,
  };
}
