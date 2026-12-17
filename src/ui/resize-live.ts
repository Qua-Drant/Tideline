// 改尺寸实时跟手（ui/resize-settle.ts 的 live）：帧内原地同步 HTML 坐标、风景 SVG、变动的手绘框与“还有 N 项”。
// 不再隐藏 #r33-more（零显隐闪烁）、不再强改手绘框 preserveAspectRatio="none"（零边框拉伸突换）、不再克隆旧风景淡出 180ms（零双影与尾延）。
// 过渡期所有帧默认走轻量跟手（exact = false，单帧 < 2ms，避免首帧突刺拉高最长帧间隔）；
// 若当前页轻量路径本身即 100% 精确（如指引页，sync 返回 true），停下时直接跳过收口补绘；否则停下 1 帧后只补精确矢量与文字避让遮罩。
export type LiveSync = (width: number, height: number, exact: boolean) => boolean;

export function createResizeLive(sync: LiveSync){
  let active = false, deferred = false;
  return {
    get active(){ return active; },
    get deferred(){ return deferred; },
    track(width: number, height: number): boolean{
      active = true;
      const exactDone = sync(width, height, false);
      deferred = !exactDone;
      return exactDone;
    },
    reset(){ active = false; deferred = false; },
    cancel(){ active = false; deferred = false; },
  };
}
