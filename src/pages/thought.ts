// 思索页（灯塔亮着：本周规划；熄灭：想法星空与想法流）。
// 原型里这一页的代码散在 paper.js 里（renderThought、星空、拖动排期、风景的 thought 分支），
// 这里逐个搬过来，只做两类改动：document → 插件根元素（HOST）；写死的日期（第 40–52 周、2026-10-26 那一周）改成按时钟算。
// 数据是下方五页共用的那份 d（model.js），改动由 persist.js 写回笔记。
// 第 3d 期：转 TypeScript；页面结构改成 DOM 构建（draw/dom.ts），不再拼 HTML 字符串。每个函数对应原来的一段模板，结构、属性及其先后一一对应；
// 用户写的文字（任务名、想法……）直接成为文本节点或属性值。页面的固定外壳（thoughtShell）从 frame.ts 搬回这里。
// 想法流（记录框、卡片、标签树、热力图）在 ui/ideas.ts；这里管外壳、规划、星空和风景。
import {getStroke} from 'perfect-freehand';
import {HOST} from '../host.ts';
import {inkEl, circleEl, iconEl, randomFor, inkV, circleV, TICK} from '../draw/ink.ts';
import type {Point} from '../draw/ink.ts';
import {h, svg, setNodes, insertNodes, within} from '../draw/dom.ts';
import {sh, parts, buildParts} from '../draw/scene.ts';
import type {Part, Parts} from '../draw/scene.ts';
import {assetShapes} from '../draw/proto/asset-shapes.js';
import {createGoals} from '../ui/goals.ts';
import {createIdeas, ideaPhotoShell, ideasShell} from '../ui/ideas.ts';
import type {IdeasUI} from '../ui/ideas.ts';
import {rekey, syncList} from '../ui/keyed.ts';
import type {createR12Art} from '../draw/proto/paper-r12-art.ts';
import type {maritimeArt} from '../draw/proto/paper-maritime-r14.ts';
import {ideaTitle} from '../data/ideas.ts';
import {LIT_DAYS, LIT_MAX, placeStars, STAR_SPOTS, tagsOf} from '../data/idea-list.ts';
import type {Model, ModelIdea} from '../data/types.ts';
import type {CompassView} from '../view.ts';

/** 思索页用到的界面状态（d.ui 上的几项） */
interface ThoughtUI { week: number; drag?: string | null; goal?: string | null }
/** 思索页用到的画面缓存（d.cache 上的几项） */
interface ThoughtCache { r12Sky?: unknown; skyFrame: {left: number; top: number; width: number; height: number} }
/** 下方各页的核心（pages/lower.ts 的 core）里本页用到的几样 */
interface ThoughtCore { readonly data: Model; render(): void; announce: (msg: string | undefined, undo?: () => unknown) => void; newProject?: (title: string, ideaId: string) => Model['projects'][number] | undefined }
type R12Art = ReturnType<typeof createR12Art>;
type MaritimeArt = ReturnType<typeof maritimeArt>;

const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const addDays = (date: string, n: number) => { const t = new Date(date + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
// Date 相减得毫秒数（JS 的隐式转换；类型上按 number 看）
export function isoWeek(date: string){ const d = new Date(date + 'T12:00:00Z'), day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3); const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 4)); return 1 + Math.round((((d as unknown as number) - (y as unknown as number)) / 864e5 - 3 + ((y.getUTCDay() + 6) % 7)) / 7); }

/** 思索页的固定外壳（框只建一次，frame.ts 调用）。原模板（THOUGHT_HTML）里元素之间的换行不再写出：它们落在块级元素之间，不占位置 */
export function thoughtShell(){
  return h('section', {id: 'thought', class: 'page thought', 'aria-label': '思索', hidden: true},
    h('div', {class: 'sky-interactions', id: 'sky-interactions'},
      h('button', {class: 'sky-empty', id: 'sky-empty', 'aria-label': '在天空记下想法', hidden: true}),
      h('div', {id: 'weeks'}), h('div', {id: 'stars'}),
      h('button', {id: 'lighthouse-toggle', class: 'lighthouse-hit', 'aria-label': '熄灭灯塔，查看想法', 'aria-pressed': 'true'}),
      h('div', {id: 'sky-note', class: 'sky-note', hidden: true})),
    h('div', {id: 'planning', class: 'planning'},
      h('div', {class: 'goals', id: 'goals'}),
      h('button', {class: 'fold week-fold', 'data-action': 'week-note', 'aria-label': '展开本周周记'}),
      h('div', {id: 'week-board', class: 'week-board'})),
    ideasShell(), ideaPhotoShell());
}

