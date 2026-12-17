import {HOST} from '../../host.ts';
import type {ProtoButtonEl} from '../../host.ts';
import {cargoR16} from './paper-cargo-r16.ts';
import {cargoR18} from './paper-cargo-r18.ts';
import {cargoR23} from './paper-cargo-r23.ts';
import {inlineTaskEditor} from './paper-inline-editor-r15.ts';
import {seedTaskMarkdown} from './paper-task-markdown.ts';
import {h,svg,frag,within} from '../dom.ts';
import type {Attrs,Child} from '../dom.ts';
import {iconEl} from '../ink.ts';
import type {Point} from '../ink.ts';
import {parts,partNodes} from '../scene.ts';
import type {Parts,Shape} from '../scene.ts';
import type {Model,ModelPerson,ModelProject,ModelTask,SavedViewFilter} from '../../data/types.ts';
// 第 3e 期：转 TypeScript，整页改成节点构建（setNodes 整页换掉；性能批起货单按条更新，见 keepRows）。
// 结构、属性及先后、class、文字与原来的模板一一对应；用户输入（任务名、清单名、项目名、人名、搜索词、草稿）一律是文本节点或属性值。
// 货舱的箱子、收件箱那堆、归档箱与导航小图来自 R16 / R18 / R23 的描述版（partNodes 建节点）；phase2.js 的字符串小工具（button、glyph、
// stateMark、svg）在这里用节点版：按钮见 button，小图用 phase2 api 的描述版画笔（inkV、circleV、dashV，几何与字符串版相同）。
// 去掉的死分支：原型自己的任务详情（只在 HOST.taskDetail 没装时用；插件里 task-plus.ts 总会装上，它的标题、正文来自 paper-inline-editor-r15.js 的字符串）、
// 人物纸的原型版（people.ts 总会装 HOST.personDetail）、空的 vignette。

