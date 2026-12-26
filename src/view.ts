// 潮线的主视图：一整张纸。
// 一次渲染分三步，都在同一帧里：①数据 → 各区域 DOM（没变的区域不动）②量版式、补随手记窗口和航迹 ③风景（按版式缓存）与手绘框。
// 索引改动、时钟走到下一分钟、窗口改尺寸，都只排一次渲染（requestAnimationFrame 合并）；尺寸连续变化（侧栏展开收起）时风景与手绘框先跟着伸缩（ui/resize-live.ts），停下两帧就画（ui/resize-settle.ts）。
// 第 4b 期：不再给 createR12Art 传 esc（ink.ts 已删去）；下方各页的 ai（指引页）按 pages/ai.ts 的 createAI 看（原来只写了 refresh）。
import {ItemView, Scope} from 'obsidian';
import type {WorkspaceLeaf} from 'obsidian';
import {buildFrame, CORE_MODULE, isModuleVisible, normalizeHiddenModules, resolveVisiblePage} from './frame.ts';
import type {Frame} from './frame.ts';
import {createToday} from './pages/today.ts';
import {dayView} from './data/day.ts';
import {todayActions} from './data/write.ts';
import {completeTask, reopenTask} from './data/complete.ts';
import {ink, circle, icon, inkEl, circleEl, buttonFrameEl, popupFrameEl, pillFrameEl} from './draw/ink.ts';
import {h, setNodes, insertNodes} from './draw/dom.ts';
import {sameParts, buildParts} from './draw/scene.ts';
import type {Part} from './draw/scene.ts';
import {createR12Art} from './draw/proto/paper-r12-art.ts';
import {createHandFont} from './draw/proto/paper-handfont-r28.ts';
import {createMore} from './ui/more.ts';
import {createFocusGuard} from './ui/focus-guard.ts';
import {createEmptyStates} from './ui/empty-states.ts';
import {HOST} from './host.ts';
import {createLower, PAGES} from './pages/lower.ts';
import {createSettingsPage} from './pages/settings.ts';
import {createOnboarding} from './pages/onboarding.ts';
import {createJournalForm} from './ui/journal-form.ts';
import {createDoubtBar} from './ui/doubt-bar.ts';
import {createUnwrittenList} from './ui/unwritten.ts';
import type {UnwrittenList} from './ui/unwritten.ts';
import {createCapture} from './ui/capture.ts';
import {createMapSearch} from './ui/map-search.ts';
import {divertHidden} from './ui/hidden-page.ts';
import {createEventMist} from './ui/event-mist.ts';
import {createExampleMarks} from './ui/examples.ts';
import {createTaskOverlays} from './ui/task-overlays.ts';
import {createTaskPlus} from './ui/task-plus.ts';
import {createPeople} from './ui/people.ts';
import {createProjectPlus} from './ui/project-plus.ts';
import {createZoteroUi} from './ui/zotero-ui.ts';
import {createTooltipPreference} from './ui/tooltip-preference.ts';
import {createTodayReward} from './ui/today-reward.ts';
import {createResizeSettle} from './ui/resize-settle.ts';
import {createResizeLive} from './ui/resize-live.ts';
import {FOLDERS} from './data/index.ts';
import type {Index} from './data/index.ts';
import {changesSince} from './changes.ts';
import './draw/proto/paper-transition-r37.ts';
import {wrapAmbient} from './ui/ambient.ts';
import {attachHelp, detachHelp} from './draw/proto/paper-help-r39.ts'; // “?”说明：#help 显示时，每条说明绑到页面里的一个元素，手画箭头指过去（原型 R39） // 全站过场（原型 R37）：装上 HOST.transition
import type CompassPlugin from './main.ts';
import type {DayView} from './data/types.ts';
import type {ChangeEntry} from './plugin-types.ts';

export const VIEW_TYPE = 'tideline';

/** 视图自己的界面状态（今日页用；下方各页的状态在模型 d.ui 里） */
export interface ViewUI {
  /** 今日页展开详情的任务 id */
  detail: string | null;
  /** 随手记窗口跟着最新一条 */
  journalFollow: boolean;
  /** 正在挑今日重点 */
  chooseFocus?: boolean;
  /** 今日页记投入纸条的状态 */
  effortOpen?: boolean;
  effortTarget?: string;
  effortHours?: string;
  effortCustom?: boolean;
}

/** 一次渲染的分段耗时（毫秒）。今日页：dom / layout / scenery；下方各页另记 page */
export interface RenderTiming { dom: number; layout: number; scenery: number; total: number; page?: string }

/** 渲染计数与最近的耗时（测试工具、obsidian-run 读它） */
export interface ViewPerf {
  renders: number;
  last: RenderTiming | null;
  /** 今日页最近 50 次渲染的总耗时 */
  samples: number[];
  /** 签名没变、跳过的渲染次数 */
  skipped?: number;
  /** 下方各页写回笔记的累计条数（pages/lower.ts） */
  writes?: number;
}

/** 纸的范围（风景的坐标系）；scroll：窄视图里纸上下滚动 */
export interface SheetBox { x: number; y: number; left: number; top: number; width: number; height: number; right: number; bottom: number; scroll: boolean }

/** 一页风景：它的描述（draw/scene.ts），和按描述建好的那组节点（露出来时整组换回去）。
 *  内容变了就换一个新的记录：过场（paper-transition-r37.ts）按这个对象记它量过的线条 */
export interface SceneNodes { parts: readonly Part[]; nodes: ChildNode[] }
/** 风景的 <svg id="scenery">：记着当前挂的是哪一组节点 */
type SceneSvg = SVGSVGElement & {__compassScene?: SceneNodes | null};
/** 风景缓存（下方各页）：尺寸和那张风景的描述 */
interface SceneCache { w: number; h: number; scene: readonly Part[] }

/** 下方各页（pages/lower.ts 的 createLower）：模型 d（还没建时 null）、指引页（还没打开过时 null）、风景（描述）。规范收尾批：lower 已是 TypeScript，类型直接取它的 */
type LowerPages = ReturnType<typeof createLower>;
/** 今日页（pages/today.ts 的 createToday）：el 是 <section id="today"> */
type TodayPage = ReturnType<typeof createToday>;

