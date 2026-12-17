import {HOST} from '../../host.ts';
import {svg} from '../dom.ts';
import type {Attrs} from '../dom.ts';
import {inkEl, iconEl, inkV, circleV, circleEl} from '../ink.ts';
import type {Point} from '../ink.ts';
import {sh, parts, partNodes} from '../scene.ts';
import type {Shape, Part, Parts} from '../scene.ts';
import {maritimeArt} from './paper-maritime-r14.ts';
import type {Pen} from './paper-maritime-r14.ts';
import {createGuidanceArt,GUIDANCE_H,GUIDANCE_HORIZON,GUIDANCE_CENTER,GUIDANCE_SPAN} from './paper-guidance-art-r19.ts';
import {flagPageRange,flagStations,FLAG_PAGER} from './guidance-flags.ts';
// 第 3b 期转成 TypeScript：风景（远岸、小船、水面、思索页的海岸与灯塔、指引页的桅杆）改为描述版（…V，见 scene.ts），字符串版删去；
// 页面模板还在用的 L、C、symbol、flag 保留字符串版，输出与原来逐字相同。
// 第 4a 期：指引页改成节点构建，symbol / flag 的字符串版没有调用方，删去（旗子的节点版 flagEl）；L、C 只剩 pages/lower.ts 传给 maritimeArt。

/** 天空的缓存：一张 1600×320 的画布与它的像素 */
interface SkyCache { key: string; canvas: HTMLCanvasElement; width: number; height: number; pixels: Uint8ClampedArray; palette: {top: number[]; bottom: number[]; dim: number} }
/** 原型数据里这个模块读写的部分（lower.ts 传进模型 d；视图传一份只有时刻的小对象） */
export interface R12Data {
 clock: {time: string};
 ui: {lamp?: boolean; flagPage?: number};
 /** 指引页的提示词（只取个数） */
 prompts?: readonly unknown[];
 cache: {r12Sky?: SkyCache; skyFrame?: {left: number; top: number; width: number; height: number}; aiGeometry?: unknown; towerContrast?: unknown};
}
interface R12Args {
 data: R12Data;
 ink: Pen;
 /** 第 4a 期起不再用（symbol / flag 的字符串版删去）；调用方还会传 */
 circle: (x: number, y: number, r: number, size?: number, color?: string) => string;
 icon: (type: string, size?: number, color?: string) => string;
 /* 第 4b 期：esc（HTML 转义）删去：本模块早已不用，ink.ts 也不再导出，调用方不再传 */
}
type Rgb = [number, number, number];