/** phase2.js 交给页面模块的 api（JS 对象；这里写明本模块与货舱模块用到的成员） */
export interface ProtoApi {
  d: Model;
  /** 插件根里按选择器取一个元素 */
  $: (s: string) => HTMLElement | null;
  /** 描述版画笔（draw/scene.ts）：inkV 先加密取样（phase2 的 ink），curveV 不加密（core.ink），circleV 是圆，dashV 是虚线 */
  inkV: (points: Point[], size?: number, color?: string, attrs?: Attrs | null) => Shape | null;
  curveV: (points: Point[], size?: number, color?: string, attrs?: Attrs | null) => Shape | null;
  circleV: (x: number, y: number, r: number, size?: number, color?: string) => Shape | null;
  dashV: (points: Point[], size?: number, color?: string) => (Shape | null)[];
  INK: string; SECONDARY: string; TICK: string; PAPER: string;
  fmt: (date: string | null | undefined) => string;
  project: (id: string | null | undefined) => ModelProject | undefined;
  person: (id: string | null | undefined) => ModelPerson | undefined;
  update: () => void;
  complete: (id: string) => unknown;
  announce?: (message: string, undo: () => void) => void;
}
/** 任务页用到的界面状态（d.ui 上的几项） */
interface CargoUI {
  cargoDraft?: string; cargoComposer?: boolean; cargoInitialized?: boolean; cargoCollapsed?: Record<string, boolean>;
  taskQuery?: string; taskSource?: string | null; taskDate?: string | null; taskFields?: string | null; taskMenuOrigin?: string;
}
// phase2.js 的 button 的节点版：<button type="button" data-p2 data-id aria-label …attrs>body</button>
export const buttonEl: ProtoButtonEl=(action,id,body,label,attrs=null)=>h('button',{type:'button','data-p2':action,'data-id':id||'','aria-label':label,...attrs},body);
const field=(f: HTMLFormElement,name: string)=>f.elements.namedItem(name) as HTMLInputElement;
export function taskPage(a: ProtoApi){
 const {d,$,fmt,project,person}=a,B=buttonEl,r16=cargoR16(a),art={...r16,...cargoR18(a,r16),...cargoR23(a,r16)},ui=d.ui as Model['ui']&CargoUI;
 seedTaskMarkdown(d);ui.cargoDraft??='';const editor=inlineTaskEditor(a);
 // phase2 的 svg(s,w,h)：<svg viewBox aria-hidden>（不写宽高）
 const svgP=(k: Parts,w=20,hh=w,preserve?: string)=>svg('svg',{preserveAspectRatio:preserve,viewBox:`0 0 ${w} ${hh}`,'aria-hidden':'true'},partNodes(parts(k)));
 // phase2 的 glyph：本页用到的几种（lines、corner、bookmark、left 是 phase2 自己画的；其余交给 icon）
 const GLYPH: Record<string, Point[][]>={lines:[[[2,4],[18,4]],[[2,10],[18,10]],[[2,16],[18,16]]],corner:[[[2,2],[18,2],[18,18],[12,12],[18,12]]],bookmark:[[[5,2],[15,2],[15,18],[10,14],[5,18],[5,2]]],left:[[[14,3],[6,10],[14,17]]]};
 const G=(type: string)=>GLYPH[type]?svgP(GLYPH[type].map(p=>a.inkV(p,1.4)),20,20):iconEl(type,20);
 // phase2 的 stateMark
 const stateMark=(state: string|null)=>state==='done'?iconEl('check'):state==='in_progress'?svgP([a.circleV(10,10,6.5,1.2),a.inkV([[10,6],[10,14]],1.6)]):state===null?svgP([]):iconEl('circle');
 const get=(id: string|null|undefined)=>d.tasks.find(t=>t.id===id),count=(id: string)=>d.tasks.filter(t=>t.status!=='done'&&t.status!=='cancelled'&&t.listId===id).length;
 function matches(t: ModelTask){if(ui.taskQuery&&!t.title.includes(ui.taskQuery))return false;const f=d.ui.taskFilter;if(f.kind==='next'&&!(t.date!>d.clock.date&&t.date!<=nextWeek()))return false;if(f.kind==='done')return t.status==='done'&&(t.completed||t.date)!>=HOST.weekStart(d.clock.date);if((t.status==='done'||t.status==='cancelled')&&!HOST.taskShowDone?.(t,d))return false;if(f.kind==='list')return t.listId===f.id;if(f.kind==='inbox')return !t.listId&&!t.projectId;if(f.kind==='person')return t.discuss&&t.peopleIds.includes(f.id!);if(f.kind==='project')return t.projectId===f.id;if(f.kind==='today')return t.date===d.clock.date;if(f.kind==='discuss')return t.discuss;return !d.lists.find(l=>l.id===t.listId)?.archived;}
 function filterTitle(){const f=d.ui.taskFilter;return f.kind==='list'?d.lists.find(l=>l.id===f.id)?.title:f.kind==='person'?person(f.id)?.name:f.kind==='project'?project(f.id)?.title:f.kind==='today'?'今天做':f.kind==='next'?'接下来':f.kind==='inbox'?'收件箱':f.kind==='discuss'?'见面之前':'';}
 function rows(){const found=d.tasks.filter(matches);if(HOST.taskOrder)return HOST.taskOrder(found,d);return found.sort((x,y)=>(x.date||'9999').localeCompare(y.date||'9999')||(['highest','high','medium','low'].indexOf(x.priority)-['highest','high','medium','low'].indexOf(y.priority)));}
 function selectForFilter(){d.ui.taskDetail=rows()[0]?.id||null;d.ui.taskMenu=null;d.cache.taskScroll=0;d.cache.taskScrollReset=true;}
 function destination(t: ModelTask,value: string){const split=value.indexOf(':'),k=value.slice(0,split),id=value.slice(split+1);if(k==='list')t.listId=id;else if(k==='inbox')t.listId=null;else if(k==='person'){t.peopleIds=[...new Set([...t.peopleIds,id])];t.discuss=true;}else if(k==='today')t.date=d.clock.date;d.ui.taskMenu=null;if(!matches(t))selectForFilter();a.update();}
 function peopleOptions(){return h('optgroup',{label:'待沟通'},d.people.map(p=>h('option',{value:'person:'+p.id},p.name)));}
 function taskMenu(t: ModelTask){return h('form',{class:'task-destination line-form hand-popup',role:'dialog','aria-label':'移动任务','data-p2-form':'task-destination','data-id':t.id},h('select',{'aria-label':`选择 ${t.title} 的去向`},ui.taskMenuOrigin==='detail'?null:h('option',{value:'today:'},'今天做'),h('option',{value:'inbox:'},'移出清单'),h('optgroup',{label:'清单'},d.lists.filter(l=>!l.archived).map(l=>h('option',{value:'list:'+l.id,selected:l.id===t.listId},l.title))),ui.taskMenuOrigin==='detail'?null:peopleOptions()),h('button',{type:'submit',class:'text-button'},'移动'));}
 function detail(t: ModelTask){return HOST.taskDetail?.(t,d)||null;}
 // R16: priority follows the title as one or two upright ticks; overdue days read in secondary ink.
 function priorityMark(t: ModelTask){if(!['highest','high'].includes(t.priority))return null;const tick=(x: number)=>[a.inkV([[x,2.5],[x+.3,10.5]],1.7),a.circleV(x+.3,14,.9,1.1)];return h('span',{class:'priority-marks',role:'img','aria-label':t.priority==='highest'?'最高优先级':'高优先级'},svgP([tick(4),t.priority==='highest'?tick(10):null],t.priority==='highest'?15:9,18));}
 function groupOf(t: ModelTask){const hostGroup=HOST.taskGroupOf?.(t,d);if(hostGroup)return hostGroup;if(t.status==='done')return 'done';if(!t.date)return 'none';return t.date<d.clock.date?'overdue':t.date===d.clock.date?'today':'later';}
 const GROUPS: Record<string, string>={pinned:'置顶',overdue:'逾期',today:'今天',later:'接下来',none:'无日期',done:'已完成'};
 function row(t: ModelTask){const on=d.ui.taskDetail===t.id;return h('div',{class:'cargo-row-wrap',role:'listitem'},h('div',{class:`cargo-row ${on?'is-selected':''} ${HOST.taskRowClass?.(t,d)||''}`,'data-depth':HOST.taskDepth?.(t,d)||0,draggable:'true','data-p2-drag':'task','data-id':t.id},on?h('span',{class:'cargo-selection'},svgP(a.inkV([[2,3],[2.3,39]],2.1),5,42)):null,h('time',{class:groupOf(t)==='overdue'?'is-overdue':''},t.date?Number(t.date.slice(8)):''),B('task-complete',t.id,stateMark(t.status),t.status==='done'?'重新打开 '+t.title:'完成 '+t.title,{class:'p2-check'}),B('task-open',t.id,t.title,'阅读 '+t.title,{class:'cargo-task-name','aria-pressed':String(on)}),priorityMark(t),HOST.taskRowMarks?.(t,d)||null,t.repeat?h('span',{role:'img','aria-label':`重复 ${t.repeat}`},svgP([a.circleV(9,9,5,1.1),a.inkV([[9,2],[14,4],[15,0]],1.1)],18)):null,t.projectId?B('task-filter-project',t.projectId,G('route'),'筛选项目 '+project(t.projectId)!.title,{class:'cargo-route-mark'}):null,B('task-menu',t.id,svgP([4,10,16].map(x=>a.circleV(x,10,1,1))),'移动 '+t.title,{class:'cargo-task-menu'})));}
 // Date groups fold in place; a single group needs no header.
 function list(){const records=rows(),keys=[...new Set(records.map(groupOf))],closed=ui.cargoCollapsed??={};const body: Child[]=[];if(keys.length<2)body.push(records.map(row));else for(const k of keys){const items=records.filter(t=>groupOf(t)===k),open=!closed[k];body.push(h('div',{class:'cargo-group-wrap',role:'listitem'},B('task-group',k,[svgP(open?a.inkV([[5,7],[10,12],[15,7]],1.3):a.inkV([[7,5],[12,10],[7,15]],1.3)),h('span',null,String(GROUPS[k])),h('span',{class:'mono cargo-group-count'},items.length)],(open?'收起':'展开')+GROUPS[k],{class:`cargo-group ${k==='overdue'?'is-overdue':''}`,'aria-expanded':String(open)})),open?items.map(row):null);}return h('div',{class:'cargo-manifest',role:'list','aria-label':'货单'},records.length?body:B('task-create','',iconEl('plus'),'新建任务',{class:'empty-outline'}));}
 function composer(){if(!ui.cargoComposer)return null;const title=filterTitle();return h('form',{class:'cargo-compose line-form','data-p2-form':'cargo-task'},svgP(a.dashV([[10,3.5],[16,6],[16.5,13],[10,16.5],[3.5,13],[3.5,6],[10,3.5]],1.1),20),h('input',{id:'cargo-task-input',name:'title',value:ui.cargoDraft,placeholder:title?'添加任务至'+title+'…':'添加一项新的任务…','aria-label':'新建任务',autocomplete:'off',required:true}),h('button',{type:'submit',class:'text-button'},'记下'));}
 function bookmarks(){const f=d.ui.taskFilter;return h('div',{class:'cargo-bookmarks','data-p2-drop':'save-view:'},d.savedViews.map(v=>B('task-saved-view',v.id,[G('bookmark'),v.title],v.title,{'aria-expanded':String(JSON.stringify(f)===JSON.stringify(v.filter))})),B('task-filter-done','',[G('bookmark'),'最近完成'],'最近完成',{'aria-expanded':String(f.kind==='done')}));}
 function crate(list: {id: string; title: string}){return B('task-filter-list',list.id,[svgP([art.crate(list.id)],150,126,'xMidYMax meet'),h('span',{class:'crate-name'},list.title),h('span',{class:'crate-number mono'},count(list.id))],'清单 '+list.title+'，'+count(list.id),{class:'cargo-crate','data-p2-drop':'list:'+list.id,'aria-pressed':String(d.ui.taskFilter.kind==='list'&&d.ui.taskFilter.id===list.id)});}
 function personDetail(){const p=person(d.ui.taskFilter.id);if(!p)return null;return HOST.personDetail?.(p,d)||null;}
 function navigation(){const f=d.ui.taskFilter,N=(filter: (t: ModelTask)=>boolean)=>d.tasks.filter(t=>t.status!=='done'&&filter(t)).length,nav=(key: string,id: string,label: string,ic: string,n: number|undefined,active: boolean)=>{const g=art.navGlyph(ic);return B(key,id,[g?partNodes([g]):G(ic),h('span',null,label),n===undefined?null:h('span',{class:'mono cargo-nav-number'},n)],label,{'aria-pressed':String(active)});};return h('aside',{class:'cargo-nav','aria-label':'货单筛选'},h('div',null,nav('task-nav-all','','全部', 'lines',undefined,f.kind==='all'),nav('task-nav-today','','今天','sunrise',N(t=>t.date===d.clock.date),f.kind==='today'),nav('task-filter-next','','接下来','calendar',N(t=>t.date!>d.clock.date&&t.date!<=nextWeek()),f.kind==='next'),nav('task-nav-inbox','','收件箱','tray',N(t=>!t.listId&&!t.projectId),f.kind==='inbox')),h('div',null,d.lists.filter(l=>!l.archived).map(l=>nav('task-nav-list',l.id,l.title,'crate',count(l.id),f.kind==='list'&&f.id===l.id)),B('task-nav-new-list','',iconEl('plus'),'新建清单',{class:'cargo-nav-add'})),h('div',null,d.projects.filter(p=>HOST.taskNavProject?HOST.taskNavProject(p,d):p.status==='active'&&d.tasks.some(t=>t.projectId===p.id)).map(p=>nav('task-nav-project',p.id,p.title,'route',HOST.taskProjectCount?.(p,d),f.kind==='project'&&f.id===p.id))));}
 function nextWeek(){const date=new Date(d.clock.date+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+7);return date.toISOString().slice(0,10);}
 function render(){const root=$('#tasks')!,old=root.querySelector('.cargo-manifest'),scroll=d.cache.taskScrollReset?0:old?.scrollTop??(d.cache.taskScroll as number|undefined)??0,right=root.querySelector('.cargo-detail-pane'),oldDoc=root.querySelector<HTMLElement>('[data-cargo-document]')?.dataset.cargoDocument,rightScroll=right?.scrollTop||0,records=rows();if(!ui.cargoInitialized){ui.cargoInitialized=true;d.ui.taskDetail=records.find(t=>t.status==='in_progress')?.id||records[0]?.id||null;}if(d.ui.taskDetail&&!records.some(t=>t.id===d.ui.taskDetail))d.ui.taskDetail=records[0]?.id||null;const selected=get(d.ui.taskDetail),f=d.ui.taskFilter,n=d.tasks.filter(t=>!t.example&&t.status!=='done'&&!t.listId&&!t.projectId).length;
 root.classList.remove('has-person-filter');
 const menuTask=d.ui.taskMenu?get(d.ui.taskMenu as string):undefined,title=filterTitle();
 // 整页换掉（原来写 innerHTML，再把移动纸条插在最后）；之后的摆放、量高、滚动位置、补画与原来一样
 // 性能批：先照原样建出整页，能按条更新时（keepRows）只换变了的行，其余整页换掉
 const fresh=within(root.ownerDocument,()=>frag([h('div',{class:'cargo-top'},HOST.cargoMailbags?HOST.cargoMailbags(d,B):d.people.map(p=>B('task-filter-person',p.id,null,p.name+'的待沟通事项',{class:'cargo-mailbag','data-p2-drop':'person:'+p.id,'aria-pressed':String(f.kind==='person'&&f.id===p.id)}))),
  h('div',{class:'cargo-center'},navigation(),h('div',{class:'cargo-left-pane',role:'region','aria-label':'任务列表',tabindex:'0'},h('div',{class:'cargo-list-tools'},h('form',{class:'line-form cargo-search',role:'search','data-p2-form':'task-search'},h('input',{id:'cargo-query','aria-label':'搜索任务',placeholder:'搜索任务…',value:ui.taskQuery||''})),B('task-compose','',iconEl('plus'),'新建任务',{class:'cargo-compose-toggle','aria-expanded':String(!!ui.cargoComposer),'aria-controls':'cargo-task-input'}),B('task-new-view','',G('bookmark'),'保存当前视图'),ui.taskQuery?B('task-search-clear','','×','清除任务搜索'):null),composer(),h('div',{class:'current-task-filter'},title?B('task-clear','',[G('route'),title],'清除筛选',{draggable:'true','data-p2-drag':'filter'}):null),bookmarks(),list()),
   h('div',{id:'cargo-detail-reading',class:'cargo-detail-pane',role:'region','aria-label':'任务正文',tabindex:'0'},d.ui.taskArchive?h('div',{class:'cargo-archived-list'},B('task-archive','',G('left'),'收回归档箱'),d.lists.filter(l=>l.archived).map(l=>B('task-filter-list',l.id,[l.title,' ',h('span',{class:'mono'},count(l.id))],l.title))):[f.kind==='person'?personDetail():null,selected?detail(selected):null]),
   B('task-read-more','',svgP([a.inkV([[3,5],[10,12],[17,5]],1.4),a.inkV([[3,11],[10,18],[17,11]],1.15)],20,22),'继续阅读任务正文',{class:'cargo-read-next','aria-controls':'cargo-detail-reading'})),
  d.ui.newView?h('form',{class:'cargo-view-form line-form hand-popup',role:'dialog','aria-label':'保存视图','data-p2-form':'new-view'},h('input',{name:'title',placeholder:'视图名称','aria-label':'视图名称',autocomplete:'off',required:true}),h('button',{type:'submit',class:'text-button'},'保存')):null,
  h('div',{class:'cargo-floor'},B('task-filter-inbox','',svgP([art.loose(n)],175,142),`收件箱，${n}`,{class:'cargo-loose','data-p2-drop':'inbox:'}),h('div',{class:'cargo-crates'},d.lists.filter(l=>!l.archived).map(l=>crate(l)),B('task-new-list','',svgP(art.newCrate(),150,126,'xMidYMax meet'),'新建清单',{class:'cargo-crate cargo-new-crate'})),B('task-archive','',svgP([art.archive()],140,140),'展开归档清单',{class:'cargo-archive','aria-expanded':String(!!d.ui.taskArchive)})),
  d.ui.newList?h('form',{class:'cargo-new-list line-form hand-popup',role:'dialog','aria-label':'新建清单','data-p2-form':'new-list'},h('input',{name:'title',placeholder:'清单名称','aria-label':'清单名称',autocomplete:'off',required:true}),h('button',{type:'submit',class:'text-button'},'新建')):null,
  menuTask?taskMenu(menuTask):null]));
 if(!keepRows(root,fresh,scroll))root.replaceChildren(fresh);
 art.place(root);fitList();root.querySelector<HTMLElement>('.cargo-manifest')!.scrollTop=scroll;d.cache.taskScrollReset=false;d.cache.taskScroll=scroll;if(oldDoc&&oldDoc===d.ui.taskDetail)root.querySelector<HTMLElement>('.cargo-detail-pane')!.scrollTop=rightScroll;if(d.cache.taskScrollRequest){root.querySelector('.cargo-row[data-id='+JSON.stringify(d.cache.taskScrollRequest)+']')?.scrollIntoView({block:'nearest'});d.cache.taskScrollRequest=null;}art.paint();updateReading();
 }

 // 性能批：货单按条更新。整页仍照原样建一遍（新节点），然后只把“货单那条链”（.cargo-center > .cargo-left-pane > .cargo-manifest）留在原处，
 // 货单里与新建结果逐字相同（outerHTML 相同、isEqualNode）的行沿用旧节点，其余（导航、工具条、详情、货舱……）照旧换成新的。
 // 留下的节点在 DOM 上与新建的完全一样（链上元素被脚本加上的属性——tl-fit、max-height、data-r33-more、--r34-cut 等——先还原成新建时的样子，
 // 之后 fitList、“还有 N 项”照原样再写一遍）；不改样式、不改顺序以外的任何东西。以下情况整页照旧换掉（返回 false，DOM 一点没动）：
 //   没有旧货单；链上元素不对应、属性名先后不同；链上元素有焦点、有横向 / 纵向滚动偏移（货单除外，它的滚动位置之后照原样设回）、自己在播动画；
 //   货单的滚动位置这次要变（原来新货单从 0 设到 scroll，不会多出一次滚动事件）；文档里有选区落在任务页上；
 //   能沿用的行太少（T-002）：按 data-id 估计，新旧货单都有的行比要摘掉、要插入的行合计还少（切到小清单、切人物等）。
 //   逐个摘、插节点的开销随页面上未回收的 Range 增长（风景、“还有 N 项”每次渲染按文字节点建 Range），沿用的行少时抵不掉，整页换掉反而快。
 // 行（以及分组里的行）沿用的条件另加：焦点不在它里面、它里面没有正在播的动画或过渡（新建的行会从头播，沿用的不会；这类行照旧重建）
 function keepRows(root: HTMLElement,fresh: DocumentFragment,scroll: number): boolean{
  const doc=root.ownerDocument,active=doc.activeElement,sel=doc.getSelection();
  if(sel&&sel.rangeCount&&sel.containsNode(root,true))return false;
  const chain: [HTMLElement,HTMLElement][]=[];let op: ParentNode=root,np: ParentNode=fresh;
  for(const c of ['cargo-center','cargo-left-pane','cargo-manifest']){const o=[...op.children].filter(x=>x.classList.contains(c)),n=[...np.children].filter(x=>x.classList.contains(c));if(o.length!==1||n.length!==1||o[0].tagName!==n[0].tagName)return false;chain.push([o[0] as HTMLElement,n[0] as HTMLElement]);op=o[0];np=n[0];}
  const list=chain[2][0];
  for(const [o] of chain)if(o===active||o.scrollLeft||(o!==list&&o.scrollTop)||o.getAnimations().length)return false;
  if(list.scrollTop!==scroll)return false;
  // 属性：去掉旧元素上新建时没有的，剩下的名字与先后必须和新建的一样（值不同的之后改成新建的值）
  for(const [o,n] of chain){const want=n.getAttributeNames(),have=o.getAttributeNames().filter(k=>n.hasAttribute(k));if(want.length!==have.length||want.some((k,i)=>k!==have[i]))return false;}
  // 重合度：货单子节点按首个子元素的 data-id（行、分组）计；同一 outerHTML 必有同一 data-id，所以这是能沿用行数的上限
  const key=(x: Element)=>x.firstElementChild?.getAttribute('data-id')??'',oldKeys=new Set<string>();for(const x of list.children)oldKeys.add(key(x));
  let same=0;for(const x of chain[2][1].children)if(oldKeys.has(key(x)))same++;
  if(same*3<list.children.length+chain[2][1].children.length)return false;
  // 不能沿用的：焦点所在与正在动的元素，连同它们的祖先
  const busy=new Set<Element>(),mark=(e: Element|null)=>{for(;e&&e!==list;e=e.parentElement)busy.add(e);};
  if(active&&list.contains(active))mark(active);
  for(const a of list.getAnimations({subtree:true})){const t=(a.effect as KeyframeEffect|null)?.target;if(t)mark(t);}
  // 先定好每一层要的子节点（只读），再动 DOM
  const plans: [Element,Node[]][]=[];
  const plan=(o: Element,n: Element)=>{const pool=new Map<string,Element[]>();for(const x of o.children)if(!busy.has(x)){const k=x.outerHTML,l=pool.get(k);if(l)l.push(x);else pool.set(k,[x]);}
   const groups=new Map<string,Element>();for(const x of o.children)if(x.classList.contains('cargo-group-wrap')&&x.firstElementChild?.getAttribute('data-p2')==='task-group'){const id=x.firstElementChild.getAttribute('data-id')!;if(!groups.has(id))groups.set(id,x);}
   const want: Node[]=[],used=new Set<Element>();
   for(const c of [...n.childNodes]){if(c.nodeType!==1){want.push(c);continue;}const x=c as Element;
    const hit=pool.get(x.outerHTML)?.find(y=>!used.has(y)&&y.isEqualNode(x));if(hit){used.add(hit);want.push(hit);continue;}
    // 分组：同一组、外层属性相同时留下外层，组里的行再逐条比
    const g=x.classList.contains('cargo-group-wrap')&&x.firstElementChild?.getAttribute('data-p2')==='task-group'?groups.get(x.firstElementChild.getAttribute('data-id')!):undefined;
    if(g&&!used.has(g)&&g!==active&&!g.getAnimations().length&&sameAttrs(g,x)){used.add(g);plan(g,x);want.push(g);continue;}
    want.push(x);}
   plans.push([o,want]);};
  plan(list,chain[2][1]);
  // 动 DOM：链上元素的属性还原成新建的；滚动位置先回 0（新建的货单量版式时是 0，fitList 之后照原样设回）
  for(const [o,n] of chain){for(const k of o.getAttributeNames())if(!n.hasAttribute(k))o.removeAttribute(k);for(const k of n.getAttributeNames()){const v=n.getAttribute(k)!;if(o.getAttribute(k)!==v)o.setAttribute(k,v);}}
  if(list.scrollTop)list.scrollTop=0;
  place(root,[...fresh.childNodes].map(x=>x===chain[0][1]?chain[0][0]:x));
  place(chain[0][0],[...chain[0][1].childNodes].map(x=>x===chain[1][1]?chain[1][0]:x));
  place(chain[1][0],[...chain[1][1].childNodes].map(x=>x===chain[2][1]?chain[2][0]:x));
  for(const [el,want] of plans)place(el,want);
  return true;
 }
 // 属性名、先后、值都相同
 function sameAttrs(a: Element,b: Element){const x=a.getAttributeNames(),y=b.getAttributeNames();return x.length===y.length&&x.every((k,i)=>k===y[i]&&a.getAttribute(k)===b.getAttribute(k));}
 // 让 el 的子节点变成 want：先拿掉不要的，再按顺序补位（原位留下的节点不拿下来再放回去）
 function place(el: Element,want: Node[]){const keep=new Set(want);for(const c of [...el.childNodes])if(!keep.has(c))c.remove();let ref=el.firstChild;for(const n of want){if(n===ref){ref=ref.nextSibling;continue;}el.insertBefore(n,ref);}}
 function fitList(){const pane=$('#tasks .cargo-left-pane')!,list=$('#tasks .cargo-manifest');if(!list)return;const top=list.getBoundingClientRect().top,limit=pane.getBoundingClientRect().bottom-top;let fit=0;for(const row of list.children){const end=row.getBoundingClientRect().bottom-top;if(end<=limit+.2)fit=end;else break;}if(fit>0){const v=fit+'px';if(list.style.maxHeight!==v)list.style.setProperty('max-height',v,'important');if(!list.classList.contains('tl-fit'))list.classList.add('tl-fit');}}
 function updateReading(){const pane=$('#tasks .cargo-detail-pane'),button=$('#tasks .cargo-read-next');if(!pane||!button)return;const hidden=pane.scrollHeight-pane.clientHeight-pane.scrollTop<5;if(button.hidden!==hidden)button.hidden=hidden;if(hidden&&button.doc.activeElement===button)pane.focus({preventScroll:true});}
 HOST.addEventListener('keydown',e=>{const t=e.target as HTMLElement;if(t.id==='cargo-task-input'&&(e as KeyboardEvent).key==='Escape'){e.preventDefault();e.stopImmediatePropagation();ui.cargoComposer=false;a.update();$('#tasks .cargo-compose-toggle')?.focus();}},true);
 HOST.addEventListener('scroll',e=>{if((e.target as Element).matches?.('#tasks .cargo-detail-pane'))updateReading();},true);
 function changeFilter(filter: SavedViewFilter){d.ui.taskFilter=filter;d.ui.taskArchive=false;selectForFilter();}
 function action(key: string,id: string){key=({'task-nav-new-list':'task-new-list','task-nav-list':'task-filter-list','task-nav-today':'task-filter-today','task-nav-inbox':'task-filter-inbox','task-nav-project':'task-filter-project','task-nav-all':'task-clear'} as Record<string, string>)[key]||key;if(!key.startsWith('task-'))return false;if(editor.action(key,id))return true;if(key==='task-read-more'){const pane=$('#tasks .cargo-detail-pane')!;pane.scrollTop+=Math.max(70,pane.clientHeight*.7);updateReading();return true;}if(key==='task-complete'){a.complete(id);return true;}if(key==='task-open'){d.ui.taskDetail=id;d.ui.taskArchive=false;ui.taskSource=null;d.ui.taskMenu=null;}else if(key==='task-close')d.ui.taskDetail=null;else if(key==='task-menu'){d.ui.taskDetail=id;d.ui.taskArchive=false;d.ui.taskMenu=d.ui.taskMenu===id?null:id;}else if(key==='task-source')ui.taskSource=ui.taskSource===id?null:id;else if(key==='task-date')ui.taskDate=ui.taskDate===id?null:id;else if(key==='task-fields')ui.taskFields=ui.taskFields===id?null:id;else if(key==='task-subtask'){const[tid,index]=id.split('|');let i=0;const t=get(tid)!;t.markdown=(t.markdown??t.description??'').replace(/^(\s*[-*]\s+)\[([ xX])\]/gm,(full: string,prefix: string,mark: string)=>i++===Number(index)?prefix+'['+(mark===' '?'x':' ')+']':full);}else if(key==='task-filter-list')changeFilter({kind:'list',id});else if(key==='task-filter-person')changeFilter({kind:'person',id});else if(key==='task-filter-project')changeFilter({kind:'project',id});else if(key==='task-search-clear'){ui.taskQuery='';selectForFilter();}else if(key==='task-filter-next')changeFilter({kind:'next'});else if(key==='task-filter-today')changeFilter({kind:'today'});else if(key==='task-filter-inbox')changeFilter({kind:'inbox'});else if(key==='task-filter-done')changeFilter({kind:d.ui.taskFilter.kind==='done'?'all':'done'});else if(key==='task-clear')changeFilter({kind:'all'});else if(key==='task-saved-view'){const filter=d.savedViews.find(v=>v.id===id)!.filter;changeFilter(JSON.stringify(filter)===JSON.stringify(d.ui.taskFilter)?{kind:'all'}:{...filter});}else if(key==='task-new-list')d.ui.newList=!d.ui.newList;else if(key==='task-new-view')d.ui.newView=!d.ui.newView;else if(key==='task-archive'){d.ui.taskArchive=!d.ui.taskArchive;art.toggle(d.ui.taskArchive);}else if(key==='task-create'||key==='task-compose'){ui.cargoComposer=key==='task-create'||!ui.cargoComposer;a.update();(ui.cargoComposer?$('#cargo-task-input'):$('#tasks .cargo-compose-toggle'))?.focus();return true;}else if(key==='task-group'){const c=ui.cargoCollapsed??={};c[id]=!c[id];a.update();$('#tasks [data-p2="task-group"][data-id="'+id+'"]')?.focus();return true;}a.update();if(key==='task-menu')$('.task-destination .task-picker-trigger')?.focus({preventScroll:true});if(key==='task-date')$('.cargo-date-editor input')?.focus();if(key==='task-fields')$('.cargo-fields .task-picker-trigger')?.focus();if(key==='task-new-list')$('.cargo-new-list input')?.focus();if(key==='task-new-view')$('.cargo-view-form input')?.focus();return true;}
 function submit(f: HTMLFormElement){const kind=f.dataset.p2Form;if(kind==='task-search')return true;if(kind==='cargo-task'){const title=field(f,'title').value.trim();if(!title)return true;const filter=d.ui.taskFilter,id='task-'+d.serial++,task={id,title,status:'open',priority:'medium',date:filter.kind==='today'?d.clock.date:null,projectId:filter.kind==='project'?filter.id:null,listId:filter.kind==='list'&&!d.lists.find(l=>l.id===filter.id)?.archived?filter.id:null,peopleIds:filter.kind==='person'?[filter.id]:[],discuss:filter.kind==='person'||filter.kind==='discuss'} as unknown as ModelTask;HOST.taskCreated?.(task,d);d.tasks.push(task);if(ui.cargoCollapsed)ui.cargoCollapsed[groupOf(task)]=false;if(filter.kind==='done')d.ui.taskFilter={kind:'all'};if(filter.kind==='next'){const date=new Date(d.clock.date+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+1);task.date=date.toISOString().slice(0,10);}ui.taskQuery='';ui.cargoDraft='';d.ui.taskDetail=id;d.cache.taskScrollRequest=id;d.cache.taskScroll=0;a.update();$('#cargo-task-input')!.focus();a.announce?.(title,()=>{HOST.dropTasks!(d,[task.id]);d.ui.taskDetail=null;a.update();});return true;}if(kind==='task-date'){const t=get(f.dataset.id)!,before=t.date;t.date=field(f,'date').value||null;ui.taskDate=null;d.cache.taskScrollRequest=t.id;a.update();a.announce?.(t.title+' · '+(t.date?fmt(t.date):'移出计划'),()=>{t.date=before;d.cache.taskScrollRequest=t.id;a.update();});return true;}if(kind==='task-destination'){destination(get(f.dataset.id)!,f.querySelector('select')!.value);return true;}if(kind==='task-fields'){const t=get(f.dataset.id)!,before=t.projectId;t.projectId=field(f,'project').value||null;t.project=t.projectId?project(t.projectId)?.title:undefined;ui.taskFields=null;d.cache.taskScrollRequest=t.id;a.update();a.announce?.(t.title,()=>{t.projectId=before;t.project=before?project(before)?.title:undefined;d.ui.taskDetail=t.id;d.cache.taskScrollRequest=t.id;a.update();});return true;}if(kind==='new-list'||kind==='new-view'){const input=field(f,'title'),title=input.value.trim();if(!title)return true;if(kind==='new-list'){if(d.lists.some(l=>l.title===title)){input.setCustomValidity('已有同名清单');input.reportValidity();return true;}const list={id:title,title,archived:false};d.lists.push(list);d.ui.newList=false;changeFilter({kind:'list',id:list.id});}else{d.savedViews.push({id:'view-'+d.serial++,title,filter:{...d.ui.taskFilter}});d.ui.newView=false;}a.update();return true;}return false;}
 function resize(){const root=$('#tasks');if(!root||!root.clientWidth)return;art.place(root);fitList();updateReading();}
 return {render,resize,action,submit,scenery(box: DOMRect){return art.sceneV(box.width,Math.min(box.height,HOST.bottom-box.top));},syncScenery(svg: SVGSVGElement,box: DOMRect,exact: boolean){return art.syncScene(svg,box.width,Math.min(box.height,HOST.bottom-box.top),exact);},input(e: Event){const t=e.target as HTMLInputElement;if(t.closest('[data-p2-form="new-list"]'))t.setCustomValidity?.('');if(t.id==='cargo-task-input')ui.cargoDraft=t.value;if(t.id==='cargo-query'){const value=t.value,pos=t.selectionStart;ui.taskQuery=value;selectForFilter();a.update();const q=$('#cargo-query') as HTMLInputElement;q.focus();q.setSelectionRange(pos,pos);}},blank(e: Event){if((e.target as Element).matches('#tasks,.cargo-top,.cargo-floor')&&d.ui.taskFilter.kind!=='all'){changeFilter({kind:'all'});a.update();}},drop(drag: {kind: string; id: string},target: string){if(drag.kind==='task'&&/^(list|inbox|person|today):/.test(target)){destination(get(drag.id)!,target);return true;}if(drag.kind==='filter'&&target==='save-view:'){d.ui.newView=true;a.update();$('.cargo-view-form input')?.focus();return true;}return false;},context(e: Event){const row=(e.target as Element).closest<HTMLElement>('.cargo-row');if(row){d.ui.taskDetail=row.dataset.id!;d.ui.taskMenu=row.dataset.id;a.update();$('.task-destination .task-picker-trigger')?.focus({preventScroll:true});return true;}return false;}};
}