export class CompassView extends ItemView {
  // 字段都在构造函数或 onOpen 里赋值；这里只声明类型（declare：不产生代码）
  declare plugin: CompassPlugin;
  /** 当前页：today 或 PAGES 里的一页 */
  declare page: string;
  declare ui: ViewUI;
  declare perf: ViewPerf;
  /** 插件根元素 .compass-root */
  declare root: HTMLElement;
  /** 系统的“减弱动态”偏好 */
  declare motionPreference: MediaQueryList;
  // 以下几样由还没转 TypeScript 的模块（.js）创建，类型是 TypeScript 从那些 .js 推断出来的
  declare hand: ReturnType<typeof createHandFont>;
  declare art: ReturnType<typeof createR12Art>;
  declare frame: Frame;
  declare today: TodayPage;
  declare todayReward: ReturnType<typeof createTodayReward>;
  /** 输入法组字中 */
  declare composing: boolean;
  declare actions: ReturnType<typeof todayActions>;
  declare saveJournal: ReturnType<typeof createJournalForm>;
  declare unwritten: UnwrittenList;
  declare more: ReturnType<typeof createMore>;
  declare settingsPage: ReturnType<typeof createSettingsPage>;
  declare capture: ReturnType<typeof createCapture>;
  declare mapSearch: ReturnType<typeof createMapSearch>;
  declare eventMist: ReturnType<typeof createEventMist>;
  declare exampleMarks: ReturnType<typeof createExampleMarks>;
  declare taskPlus: ReturnType<typeof createTaskPlus>;
  declare peopleUi: ReturnType<typeof createPeople>;
  declare projectPlus: ReturnType<typeof createProjectPlus>;
  declare effortKeyAt?: number;
  declare effortAllowRender?: boolean;
  declare taskOverlays: ReturnType<typeof createTaskOverlays>;
  declare zoteroUi: ReturnType<typeof createZoteroUi>;
  declare emptyStates: ReturnType<typeof createEmptyStates>;
  declare tooltipPreference: ReturnType<typeof createTooltipPreference>;
  declare onboarding: ReturnType<typeof createOnboarding>;
  /** 下方各页（第一次离开今日页、或今日页完成任务时才建） */
  declare lower?: LowerPages;
  /** 取消订阅索引改动 */
  declare unsub: ReturnType<Index['subscribe']>;
  declare resize: ResizeObserver;
  /** 改尺寸后的重画：尺寸停下来再排 */
  declare resizeSettle: ReturnType<typeof createResizeSettle>;
  declare resizeLive: ReturnType<typeof createResizeLive>;
  /** 排着的那一帧（0 = 没排）与它所在的窗口（视图在弹出窗口里时是那个窗口：主窗口最小化或被挡住时它的动画帧会停） */
  declare raf: number;
  declare rafWin?: Window;
  /** 被挡下的重画：等停手后补 */
  declare holdTimer: number;
  declare renderHeld: boolean;
  /** 过场途中又要重画：过场播完后补一次 */
  declare redrawAtRest?: boolean;
  /** 上次渲染的签名（数据版本、时刻、尺寸、当前页……）；null 表示下次一定重画 */
  declare sig: string | null;
  /** 上次完整 render() 已同步进模型/时钟/DOM 的非尺寸签名（版本、日期、时刻、页、详情、主题） */
  declare nonSizeSig: string | null;
  /** 改尺寸过渡期已原地改动过 DOM/SVG（尚未精确收口）：为 true 时禁止与起始 sig 相同短路 */
  declare resizeDirty: boolean;
  declare lastTime: string;
  /** 今日页数据的签名与数据本身 */
  declare todayKey: string;
  declare view: DayView;
  /** 正在换页（go 里同步渲染期间） */
  declare navigating: boolean;
  /** 正在离开当前页、存下没改完的名字（leavePage） */
  declare leaving?: boolean;
  /** 下方各页的风景缓存（按页） */
  declare scenes?: Record<string, SceneCache>;
  /** 每页最近一张风景的节点 */
  declare sceneNodes?: Record<string, SceneNodes> | null;
  /** 每页最多 4 个尺寸的纯净风景模板（侧栏反复开合回到已见宽度时零路径重算、C++ 克隆 < 1ms；数据/主题/滚动变动即自动换键失效） */
  declare sceneLru?: Record<string, Map<string, {doc: Document; parts: readonly Part[]; frag: DocumentFragment}>> | null;
  /** 设置 / 首次起航开着（它们画完框后要重新找滚动区） */
  declare moreModal: boolean;
  /** frames() 末尾重放“还有 N 项”的次数（性能批：下方各页紧接着不必再放一遍） */
  declare moreRuns?: number;
  /** 上次生效的隐藏模块（逗号相连），看这次有没有变 */
  declare hiddenKey?: string;
  /** 升级纸条关掉后焦点回到哪里 */
  declare upgradeReturn: (Element & {focus?(options?: FocusOptions): void}) | null;

  constructor(leaf: WorkspaceLeaf, plugin: CompassPlugin){ super(leaf); this.plugin = plugin; this.page = 'today'; this.ui = {detail: null, journalFollow: true}; this.perf = {renders: 0, last: null, samples: []}; }
  getViewType(){ return VIEW_TYPE; }
  getDisplayText(){ return '潮线'; }
  getIcon(){ return 'compass'; }

