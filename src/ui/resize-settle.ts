// 改尺寸后的重画：等尺寸停下来再画一次。
// 展开、收起 Obsidian 侧栏或拖分隔条时，视图宽度每一帧都在变；任务页一次整页重画（DOM、风景、手绘框）要几十到上百毫秒，
// 逐帧重画会把侧栏动画拖成几帧一跳。尺寸连续变化时先不重画（版式交给 CSS），最后一次变化后静下 RESIZE_SETTLE_MS 才排一次重画。
// 视图刚露出来（上一次量到的尺寸是 0）或刚藏起来时照旧马上排：切到这个标签页不该先看到旧版式。
// 计时器挂在视图此刻所在的窗口上（win()）：视图在弹出窗口里、主窗口最小化时，主窗口的计时器会被降频。
export const RESIZE_SETTLE_MS = 120;

type Timers = {setTimeout(fn: () => void, ms: number): number; clearTimeout(id: number): void};

export function createResizeSettle(win: () => Timers, run: () => void, wait = RESIZE_SETTLE_MS){
  let timer = 0, owner: Timers | null = null, width = 0, height = 0;
  const stop = () => { if (timer) owner?.clearTimeout(timer); timer = 0; owner = null; };
  return {
    // ResizeObserver 每报一次新尺寸调一次
    resized(w: number, h: number){
      const shown = width > 0 && height > 0;
      width = w; height = h;
      stop();
      if (!shown || !(w > 0 && h > 0)) { run(); return; }
      owner = win();
      timer = owner.setTimeout(() => { timer = 0; owner = null; run(); }, wait);
    },
    cancel: stop,
  };
}
