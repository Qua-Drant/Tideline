// 上次没写成笔记的新条目（任务、项目、人物、目标）：重开时在顶上提示「上次有 N 条没写成」，展开就是清单。
// 每一条可以看内容、「写入」或「丢弃」；不点就一直留着，不自动补写。内容存在 data/unwritten.ts。
import {h, setNodes, insertNodes} from '../draw/dom.ts';
import type {Child} from '../draw/dom.ts';
import {linkName} from '../data/index.ts';
import {looseString} from '../data/frontmatter.ts';
import type {NewKind, Plan, Unwritten} from '../data/unwritten.ts';
import {doubtText} from '../data/safe-write.ts';
import {PRIORITIES, REMINDERS} from './task-parse.ts';
import {dayText} from './day-text.ts';
import type {CompassView} from '../view.ts';
import type CompassPlugin from '../main.ts';

const KIND: Record<NewKind, string> = {tasks: '任务', projects: '项目', people: '人物', goals: '目标'};
const LABEL: Record<string, string> = {status: '状态', scheduled: '日期', time: '时间', remind: '提醒', repeat: '重复', project: '项目', parent: '上级任务', list: '清单', people: '人物', priority: '优先级', tags: '标签', due: '截止', resume: '恢复', completed: '完成', goals: '目标', ideas: '想法', literature: '文献', milestones: '里程碑', planned: '每周投入', cadence: '联系间隔', initial: '头像字', comments: '评论', discuss: '待沟通', pinned: '置顶', focus: '今日聚焦', mode: '显示', order: '次序'};
const STATUS: Record<string, string> = {open: '未完成', in_progress: '进行中', done: '完成', planned: '计划中', active: '进行中', paused: '暂停', completed: '已完成', archived: '已归档', cancelled: '已取消'};
/** 一项属性写给使用者看的样子 */
function valueText(kind: NewKind, key: string, v: unknown): string{
  const one = (x: unknown): string => { if (x === true) return '是'; if (x && typeof x === 'object') { const o = x as Record<string, unknown>; return looseString(o.title ?? o.text ?? JSON.stringify(x)); } const s = looseString(x); return s.startsWith('[[') ? linkName(s) ?? s : s; };
  if (key === 'status') return (kind === 'goals' && v === 'done' ? '达成' : STATUS[looseString(v)]) ?? one(v);
  if (key === 'priority') return PRIORITIES.find(p => p[0] === v)?.[1] ?? one(v);
  if (key === 'remind') return REMINDERS.find(p => p[0] === v)?.[1] ?? one(v);
  if (key === 'planned') return `${one(v)} 小时`; if (key === 'cadence') return `每 ${one(v)} 天`; if (key === 'mode') return v === 'checklist' ? '检查项' : one(v);
  return Array.isArray(v) ? v.map(one).join('、') : one(v);
}
/** 存着的内容：属性一行一项，正文原样 */
function contentNodes(x: Unwritten): Child{
  const rows = Object.entries(x.fm).filter(([k, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length) && k !== 'order'), {all, lead, log} = x.body, text = [all, lead, ...Object.values(log ?? {}).map(l => l.join('\n'))].filter(s => s?.trim()).join('\n\n');
  return [h('dl', null, rows.map(([k, v]) => [h('dt', null, LABEL[k] ?? k), h('dd', null, valueText(x.kind, k, v))])), text ? h('p', {class: 'unwritten-text'}, text) : null];
}

export function createUnwrittenList({view, plugin}: {view: CompassView; plugin: CompassPlugin}){
  const {root} = view, store = plugin.unwritten, $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s);
  let open = false, asking = '', drawn = '';
  const shown = new Set<string>(), plans = new Map<string, Plan>(), notes = new Map<string, string>(), bySerial = (a: [string, Unwritten], b: [string, Unwritten]) => a[1].at < b[1].at ? -1 : a[1].at > b[1].at ? 1 : 0;
  const list = () => [...store.all()].sort(bySerial);

  function row([key, x]: [string, Unwritten], all: Map<string, Unwritten>){
    const plan = plans.get(key), busy = store.busy(key), needs = (plan?.needs ?? []).map(k => all.get(k)).filter((y): y is Unwritten => !!y), note = notes.get(key), act = (name: string, text: string, cls = 'text-button') => h('button', {type: 'button', class: cls, 'data-unwritten-act': name, 'aria-disabled': busy ? 'true' : null}, text);
    return h('li', {'data-unwritten': key},
      h('div', {class: 'unwritten-head'}, h('span', {class: 'unwritten-kind'}, KIND[x.kind]), h('b', null, x.title || '未命名'), h('time', {class: 'mono'}, `${dayText(x.at.slice(0, 10), plugin.clock().date)} ${x.at.slice(11, 16)}`)),
      needs.length ? h('p', {class: 'unwritten-hint'}, `会先写入它用到的${needs.map(y => `${KIND[y.kind]}「${y.title}」`).join('、')}`) : null,
      plan?.clash ? h('p', {class: 'unwritten-hint'}, `已经有同名的笔记，会存成「${plan.path.split('/').pop()!.replace(/\.md$/, '')}」`) : null,
      plan?.doubt ? h('p', {class: 'unwritten-hint'}, `上次写的时候断了，${doubtText([plan.doubt])}`) : null,
      note ? h('p', {class: 'unwritten-why', role: 'alert'}, note) : null,
      asking === key ? h('div', {class: 'unwritten-acts', role: 'group', 'aria-label': '确认丢弃'}, h('span', null, '丢弃后找不回来。'), act('discard', '确定丢弃'), act('keep', '不丢'))
        : h('div', {class: 'unwritten-acts'}, act('land', busy ? '正在写…' : '写入'), act('ask', '丢弃'), h('button', {type: 'button', class: 'text-button', 'data-unwritten-act': 'show', 'aria-expanded': String(shown.has(key))}, shown.has(key) ? '收起内容' : '看内容')),
      shown.has(key) ? h('div', {class: 'unwritten-content'}, contentNodes(x)) : null);
  }
  function render(){
    const all = list(), n = all.length, toggle = $('#unwritten-toggle'); if (!toggle) return;
    if (!n) open = false;
    const sig = JSON.stringify([open, asking, [...shown], [...notes], all.map(([k, x]) => [k, x, plans.get(k), store.busy(k)])]); if (sig === drawn) return; drawn = sig;
    toggle.hidden = !n; toggle.setAttribute('aria-expanded', String(open)); toggle.textContent = n ? `上次有 ${n} 条没写成` : ''; $('#notices')!.classList.toggle('beside', !!n);
    let box = $('#unwritten'); if (!open) { box?.remove(); view.frames(); return; }
    if (!box) { insertNodes($('#notices')!, 'beforeend', () => h('section', {id: 'unwritten', class: 'unwritten paper-strip hand-popup', role: 'dialog', 'aria-labelledby': 'unwritten-title', tabindex: '-1'})); box = $('#unwritten')!; }
    const at = root.doc.activeElement, inside = box.contains(at), focused = inside ? [at?.closest<HTMLElement>('[data-unwritten]')?.dataset.unwritten, (at as HTMLElement).dataset.unwrittenAct] : null, frame = box.querySelector(':scope > .hand-popup-frame'), top = box.querySelector('ul')?.scrollTop ?? 0, map = new Map(all);
    setNodes(box, () => [h('button', {type: 'button', class: 'inline-close', 'data-unwritten-act': 'close', 'aria-label': '先收起'}, '×'), h('h3', {id: 'unwritten-title'}, `上次有 ${n} 条没写成`),
      h('p', {class: 'unwritten-lead'}, '写笔记时出了错，内容还存在这台设备上。点「写入」才会写进笔记，不处理就一直留着。'), h('ul', null, all.map(e => row(e, map)))]);
    if (frame) box.prepend(frame); const ul = box.querySelector('ul')!; ul.scrollTop = top;
    if (focused) { const li = [...box.querySelectorAll<HTMLElement>('[data-unwritten]')].find(l => l.dataset.unwritten === focused[0]); (li?.querySelector<HTMLElement>(`[data-unwritten-act="${asking === focused[0] ? 'keep' : focused[1]}"]`) ?? li?.querySelector<HTMLElement>('button') ?? box).focus({preventScroll: true}); }
    view.frames();
  }
  /** 重新看一眼每一条会存到哪、要先写哪几条，再画 */
  async function look(){ await store.tidy(); for (const [k] of list()) { const p = await store.plan(k); if (p) plans.set(k, p); else plans.delete(k); } render(); }
  const refresh = () => { render(); if (list().length) void look(); };
  function toggle(force?: boolean, quiet = false){ open = force ?? !open; asking = ''; render(); if (open) { if (!quiet) $('#unwritten')?.focus({preventScroll: true}); void look(); } else $('#unwritten-toggle:not([hidden])')?.focus({preventScroll: true}); }

  async function land(key: string){
    const x = store.get(key); if (!x) return; notes.delete(key); asking = '';
    const r = await store.land(key, path => { plugin.doubts.report({}, [path], true); }); if (!r) return;
    if (r.state === 'failed') { notes.set(key, `没写成：${r.why}。内容还在，可以再点一次「写入」。`); drawn = ''; render(); return; }
    view.frame.feedback(`已写入 · ${KIND[x.kind]}「${x.title || '未命名'}」${r.paths.length > 1 ? `，连同它用到的 ${r.paths.length - 1} 条` : ''}`, null, 'check');
  }
  view.registerDomEvent(root, 'click', e => {
    const b = (e.target as Element).closest<HTMLElement>('button'); if (!b) return;
    if (b.id === 'unwritten-toggle') { e.stopPropagation(); toggle(); return; }
    const act = b.dataset.unwrittenAct, key = b.closest<HTMLElement>('[data-unwritten]')?.dataset.unwritten ?? ''; if (!act) return; e.stopPropagation();
    if (act === 'close') toggle(false);
    else if (b.getAttribute('aria-disabled') === 'true') return;
    else if (act === 'land') void land(key);
    else if (act === 'discard') { asking = ''; notes.delete(key); void store.discard(key).then(doubts => { plugin.doubts.report({}, doubts, true); }); }
    else { if (act === 'ask') asking = key; else if (act === 'keep') asking = ''; else if (shown.has(key)) shown.delete(key); else shown.add(key); render(); }
  }, {capture: true});
  view.registerDomEvent(root, 'keydown', e => { if (e.key === 'Escape' && open && (e.target as Element).closest('#unwritten, #unwritten-toggle')) { e.preventDefault(); e.stopPropagation(); if (asking) { asking = ''; render(); } else toggle(false); } });
  view.register(store.onChange(refresh));
  return {
    /** 打开潮线时：有没写成的就提示，连清单一起展开；不抢光标 */
    async start(){ await look(); if (list().length) toggle(true, true); },
  };
}
export type UnwrittenList = ReturnType<typeof createUnwrittenList>;