  async onOpen(){
    this.scope = new Scope(this.app.scope); // 这个视图自己的按键表：Obsidian 先问它，再问自己的快捷键（ui/ideas.ts 登记 Ctrl / Cmd + 回车）
    const p = this.plugin;
    this.root = this.contentEl.createDiv({cls: 'compass-root'});
    HOST.attach(this.root);
    this.motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
    this.registerDomEvent(this.motionPreference, 'change', event => {
      if (event.matches) this.stopMotion();
    });
    // 过场模块要读的几样：是否就绪、过场设置（完整 / 简洁 / 关闭）、今天的日期、今日重点（大脑节点接力用）
    HOST.onTransitionEnd = () => {
      if (!this.root.isConnected) return;
      if (this.redrawAtRest) {
        this.redrawAtRest = false;
        this.render(true);
      } else {
        this.more.update();
        this.taskOverlays.layout();
      }
    };
    // （读取时现算：访问器里转调箭头函数，箭头函数里的 this 就是视图）
    const ui = () => ({...(this.lower?.data?.ui || {}), page: this.page}), motion = () => this.plugin.local?.device?.motion || 'full', clock = () => this.plugin.clock(),
      tasks = () => this.lower?.data?.tasks || [...this.plugin.index.tasks.values()];
    HOST.paper = {ready: true, data: {get ui(){ return ui(); }, get settingsR27(){ return {motion: motion()}; }, get clock(){ return clock(); }, get tasks(){ return tasks(); }}};
    this.hand = createHandFont();
    this.art = createR12Art({data: {clock: p.clock(), ui: {}, cache: {}}, ink, circle, icon});
    this.frame = buildFrame(this.root, this.hand);
    attachHelp(this.root); // “?”说明盯这个视图的 #help（T-001：随视图挂上，onClose 里摘下）
    this.today = createToday({root: this.root, art: this.art, ui: this.ui, effortProjects: () => this.effortProjectOptions()});
    this.todayReward = createTodayReward();
    // 输入法组字（拼音、五笔……）期间：整页不重画，也不让各页的 input 监听器处理半成品（原型的搜索框每打一下就重画并重设光标，
    // 会把组字打断，拼音字母留在框里）。组字结束时补发一次 input，再补上被挡下的重画。最先登记，排在所有监听器之前。
    // CodeMirror（任务正文）自己处理组字，不拦它的事件，只挡重画。
    this.composing = false;
    const cm = (e: Event) => !!(e.target as Element | null)?.closest?.('.cm-editor');
    this.registerDomEvent(this.root, 'compositionstart', () => { this.composing = true; }, {capture: true});
    this.registerDomEvent(this.root, 'input', (e: Event) => { if (((e as InputEvent).isComposing || this.composing) && !cm(e)) e.stopImmediatePropagation(); }, {capture: true});
    this.registerDomEvent(this.root, 'compositionend', e => {
      this.composing = false;
      const target = e.target as Element | null;
      window.setTimeout(() => {
        if (!cm(e) && target?.isConnected) target.dispatchEvent(new Event('input', {bubbles: true}));
        this.releaseRender();
      }, 0);
    }, {capture: true});
    this.actions = todayActions(p.writer, () => p.clock());
    this.more = createMore(this.root);
    createFocusGuard(this); // 0.9.3：Tab 不落到看不见的地方
    this.settingsPage = createSettingsPage({view: this, plugin: p});
    this.capture = createCapture({view: this, plugin: p});
    this.saveJournal = createJournalForm(this);
    createDoubtBar({view: this, plugin: p});
    this.unwritten = createUnwrittenList({view: this, plugin: p});
    this.mapSearch = createMapSearch({view: this, plugin: p});
    this.eventMist = createEventMist({view: this});
    this.exampleMarks = createExampleMarks({view: this, plugin: p});
    this.taskPlus = createTaskPlus(this); // 任务页学滴答清单的交互（在原型的监听器之前登记）
    this.peopleUi = createPeople(this); // 0.9 人物：邮包、人物纸、见面了、项目的相关人员
    this.projectPlus = createProjectPlus(this); // 1.1 项目的里程碑增改与关联文献、想法选择器
    this.taskOverlays = createTaskOverlays(this);
    this.zoteroUi = createZoteroUi({view: this, plugin: p});
    this.emptyStates = createEmptyStates({view: this, plugin: p}); // 0.9.3：空状态与没有结果时的一句说明
    this.tooltipPreference = createTooltipPreference(this);
    this.onboarding = createOnboarding({view: this, plugin: p, hand: this.hand});
    // 首次起航的点击、表单、按键先给它（原型也是在捕获阶段先交给它）
    this.registerDomEvent(this.root, 'click', e => { if (this.onboarding.click(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }, {capture: true});
    this.registerDomEvent(this.root, 'submit', e => { if ((e.target as HTMLFormElement).dataset?.obForm && this.onboarding.submit(e.target as HTMLFormElement)) { e.preventDefault(); e.stopImmediatePropagation(); } }, {capture: true});
    // 按键挂在视图所在窗口的 document 上（registerDocEvent：视图搬进弹出窗口时跟过去）
    this.registerDocEvent('keydown', e => { if (this.root.isConnected && this.onboarding.key(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }, {capture: true});
    // ?：只在潮线是当前视图、焦点不在输入框里时
    this.registerDocEvent('keydown', e => { if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || !this.root.isConnected || (e.target as Element).closest?.('input,textarea,select,[contenteditable],.cm-editor')) return;
      if (this.app.workspace.getActiveViewOfType?.(CompassView) !== this && !this.root.contains(this.root.doc.activeElement)) return; e.preventDefault(); this.toggleHelp(); });
    // 打开时停在：上次所在的页，或今日
    const D = p.local?.device, last = p.local?.lastPage;
    if (D?.start === 'last' && last && (last === 'today' || PAGES.includes(last))) this.page = resolveVisiblePage(last, D.hiddenModules);
    this.registerDomEvent(this.root, 'scroll', () => this.more.paint(), {capture: true, passive: true});
    // 字体（数字用的 IBM Plex Mono）晚到时版式会变：到了再重放一次“还有 N 项”
    const fonts = this.root.doc.fonts; // 视图所在 document 的字体
    void fonts?.ready.then(() => { if (this.root.isConnected) this.more.update(); });
    if (fonts) this.registerDomEvent(fonts, 'loadingdone', () => this.more.update());
    this.applyDevice(false);
    this.registerEvent(this.app.workspace.on('css-change', () => this.theme()));
    // 视图搬到另一个窗口（弹出窗口，或搬回主窗口）：那个窗口的样式表是另一份，字号要在那份上再改一遍；配色按那个窗口的主题再看一次
    // 原型模块经 HOST 挂在窗口上的拖动监听器也一起搬过去；并立即释放原窗口的风景缓存引用，避免旧 Document 驻留
    this.register(this.root.onWindowMigrated(() => { this.today?.clearResizeAnchor(); this.pruneSceneCaches(this.root.ownerDocument); if (HOST.root === this.root) HOST.migrate(); this.applyDevice(); }));
    this.registerDomEvent(this.root, 'click', e => { void this.click(e); });
    this.registerDomEvent(this.root, 'submit', e => { void this.submit(e); });
    this.registerDomEvent(this.root, 'input', e => this.todayInput(e));
    this.registerDomEvent(this.root, 'pointerdown', e => {
      if (this.page === 'today' && this.ui.effortOpen && !(e.target as Element).closest?.('#today-effort-pop, [data-action="open-effort"], [data-investment], #feedback')) {
        this.ui.effortOpen = false;
        this.renderEffort();
      }
    });
    this.registerDocEvent('keydown', e => {
      if (this.page === 'today' && this.ui.effortOpen && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.ui.effortOpen = false;
        this.renderEffort();
        this.root.querySelector<HTMLElement>('.today-effort-add')?.focus({preventScroll: true});
      }
    });
    this.registerDomEvent(this.root, 'pointerdown', e => this.dialDown(e));
    this.registerDomEvent(this.root, 'keydown', e => { void this.dialKey(e); });
    this.unsub = p.index.subscribe(() => this.schedule());
    this.resizeLive = createResizeLive((w, h, exact) => this.liveResize(w, h, exact));
    this.resizeSettle = createResizeSettle(() => this.root.win, {live: (w, h) => this.resizeLive.track(w, h), run: () => this.renderResize()});
    this.resize = new ResizeObserver(list => { const r = list[list.length - 1].contentRect; this.resizeSettle.resized(r.width, r.height); }); this.resize.observe(this.root);
    this.registerInterval(window.setInterval(() => { const t = p.clock().time; if (t !== this.lastTime) this.schedule(); }, 15000));
    this.render();
    if (p.local && !p.local.onboarded) window.setTimeout(() => this.startVoyage(), 400);
    else window.setTimeout(() => this.upgradeSlip(), 600);
    this.app.workspace.onLayoutReady(() => { p.doubts.tidy(); void this.unwritten.start(); });
  }
  refreshAI(){ this.lower?.ai?.refresh(); }
  // 视图所在窗口的 document 上的监听（快捷键、Esc、拖动时的 dragover 等）：视图搬到别的窗口（弹出窗口，或搬回主窗口）时摘下来挂到那个窗口上，视图关闭时摘掉。
  // 规范收尾批：原来挂在主窗口的 document 上，视图在弹出窗口里时收不到
  registerDocEvent<K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void, options?: AddEventListenerOptions){
    let doc: Document | null = null;
    const bind = () => { const next = this.root.doc; if (next === doc) return; doc?.removeEventListener(type, fn, options); doc = next; doc.addEventListener(type, fn, options); };
    bind();
    this.register(this.root.onWindowMigrated(bind));
    this.register(() => doc?.removeEventListener(type, fn, options));
  }
  async onClose(){
    this.scope = null;
    this.today?.destroy(); this.todayReward?.leave(); this.projectPlus?.close(); this.taskPlus?.leave(); this.taskPlus?.destroy?.(); window.clearTimeout(this.holdTimer);
    await this.lower?.close(); this.unsub?.(); this.resize?.disconnect(); this.resizeSettle?.cancel(); this.resizeLive?.cancel(); this.rafWin?.cancelAnimationFrame(this.raf);
    if (HOST.root === this.root) {
      HOST.transition?.finish();
      HOST.onTransitionEnd = null;
      HOST.paper = null;
      detachHelp();
      HOST.detach();
    }
    this.pruneSceneCaches();
  }

  // 配色：跟随 Obsidian（明暗主题）或固定纸 / 夜航
  theme(){ const t = this.plugin.local?.device?.theme || 'obsidian'; this.root.dataset.theme = t === 'obsidian' ? (this.root.doc.body.classList.contains('theme-dark') ? 'night' : 'paper') : t; }
  // 这台设备的偏好生效：配色、字号、习惯旁的最近 7 天
  applyDevice(rerender = true){
    const D: Partial<CompassPlugin['local']['device']> = this.plugin.local?.device || {};
    this.theme(); fontScale(this.root, Number(D.font) || 1);
    this.root.classList.toggle('compass-no-week', D.week === false);
    this.root.dataset.motion = D.motion || 'full';
    if (this.root.dataset.motion === 'off') this.stopMotion();
    this.tooltipPreference.apply();
    this.frame.modules(D.hiddenModules);
    const hiddenKey = normalizeHiddenModules(D.hiddenModules).join(), changed = this.hiddenKey !== undefined && this.hiddenKey !== hiddenKey; this.hiddenKey = hiddenKey;
    if (changed) this.onboarding?.stopTour();
    if (!isModuleVisible('ai', D.hiddenModules)) this.lower?.ai?.stop(); // 不论停在哪一页：看不见的对话不能接着跑
    if (!isModuleVisible(this.page, D.hiddenModules)) {
      this.leavePage(CORE_MODULE);
      this.page = CORE_MODULE; this.ui.detail = null; this.ui.chooseFocus = false; this.root.querySelector('#sheet')!.scrollTop = 0;
    }
    this.mapSearch?.refresh(); // 换页之后再画，小地图才标得对当前页
    if (changed && this.settingsPage?.isOpen()) this.settingsPage.refresh(); // 别的标签页里开着的设置，开关也跟上
    if (rerender) this.render(true);
  }
  stopMotion(){
    HOST.transition?.finish();
    this.todayReward?.settle();
  }
  openSettings(jump?: string){ this.onboarding?.close(); this.settingsPage.open(jump); }
  // 升级后的小纸条（设计说明 22.1）：上次用的版本之后有变化就列出来，点 × 关掉；第一次装（走首次起航）不弹
  upgradeSlip(){
    const L = this.plugin.local, now = this.plugin.manifest?.version; if (!L || !now) return;
    const from = L.version; L.version = now; if (from !== now) void this.plugin.saveSettings();
    if (!from || from === now) return;
    const list = changesSince(from, now); if (!list.length) return;
    this.root.querySelector('.upgrade-slip')?.remove();
    // 0.9.3（评审 P1-1）：按版本分组，只展开最近一个版本，其余收在“更早的变化”；纸是实的（不透字）；是对话框，Esc 关，关后焦点回原处
    const group = ([v, items]: ChangeEntry) => [h('h4', {class: 'upgrade-ver mono'}, v), h('ul', null, items.map(x => h('li', null, x)))];
    const [first, ...rest] = list, more = rest.reduce((n, [, items]) => n + items.length, 0);
    this.upgradeReturn = this.root.doc.activeElement;
    insertNodes(this.root.querySelector('#sheet')!, 'beforeend', () => h('div', {class: 'ob-slip ob-finale hand-popup upgrade-slip', role: 'dialog', 'aria-labelledby': 'upgrade-title'},
      h('button', {class: 'inline-close', 'data-action': 'close-upgrade', 'aria-label': '关掉'}, '×'),
      h('h3', {class: 'upgrade-title', id: 'upgrade-title'}, '这次的变化', h('small', {class: 'mono'}, from + ' → ' + now)),
      h('div', {class: 'upgrade-body'}, group(first), rest.length ? h('details', {class: 'upgrade-more'}, h('summary', null, `更早的变化（${more} 条）`), rest.map(group)) : null)));
    const slip = this.root.querySelector<HTMLElement>('.upgrade-slip')!;
    slip.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closeUpgrade(); } });
    slip.querySelector<HTMLElement>('.inline-close')!.focus({preventScroll: true});
    this.frames();
  }
  closeUpgrade(){ const slip = this.root.querySelector('.upgrade-slip'); if (!slip) return; slip.remove(); const back = this.upgradeReturn; this.upgradeReturn = null; if (back?.isConnected && back !== back.doc.body) back.focus?.({preventScroll: true}); }
  // 装着示例航程时写下第一篇自己的笔记：提示一次要不要清除示例（设计说明 22.5）。只问一次（记在这台设备上）。
  noteCreated(path: string){
    const L = this.plugin.local, ex = L?.examples || [];
    if (!ex.length || L.examplesAsked || !path.endsWith('.md') || ex.includes(path)) return false;
    const folders = (['journal', 'tasks', 'projects', 'people', 'goals', 'ideas', 'literature', 'books'] as const).map(k => FOLDERS[k] + '/');
    if (!folders.some(f => path.startsWith(f))) return false;
    L.examplesAsked = true; void this.plugin.saveSettings();
    this.frame.feedback('写下了第一篇自己的笔记。示例航程还要留着吗？', null, null, {label: '清除示例', run: () => { this.openSettings('data'); this.settingsPage.ask('clear-examples'); }});
    return true;
  }
  startVoyage(){ this.settingsPage.close(false); this.go('today'); this.onboarding.open(); }
  schedule(){ if (this.raf) return; const win = this.rafWin = this.root.win; this.raf = win.requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
  // 马上画，排着的那次作废：视图刚露出来或藏起来（ResizeObserver 回调里，赶在这一帧画出来之前）
  renderNow(){ if (this.raf) { this.rafWin?.cancelAnimationFrame(this.raf); this.raf = 0; } this.render(); }
  // 改尺寸收口补绘：若期间发生非尺寸变化（时钟/索引/数据版本/主题）、已有排队的普通渲染或正处换页过场，则优先完整 render()，绝不吞掉模型更新
  renderResize(){
    const hadScheduled = !!this.raf;
    if (this.raf) { this.rafWin?.cancelAnimationFrame(this.raf); this.raf = 0; }
    if (!this.root?.isConnected) return;
    const width = this.root.clientWidth, height = this.root.clientHeight;
    const p = this.plugin, {date, time} = p.clock();
    const curNonSize = [p.index.version, date, time, this.page, this.ui.detail, this.root.dataset.theme].join('|');
    if (!(width > 0 && height > 0) || !this.sig || !this.resizeLive?.active || hadScheduled || this.nonSizeSig !== curNonSize || this.root.hasAttribute('data-r35-run')) {
      this.resizeLive?.reset();
      this.resizeDirty = false;
      this.render(hadScheduled || this.nonSizeSig !== curNonSize || this.root.hasAttribute('data-r35-run'));
      return;
    }
    const t0 = performance.now();
    const ok = this.liveResize(width, height, true, true);
    this.resizeLive.reset();
    if (!ok) { this.resizeDirty = false; this.render(true); return; }
    const total = +(performance.now() - t0).toFixed(2);
    this.perf.renders++; this.perf.last = {dom: 0, layout: 0, scenery: total, total, page: this.page};
  }
  syncSvgBox(svg: SceneSvg, w: number, h: number){
    const mh = Math.max(h, 1);
    if (svg.dataset.w !== String(w) || svg.dataset.h !== String(mh)) {
      svg.setAttribute('viewBox', `0 0 ${w} ${mh}`); svg.style.width = w + 'px'; svg.style.height = mh + 'px';
      svg.dataset.w = w as unknown as string; svg.dataset.h = mh as unknown as string;
    }
  }
  pruneSceneCaches(keepDoc?: Document){
    if (!keepDoc) { this.sceneNodes = null; this.sceneLru = null; return; }
    if (this.sceneLru) {
      for (const [pg, map] of Object.entries(this.sceneLru)) {
        for (const [k, entry] of map) if (entry.doc !== keepDoc) map.delete(k);
        if (!map.size) delete this.sceneLru[pg];
      }
    }
    if (this.sceneNodes) {
      for (const [pg, entry] of Object.entries(this.sceneNodes)) {
        if (entry.nodes.length && entry.nodes[0].ownerDocument !== keepDoc) delete this.sceneNodes[pg];
      }
    }
  }
  sceneCacheKey(page: string, w: number, h: number): string{
    const p = this.plugin, {date, time} = p.clock(), rw = Math.round(w), rh = Math.round(h);
    if (page === 'today') {
      const sheet = this.root.querySelector('#sheet'), journal = this.root.querySelector('#journal'), trail = this.root.querySelector('#trail');
      return ['today', p.index.version, date, time, this.ui.detail, !!this.ui.effortOpen, this.root.dataset.theme, this.root.dataset.fontScale, rw, rh, Math.round(sheet?.scrollTop || 0), Math.round(journal?.scrollTop || 0), Math.round(trail?.scrollTop || 0)].join('|');
    }
    const base = this.lower?.sceneKey(page);
    if (!base) return '';
    const extra = page === 'review' ? [...this.root.querySelectorAll('#review .log-scroll')].map(e => Math.round(e.scrollTop)).join(',') : '';
    return `${base}|${rw}x${rh}|${extra}`;
  }
  mountCachedScene(svg: SceneSvg, page: string, key: string): boolean{
    if (!key) return false;
    const map = this.sceneLru?.[page];
    const hit = map?.get(key);
    if (!hit) return false;
    if (hit.doc !== svg.ownerDocument) {
      map!.delete(key);
      return false;
    }
    // 命中即提升至最新使用位（真 LRU，而非按写入 FIFO 淘汰）
    map!.delete(key);
    map!.set(key, hit);
    svg.replaceChildren(hit.frag.cloneNode(true));
    const entry: SceneNodes = {parts: hit.parts, nodes: [...svg.childNodes]};
    this.sceneNodes ??= {}; this.sceneNodes[page] = entry;
    svg.__compassScene = entry;
    return true;
  }
  saveCachedScene(svg: SceneSvg, page: string, key: string, partsList: readonly Part[]){
    if (!key) return;
    this.sceneLru ??= {};
    let map = this.sceneLru[page];
    if (!map) { map = new Map(); this.sceneLru[page] = map; }
    for (const [k, entry] of map) if (entry.doc !== svg.ownerDocument) map.delete(k);
    const frag = svg.ownerDocument.createDocumentFragment();
    for (const node of svg.childNodes) frag.append(node.cloneNode(true));
    map.delete(key);
    map.set(key, {doc: svg.ownerDocument, parts: partsList, frag});
    if (map.size > 4) map.delete(map.keys().next().value!);
  }
  // 改尺寸帧内原地同步（严格先读后写，杜绝 SVG 写后再量按钮/滚动区引发的强制同步重排）：
  // 返回 true 表示本帧已 100% 精确落地（无需停下后再重画）；false 表示走了轻量跟手或尚有待补绘，停下 1 帧后收口
  liveResize(width: number, height: number, exact: boolean, updateMore = false): boolean{
    if (!this.root?.isConnected || !(width > 0 && height > 0)) return true;
    if (this.navigating) { this.redrawAtRest = true; this.resizeDirty = true; return false; }
    // 改宽途中若换页过场仍在播（data-r35-run），立即结束过场撤掉位移/裁剪/覆盖层，本帧直接按当前宽度同步，杜绝宽度固定后才突跳
    if (this.root.hasAttribute('data-r35-run')) {
      this.redrawAtRest = false;
      if (HOST.root === this.root) HOST.transition?.finish();
      else this.root.removeAttribute('data-r35-run');
    }
    if (!this.sig) return false;
    const p = this.plugin, {date, time} = p.clock();
    const curNonSize = [p.index.version, date, time, this.page, this.ui.detail, this.root.dataset.theme].join('|');
    const nonSizeSynced = this.nonSizeSig === curNonSize;
    if (exact && !nonSizeSynced) return false;
    const nextSig = [p.index.version, date, time, this.page, this.ui.detail, width, height, this.root.dataset.theme].join('|');
    // 有待补绘（如 1440→1320→1200→1320→1440 折返）时禁止相同签名短路
    if (!this.resizeDirty && nonSizeSynced && nextSig === this.sig) return true;
    const svg = this.root.querySelector<SceneSvg>('#scenery');
    if (!svg) return false;
    if (this.page === 'today') {
      if (!this.view) return false;
      const box = this.sheetBox(), rootBox = this.root.getBoundingClientRect();
      this.today.fit({...box, bottom: box.scroll ? Infinity : rootBox.bottom}, exact ? 'settle' : 'live');
      const todo = this.measureFrames(exact);
      if (updateMore) this.more.update(); else this.more.reposition();
      if (this.eventMist?.open) this.eventMist.position();
      const fastOk = !exact && this.today.syncScenery(svg, this.view, box, false);
      if (fastOk) {
        this.syncSvgBox(svg, box.width, box.height);
        delete this.sceneNodes?.today;
        svg.__compassScene = {parts: [], nodes: [...svg.childNodes]};
        this.applyFrames(todo);
        this.resizeDirty = true;
        return false;
      }
      const ckey = this.sceneCacheKey('today', box.width, box.height);
      if (this.mountCachedScene(svg, 'today', ckey)) {
        this.syncSvgBox(svg, box.width, box.height);
        this.todayReward.show(svg, this.view, p.local?.device?.motion !== 'off' && !this.motionPreference.matches);
        this.applyFrames(todo);
        if (nonSizeSynced) { this.today.endResize(); this.resizeDirty = false; this.sig = nextSig; return true; }
        this.resizeDirty = true;
        return false;
      }
      const scene = this.today.scenery(this.view, box);
      this.syncSvgBox(svg, box.width, box.height);
      this.showScene(svg, scene, false);
      this.saveCachedScene(svg, 'today', ckey, scene);
      this.todayReward.show(svg, this.view, p.local?.device?.motion !== 'off' && !this.motionPreference.matches);
      this.applyFrames(todo);
      if (nonSizeSynced) { this.today.endResize(); this.resizeDirty = false; this.sig = nextSig; return true; }
      this.resizeDirty = true;
      return false;
    }
    if (!this.lower) return false;
    const sheet = this.root.querySelector('#sheet');
    if (!sheet) return false;
    // 1. 先更新当前页 HTML 定位（不重建 DOM），再一次性完成所有布局读取（sheetBox / 手绘框 / “还有 N 项”）
    this.lower.resize(this.page, width, height, exact);
    if (this.page === 'projects' && this.root.hasAttribute('data-link-picker')) this.projectPlus?.layout();
    if (this.page === 'tasks') this.taskOverlays?.layout();
    const box = sheet.getBoundingClientRect();
    const todo = this.measureFrames(exact);
    if (updateMore) this.more.update(); else this.more.reposition();
    // 2. 尝试在原 #scenery 上增量同步（ai 始终精确、thought/tasks 精确与轻量皆原地、其余页轻量原地）
    if (this.lower.syncScenery(this.page, svg, box, exact)) {
      this.syncSvgBox(svg, box.width, box.height);
      delete this.scenes?.[this.page];
      delete this.sceneNodes?.[this.page];
      svg.__compassScene = {parts: [], nodes: [...svg.childNodes]};
      this.applyFrames(todo);
      if ((exact || this.page === 'ai') && nonSizeSynced) { this.resizeDirty = false; this.sig = nextSig; return true; }
      this.resizeDirty = true;
      return false;
    }
    // 3. 需重建精确风景描述时：优先复用该尺寸的纯净模板（< 1ms），未命中时在 SVG 改动前算完再一次性写 DOM
    if (exact) {
      const ckey = this.sceneCacheKey(this.page, box.width, box.height);
      if (this.mountCachedScene(svg, this.page, ckey)) {
        this.syncSvgBox(svg, box.width, box.height);
        this.scenes ??= {}; this.scenes[this.page] = {w: box.width, h: Math.max(box.height, 1), scene: this.sceneNodes![this.page].parts};
        this.applyFrames(todo);
        this.resizeDirty = false;
        this.sig = nextSig;
        return true;
      }
      const scene = this.lower.scenery(box);
      this.syncSvgBox(svg, box.width, box.height);
      this.scenes ??= {}; this.scenes[this.page] = {w: box.width, h: Math.max(box.height, 1), scene};
      this.showScene(svg, scene, false);
      this.saveCachedScene(svg, this.page, ckey, scene);
      this.applyFrames(todo);
      this.resizeDirty = false;
      this.sig = nextSig;
      return true;
    }
    this.syncSvgBox(svg, box.width, box.height);
    this.applyFrames(todo);
    this.resizeDirty = true;
    return false;
  }

  // force：界面状态在别处改过（例如展开详情）；不给就按“数据版本 + 时刻 + 尺寸 + 当前页 + 展开的详情 + 配色”判断要不要重画
  // 被挡下的重画：组字结束或停手后补一次
  releaseRender(){ window.clearTimeout(this.holdTimer); this.holdTimer = 0; if (this.renderHeld) { this.renderHeld = false; this.render(true); } }
  render(force = false): void{
    if (!this.root?.isConnected || this.leaving) return;
    // 组字中不重画；在任务详情里打字时，写回引起的重画等停手 1.2 秒后再做（不打断光标，不搬动编辑器）
    if (this.composing) { this.renderHeld = true; return; }
    const hold = this.taskPlus?.holdRender?.() || this.projectPlus?.holdRender?.() || this.todayEffortHold() || 0;
    if (hold) { this.renderHeld = true; window.clearTimeout(this.holdTimer); this.holdTimer = window.setTimeout(() => this.releaseRender(), hold); return; }
    const width = this.root.clientWidth, height = this.root.clientHeight;
    if (!width) return;
    const t0 = performance.now(), p = this.plugin, {date, time} = p.clock();
    const curNonSize = [p.index.version, date, time, this.page, this.ui.detail, this.root.dataset.theme].join('|');
    const sig = [p.index.version, date, time, this.page, this.ui.detail, width, height, this.root.dataset.theme].join('|');
    if (!force && !this.resizeDirty && sig === this.sig && this.nonSizeSig === curNonSize) { this.perf.skipped = (this.perf.skipped || 0) + 1; return; }
    if (this.root.hasAttribute('data-r35-run')) this.redrawAtRest = true;
    this.sig = sig;
    this.nonSizeSig = curNonSize;
    this.resizeDirty = false;
    this.resizeLive?.reset();
    this.lastTime = time;
    this.frame.nav(this.page); this.frame.clock(date, time); this.frame.compass(this.page);
    this.today.el.hidden = this.page !== 'today';
    if (this.page !== 'today') return this.renderLower(t0, width, height);
    this.lower?.hide();
    const todayKey = [p.index.version, date, time].join('|');
    if (this.todayKey !== todayKey) {
      this.view = dayView(p.index, date, time);
      this.todayKey = todayKey;
    }
    const v = this.view;
    this.today.render(v);
    const t1 = performance.now();
    const box = this.sheetBox(), rootBox = this.root.getBoundingClientRect();
    this.today.fit({...box, bottom: box.scroll ? Infinity : rootBox.bottom});
    this.more.update();
    const t2 = performance.now();
    // 数字写进 dataset / 属性时由 DOM 转成字符串（下同）
    const svg = this.root.querySelector<SceneSvg>('#scenery')!, w = box.width, h = Math.max(box.height, 1);
    const scene = this.today.scenery(v, box);
    if (svg.dataset.w !== String(w) || svg.dataset.h !== String(h)) { svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.style.width = w + 'px'; svg.style.height = h + 'px'; svg.dataset.w = w as unknown as string; svg.dataset.h = h as unknown as string; }
    this.showScene(svg, scene);
    this.saveCachedScene(svg, 'today', this.sceneCacheKey('today', w, h), scene);
    this.todayReward.show(svg, v, p.local?.device?.motion !== 'off' && !this.motionPreference.matches);
    this.frames();
    if (this.eventMist?.open) this.eventMist.position(); // 尺寸、上方文字变了，详情重新找位置
    const t3 = performance.now();
    this.perf.renders++; this.perf.last = {dom: +(t1 - t0).toFixed(2), layout: +(t2 - t1).toFixed(2), scenery: +(t3 - t2).toFixed(2), total: +(t3 - t0).toFixed(2)};
    this.perf.samples.push(this.perf.last.total); if (this.perf.samples.length > 50) this.perf.samples.shift();
  }

  // 下方五页：原型模块画 DOM，风景每次重画（原型就是这样；以后按页加缓存）
  createLower(){ return createLower(this); }
  renderLower(t0: number, width: number, height: number){
    this.lower ??= createLower(this);
    const reused = this.lower.render(this.page, this.navigating, width, height);
    const t1 = performance.now();
    // 和原型一样：先画风景与手绘框，版式定下来之后再放“还有 N 项”
    // 性能批：手绘框（frames）的最后一步若刚放过一遍（页里有纸条、设置开着时），这里不再重复——两次之间没有改动，第二遍量到的、写的都与第一遍相同
    const runs = this.moreRuns;
    this.drawScenery(reused);
    const t2 = performance.now();
    if (this.moreRuns === runs) this.more.update();
    const t3 = performance.now();
    this.perf.renders++; this.perf.last = {dom: +(t1 - t0).toFixed(2), scenery: +(t2 - t1).toFixed(2), layout: +(t3 - t2).toFixed(2), total: +(t3 - t0).toFixed(2), page: this.page};
  }
  // reused：这一页原样露出来，风景也用上次画好的那张（每页记一张）
  drawScenery(reused = false): void{
    if (this.page === 'today') { this.sig = null; return this.render(); }
    if (!reused && this.root.hasAttribute('data-r35-run')) this.redrawAtRest = true;
    this.scenes ??= {};
    const svg = this.root.querySelector<SceneSvg>('#scenery')!;
    const cached = reused && this.scenes[this.page];
    const box = cached ? null : this.root.querySelector('#sheet')!.getBoundingClientRect();
    // 没有缓存时 box 一定有
    const w = cached ? cached.w : box!.width, h = cached ? cached.h : Math.max(box!.height, 1);
    if (svg.dataset.w !== String(w) || svg.dataset.h !== String(h)) { svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.style.width = w + 'px'; svg.style.height = h + 'px'; svg.dataset.w = w as unknown as string; svg.dataset.h = h as unknown as string; }
    const scene = cached ? cached.scene : this.lower!.scenery(box);
    if (!cached) this.scenes[this.page] = {w, h, scene};
    this.showScene(svg, scene);
    if (!cached) this.saveCachedScene(svg, this.page, this.sceneCacheKey(this.page, w, h), scene);
    if (!cached || this.plugin.index.examples?.size) this.frames();
  }
  // 每页保留最近一张风景的节点；露出来时只换这一组，同名的 SVG 定义始终只挂一份。
  // 风景每次都重新算出描述；与这一页上次的描述逐项相同（sameParts）就复用上次的节点，不同才按描述建新的。
  // 节点属于建它的那个 document：视图搬进弹出窗口（或搬回来）后，上次的节点在另一个 document 里，这时按描述在当前 document 里重建一份（内容不变，记录不换）。
  showScene(svg: SceneSvg, list: readonly Part[], resetLive = true){
    if (resetLive) this.resizeLive?.reset();
    this.sceneNodes ??= {};
    let scene = this.sceneNodes[this.page];
    if (scene && sameParts(scene.parts, list)) {
      if (scene.nodes.length && scene.nodes[0].ownerDocument !== svg.ownerDocument) scene.nodes = this.buildScene(svg, scene.parts);
      else if (svg.__compassScene !== scene) svg.replaceChildren(...scene.nodes);
    }
    else scene = this.sceneNodes[this.page] = {parts: list, nodes: this.buildScene(svg, list)};
    svg.__compassScene = scene;
  }
  // 按描述在风景所在的 document 里建节点，换掉 #scenery 的内容；返回建好的这组节点
  buildScene(svg: SceneSvg, list: readonly Part[]): ChildNode[]{
    svg.replaceChildren(buildParts(list, svg.ownerDocument));
    wrapAmbient(svg); // 每页的手绘动态：外面套一层再动，不盖掉元素自己的定位
    return [...svg.childNodes];
  }
  // “?”说明：按 ? 开关（不在输入框里时），换页时收起
  toggleHelp(on = this.root.querySelector<HTMLElement>('#help')!.hidden){ const h = this.root.querySelector<HTMLElement>('#help')!; h.hidden = !on; if (!on) h.replaceChildren(); }
  // 离开当前页：换页（go）与当前页被隐藏（applyDevice）共用。先存下正在改的名字，再收起浮在页上的东西，最后是这一页自己的收尾
  leavePage(next: string, transition = false){
    if (next === this.page) return;
    const at = this.root.doc.activeElement as HTMLElement | null;
    if (this.page !== 'today' && at?.matches('input,textarea,[contenteditable]') && this.root.querySelector('#' + this.page)?.contains(at)) at.blur(); // 目标、人物的名字在 change 时存
    this.leaving = true; // 存的时候会要重画：这一页马上就换掉，不必画
    try { this.taskPlus?.saveTitle(); this.projectPlus?.saveEdit(); } finally { this.leaving = false; }
    this.toggleHelp(false); this.mapSearch?.toggleMap(false); this.mapSearch?.closeSearch(); this.eventMist?.dismiss(true);
    // 过场：换页前一刻量下旧画面（新画面在 go 里同步渲染完后的微任务里量），再用 Web Animations 播放
    if (transition && this.root.isConnected) HOST.transition?.before(this.page, next);
    if (this.page === 'today') { this.today.clearResizeAnchor(); this.todayReward.leave(); this.ui.effortOpen = false; }
    if (this.page === 'projects') this.projectPlus?.close();
    if (this.page === 'tasks') { this.taskOverlays.close(); this.taskPlus.leave(); }
  }
  go(page: string){
    if (page !== 'today' && !PAGES.includes(page)) return;
    if (divertHidden(this, page)) return;
    if (this.settingsPage?.isOpen()) this.settingsPage.close(false);
    this.leavePage(page, true);
    if (this.plugin.local && this.plugin.local.lastPage !== page) { this.plugin.local.lastPage = page; void this.plugin.saveSettings?.(); }
    this.page = page; this.ui.detail = null; this.ui.chooseFocus = false; this.root.querySelector('#sheet')!.scrollTop = 0;
    this.navigating = true;
    try { this.render(true); }
    catch (error) {
      // 换页绘制中断时，收起过场并清掉上一页的底图。下一次仍可重新渲染。
      const scene = this.root.querySelector<SceneSvg>('#scenery')!;
      if (scene.__compassScene !== this.sceneNodes?.[page]) { scene.replaceChildren(); scene.__compassScene = null; }
      HOST.transition?.finish();
      this.sig = null;
      throw error;
    } finally { this.navigating = false; }
  }

  // 纸的范围（风景的坐标系）。窄视图里纸会上下滚动（narrow.css）：这时取整段内容——左上角是内容的起点（随滚动位置换算），
  // 宽是去掉右侧留白的内容宽，高是今日页的内容高（不用 scrollHeight：风景自己也撑高滚动范围，会只增不减）。
  sheetBox(): SheetBox{
    const sheet = this.root.querySelector('#sheet')!, r = sheet.getBoundingClientRect(), cs = getComputedStyle(sheet);
    if (cs.overflowY !== 'auto') return {...(r.toJSON() as Omit<SheetBox, 'scroll'>), scroll: false};
    const w = sheet.clientWidth - (parseFloat(cs.paddingRight) || 0), top = r.top - sheet.scrollTop, page = this.today.el, h = page.offsetTop + page.offsetHeight;
    return {x: r.left, y: top, left: r.left, top, width: w, height: h, right: r.left + w, bottom: top + h, scroll: true};
  }

  // 手绘框：按钮（.outline）与面板（.hand-panel / .hand-pill），尺寸没变就不重画
  // 先把所有要画的框量完（measureFrames），再一起写（applyFrames）：边量边写或 SVG 写后再量都会触发强制同步重排
  measureFrames(exact = true){
    const todo: {el: HTMLElement; w: number; h: number; btn: boolean; cls: string; key: string}[] = [], SEL = 'button.outline, .hand-panel, .hand-pill, .hand-popup, #capture, #map';
    // 只看露在外面的：侧栏、顶部条、当前这一页、盖在纸上的几层（隐藏的页里几百个按钮不必一个个看）
    const scopes = [this.root.querySelector('.rail'), this.root.querySelector('.page-head'), this.root.querySelector('#feedback'), this.root.querySelector('#capture:not([hidden])'), this.root.querySelector('#map:not([hidden])'), this.root.querySelector('#notices'), this.root.querySelector('#search:not([hidden])'),
      ...this.root.querySelectorAll('#sheet > section.page:not([hidden]), #sheet > :not(section):not(#scenery):not(#sky), .compass-root > .tour-card')].filter(Boolean) as HTMLElement[];
    for (const scope of scopes) for (const el of [...(scope.matches(SEL) ? [scope] : []), ...scope.querySelectorAll<HTMLElement>(SEL)]) {
      const btn = el.matches('button.outline') && !el.matches('.hand-panel'), cls = btn ? 'hand-button-frame' : 'hand-popup-frame', first = el.firstElementChild, svg = first?.classList.contains(cls) ? first as SVGSVGElement : null;
      // 过渡中已画好的 .hand-pill（如大脑页 25 个节点胶囊）留到收口那帧统一刷新描边，避免每帧重算 25 份路径
      if (!exact && svg && el.classList.contains('hand-pill')) continue;
      const w = el.offsetWidth, h = el.offsetHeight; if (!w && !h) continue;
      const key = w + ',' + h;
      if (svg?.dataset.size === key) continue;
      todo.push({el, w, h, btn, cls, key});
    }
    return todo;
  }
  applyFrames(todo: {el: HTMLElement; w: number; h: number; btn: boolean; cls: string; key: string}[]){
    for (const {el, w, h, btn, cls, key} of todo) {
      let svg = (el.firstElementChild?.classList.contains(cls) ? el.firstElementChild : el.querySelector(':scope > .' + cls)) as SVGSVGElement | null;
      svg ??= el.createSvg('svg', {cls, attr: {'aria-hidden': 'true'}, prepend: true});
      svg.dataset.size = key; svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      setNodes(svg, () => btn ? buttonFrameEl(w, h) : el.classList.contains('hand-pill') ? pillFrameEl(w, h) : popupFrameEl(w, h));
    }
  }
  updateFrames(){
    this.applyFrames(this.measureFrames());
  }
  frames(){
    this.taskPlus?.layout();
    this.projectPlus?.layout();
    this.taskOverlays?.layout();
    this.zoteroUi?.layout();
    this.emptyStates?.layout();
    this.exampleMarks?.apply(); // 示例笔记的淡墨与“例”字印（先加印，手绘框量到的才是加印后的尺寸）
    this.updateFrames();
    // 设置、首次起航和纸条不经过页面渲染：它们画完框后重新找滚动区，好画手绘小三角
    if (this.root.querySelector('.settings-view, .onboarding, .hand-popup, #search:not([hidden])') || this.moreModal) { this.moreModal = !!this.root.querySelector('.settings-view, .onboarding'); this.moreRuns = (this.moreRuns || 0) + 1; this.more?.update(); }
  }

  // 今日页完成 / 重新打开任务（P1-2）：和任务页走同一个 data/complete.js、同一套写回（lower.ts 的模型 + persist.ts），
  // 重复任务一样留完成记录并顺延。返回撤销：把顺延、完成记录一并撤回
  async toggleTask(id: string){
    const lower: LowerPages = this.lower ??= createLower(this), m = lower.model(), t = m.tasks.find(x => x.id === id); if (!t) return null;
    const {undo} = t.status === 'done' ? reopenTask(m, t) : completeTask(m, t);
    await lower.settle();
    return async () => { undo(); await lower.settle(); };
  }
  task(id: string){ return [...this.view.focus, ...this.view.other, ...this.view.trail].find(t => t.id === id) || this.plugin.index.tasks.get(id); }
  async click(e: MouseEvent){
    const b = (e.target as Element).closest<HTMLElement & {disabled?: boolean}>('button,[data-open]'); if (!b || b.disabled) return;
    const d = b.dataset;
    if (d.page && b.closest('.rail')) { this.go(d.page); return; }
    if (d.action === 'settings' && b.closest('.rail')) { this.onboarding?.close(); this.settingsPage.toggle(); return; }
    if (d.action === 'close-upgrade') { this.closeUpgrade(); return; }
    if (d.action === 'feedback-act') { const a = this.frame.act; this.frame.act = null; this.root.querySelector('#feedback')!.replaceChildren(); await a?.(); return; }
    if (d.action === 'undo') { const u = this.frame.undo; this.frame.undo = null; this.root.querySelector('#feedback')!.replaceChildren(); await u?.(); return; }
    if (this.page !== 'today') return; // 下方五页的点击由原型模块自己处理
    if (d.action === 'choose-focus' || d.action === 'cancel-focus') {
      this.ui.chooseFocus = d.action === 'choose-focus';
      this.render(true);
      this.root.querySelector<HTMLElement>(this.ui.chooseFocus ? '#focus .temporary-menu button' : '#focus [data-action="choose-focus"]')?.focus();
      return;
    }
    if (d.focus) {
      const task = this.view.other.find(t => t.id === d.focus && t.date === this.view.date);
      if (!task) return;
      const undo = await this.actions.chooseFocus(task);
      this.ui.chooseFocus = false;
      this.frame.feedback(task.title, undo);
      return;
    }
    if (d.complete) { const t = this.task(d.complete); if (!t) return; const undo = await this.toggleTask(t.id); if (!undo) return; this.frame.feedback(t.title, undo, t.status === 'done' ? 'circle' : 'check'); if (this.ui.detail === t.id) this.ui.detail = null; return; }
    if (d.detail) { this.ui.detail = this.ui.detail === d.detail ? null : d.detail; this.render(); return; }
    if (d.action === 'close-detail') { this.ui.detail = null; this.render(); return; }
    if (d.open) { this.plugin.writer.open?.(d.open); return; }
    if (d.habit) { await this.actions.cycleHabit(d.habit); return; }
    if (d.action === 'open-effort') {
      if (this.ui.effortOpen) { this.ui.effortOpen = false; this.renderEffort(); }
      else this.openEffortFor();
      return;
    }
    if (d.action === 'close-effort') {
      this.ui.effortOpen = false;
      this.renderEffort();
      this.root.querySelector<HTMLElement>('.today-effort-add')?.focus({preventScroll: true});
      return;
    }
    if (d.investment !== undefined) { this.openEffortFor(d.investment); return; }
    if (d.effortPick !== undefined) {
      this.ui.effortCustom = false;
      this.ui.effortTarget = d.effortPick;
      const hit = this.view?.investments.find(x => x.title === d.effortPick);
      this.ui.effortHours = String(hit ? hit.hours : 1);
      this.renderEffort();
      this.root.querySelector<HTMLInputElement>('#today-effort-pop .effort-hours-input')?.focus({preventScroll: true});
      return;
    }
    if (d.effortCustom) {
      const projs = this.effortProjectOptions(), invs = this.view?.investments || [];
      this.ui.effortCustom = true;
      if (projs.some(p => p.title === this.ui.effortTarget) || invs.some(x => x.title === this.ui.effortTarget)) this.ui.effortTarget = '';
      this.ui.effortHours ||= '1';
      this.renderEffort();
      this.root.querySelector<HTMLInputElement>('#today-effort-pop .effort-name-input')?.focus({preventScroll: true});
      return;
    }
    if (d.effortSet) {
      this.ui.effortHours = d.effortSet;
      this.renderEffort();
      const inp = this.root.querySelector<HTMLInputElement>('#today-effort-pop .effort-hours-input');
      if (inp) { inp.value = d.effortSet; inp.focus({preventScroll: true}); }
      return;
    }
    if (d.effortDelta) {
      const cur = Number(this.ui.effortHours);
      const base = Number.isFinite(cur) ? cur : 0;
      const next = Math.max(0, Math.min(24, Math.round((base + Number(d.effortDelta)) * 100) / 100));
      this.ui.effortHours = String(next);
      this.renderEffort();
      const inp = this.root.querySelector<HTMLInputElement>('#today-effort-pop .effort-hours-input');
      if (inp) inp.value = String(next);
      return;
    }
    if (d.action === 'clear-effort') {
      await this.commitEffort(0);
      return;
    }
  }
  renderEffort(){
    this.effortAllowRender = true;
    try { this.render(true); } finally { this.effortAllowRender = false; }
  }
  effortProjectOptions(){
    const rank: Record<string, number> = {active: 0, planned: 1, paused: 2};
    return [...this.plugin.index.projects.values()]
      .filter(p => p.status in rank && !this.plugin.index.examples.has(p.path))
      .sort((a, b) => rank[a.status] - rank[b.status] || a.title.localeCompare(b.title, 'zh'))
      .map(p => ({title: p.title, goals: p.goals}));
  }
  openEffortFor(preferred?: string){
    if (this.page !== 'today') this.go('today');
    const projs = this.effortProjectOptions();
    const invs = this.view?.investments || [];
    const target = preferred ?? invs[0]?.title ?? projs[0]?.title ?? '';
    const isKnownOpt = projs.some(p => p.title === target) || invs.some(x => x.title === target);
    const cur = invs.find(x => x.title === target)?.hours;
    const hasOptions = projs.length > 0 || invs.length > 0;
    this.ui.effortOpen = true;
    this.ui.effortTarget = target;
    this.ui.effortCustom = !hasOptions || (!!target && !isKnownOpt);
    this.ui.effortHours = String(cur !== undefined && cur > 0 ? cur : 1);
    this.renderEffort();
    const sel = this.ui.effortCustom ? '#today-effort-pop .effort-name-input' : '#today-effort-pop .effort-hours-input';
    const inp = this.root.querySelector<HTMLInputElement>(sel);
    if (inp) { inp.focus({preventScroll: true}); inp.select(); }
  }
  todayInput(e: Event){
    if (this.page !== 'today' || !this.ui.effortOpen) return;
    const t = e.target as HTMLInputElement;
    if (t.name === 'effortName') { this.ui.effortTarget = t.value; this.effortKeyAt = performance.now(); }
    else if (t.name === 'effortHours') { this.ui.effortHours = t.value; this.effortKeyAt = performance.now(); }
  }
  todayEffortHold(){
    if (this.effortAllowRender || this.page !== 'today' || !this.ui.effortOpen || !this.effortKeyAt) return 0;
    const ae = this.root.doc.activeElement;
    if (!ae?.matches?.('#today-effort-pop input')) return 0;
    const left = 1200 - (performance.now() - this.effortKeyAt);
    return left > 0 ? Math.ceil(left) : 0;
  }
  async commitEffort(overrideHours?: number){
    const form = this.root.querySelector<HTMLFormElement>('#today-effort-form');
    const nameInput = form?.elements.namedItem('effortName') as HTMLInputElement | null;
    const hoursInput = form?.elements.namedItem('effortHours') as HTMLInputElement | null;
    const name = (nameInput ? nameInput.value : this.ui.effortTarget || '').trim();
    const hours = overrideHours !== undefined ? overrideHours : Number((hoursInput ? hoursInput.value : this.ui.effortHours || '').trim());
    if (!name) {
      this.frame.feedback('请先选择或输入投入的项目名称');
      nameInput?.focus({preventScroll: true});
      return;
    }
    if (!Number.isFinite(hours) || hours < 0 || hours > 24) {
      this.frame.feedback('请输入 0 到 24 之间的小时数');
      hoursInput?.focus({preventScroll: true});
      return;
    }
    const targetDate = this.view?.date || this.plugin.clock().date;
    try {
      const undo = await this.actions.setEffort(targetDate, name, hours);
      this.effortKeyAt = 0;
      this.ui.effortOpen = false;
      this.renderEffort();
      const rounded = Math.round(hours * 100) / 100;
      this.frame.feedback(rounded === 0 ? `已移除今日投入 · ${name}` : `已记录今日投入 · ${name} ${rounded}h`, undo, 'check');
    } catch (err) {
      this.frame.feedback(err instanceof Error ? err.message : String(err));
    }
  }
  async submit(e: SubmitEvent){
    const form = e.target as HTMLFormElement;
    if (form.id === 'today-effort-form') {
      e.preventDefault();
      await this.commitEffort();
      return;
    }
    if (form.id !== 'journal-form') return; e.preventDefault(); await this.saveJournal(form);
  }
  // 拨盘：拖动时指针跟手（品红），松手写入；方向键 ±1
  dialValue(svg: Element, e: PointerEvent){ const r = svg.getBoundingClientRect(), cx = r.left + r.width * 87 / 174, cy = r.top + r.height * 86 / 100, a = Math.atan2(e.clientY - cy, e.clientX - cx); const t = Math.max(0, Math.min(1, ((a < 0 ? a + 2 * Math.PI : a) - Math.PI) / Math.PI)); return Math.round(1 + t * 9); }
  dialDown(e: PointerEvent){
    // 拨盘的 <svg class="dial"> 都带 data-question
    const svg = (e.target as Element).closest<SVGSVGElement>('.dial'); if (!svg) return; e.preventDefault(); svg.setPointerCapture?.(e.pointerId); svg.classList.add('is-dragging');
    let value = this.dialValue(svg, e); const move = (ev: PointerEvent) => { value = this.dialValue(svg, ev); this.preview(svg, value); };
    const up = async () => { svg.removeEventListener('pointermove', move); svg.classList.remove('is-dragging'); await this.actions.score(svg.dataset.question!, value); };
    svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', () => { void up(); }, {once: true}); this.preview(svg, value);
  }
  preview(svg: SVGSVGElement, value: number){ const a = Math.PI + (value - 1) / 9 * Math.PI; const g = svg.querySelector('.needle') ?? svg.createSvg('g', {cls: 'needle'});
    setNodes(g, () => [inkEl([[87 - Math.cos(a) * 4, 86 - Math.sin(a) * 4], [87, 86], [87 + Math.cos(a) * 36, 86 + Math.sin(a) * 36]], 2, 'currentColor'), circleEl(87, 86, 3.1, 1.4, 'currentColor')]); svg.setAttribute('aria-valuenow', value as unknown as string); svg.setAttribute('aria-valuetext', value as unknown as string); }
  async dialKey(e: KeyboardEvent){
    const svg = (e.target as Element).closest?.<SVGSVGElement>('.dial'); if (!svg || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return; e.preventDefault();
    const now = Number(svg.getAttribute('aria-valuenow')) || 0, value = Math.max(1, Math.min(10, (now || (e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? 2 : 0)) + (e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1)));
    this.preview(svg, value); await this.actions.score(svg.dataset.question!, value);
  }
}

// 字号：把潮线样式表里所有以 px 写的字号按比例改一遍（原型 paper.js 的 applyFontScale；排版位置不变）
// 规范收尾批：改的是视图所在窗口的样式表（弹出窗口有自己的一份），每个 document 各记现在的倍数；规则的类型用那个窗口的 CSSStyleRule 判断
const fontBase = new WeakMap<CSSStyleRule, string>(), fontNow = new WeakMap<Document, number>();
function fontScale(root: HTMLElement, f: number){
  const doc = root.doc, StyleRule = (root.win as Window & {CSSStyleRule: typeof CSSStyleRule}).CSSStyleRule;
  root.dataset.fontScale = String(f); if (f === (fontNow.get(doc) ?? 1)) return; fontNow.set(doc, f);
  // 分组规则（@media 等）有 cssRules，往里走；样式规则看字号
  const walk = (rules: CSSRuleList) => { for (const r of rules as Iterable<CSSRule & {cssRules?: CSSRuleList}>) { if (r.cssRules?.length) walk(r.cssRules); if (!(r instanceof StyleRule) || !r.selectorText.includes('.compass-root')) continue;
    if (!fontBase.has(r)) fontBase.set(r, r.style.fontSize); const m = /^([\d.]+)px$/.exec(fontBase.get(r) || ''); if (!m) continue;
    r.style.setProperty('font-size', (+m[1] * f).toFixed(2) + 'px', r.style.getPropertyPriority('font-size')); } };
  for (const sh of doc.styleSheets) { try { walk(sh.cssRules); } catch { /* 跨源样式表读不到 cssRules：跳过 */ } }
}