export function createR12Art(a: R12Args){
 const {data:d,ink:raw}=a,INK='#1C2A35',PAPER='#F4F5F2',SECONDARY='#687B83',TICK='#B4C2C6',NOW='#C8206A';
 // 折线按 5 个单位一段补点（L 的几何；字符串版、节点版、描述版都用它）
 const dense=(points: Point[]): Point[]=>{const p: Point[]=[];for(let i=1;i<points.length;i++){const v=points[i-1],u=points[i],n=Math.max(1,Math.ceil(Math.hypot(u[0]-v[0],u[1]-v[1])/5));for(let j=0;j<n;j++)p.push([v[0]+(u[0]-v[0])*j/n,v[1]+(u[1]-v[1])*j/n]);}p.push(points.at(-1) as Point);return p;};
 const L=(points: Point[],size=1.3,color=INK,attrs='')=>raw(dense(points),size,color,attrs);
 const C=(p: Point[],size=1.2,color=INK,attrs='')=>raw(p,size,color,attrs);
 // 描述版画笔：与 L、C 同样的几何与默认值（raw 就是 ink.ts 的 ink，描述版直接用 inkV）
 const LV=(points: Point[],size=1.3,color=INK,attrs?: Attrs|null)=>inkV(dense(points),size,color,attrs);
 const CV=(p: Point[],size=1.2,color=INK,attrs?: Attrs|null)=>inkV(p,size,color,attrs);
 const FV=(p: Point[],color=PAPER,opacity=1)=>sh('path',{d:`M${p.map(q=>q.join(',')).join('L')}Z`,fill:color,opacity});
 const marine=maritimeArt({ink:L,curve:C,inkV:LV,curveV:CV});
 // 第 3 期：每种符号是几笔（['L'|'C', 点, 粗细]）；（第 4a 期起只有节点版）symbolEl 用 ink.ts 的节点版建同样的结构
 type SymbolPart=['L'|'C',Point[],number];
 function symbolParts(type: string): SymbolPart[]|null{const P: SymbolPart[]=[],l=(p: Point[],w: number)=>{P.push(['L',p,w]);},c=(p: Point[],w: number)=>{P.push(['C',p,w]);};if(type==='writing')l([[12,1],[15,9],[23,12],[15,15],[12,23],[9,15],[1,12],[9,9],[12,1]],1.4);else if(type==='code')c([[4,21],[13,12],[12,8],[15,3],[21,2],[18,7],[20,10],[15,14],[12,13],[5,22],[4,21]],1.45);else if(type==='data'){l([[12,2],[23,21],[1,21],[12,2]],1.4);l([[7,17],[9,13],[12,16],[15,9],[18,17]],1.1);}else if(type==='clean'){l([[5,6],[19,6],[18,22],[6,22],[5,6]],1.4);l([[3,4],[21,4]],1.4);l([[9,1],[15,1],[16,4]],1.1);l([[10,9],[10,19]],1.1);l([[14,9],[14,19]],1.1);}else if(type==='send')l([[2,11],[22,2],[16,22],[11,14],[2,11],[22,2],[11,14]],1.5);else if(type==='chat'){l([[3,3],[22,3],[22,17],[10,17],[4,23],[4,17],[3,17],[3,3]],1.35);l([[7,8],[18,8]],1);l([[7,12],[15,12]],1);}else if(type==='copy'){l([[7,3],[22,3],[22,20],[7,20],[7,3]],1.3);l([[3,7],[3,23],[18,23]],1.2);}else if(type==='checklist'){for(const y of [5,12,19]){l([[2,y],[4,y+2],[7,y-2]],1.2);l([[11,y],[23,y]],1.2);}}else return null;return P;}
 function symbolEl(type: string,size=22): SVGSVGElement{const P=symbolParts(type);if(!P)return iconEl(type,size);return svg('svg',{viewBox:'0 0 24 24',width:size,height:size,'aria-hidden':'true'},P.map(([k,p,w])=>inkEl(k==='L'?dense(p):p,w,INK)));}
 // R17: tension folds radiate from the four corners and stop short of the central symbol box (23–54, 48–79).
 // 第 4a 期：旗子的节点版（指引页改成节点构建）。布纹几笔的几何与原来字符串版的 clothShade 相同
 function clothLines(): [Point[],number,string][]{const out: [Point[],number,string][]=[];const cx=38.5,cy=63.5;for(const [x,y] of [[8,23],[71,18],[70,102],[8,111]])for(const [spread,len] of [[-.32,.3],[0,.38],[.32,.26]]){const a=Math.atan2(cy-y,cx-x)+spread,dist=Math.hypot(cx-x,cy-y)*len,ex=x+Math.cos(a)*dist,ey=y+Math.sin(a)*dist,mx=x+Math.cos(a)*dist*.5+Math.sin(a)*1.2,my=y+Math.sin(a)*dist*.5-Math.cos(a)*1.2;out.push([[[x+Math.cos(a)*2,y+Math.sin(a)*2],[mx,my],[ex,ey]],spread?.42:.55,spread?TICK:SECONDARY]);}return out;}
 function flagEl(p: {category: string},selected: boolean): SVGSVGElement{const color=selected?NOW:INK,shape: Point[]=[[6,20],[28,23],[73,14],[72,105],[52,102],[26,110],[5,115],[6,20]],P=symbolParts(p.category);
  return svg('svg',{viewBox:'0 0 80 124','data-guidance-flag':true,'aria-hidden':'true'},partNodes([FV(shape)]),inkEl(shape,1.45,color),circleEl(8,22,1.6,.95),circleEl(71,17,1.6,.95),inkEl([[8,27],[14,45],[10,76]],.6,TICK),inkEl([[67,24],[60,42],[65,94]],.6,TICK),inkEl([[10,108],[24,99],[35,103]],.65,TICK),
   clothLines().map(([q,w,c])=>inkEl(q,w,c,{opacity:'.85'})),
   svg('g',{transform:'translate(23 48) scale(1.3)'},P?P.map(([k,q,w])=>inkEl(k==='L'?dense(q):q,w,INK)):[...iconEl(p.category,24).childNodes]),
   selected&&circleEl(6,20,4,2.8,NOW));}
 // R19: the plane fills the box height and is centred on the box; the 600-unit core (mast to last flag) always fits.
 function geometry(){const el=HOST.querySelector('.mast-scene')!,b=el.getBoundingClientRect(),w=b.width||570,h=b.height||750,scale=Math.min(h/GUIDANCE_H,w/GUIDANCE_SPAN),tx=w/2-GUIDANCE_CENTER*scale,ty=h-GUIDANCE_H*scale,{start,end}=flagPageRange(d.prompts?.length||0,d.ui.flagPage),stations=flagStations(end-start);return{w,h,scale,tx,ty,stations,anchors:stations.map(f=>{const k=f.k,x=f.x-5*k,y=f.y-14*k;return{x,y,k,width:80*k,height:124*k,left:tx+x*scale,top:ty+y*scale,screenWidth:80*k*scale,screenHeight:124*k*scale};})};}
 const fineGuidance=createGuidanceArt({LV,CV,circleV});
 function placeGuidance(g: ReturnType<typeof geometry>){for(const[ i,button]of ([...HOST.querySelectorAll('.flag-button')] as HTMLElement[]).entries()){const f=g.anchors[i];if(f)Object.assign(button.style,{left:f.left+'px',top:f.top+'px',width:f.screenWidth+'px',height:(f.screenHeight+38)+'px'});}
  // 翻页（超过 5 篇才有）：放在整排 5 个挂点的正中、最低一面旗下面（再让出 38px 标签与 8px 间隙），换页时不跟着动
  const pager=HOST.querySelector('.flag-pager') as HTMLElement|null;if(pager)Object.assign(pager.style,{left:g.tx+FLAG_PAGER.x*g.scale+'px',top:g.ty+FLAG_PAGER.y*g.scale+46+'px'});
  d.cache.aiGeometry={...g,yard:undefined,horizonY:g.ty+GUIDANCE_HORIZON*g.scale,native:true,source:'paper-guidance-art-r19.js',viewpoint:'deck-upward',anchors:g.anchors};}
 /** 指引页的桅杆风景（描述）；桅杆区还没有尺寸时没有内容。顺带把旗子按钮摆到画上的位置，记下几何（d.cache.aiGeometry） */
 function guidanceV(box: {left: number; top: number}): Part[]{const b=HOST.querySelector('.mast-scene')!.getBoundingClientRect();if(!b.width||!b.height)return [];const g=geometry();placeGuidance(g);
  return parts(sh('g',{'data-guidance-scene':true,'data-native-svg':true,transform:`translate(${b.left-box.left} ${b.top-box.top})`},sh('defs',null,sh('clipPath',{id:'r17-guidance-clip'},sh('rect',{width:b.width,height:b.height}))),sh('g',{'clip-path':'url(#r17-guidance-clip)'},sh('g',{'data-guidance-stage':true,transform:`translate(${g.tx} ${g.ty}) scale(${g.scale})`},fineGuidance.bodyV(g.stations)))));}
 /** 指引页改尺寸时原地更新旗子位置与桅杆缩放矩阵（717 个 SVG 节点全部复用，零重建、零跳变） */
 function guidanceResize(svgEl: SVGSVGElement,box: {left: number; top: number}): boolean{
  const sceneG=svgEl.querySelector<SVGGElement>('[data-guidance-scene]'),stageG=sceneG?.querySelector<SVGGElement>('[data-guidance-stage]'),clipRect=sceneG?.querySelector<SVGRectElement>('#r17-guidance-clip rect');
  const mast=HOST.querySelector('.mast-scene');if(!sceneG||!stageG||!clipRect||!mast)return false;
  const b=mast.getBoundingClientRect();if(!b.width||!b.height)return false;
  const g=geometry();placeGuidance(g);
  sceneG.setAttribute('transform',`translate(${b.left-box.left} ${b.top-box.top})`);
  clipRect.setAttribute('width',String(b.width));clipRect.setAttribute('height',String(b.height));
  stageG.setAttribute('transform',`translate(${g.tx} ${g.ty}) scale(${g.scale})`);
  return true;
 }
 const stops: [number,Rgb,Rgb][]=[[0,[18,38,53],[113,139,149]],[300,[24,46,62],[172,184,180]],[390,[95,121,142],[238,209,171]],[510,[151,182,194],[235,238,226]],[840,[139,174,191],[235,239,231]],[1020,[91,117,140],[236,205,170]],[1110,[44,68,88],[192,164,151]],[1200,[18,38,53],[113,139,149]],[1440,[18,38,53],[113,139,149]]];
 const minutes=()=>Number(d.clock.time.slice(0,2))*60+Number(d.clock.time.slice(3));
 function palette(){const m=minutes(),i=Math.max(0,stops.findIndex((s,j)=>j<stops.length-1&&m>=s[0]&&m<stops[j+1][0])),s=stops[i],e=stops[i+1],t=(m-s[0])/(e[0]-s[0]);return {top:s[1].map((v,k)=>v+(e[1][k]-v)*t),bottom:s[2].map((v,k)=>v+(e[2][k]-v)*t),dim:d.ui.lamp?1:.91};}
 function sky(){const key=d.clock.time+'|'+d.ui.lamp;if(d.cache.r12Sky?.key!==key){const width=1600,height=320,c=createEl('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d')!,im=ctx.createImageData(width,height),p=palette();let seed=77121;const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);const smooth=(t: number)=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t)};
 const topEdge=new Float64Array(width),bottomEdge=new Float64Array(width),streak=new Float64Array(width);
 for(let x=0;x<width;x++){
  topEdge[x]=3+3*Math.sin(x*.017)+2*Math.sin(x*.069);
  bottomEdge[x]=253+10*Math.sin(x*.009)+5*Math.sin(x*.043);
  streak[x]=Math.sin(x*.01)*3;
 }
 const pixels=im.data;
 for(let y=0;y<height;y++){
  const t=Math.pow(y/(height-1),.82);
  const [red,green,blue]=p.top.map((v,k)=>(v*(1-t)+p.bottom[k]*t)*p.dim);
  const left=3+5*Math.sin(y*.083),right=6+7*Math.sin(y*.047)+3*Math.sin(y*.19);
  const cloudY1=y*.031,cloudY2=y*.014,streakY=y*1.05;
  for(let x=0,i=y*width*4;x<width;x++,i+=4){
   const grain=(rand()-.5)*24,cloud=Math.sin(x*.017+cloudY1)*2.4+Math.sin(x*.003-cloudY2)*3.6;
   const edge=smooth((y-topEdge[x])/18)*smooth((x-left)/26)*smooth((width-x-right)/42)*(1-smooth((y-bottomEdge[x])/61));
   pixels[i]=red+grain+cloud;
   pixels[i+1]=green+grain+cloud;
   pixels[i+2]=blue+grain+cloud;
   pixels[i+3]=Math.round(255*edge*(rand()<.18*(1-edge)?.12:1)*(edge<.92&&Math.sin(x*.025+streakY+streak[x])>.94?.3:1));
  }
 }
