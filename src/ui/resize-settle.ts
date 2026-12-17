// 改尺寸调度：每报一次新尺寸立刻做帧内跟手（live）；若当前页已在预算内完成精确同步（live 返回 true），无需延后重画；
// 仅在退回轻量变换模式（live 返回 false）时，连着 RESIZE_QUIET_FRAMES 个动画帧尺寸不变后跑一次收口精确补绘（run）。
// 视图刚露出来（上一次量到的尺寸是 0）或刚藏起来时照旧马上排：切到这个标签页不该先看到旧版式。
// 动画帧挂在视图此刻所在的窗口上（win()）：视图在弹出窗口里、主窗口最小化时，主窗口的动画帧会停。
export const RESIZE_QUIET_FRAMES = 1;

type Frames = {requestAnimationFrame(fn: (t: number) => void): number; cancelAnimationFrame(id: number): void};
type Hooks = {run(): void; live?(width: number, height: number): boolean | void};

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
      const exact = hooks.live?.(w, h) === true;
      if (exact) { stop(); changed = false; quiet = 0; return; }
      const at = win();
      if (owner !== at) stop();
      owner = at; changed = true;
      raf ||= at.requestAnimationFrame(tick);
    },
    cancel: stop,
  };
}
