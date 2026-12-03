// 指引页桅杆上的旗子：挂点与分页（issue #3）。纯计算，不碰 DOM，test/check-guidance-flags.mjs 直接测。
// 横桁上量好的 5 个挂点（R17 的参考构图，690 × 767 平面）；k 是旗宽 / 68。超过 5 篇时分页，每页 5 面（ui.flagPage 记当前页）；
// 一页不足 5 面时沿这 5 个挂点居中：第 i 面落在 (5 − 面数) / 2 + i 号挂点上，不是整数时在相邻两个挂点之间按比例取。
export interface FlagStation { x: number; y: number; k: number }
export const GUIDANCE_FLAGS: readonly FlagStation[]=[[178,325,77],[272,317,72],[352,305,79],[454,284,66],[531,281,74]].map(([x,y,w])=>({x,y,k:w/68}));
export const FLAGS_PER_PAGE=GUIDANCE_FLAGS.length;
/** n 篇共几页（0 篇也算 1 页） */
export const flagPageCount=(n: number)=>Math.max(1,Math.ceil(n/FLAGS_PER_PAGE));
/** 第 index 篇（从 0 起）在第几页；找不到（−1）时第 0 页 */
export const flagPageOf=(index: number)=>index>0?Math.floor(index/FLAGS_PER_PAGE):0;
/** 把页码夹到 [0, 页数 − 1]；不是数字时第 0 页 */
export function clampFlagPage(page: number|undefined,n: number){const p=Math.floor(Number(page))||0;return Math.min(Math.max(0,p),flagPageCount(n)-1);}
/** 这一页显示第 start 到 end − 1 篇 */
export function flagPageRange(n: number,page: number|undefined){const p=clampFlagPage(page,n),start=p*FLAGS_PER_PAGE;return{page:p,start,end:Math.min(n,start+FLAGS_PER_PAGE)};}
/** 一页 count 面旗的挂点，沿 5 个挂点居中；count = 5 时就是原来的 5 个挂点 */
export function flagStations(count: number): FlagStation[]{const c=Math.max(0,Math.min(FLAGS_PER_PAGE,Math.floor(count))),off=(FLAGS_PER_PAGE-c)/2;
 return Array.from({length:c},(_,i)=>{const pos=off+i,lo=Math.floor(pos),t=pos-lo,a=GUIDANCE_FLAGS[lo];if(!t)return a;const b=GUIDANCE_FLAGS[lo+1];return{x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,k:a.k+(b.k-a.k)*t};});}
/** 翻页控件的锚点（平面坐标）：x 是 5 个挂点上旗子左右外缘的正中，y 是最低一面旗的下缘（旗子 80 × 124 的框从挂点左 5、上 14 起） */
export const FLAG_PAGER={x:(GUIDANCE_FLAGS[0].x-5*GUIDANCE_FLAGS[0].k+GUIDANCE_FLAGS[FLAGS_PER_PAGE-1].x+75*GUIDANCE_FLAGS[FLAGS_PER_PAGE-1].k)/2,y:Math.max(...GUIDANCE_FLAGS.map(f=>f.y+110*f.k))};