ctx.putImageData(im,0,0);d.cache.r12Sky={key,canvas:c,width,height,pixels:im.data,palette:p};}const el=HOST.querySelector('#sky') as HTMLElement,style=getComputedStyle(el),left=parseFloat(style.left)||0,right=parseFloat(style.right)||0;d.cache.skyFrame={left,top:parseFloat(style.top)||0,width:HOST.querySelector('#sheet')!.clientWidth-left-right,height:parseFloat(style.height)||243};Object.assign(el.style,{maskImage:'none',webkitMaskImage:'none',backgroundColor:'transparent',backgroundImage:'none',opacity:'1'});if(el.firstElementChild!==d.cache.r12Sky.canvas)el.replaceChildren(d.cache.r12Sky.canvas);const m=minutes();return m<360||m>=1140?'night':m<480?'dawn':m>=1020?'dusk':'day';}
 // w：原型的第三个参数（没用到，保留签名）
 function skyPixel(x: number,y: number,_w=HOST.querySelector('#sheet')!.clientWidth): Rgb{if(!d.cache.r12Sky||!d.cache.skyFrame)sky();const s=d.cache.r12Sky!,f=d.cache.skyFrame!;if(x<f.left||x>f.left+f.width||y<f.top||y>f.top+f.height)return [244,245,242];const px=Math.max(0,Math.min(s.width-1,Math.round((x-f.left)/f.width*s.width))),py=Math.max(0,Math.min(s.height-1,Math.round((y-f.top)/f.height*s.height))),i=(py*s.width+px)*4,alpha=s.pixels[i+3]/255;const clear=1-alpha;return [244*clear+s.pixels[i]*alpha,245*clear+s.pixels[i+1]*alpha,242*clear+s.pixels[i+2]*alpha];}
 const linear=(v: number)=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;};
 const luminance=([r,g,b]: Rgb)=>linear(r)*.2126+linear(g)*.7152+linear(b)*.0722;
 const dark=luminance([28,42,53]),light=luminance([244,245,242]);
 function skyInk(x: number,y: number,w?: number){const b=luminance(skyPixel(x,y,w));return (light+.05)/(b+.05)>=(b+.05)/(dark+.05)?PAPER:INK;}
 // 灯塔：素材的描述（asset-shapes.js）里的 #1c2a35 换成 currentColor（原来在字符串上 replace，素材里它只出现在属性值里）
 const recolor=(list: readonly Part[]): Part[]=>list.map(p=>typeof p==='string'?p:{t:p.t,a:p.a&&(Object.fromEntries(Object.entries(p.a).map(([k,v])=>[k,typeof v==='string'?v.replace(/#1c2a35/ig,'currentColor'):v])) as Attrs),k:recolor(p.k)});
 const recolorCache=new WeakMap<readonly Part[],Part[]>(),towerMaskCache=new Map<string,string>();
 function towerMaskUrl(): string{
  if(!d.cache.r12Sky||!d.cache.skyFrame)sky();
  const s=d.cache.r12Sky!,hit=towerMaskCache.get(s.key);if(hit)return hit;
  const c=createEl('canvas');c.width=800;c.height=160;const ctx=c.getContext('2d')!,im=ctx.createImageData(800,160);
  for(let y=0;y<160;y++){
   const py=Math.min(s.height-1,Math.round(y/160*s.height))*s.width;
   for(let x=0;x<800;x++){
    const px=Math.min(s.width-1,Math.round(x/800*s.width)),si=(py+px)*4,alpha=s.pixels[si+3]/255,clear=1-alpha;
    const b=luminance([244*clear+s.pixels[si]*alpha,245*clear+s.pixels[si+1]*alpha,242*clear+s.pixels[si+2]*alpha]);
    const i=(y*800+x)*4;im.data[i]=im.data[i+1]=im.data[i+2]=255;im.data[i+3]=(light+.05)/(b+.05)>=(b+.05)/(dark+.05)?255:0;
   }
  }
  ctx.putImageData(im,0,0);const url=c.toDataURL();
  if(towerMaskCache.size>6)towerMaskCache.delete(towerMaskCache.keys().next().value!);
  towerMaskCache.set(s.key,url);return url;
 }
 function lighthouseV(body: readonly Part[],transform: string,w: number): Part[]{let content=recolorCache.get(body);if(!content){content=recolor(body);recolorCache.set(body,content);}const url=towerMaskUrl(),f=d.cache.skyFrame||{left:0,top:-5,width:w,height:243};d.cache.towerContrast={source:'r12-colour-grain',lightInk:PAPER,darkInk:INK};
  return parts(sh('defs',null,sh('mask',{id:'r12-tower-mask',maskUnits:'userSpaceOnUse',x:f.left,y:f.top,width:f.width,height:f.height,style:'mask-type:alpha'},sh('image',{href:url,x:f.left,y:f.top,width:f.width,height:f.height,preserveAspectRatio:'none'}))),
   sh('g',{'data-morph':'lighthouse','data-adaptive-lighthouse':true,transform,color:INK},content),sh('g',{'data-contrast-light':true,mask:'url(#r12-tower-mask)'},sh('g',{transform,color:PAPER},content)));}
 function thoughtCoastV(w: number): Shape{const ridge: Point[]=[[0,220],[w*.025,217],[w*.055,212],[w*.075,213],[w*.102,208],[w*.135,216],[w*.17,215],[w*.21,221],[w*.3,224],[w*.53,224],[w*.62,220],[w*.665,214],[w*.69,213],[w*.73,218],[w*.77,211],[w*.795,207],[w*.83,211],[w*.875,204],[w*.9,203],[w*.94,211],[w,214]];const s: Parts[]=[CV(ridge,.95,INK),CV([[0,225],[w*.16,223],[w*.35,226],[w*.6,224],[w*.79,221],[w,221]],1.1)];for(const p of [[[.02,219],[.065,220],[.105,218]],[[.08,215],[.11,217],[.15,217]],[[.16,218],[.19,221],[.235,222]],[[.66,220],[.7,217],[.735,221]],[[.77,215],[.8,212],[.825,214]],[[.87,214],[.91,209],[.95,216]]])s.push(CV(p.map(([x,y]): Point=>[x*w,y]),.45,SECONDARY));for(let i=0;i<9;i++)s.push(CV([[w*(.025+i*.095),230+i%2*3],[w*(.06+i*.095),229+i%2*3],[w*(.105+i*.095),230+i%2*3]],.5,TICK));return sh('g',{'data-morph':'horizon','data-r12-coast':true},s);}
 function shipV(x: number,y: number): Shape{const p: Point[]=[[4,44],[11,50],[44,50],[54,44],[4,44]],left: Point[]=[[28,6],[10,40],[28,40],[28,6]],right: Point[]=[[32,14],[46,40],[32,40],[32,14]];return sh('g',{'data-morph':'boat','data-r12-boat':true,transform:`translate(${x-29} ${y-48})`},FV(p,NOW,.95),FV(left,NOW,.9),FV(right,NOW,.74),LV(p,1.4,NOW),LV(left,1.15,NOW),LV(right,1.05,NOW),LV([[30,2],[30,44]],1.4,NOW),LV([[15,40],[27,11]],.8,PAPER),LV([[33,17],[43,38]],.65,PAPER));}
 function waterV(w: number,y: number,x: number,done: boolean): Part[]{
  const s: Parts[]=[marine.leftCoastV(w,y)];
  const birds: Parts[]=[];
  for(const[xx,yy,k]of [[w*.18,y-42,1],[w*.25,y-61,.8],[w*.7,y-45,.65]])birds.push(sh('g',{transform:`translate(${xx.toFixed(1)} ${yy.toFixed(1)})`},CV([[-12*k,0],[-5*k,-4*k],[0,0],[7*k,-4*k],[15*k,0]],1,SECONDARY)));
  s.push(sh('g',{'data-r12-birds':true},birds));
  const reflection: Parts[]=[];
  for(let i=0;i<10;i++){const dy=5+i*3.7,span=12+(i%4)*3.5,dx=Math.sin(i*1.7)*4;reflection.push(sh('g',{transform:`translate(${dx.toFixed(2)} ${dy.toFixed(2)})`},CV([[-span,0],[0,-.7],[span*.7,0]],i%3?1:1.6,i<6?NOW:SECONDARY,{opacity:i<6?.24:.25})));}
  s.push(sh('g',{'data-r12-reflection':true},sh('g',{transform:`translate(${x.toFixed(2)} ${y})`},reflection)));
  const ripples: Parts[]=[];
  for(let i=0;i<16;i++){const start=(i*89+17)%(w*.68),yy=y+11+(i%5)*8.1;ripples.push(sh('g',{transform:`translate(${start.toFixed(1)} ${yy.toFixed(1)})`},CV([[0,0],[19+(i%3)*8,-.5],[43+(i%4)*8,.3]],.65,TICK,{opacity:'.72'})));}
  if(done)for(let i=0;i<9;i++){const xx=w*.82+Math.sin(i*.9)*w*.035,yy=y+8+i*6;ripples.push(sh('g',{transform:`translate(${xx.toFixed(1)} ${yy.toFixed(1)})`},CV([[-15-i*3,0],[5,-1],[36+i*2,0]],.9,SECONDARY,{opacity:'.5'})));}
  s.push(sh('g',{'data-r12-ripples':true},ripples));
  return parts(s);
 }
 return{L,C,LV,CV,symbolEl,flagEl,geometry,guidanceV,guidanceResize,sky,skyPixel,skyInk,lighthouseV,thoughtCoastV,shipV,waterV};
}