export function createThought({core, r12Art, r14Marine, view}: {core: ThoughtCore; r12Art: R12Art; r14Marine: MaritimeArt; view: CompassView}){
  const d = core.data, ui = d.ui as IdeasUI & ThoughtUI, cache = d.cache as Model['cache'] & ThoughtCache;
  const $ = <T extends Element = HTMLElement>(s: string) => HOST.querySelector(s) as T;
  const announce = core.announce;
  const minutes = () => { const [h, m] = d.clock.time.split(':').map(Number); return h * 60 + m; };
  // 周号节点：本周前 4 周到后 8 周（原型固定是第 40–52 周，本周 44）
  const weekNodes = () => { const s = HOST.weekStart(d.clock.date); return Array.from({length: 13}, (_, i) => { const start = addDays(s, (i - 4) * 7); return {start, week: isoWeek(start)}; }); };
  const currentWeek = () => (weekNodes().find(n => n.week === ui.week) || weekNodes()[4]);
  function weekDates(): [string, number][]{ const base = currentWeek().start; return Array.from({length: 7}, (_, i) => { const x = addDays(base, i); return [x, Number(x.slice(8))]; }); }
  ui.week ??= isoWeek(d.clock.date);
  // 0.8：目标一排、目标详情纸、项目详情里的关联目标（src/ui/goals.ts）
  const goals = createGoals({core, view, render: () => renderThought()});

  // 规划：一天一栏（第一栏是未排期）
  function dayColumn([date, num]: [string | null, number | null]){
    const revDay = (x: string) => d.review?.days?.find(r => r.date === x), proj = (id: string) => d.projects?.find(p => p.id === id);
    const tasks = d.tasks.filter(t => date ? t.date === date : !t.date), done = tasks.filter(t => t.status === 'done').length, isToday = date === d.clock.date, future = !!date && date > d.clock.date, rv = date && revDay(date), wd = date ? WD[new Date(date + 'T12:00:00Z').getUTCDay()] : '';
    const hrs = isToday ? d.investments.reduce((n, x) => n + x.hours, 0) : rv ? rv.investments.reduce((n, x) => n + x.hours, 0) : 0, habits = isToday ? d.habits.map(h => h.value) : rv ? rv.habits : null;
    const head = date ? h('div', {class: `day-number ${isToday ? 'now' : ''}`}, num, h('small', null, wd, isToday ? ' · 今天' : '')) : h('div', {class: 'unscheduled-icon', 'aria-hidden': 'true'}, iconEl('box'), h('small', null, '未排期'));
    const sum = h('p', {class: 'day-sum'}, tasks.length ? h('span', null, `${date ? (future ? '计划' : '完成 ' + done + ' /') : '待排'} `, h('b', {class: 'mono'}, tasks.length), ' 件') : null, hrs ? h('span', {class: 'mono'}, `${hrs}h`) : null);
    const events = (d.planningEvents.get(date) || []).map(e => h('div', {class: 'day-event', role: 'listitem'}, h('span', {class: 'mono'}, e.time || '全天'), e.title));
    const items = tasks.map(t => h('div', {class: `plan-task ${t.status === 'done' ? 'done' : ''}`, role: 'listitem', tabindex: '0', draggable: 'true', 'data-plan': t.id, 'aria-label': `${t.title}，${date || '未排期'}，可拖动`},
      h('i', {class: 'pt-mark', 'aria-hidden': 'true'}, t.status === 'done' ? '✓' : ''), h('span', {class: 'pt-title'}, t.title), t.projectId && proj(t.projectId) ? h('small', {class: 'pt-project'}, proj(t.projectId)!.title) : null));
    const foot = habits ? h('div', {class: 'day-foot', 'aria-label': '习惯'}, habits.map(v => h('i', {class: v === null ? 'is-null' : v ? 'is-on' : 'is-off'}))) : null;
    return h('div', {class: `day-column ${isToday ? 'is-today' : ''} ${future ? 'is-future' : ''}`, role: 'list', 'data-drop': date || '', 'aria-label': date || '未排期'}, head, sum, events, items,
      !tasks.length && !events.length ? h('button', {type: 'button', class: 'day-empty-new', 'data-day-new': date || '', 'aria-label': `在${date ? num + '日' : '未排期'}记一件任务`, title: '在这天记一件任务'}, h('span', {'aria-hidden': 'true'}, '+')) : null, foot);
  }
  function renderThought(){
    if (HOST.root !== view.root) return; // 页面换成了别的潮线视图：不能画到它上面去
    const night = minutes() < 360 || minutes() >= 1140;
    $('#thought').classList.toggle('night', night); $('#planning').hidden = !ui.lamp; $('#ideas').hidden = ui.lamp;
    $('#lighthouse-toggle').setAttribute('aria-pressed', String(ui.lamp)); $('#lighthouse-toggle').setAttribute('aria-label', ui.lamp ? '熄灭灯塔，查看想法' : '点亮灯塔，查看规划'); $('#sky-empty').hidden = ui.lamp;
    renderGoalProgress();
    setNodes($('#week-board'), () => ([[null, null], ...weekDates()] as [string | null, number | null][]).map(dayColumn));
    renderSkyNote(); ideas.render(); renderSkyControls();
  }
  function renderGoalProgress(){ goals.renderRow(); }
  function renderSkyControls(){
    sky(); const w = $('#sheet').clientWidth; $('#weeks').hidden = !ui.lamp; $('#stars').hidden = ui.lamp;
    setNodes($('#weeks'), () => weekNodes().map(({week}, i) => { const x = 90 + i * (w - 370) / 12, y = 145 - Math.sin(i / 12 * Math.PI) * 49;
      return h('button', {class: 'week-node', 'data-week': week, style: `left:${x}px;top:${y}px;--sky-node-ink:${r12Art.skyInk(x, y, w)}`, 'aria-current': ui.week === week ? 'true' : null, 'aria-label': `第 ${week} 周`}, week); }));
    // 只重建变了的星星：写回后的重画不会把正按着的那颗换掉
    if (!ui.lamp) within($('#stars').ownerDocument, () => syncList($('#stars'), lit().map(i => { const [x, y] = starPosition(i.id, w), color = r12Art.skyInk(x, y, w), size = ({seed: 1.8, growing: 2.8, ready: 3.8, adopted: 3.8, parked: 1.8} as Record<string, number>)[i.stage] || 1.8;
      return {key: i.id, sig: [x, y, color, size, i.stage, i.review, ideaTitle(i)].join('|'), node: () => h('button', {class: 'star-button', 'data-star': i.id, style: `left:${x}px;top:${y}px`, 'aria-label': `${i.review ? '回顾' : '展开'}：${ideaTitle(i)}`, title: ideaTitle(i)},
        svg('svg', {viewBox: '0 0 32 32', 'aria-hidden': 'true'}, svg('g', {opacity: i.stage === 'seed' ? .55 : 1}, skyGlint(16, 16, size, color), i.review ? circleEl(16, 16, 7, .65, color) : null)))}; })));
  }
  // 天上亮哪几颗、各在哪里：位置跟着笔记走，多一条少一条，别的星不动
  let spots: Map<string, number> = new Map();
  function lit(): ModelIdea[]{ const list = ideas.lit(); spots = placeStars(list.map(i => i.id), spots); return list; }
  /** 一条想法换了编号（persist.ts，动笔之前）：它的星星留在原处，按钮原地跟上 */
  function moved(from: string, to: string){
    const at = spots.get(from), box = view.root.querySelector<HTMLElement>('#stars'); if (at !== undefined) { spots.delete(from); spots.set(to, at); }
    if (box) { rekey(box, from, to); for (const b of box.querySelectorAll<HTMLElement>('.star-button')) if (b.dataset.star === from) b.dataset.star = to; } ideas.moved(from, to);
  }
  const starPosition = (id: string, w: number): Point => { const [x, y] = STAR_SPOTS[spots.get(id) ?? 0]; return [x * w, y]; };
  // 星空下沿的一句话和“收起天空”
  const skyLow = () => !!ui.skyLow && !ui.lamp;
  function renderSkyNote(){
    const box = $('#sky-note'); box.hidden = ui.lamp; view.root.toggleAttribute('data-sky-low', skyLow()); if (ui.lamp) return;
    setNodes(box, () => [h('span', null, `亮着的是近 ${LIT_DAYS} 天记下的、待回顾的，和发展中、已成形的想法，最多 ${LIT_MAX} 颗。`), h('button', {type: 'button', 'data-action': 'sky-low', 'aria-expanded': String(!ui.skyLow)}, ui.skyLow ? '展开天空' : '收起天空')]);
  }
  const skyGlint = (x: number, y: number, r: number, color: string) => [inkEl([[x - r, y], [x, y - .45], [x + r, y]], .6, color), inkEl([[x, y - r * 1.45], [x - .2, y], [x, y + r * 1.45]], .65, color)];
  // 风景里的两样（第 3b 期起输出描述，见 draw/scene.ts）：想法之间的虚线、灯塔的灯光
  function skyLinkV(p: Point, q: Point){ const key = 'r15-dash-' + p.map(Math.round).join('-') + '-' + q.map(Math.round).join('-'), x = (p[0] + q[0]) / 2, y = (p[1] + q[1]) / 2, w = $('#sheet').clientWidth, color = r12Art.skyInk(x, y, w);
    return parts(sh('defs', null, sh('mask', {id: key, maskUnits: 'userSpaceOnUse', x: '0', y: '0', width: w, height: '240'}, sh('path', {d: `M${p.join(',')}L${q.join(',')}`, fill: 'none', stroke: 'white', 'stroke-width': '3', 'stroke-dasharray': '2.5 6.5'}))),
      sh('g', {'data-star-link': true, mask: `url(#${key})`}, inkV([p, q], .62, color, {opacity: '.62'}))); }
  function lampGlowV(cx: number, cy: number, on: boolean, night: boolean){
    const rand = randomFor('lamp-halo'), color = on ? (night ? '#D8B77D' : '#BE965F') : '#8D9291', s: Parts[] = [];
    if (on) for (const [size, opacity] of [[52, .045], [38, .09], [24, .16]]) { const p = getStroke([[cx, cy, .55]], {size, thinning: .15, smoothing: .8, simulatePressure: false}); s.push(sh('path', {d: `M${p.map(q => q.join(',')).join('L')}Z`, fill: color, opacity})); }
    for (let i = 0; i < 190; i++) { const a = rand() * Math.PI * 2, r = Math.pow(rand(), 1.8) * (on ? 32 : 13), x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r * .86, opacity = (on ? (night ? .11 : .12) : .035) * (1 - r / 40); s.push(inkV([[x - .4, y], [x + .5, y + .1]], 2 + rand() * 2.6, color, {opacity: opacity.toFixed(3)})); }
    s.push(inkV([[cx - .2, cy], [cx + .2, cy]], on ? 6.2 : 2.8, color, {opacity: on ? .88 : .3}));
    return s;
  }
  const update = () => { renderThought(); view.drawScenery(); view.more?.update(); };
  // 0.7：“展开 Markdown”改为在 Obsidian 的新标签页里打开笔记
  const openNote = (path: string | undefined) => { const w = view.plugin?.writer; if (path && w && w.exists?.(path) !== false) w.open(path); else announce('这一项还没有对应的笔记'); };

  // 天空（1600×320 逐像素生成，上百毫秒）与灯塔着色只随“时刻 + 灯开关”变：两种灯的状态都记下，
  // 画完一种之后在空闲时把另一种也算好，点灯塔时就不用现算
  const skies = new Map<string, unknown>(), lighthouses = new Map<string, Part[]>();
  // 同一时刻、同一灯态、同样宽度时天空已经铺好了：不再把那张大图重新设成背景（每次设都要重新解码，十几毫秒）
  let applied = '', appliedPhase = 'day';
  function sky(){ const k = d.clock.time + '|' + ui.lamp, el = HOST.querySelector('#sky'), w = HOST.querySelector('#sheet')?.clientWidth, a = k + '|' + w;
    if (a === applied && el?.firstElementChild === (cache.r12Sky as {canvas?: unknown} | undefined)?.canvas) return appliedPhase;
    const phase = skyRaw(); applied = a; appliedPhase = phase; return phase; }
  function skyRaw(){ const k = d.clock.time + '|' + ui.lamp; if (skies.has(k)) cache.r12Sky = skies.get(k); const phase = r12Art.sky(); skies.set(k, cache.r12Sky); if (skies.size > 4) skies.delete(skies.keys().next().value!); return phase; }
  let warm = '';
  // 生成天空是一整块几百毫秒的计算：等在思索页安静停 2 秒、没有过场在走时才做，免得卡住切页的动画；指针移到灯塔上（快要点了）就马上做
  let warmTimer: number | undefined;
  let lastBox: DOMRect | null = null;
  function prewarm(box: DOMRect, soon = false){ lastBox = box; const k = d.clock.time + '|' + box.width; if (warm === k) return; window.clearTimeout(warmTimer);
    warmTimer = window.setTimeout(() => (window.requestIdleCallback || ((f: () => void) => window.setTimeout(f, 50)))(() => { if (HOST.root !== view.root || !view.root.isConnected || ui.page !== 'thought' || HOST.transitionApi?.state().running) return; warm = k; const keep = ui.lamp, toggle = $('#lighthouse-toggle'), style = toggle.getAttribute('style');
      ui.lamp = !keep; try { scenery(box, true); } finally { ui.lamp = keep; sky(); toggle.setAttribute('style', style!); } }), soon ? 0 : 2000); }
  // 风景（原型 drawScenery 的 thought 分支）：描述（draw/scene.ts），由视图比较过再建节点
  let sceneBase: {w: number; sunX: number; cx: number; lamp: boolean; night: boolean} | null = null;
  function weekArcV(w: number, night: boolean){
    return inkV(Array.from({length: 13}, (_, i): Point => [90 + i * (w - 370) / 12, 164 - Math.sin(i / 12 * Math.PI) * 49]), 1, night ? '#C0C8CB' : TICK, {'data-thought-arc': true});
  }
  function starLinksV(w: number){
    const groups: Record<string, {n: number; point: Point}[]> = {}; lit().forEach((idea, n) => (groups[(tagsOf(idea)[0] ?? '').split('/')[0]] ??= []).push({n, point: starPosition(idea.id, w)})); const links: Part[][] = [];
    const dist = (a: Point, b: Point) => Math.hypot(...a.map((v, n) => v - b[n]));
    Object.values(groups).forEach(group => group.slice(0, 8).forEach((entry, i) => { if (!i) return; const near = group.slice(0, i).sort((a, b) => dist(a.point, entry.point) - dist(b.point, entry.point))[0]; if (near && dist(near.point, entry.point) < w * .19) links.push(skyLinkV(near.point, entry.point)); }));
    return sh('g', {'data-star-links': true}, links);
  }
  function scenery(box: DOMRect, warming = false){
    if (!warming) prewarm(box);
    const w = box.width, phase = sky(), night = phase === 'night', s: Parts[] = [r12Art.thoughtCoastV(w)];
    const ratio = ((minutes() - 360 + 1440) % 1440) / 1080, sunX = w * (.2 + .42 * Math.max(0, Math.min(1, ratio))), sunY = 62 - 34 * Math.sin(Math.max(0, Math.min(1, ratio)) * Math.PI), starColor = r12Art.skyInk(sunX, sunY, w);
    s.push(sh('g', {'data-morph': 'sun'}, circleV(sunX, sunY, 13, 1.4, starColor), night ? inkV([[sunX - 4, sunY - 11], [sunX + 3, sunY - 4], [sunX + 4, sunY + 4], [sunX - 1, sunY + 11]], 1.3, starColor) : null));
    const lx = w - 174, ly = 25, sc = .18, cx = lx + (879 - 780) * sc, cy = ly + (389 - 267) * sc;
    // 灯塔按天空逐像素着色：遮罩图已按时刻与灯态缓存，跨宽度零重算
    const lkey = [w, d.clock.time, ui.lamp].join('|'); if (!lighthouses.has(lkey)) { if (lighthouses.size > 4) lighthouses.delete(lighthouses.keys().next().value!); lighthouses.set(lkey, r12Art.lighthouseV(assetShapes['lighthouse-off'] as readonly Part[], `translate(${lx - 780 * sc} ${ly - 267 * sc}) scale(${sc})`, w)); }
    s.push(lighthouses.get(lkey));
    if (ui.lamp) { const f = cache.skyFrame; s.push(sh('defs', null, sh('clipPath', {id: 'r14-beam-clip'}, sh('rect', {x: f.left, y: f.top, width: f.width, height: f.height}))), sh('g', {'clip-path': 'url(#r14-beam-clip)'}, sh('g', {'data-thought-beam': true}, r14Marine.beamV(cx, cy, w, night)))); }
    s.push(sh('g', {'data-morph': 'lamp-glow'}, lampGlowV(cx, cy, ui.lamp, night)));
    Object.assign($('#lighthouse-toggle').style, {left: (cx - 24) + 'px', top: (cy - 24) + 'px', right: 'auto', width: '48px', height: '48px'});
    if (ui.lamp) s.push(weekArcV(w, night));
    else s.push(starLinksV(w));
    if (!warming) sceneBase = {w, sunX, cx, lamp: ui.lamp, night};
    return parts(s);
  }
  /** 改尺寸时原地更新周号节点、星空按钮与灯塔按钮坐标（不重建周规划板、热力图和想法流） */
  function resize(){
    const w = $('#sheet')?.clientWidth || 0; if (!w) return;
    sky();
    const weeks = [...HOST.querySelectorAll('#weeks .week-node')] as HTMLElement[];
    weeks.forEach((btn, i) => {
      const x = 90 + i * (w - 370) / 12, y = 145 - Math.sin(i / 12 * Math.PI) * 49;
      btn.style.left = x + 'px';
      btn.style.setProperty('--sky-node-ink', r12Art.skyInk(x, y, w));
    });
    const stars = [...HOST.querySelectorAll('#stars .star-button')] as HTMLElement[];
    stars.forEach(btn => {
      btn.style.left = starPosition(btn.dataset.star!, w)[0] + 'px';
    });
    const lx = w - 174, ly = 25, sc = .18, cx = lx + (879 - 780) * sc, cy = ly + (389 - 267) * sc;
    const toggle = HOST.querySelector('#lighthouse-toggle') as HTMLElement | null;
    if (toggle) { toggle.style.left = (cx - 24) + 'px'; toggle.style.top = (cy - 24) + 'px'; }
    ideas.resized();
  }
  /** 改尺寸时原地更新思索页风景：灯塔、灯光、太阳只改矩阵，不重算遮罩与 190 笔光晕 */
  function syncScenery(svgEl: SVGSVGElement, box: DOMRect, exact: boolean): boolean{
    if (!sceneBase || sceneBase.lamp !== ui.lamp) return false;
    const w = box.width; if (!(w > 0)) return false;
    const f = cache.skyFrame, phase = sky(), night = phase === 'night';
    const mask = svgEl.querySelector<SVGMaskElement>('#r12-tower-mask'), maskImg = mask?.querySelector<SVGImageElement>('image');
    const tower = svgEl.querySelector<SVGGElement>('[data-adaptive-lighthouse]'), lightG = svgEl.querySelector<SVGGElement>('[data-contrast-light] > g');
    const glow = svgEl.querySelector<SVGGElement>('[data-morph="lamp-glow"]'), sun = svgEl.querySelector<SVGGElement>('[data-morph="sun"]');
    const coast = svgEl.querySelector<SVGGElement>('[data-r12-coast]');
    if (!tower || !lightG || !glow || !sun || !coast) return false;
    const lx = w - 174, ly = 25, sc = .18, cx = lx + (879 - 780) * sc, cy = ly + (389 - 267) * sc;
    const tf = `translate(${lx - 780 * sc} ${ly - 267 * sc}) scale(${sc})`;
    tower.setAttribute('transform', tf); lightG.setAttribute('transform', tf);
    if (mask && maskImg && f) {
      mask.setAttribute('x', '0'); mask.setAttribute('y', '-5'); mask.setAttribute('width', String(w)); mask.setAttribute('height', '243');
      maskImg.setAttribute('x', String(f.left)); maskImg.setAttribute('y', String(f.top)); maskImg.setAttribute('width', String(f.width)); maskImg.setAttribute('height', String(f.height));
    }
    const ratio = ((minutes() - 360 + 1440) % 1440) / 1080, sunX = w * (.2 + .42 * Math.max(0, Math.min(1, ratio)));
    sun.setAttribute('transform', `translate(${(sunX - sceneBase.sunX).toFixed(2)} 0)`);
    glow.setAttribute('transform', `translate(${(cx - sceneBase.cx).toFixed(2)} 0)`);
    const beamClip = svgEl.querySelector<SVGRectElement>('#r14-beam-clip rect'), beamG = svgEl.querySelector<SVGGElement>('[data-thought-beam]');
    if (beamClip && f) { beamClip.setAttribute('x', String(f.left)); beamClip.setAttribute('y', String(f.top)); beamClip.setAttribute('width', String(f.width)); beamClip.setAttribute('height', String(f.height)); }
    const arc = svgEl.querySelector<SVGElement>('[data-thought-arc]'), starLinks = svgEl.querySelector<SVGGElement>('[data-star-links]');
    if (exact) {
      const doc = svgEl.ownerDocument;
      coast.replaceWith(buildParts([r12Art.thoughtCoastV(w)], doc));
      if (beamG) beamG.replaceWith(buildParts([sh('g', {'data-thought-beam': true}, r14Marine.beamV(cx, cy, w, night))], doc));
      if (ui.lamp && arc) { const nextArc = weekArcV(w, night); if (nextArc) arc.replaceWith(buildParts([nextArc], doc)); }
      else if (!ui.lamp && starLinks) starLinks.replaceWith(buildParts([starLinksV(w)], doc));
      sceneBase = {...sceneBase, w};
    } else {
      const sx = sceneBase.w > 0 ? w / sceneBase.w : 1;
      coast.setAttribute('transform', `scale(${sx.toFixed(4)} 1)`);
      if (beamG) beamG.setAttribute('transform', `translate(${(cx - sceneBase.cx).toFixed(2)} 0)`);
      if (ui.lamp && arc) {
        // 周号弧从 x=90 到 x=w-280，按同样线性映射实时伸缩，与 13 个 .week-node 严丝合缝
        const s0 = sceneBase.w - 370, s1 = w - 370;
        if (s0 > 10 && s1 > 10) arc.setAttribute('transform', `translate(90 0) scale(${(s1 / s0).toFixed(4)} 1) translate(-90 0)`);
      } else if (!ui.lamp && starLinks) starLinks.setAttribute('transform', `scale(${sx.toFixed(4)} 1)`);
    }
    return true;
  }

  // 点星星算看过：去掉“待回顾”，可以撤销
  function review(id: string, on: boolean){
    const i = d.ideas.find(x => x.id === id); if (!i) return; i.review = on; view.lower?.touch?.();
    if (on) update(); else announce('已去掉“待回顾”', () => review(id, true));
  }
  const ideas = createIdeas({d, view, update, openNote, announce, newProject: core.newProject});
  // 事件（原型 paper.js 里这一页的几处 addEventListener 与 handleAction 的思索分支）
  HOST.addEventListener('click', e => {
    if (ui.page !== 'thought') return; const b = (e.target as Element).closest<HTMLButtonElement>('button'); if (!b || b.disabled) return; const ds = b.dataset;
    if (b.id === 'lighthouse-toggle') { ideas.closeTags(); ui.lamp = !ui.lamp; ui.menu = null; update(); $('#lighthouse-toggle').focus({preventScroll: true}); return; }
    if (b.id === 'sky-empty') { $('#idea-input').focus(); return; }
    if (ds.week) { ui.week = Number(ds.week); update(); return; }
    if (ds.star) { const i = d.ideas.find(x => x.id === ds.star); if (i?.review) review(i.id, false); ui.ideaReveal = ds.star; update(); ideas.focus(ds.star); return; } // 星星会重建，也可能因为去掉标记而消失：焦点跟到卡片上
    switch (ds.action) {
      case 'new-idea': $('#idea-input').focus(); break;
      case 'sky-low': ui.skyLow = !ui.skyLow; update(); $('#sky-note button').focus({preventScroll: true}); break;
      case 'week-note': { const w = $('#week-board'); if (HOST.querySelector('.week-note')) HOST.querySelector('.week-note')!.remove(); else insertNodes(w, 'afterbegin', () => h('article', {class: 'week-note'}, h('button', {class: 'inline-close', 'data-action': 'week-note', 'aria-label': '折回周记'}, '×'), h('p', null, d.weekly), h('button', {class: 'fold', 'data-action': 'week-markdown', 'aria-label': '展开本周 Markdown'}))); break; }
      case 'week-markdown': openNote(view.plugin?.index?.days?.get(d.clock.date)?.path); break; // 周记取自今天的日记
    }
  });
  HOST.addEventListener('pointerover', e => { if ((e.target as Element).closest?.('#lighthouse-toggle') && lastBox && ui.page === 'thought') prewarm(lastBox, true); });
  // 规划：把任务拖到某一天（或“未排期”）
  const dropColumn = (target: EventTarget | null) => (target as Element | null)?.closest?.<HTMLElement>('#thought .day-column[data-drop]');
  function indicateDrop(col: Element | null | undefined){
    const last = HOST.querySelector('#thought .drop-target');
    if (last === col) return;
    last?.classList.remove('drop-target');
    col?.classList.add('drop-target');
  }
  HOST.addEventListener('dragstart', ev => {
    const e = ev as DragEvent, button = (e.target as Element).closest?.<HTMLElement>('#thought [data-plan]');
    if (!button) return;
    ui.drag = button.dataset.plan;
    e.dataTransfer!.effectAllowed = 'move';
    e.dataTransfer!.setData('text/plain', ui.drag!);
  });
  HOST.addEventListener('dragover', ev => {
    const e = ev as DragEvent;
    if (!ui.drag || ui.page !== 'thought') return;
    const col = dropColumn(e.target);
    indicateDrop(col);
    if (col) { e.preventDefault(); e.dataTransfer!.dropEffect = 'move'; }
  });
  HOST.addEventListener('dragleave', ev => {
    const e = ev as DragEvent, col = dropColumn(e.target);
    if (col?.classList.contains('drop-target') && !col.contains(e.relatedTarget as Node | null)) indicateDrop(null);
  });
  HOST.addEventListener('drop', e => {
    const col = dropColumn(e.target);
    if (!col || !ui.drag || ui.page !== 'thought') return;
    e.preventDefault();
    const task = d.tasks.find(x => x.id === ui.drag);
    ui.drag = null;
    indicateDrop(null);
    if (task) { task.date = col.dataset.drop || null; view.lower?.touch?.(); update(); }
  });
  HOST.addEventListener('dragend', () => { ui.drag = null; indicateDrop(null); });

  return {render: renderThought, resize, syncScenery, scenery, fit: () => ideas.fit(), moved, written: ideas.written, close: ideas.shut};
}
