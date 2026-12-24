// 今日页（设计说明第 8 节；画面以纸本原型最终版为准）。
// 和原型的区别只在“怎么更新”：原型每次操作都整页重写；这里每块区域记下自己上次的输入，没变就不动（DOM 与风景都是）。
// 风景按“尺寸 + 版式位置 + 时刻 + 随手记时刻 + 是否全部完成”缓存，切回这一页、或改了与风景无关的东西时直接复用。
// 第 3 期：页面上的结构用 DOM 构建（draw/dom.ts），每个函数对应原来的一段模板。文字直接成为文本节点，不再 esc()。
// 第 3b 期：风景（scenery）输出描述（draw/scene.ts），由视图比较过再建节点、写进 #scenery（view.ts 的 showScene）。
import {inkEl, circleEl, iconEl, buoyEl, smearProgressEl, inkV, smooth, INK, PAPER, SECONDARY, TICK} from '../draw/ink.ts';
import type {Point} from '../draw/ink.ts';
import {h, svg, setNodes} from '../draw/dom.ts';
import type {Child} from '../draw/dom.ts';
import {sh, parts} from '../draw/scene.ts';
import type {Part, Parts, Shape} from '../draw/scene.ts';
import {maritimeArt} from '../draw/proto/paper-maritime-r14.ts';
import type {createR12Art} from '../draw/proto/paper-r12-art.ts';
import {walkVisible} from '../ui/visible.ts';
import type {DayQuestion, DayView, IndexEvent, IndexTask} from '../data/types.ts';
import type {SheetBox, ViewUI} from '../view.ts';

/** 原型的画笔（paper-r12-art.ts 的 createR12Art） */
type R12Art = ReturnType<typeof createR12Art>;
/** 一段文字所在的、各层滚动区可见范围的交集（ui/visible.js 的 walkVisible 给出；没有滚动区时 null） */
interface Clip { top: number; bottom: number; left: number; right: number }

const minutes = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const ratio = (s: string) => Math.max(0, Math.min(1, (minutes(s) - 360) / 1080));
const smallCheck = (id: string, label: string, done = false) => h('button', {class: 'small-check', 'data-complete': id, 'aria-label': (done ? '重新打开' : '完成') + '：' + label}, iconEl(done ? 'check' : 'circle'));
const mark = (ic: string, label: string, extra = '') => h('div', {class: `today-section-mark ${extra}`}, iconEl(ic), h('span', null, label));
const md = (d: string) => `${Number(d.slice(5, 7))}月${Number(d.slice(8))}日`;
// 0.3（使用者 2026-11-08）：航迹、往年今日、投入没有内容时，画一幅小小的手绘插图，不留大片空白。
// 线条用同一支笔（inkEl 按参数记下轮廓）；带 data-empty-motion 的部分在过场开启时轻轻晃动（container.css）。
const EMPTY: Record<'trail' | 'past' | 'investments', [text: string, w: number, h: number, draw: () => Child]> = {
  trail: ['完成的事会在这里连成航迹', 120, 48, () => [inkEl([[4, 40], [22, 36], [40, 39], [58, 34], [72, 36]], 1, TICK), inkEl([[10, 44], [30, 42], [48, 44]], .9, TICK),
    svg('g', {'data-empty-motion': 'bob'}, inkEl([[78, 30], [108, 30], [101, 37], [85, 37], [78, 30]], 1.2, SECONDARY), inkEl([[93, 30], [93, 7]], 1.1, SECONDARY), inkEl([[93, 9], [93, 27], [106, 25], [93, 9]], 1, SECONDARY))]],
  past: ['明年今天，会在这里遇见今天', 110, 50, () => [inkEl([[55, 12], [33, 7], [10, 10], [10, 43], [33, 40], [55, 45]], 1.15, SECONDARY), inkEl([[55, 12], [77, 7], [100, 10], [100, 43], [77, 40], [55, 45], [55, 12]], 1.15, SECONDARY),
    [18, 25, 32].map(y => [inkEl([[17, y], [46, y + 1.5]], .8, TICK), inkEl([[63, y + 1.5], [92, y]], .8, TICK)]), svg('g', {'data-empty-motion': 'sway'}, inkEl([[80, 8], [81, 24], [84, 20], [87, 24], [86, 8]], .9, SECONDARY))]],
  investments: ['写下投入的时间，这里会画出长度', 70, 52, () => [inkEl([[22, 5], [48, 5]], 1.2, SECONDARY), inkEl([[22, 47], [48, 47]], 1.2, SECONDARY), inkEl([[25, 6], [27, 18], [35, 26], [27, 34], [25, 46]], 1.1, SECONDARY), inkEl([[45, 6], [43, 18], [35, 26], [43, 34], [45, 46]], 1.1, SECONDARY),
    svg('g', {'data-empty-motion': 'sand'}, inkEl([[35, 27], [35, 38]], .8, TICK), inkEl([[29, 44], [35, 40], [41, 44]], .9, TICK))]],
};
const emptyArt = (k: keyof typeof EMPTY) => { const [text, w, ht, draw] = EMPTY[k]; return h('div', {class: 'today-empty', 'data-empty': k}, svg('svg', {viewBox: `0 0 ${w} ${ht}`, width: w, height: ht, 'aria-hidden': 'true'}, draw()), h('small', null, text)); };
// 往年今日的那句话：第一个“，”后面断行（原来是 esc(text).replace('，', '，<br>')）
const breakAfterComma = (text: string): Child => { const i = text.indexOf('，'); return i < 0 ? text : [text.slice(0, i + 1), h('br'), text.slice(i + 1)]; };

/** 今日页记投入可选的项目及其关联周目标（从索引读取，无需提前初始化下方页模型） */
export interface EffortProjectOption { title: string; goals: string[] }

// 页面骨架（原 SKELETON）。原模板里块与块之间的换行缩进不再写出：它们在 flex / grid 容器或块级元素之间，不占位置（等价性校验逐个量过）
const subsection = (group: string, heading: HTMLDivElement, ...body: Child[]) => h('div', {class: 'today-subsection', 'data-today-group': group}, heading, body);
const effortHeading = () => h('div', {class: 'today-section-mark today-effort-mark'}, iconEl('sunrise'), h('span', null, '投入'),
  h('button', {type: 'button', class: 'today-effort-add', 'data-action': 'open-effort', 'aria-label': '记录今日投入'}, iconEl('plus', 15)));
const skeleton = () => [
  h('div', {class: 'above'}, h('div', {class: 'focus-section', id: 'focus'}), h('div', {class: 'other-tasks', id: 'other-tasks'})),
  h('section', {class: 'timeline', id: 'timeline', 'aria-label': '6 点到 24 点的日程与随手记'}, h('div', {id: 'events'}), h('div', {id: 'time-ticks', class: 'time-ticks'})),
  h('div', {id: 'event-mist', class: 'event-mist', role: 'tooltip', hidden: true}),
  h('div', {id: 'today-effort-pop', class: 'today-effort-pop hand-popup', role: 'dialog', 'aria-label': '记录今日投入', hidden: true}),
  h('div', {class: 'below'},
    h('div', {class: 'left-column'},
      subsection('trail', mark('route', '航迹'), h('div', {class: 'trail', id: 'trail'})),
      subsection('past', mark('book', '往年今日'), h('blockquote', {id: 'past'}))),
    h('div', {class: 'middle-column'},
      subsection('habits', mark('check', '习惯'), h('div', {id: 'habits', class: 'habits'})),
      subsection('questions', mark('compass', '自问'), h('div', {id: 'questions', class: 'questions'}))),
    h('div', {class: 'right-column'},
      subsection('investments', effortHeading(), h('div', {id: 'investments'})),
      subsection('journal', mark('note', '随手记'), h('div', {class: 'journal', id: 'journal', role: 'region', 'aria-label': '随手记', tabindex: 0}),
        h('form', {id: 'journal-form', class: 'line-form'}, h('input', {id: 'journal-input', placeholder: '想到了什么？', 'aria-label': '记下此刻想到的事', autocomplete: 'off'}), h('p', {id: 'journal-note', role: 'status'}))))),
];

export function createToday({root, art, ui, effortProjects}: {root: HTMLElement; art: R12Art; ui: ViewUI; effortProjects?: () => EffortProjectOption[]}){
  const sec = root.querySelector<HTMLElement>('#today')!, $ = <E extends Element = HTMLElement>(s: string) => sec.querySelector<E>(s), $$ = <E extends Element = HTMLElement>(s: string) => [...sec.querySelectorAll<E>(s)];
  setNodes(sec, skeleton);
  const last: Record<string, string> = {}; // 每块区域上次的输入
  let journalSeen = false;
  interface JournalAnchor { pinned: boolean; top: number; idx: number; offset: number; maxScroll: number }
  const JOURNAL_INTENT_EVENTS = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const;
  const journalEl = $('#journal')!;
  let journalAnchor: JournalAnchor | null = null, journalRest: JournalAnchor | null = null, journalUserAway = false, journalWriting = false;
  let journalUserPending = false, journalExpectedTop: number | null = null, journalPendingTimer = 0, journalPendingWin: Window | null = null;
  function clearPendingTimer(){
    if (journalPendingTimer) { journalPendingWin?.clearTimeout(journalPendingTimer); journalPendingTimer = 0; journalPendingWin = null; }
  }
  function measureJournal(el: HTMLElement): JournalAnchor{
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight), top = el.scrollTop;
    const pinned = !!ui.journalFollow || (maxScroll > 1 ? maxScroll - top < 3 : !journalUserAway);
    const rows = [...el.children] as HTMLElement[], base = el.getBoundingClientRect().top - top;
    let idx = 0, offset = top;
    for (let i = 0; i < rows.length; i++) {
      const rTop = rows[i].getBoundingClientRect().top - base;
      if (rTop <= top + .5) { idx = i; offset = top - rTop; }
      else break;
    }
    return {pinned, top, idx, offset, maxScroll};
  }
  function captureResizeAnchor(el: HTMLElement): JournalAnchor{
    const cur = measureJournal(el);
    if (ui.journalFollow) { journalUserAway = false; return {...cur, pinned: true}; }
    if (journalRest) {
      const unchangedTop = Math.abs(el.scrollTop - journalRest.top) <= 1;
      const clampedDown = el.scrollTop < journalRest.top && cur.maxScroll < journalRest.maxScroll && Math.abs(el.scrollTop - cur.maxScroll) <= 1;
      if (unchangedTop || clampedDown) { journalUserAway = !journalRest.pinned; return {...journalRest}; }
    }
    journalUserAway = !cur.pinned;
    return cur;
  }
  function restoreJournal(el: HTMLElement, anchor: JournalAnchor){
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (anchor.pinned || ui.journalFollow) {
      if (Math.abs(el.scrollTop - maxScroll) > 1) el.scrollTop = el.scrollHeight;
      return;
    }
    const rows = [...el.children] as HTMLElement[];
    let target = anchor.top;
    if (rows.length) {
      const row = rows[Math.min(anchor.idx, rows.length - 1)];
      const rTop = row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      target = rTop + anchor.offset;
    }
    const clamped = Math.max(0, Math.min(maxScroll, target));
    if (Math.abs(el.scrollTop - clamped) > 1) el.scrollTop = clamped;
  }
  const onJournalIntent = () => {
    clearPendingTimer();
    journalAnchor = null;
    journalRest = null;
    ui.journalFollow = false;
    journalUserPending = true;
    journalExpectedTop = journalEl.scrollTop;
    const win = sec.win || window;
    journalPendingWin = win;
    journalPendingTimer = win.setTimeout(() => {
      journalPendingTimer = 0;
      journalPendingWin = null;
      if (!journalUserPending) return;
      journalUserPending = false;
      journalExpectedTop = null;
      const cur = measureJournal(journalEl);
      journalRest = cur;
      if (cur.maxScroll > 1) journalUserAway = !cur.pinned;
    }, 180);
  };
  const onJournalScroll = () => {
    if (journalWriting) return;
    if (journalExpectedTop !== null && Math.abs(journalEl.scrollTop - journalExpectedTop) <= 1) return;
    clearPendingTimer();
    journalUserPending = false;
    journalAnchor = null;
    journalExpectedTop = null;
    ui.journalFollow = false;
    const cur = measureJournal(journalEl);
    journalRest = cur;
    if (cur.maxScroll > 1) journalUserAway = !cur.pinned;
  };
  for (const ev of JOURNAL_INTENT_EVENTS) journalEl.addEventListener(ev, onJournalIntent, {passive: true});
  journalEl.addEventListener('scroll', onJournalScroll, {passive: true});
  function endResize(){
    if (!journalAnchor) return;
    const pinned = journalAnchor.pinned || !!ui.journalFollow;
    journalAnchor = null;
    journalExpectedTop = null;
    ui.journalFollow = false;
    journalUserAway = !pinned;
    journalRest = {...measureJournal(journalEl), pinned};
  }
  function clearResizeAnchor(){
    clearPendingTimer();
    journalAnchor = null;
    journalUserPending = false;
    journalExpectedTop = null;
  }
  function destroy(){
    clearPendingTimer();
    journalAnchor = null;
    journalRest = null;
    journalUserPending = false;
    journalExpectedTop = null;
    for (const ev of JOURNAL_INTENT_EVENTS) journalEl.removeEventListener(ev, onJournalIntent);
    journalEl.removeEventListener('scroll', onJournalScroll);
  }
  // 输入没变就不动；变了就按 build 整块重建（和原来整段重写 innerHTML 的时机一样）
  const put = (key: string, input: unknown, el: Element, build: () => Child) => { const k = JSON.stringify(input); if (last[key] === k) return false; last[key] = k; setNodes(el, build); return true; };
  const detail = (t: IndexTask) => h('div', {class: 'detail-inline', 'data-detail-for': t.id},
    h('div', {class: 'detail-heading'},
      h('button', {class: 'inline-close', 'data-action': 'close-detail', 'aria-label': '折回详情'}, '×'),
      h('button', {class: 'fold', 'data-open': t.path, 'aria-label': `打开 ${t.title} 这篇笔记`}),
      h('h3', null, t.title),
      h('button', {class: 'text-button detail-state-action', 'data-complete': t.id}, t.status === 'done' ? '重新打开' : '完成')),
    h('div', {class: 'detail-body'},
      t.project ? h('div', {class: 'field'}, iconEl('route'), h('span', null, t.project)) : null,
      t.date ? h('div', {class: 'field'}, iconEl('sunrise'), h('span', {class: 'mono'}, t.date)) : null,
      t.description ? h('p', null, t.description) : null));
  const trailNext = (v: DayView, open: string | null) => !open && v.nextUp.length ? h('div', {class: 'trail-next'}, h('small', null, '接下来'), v.nextUp.map(t => h('span', null, t.title))) : null;

  let events: IndexEvent[] = [], drawnView: DayView | undefined, drawnDetail: string | null | undefined, drawnChooser: boolean | undefined, drawnEffortSig = '';
  function buildEffortPop(v: DayView): Child{
    const projs = effortProjects?.() || [];
    const byName = new Map(v.investments.map(x => [x.title, x.hours]));
    const extraCustom = v.investments.filter(x => !projs.some(p => p.title === x.title)).map(x => ({title: x.title, goals: [] as string[], custom: true}));
    const options = [...projs.map(p => ({...p, custom: false})), ...extraCustom];
    const target = ui.effortTarget ?? '';
    const isCustom = !!ui.effortCustom || !options.length;
    const matchedProj = projs.find(p => p.title === target);
    const curHours = target ? (byName.get(target) || 0) : 0;
    const hint = isCustom
      ? (matchedProj?.goals.length ? `与项目同名，将累计进周目标「${matchedProj.goals.join('、')}」` : '仅与项目同名且项目已关联周目标时，才计入周目标进度')
      : (matchedProj?.goals.length ? `计入周目标：${matchedProj.goals.join('、')}` : '该项目暂未关联周目标，时长仍正常记入今日日记');
    return [
      h('div', {class: 'effort-pop-head'},
        h('b', {class: 'hand-popup-title'}, '记录今日投入'),
        h('button', {type: 'button', class: 'inline-close', 'data-action': 'close-effort', 'aria-label': '收起投入记录'}, '×')),
      h('form', {id: 'today-effort-form', class: 'effort-pop-form'},
        options.length ? [
          h('div', {class: 'effort-target-list', role: 'listbox', 'aria-label': '选择投入项目'},
            options.map(opt => {
              const active = !isCustom && target === opt.title, recorded = byName.get(opt.title);
              return h('button', {type: 'button', class: 'effort-target-chip', 'data-effort-pick': opt.title, 'aria-pressed': String(active)},
                iconEl(opt.custom ? 'note' : 'route', 14),
                h('span', {class: 'effort-target-name'}, opt.title),
                recorded ? h('small', {class: 'mono'}, `${recorded}h`) : opt.goals[0] ? h('small', {class: 'effort-goal-tag'}, opt.goals[0]) : null);
            })),
          h('button', {type: 'button', class: 'effort-target-chip is-custom-toggle', 'data-effort-custom': 'true', 'aria-pressed': String(isCustom)},
            iconEl('plus', 14), h('span', null, '自定义名称…')),
        ] : null,
        isCustom ? h('input', {name: 'effortName', class: 'effort-name-input', value: target, placeholder: '输入项目或事项名称…', 'aria-label': '投入事项名称', autocomplete: 'off'}) : null,
        h('p', {class: `effort-pop-hint ${matchedProj?.goals.length ? 'is-goal' : ''}`}, hint),
        h('div', {class: 'effort-hours-bar'},
          h('span', {class: 'effort-hours-label'}, curHours ? `今日已记 ${curHours}h →` : '今日时长'),
          h('div', {class: 'effort-stepper'},
            h('button', {type: 'button', 'data-effort-delta': '-0.5', 'aria-label': '减少 0.5 小时'}, '−0.5'),
            h('input', {name: 'effortHours', class: 'effort-hours-input mono', inputmode: 'decimal', value: ui.effortHours ?? '1', 'aria-label': '投入小时数（0 到 24）', autocomplete: 'off'}),
            h('span', {class: 'effort-unit'}, 'h'),
            h('button', {type: 'button', 'data-effort-delta': '0.5', 'aria-label': '增加 0.5 小时'}, '+0.5')),
          h('div', {class: 'effort-quick'},
            ['0.5', '1', '2', '3'].map(preset => h('button', {type: 'button', class: (ui.effortHours === preset ? 'is-on ' : '') + 'mono', 'data-effort-set': preset}, `${preset}h`)))),
        h('div', {class: 'effort-pop-foot'},
          curHours > 0 ? h('button', {type: 'button', class: 'effort-clear-btn', 'data-action': 'clear-effort'}, '归零移除') : h('span', null),
          h('button', {type: 'submit', class: 'text-button effort-save-btn'}, '记下'))),
    ];
  }
  function render(v: DayView){
    const open = ui.detail, effortSig = JSON.stringify([!!ui.effortOpen, ui.effortTarget, ui.effortHours, !!ui.effortCustom]);
    if (drawnView === v && drawnDetail === open && drawnChooser === ui.chooseFocus && drawnEffortSig === effortSig) return;
    events = v.events;
    const selected = open ? (v.focus.find(t => t.id === open) || v.other.find(t => t.id === open) || v.trail.find(t => t.id === open)) : undefined;
    sec.classList.toggle('all-done', v.allDone);
    // 这一天的日记、往年今日那篇日记的路径（示例笔记的淡墨要用，见 ui/examples.js）
    sec.dataset.dayNote = v.dayPath || ''; sec.dataset.pastNote = v.past?.path || '';
    // 焦点
    put('focus', [v.focus, v.allDone, v.noTasks, open, v.stats, ui.chooseFocus, ui.chooseFocus ? v.other : null], $('#focus')!, () => {
      if (v.allDone) return v.noTasks ? h('p', {class: 'all-done-message'}, '今天没有排定的航程，', h('br'), '海面平静，随时可以起锚。') : h('p', {class: 'all-done-message'}, '今天的航程已落笔，', h('br'), '余下的交给海风。');
      const first = v.focus[0], ex = selected;
      if (ex && v.focus.includes(ex)) return [mark('anchor', '今日聚焦', 'focus-section-mark'), detail(ex)];
      if (!first) {
        const heading = mark('anchor', '今日聚焦', 'focus-section-mark');
        if (!ui.chooseFocus) return [heading, h('button', {class: 'empty-outline', 'data-action': 'choose-focus', 'aria-label': '挑选今日重点'}, iconEl('plus'))];
        const choices = v.other.filter(t => t.date === v.date).map(t => h('button', {'data-focus': t.id}, t.title));
        return [heading, h('div', {class: 'temporary-menu', role: 'group', 'aria-label': '挑选今日重点'}, choices.length ? choices : h('span', null, '今天没有可选的任务'), h('button', {'data-action': 'cancel-focus'}, '收起'))];
      }
      const s = v.stats;
      return [mark('anchor', '今日聚焦', 'focus-section-mark'),
        h('div', {class: 'focus-primary'},
          h('div', null, h('button', {class: 'focus-name', 'data-detail': first.id}, first.title), h('div', {class: 'focus-project'}, first.project || '')),
          h('button', {class: 'outline complete', 'data-complete': first.id, 'aria-label': '完成：' + first.title}, '完成')),
        h('div', {class: 'focus-rest'}, v.focus.slice(1).map(t => h('div', null, h('div', {class: 'focus-secondary'}, smallCheck(t.id, t.title), h('button', {'data-detail': t.id}, t.title))))),
        open ? null : h('div', {class: 'today-stats'},
          s.milestone ? h('span', {class: 'ts-station'}, iconEl('route', 16), '里程碑 ', h('b', null, s.milestone.title), h('i', {class: 'mono'}, `${s.milestone.n} / ${s.milestone.of}`)) : null,
          h('span', null, '完成 ', h('b', {class: 'mono'}, `${s.done} / ${s.total}`)),
          h('span', null, '投入 ', h('b', {class: 'mono'}, `${s.hours}h`)),
          h('span', null, '习惯 ', h('b', {class: 'mono'}, `${s.habits} / ${s.habitTotal}`)),
          s.next ? h('span', null, '下一项 ', h('b', {class: 'mono'}, s.next.time), ' ' + s.next.title) : null)];
    });
    // 其他任务
    put('other', [v.other, v.allDone, open, v.date], $('#other-tasks')!, () => {
      if (v.allDone) return null;
      const ex = selected, body = ex && v.other.includes(ex) ? detail(ex)
        : v.other.map(t => h('div', null, h('div', {class: 'task-row'}, smallCheck(t.id, t.title),
          h('button', {class: 'task-title', 'data-detail': t.id}, t.title, t.project ? h('small', {class: 'task-project'}, t.project) : null),
          t.date !== null && t.date < v.date ? h('time', null, md(t.date)) : null)));
      return [h('div', {class: 'other-tasks-mark'}, art.symbolEl('checklist', 19), h('span', null, '其他任务')), h('div', {class: 'other-task-items'}, body)];
    });
    // 时间轴
    put('events', v.events, $('#events')!, () => v.events.map(e => h('button', {class: 'event', 'data-event': e.id, style: `left:${ratio(e.time) * 100}%`, 'aria-label': `${e.time} ${e.title}`},
      h('span', {class: 'event-icon'}, buoyEl()), h('span', {class: 'event-copy'}, h('time', null, e.time), h('span', {class: 'event-title'}, e.title)))));
    put('ticks', 1, $('#time-ticks')!, () => [6, 12, 18, 24].map((n, i) => h('span', {style: `left:${i / 3 * 100}%`}, n)));
    // 航迹、往年今日
    put('trail', [v.trail, v.nextUp, open], $('#trail')!, () => {
      const ex = selected; if (ex && ex.status === 'done') return detail(ex);
      if (!v.trail.length) return [emptyArt('trail'), trailNext(v, open)];
      return [v.trail.map(t => h('div', null, h('button', {class: 'trail-item', 'data-detail': t.id}, t.title))), trailNext(v, open)];
    });
    put('past', v.past, $('#past')!, () => v.past ? [h('span', {class: 'past-mark', 'aria-hidden': 'true'}, '“'), h('p', {class: 'past-text'}, breakAfterComma(v.past.text)),
      h('cite', null, v.past.year, v.past.more.length ? h('span', {class: 'past-more'}, v.past.more.map(y => h('span', null, h('b', null, y.year), ' ' + y.item))) : null)] : emptyArt('past'));
    // 习惯、自问
    put('habits', v.habits, $('#habits')!, () => v.habits.map(hb => h('button', {class: 'habit', 'data-habit': hb.id, 'aria-label': `${hb.name}，${hb.value === true ? '完成' : hb.value === false ? '未完成' : '未记录'}`},
      h('span', {class: 'habit-mark'}, hb.value === null ? null : hb.value ? iconEl('dot') : iconEl('circle')),
      h('span', null, hb.name),
      h('span', {class: 'habit-history', 'aria-hidden': 'true'}, hb.history.map(x => svg('svg', {viewBox: '0 0 10 10'}, x === null ? null : x ? svg('circle', {cx: 5, cy: 5, r: 3.5, fill: INK}) : circleEl(5, 5, 3.2, 1.15)))))));
    put('questions', v.questions, $('#questions')!, () => v.questions.map(q => dial(q)));
    // 投入、随手记
    put('investments', [v.investments, v.scale, ui.effortOpen ? ui.effortTarget : null], $('#investments')!, () => !v.investments.length
      ? h('button', {type: 'button', class: 'today-empty-trigger', 'data-action': 'open-effort', 'aria-label': '记录第一笔今日投入'}, emptyArt('investments'))
      : v.investments.map(t => h('div', {class: `investment ${ui.effortOpen && ui.effortTarget === t.title ? 'is-editing' : ''}`},
          h('div', {class: 'investment-label'}, h('button', {type: 'button', 'data-investment': t.id, 'aria-label': `调整 ${t.title} 的今日投入（当前 ${t.hours} 小时）`}, t.title), h('time', null, `${t.hours}h`)),
          h('div', {class: 'investment-smear', 'aria-label': `${t.title}，${t.hours}h，统一 ${v.scale}h 比例尺`}, smearProgressEl(t.hours, v.scale, 310, 'effort-' + t.id)))));
    const pop = $('#today-effort-pop')!;
    pop.hidden = !ui.effortOpen;
    root.toggleAttribute('data-effort-pop', !pop.hidden); // 纸条开着时“还有 N 项”让开（container.css 据此隐藏；不在根上用 :has()，原因见那条规则）
    if (ui.effortOpen) put('effort-pop', [v.investments, effortSig, effortProjects?.()], pop, () => buildEffortPop(v));
    else delete last['effort-pop'];
    const journal = $('#journal')!, atEnd = journalAnchor ? journalAnchor.pinned : (journal.scrollHeight - journal.clientHeight - journal.scrollTop < 3);
    if (put('journal', v.journal, journal, () => v.journal.map(n => h('div', {class: 'journal-line'}, h('time', null, n.time), h('span', null, n.text))))) {
      ui.journalFollow = ui.journalFollow || atEnd || !journalSeen;
      if (ui.journalFollow) { journalUserAway = false; if (journalAnchor) journalAnchor.pinned = true; }
    }
    journalSeen = true;
    drawnView = v; drawnDetail = open; drawnChooser = ui.chooseFocus; drawnEffortSig = effortSig;
  }

  // 拨盘（原型 renderQuestions）：刻度与数字是静态的，只有指针随分数变；整块按分数缓存。
  // 原来缓存的是 HTML 字符串、每次重新解析出一份新节点；这里缓存建好的一份，每次克隆一份新的（同样每次都是新节点）
  const dialCache = new Map<string, HTMLDivElement>();
  function dial(q: DayQuestion){
    const key = q.title + '|' + q.value, hit = dialCache.get(key); if (hit) return hit.cloneNode(true);
    const scale: Child[] = [inkEl(Array.from({length: 41}, (_, i): Point => { const a = Math.PI + i / 40 * Math.PI; return [87 + Math.cos(a) * 48, 86 + Math.sin(a) * 48]; }), 1.05, SECONDARY)];
    for (let i = 1; i <= 10; i++) { const a = Math.PI + (i - 1) / 9 * Math.PI, x = 87 + Math.cos(a) * 64, y = 86 + Math.sin(a) * 64; scale.push(svg('text', {x, y, 'text-anchor': 'middle', 'dominant-baseline': 'middle'}, i), inkEl([[87 + Math.cos(a) * 42, 86 + Math.sin(a) * 42], [87 + Math.cos(a) * 49, 86 + Math.sin(a) * 49]], i === 1 || i === 10 ? 1.45 : 1.2, SECONDARY)); }
    const a = Math.PI + ((q.value || 1) - 1) / 9 * Math.PI;
    const el = h('div', {class: 'question'}, h('div', {class: 'question-title'}, q.title),
      svg('svg', {class: 'dial', 'data-question': q.id, viewBox: '0 0 174 100', role: 'slider', tabindex: 0, 'aria-label': q.title, 'aria-valuemin': 1, 'aria-valuemax': 10, 'aria-valuenow': q.value ? q.value : null, 'aria-valuetext': q.value || '未记录'},
        scale, q.value ? svg('g', {class: 'needle'}, inkEl([[87 - Math.cos(a) * 4, 86 - Math.sin(a) * 4], [87, 86], [87 + Math.cos(a) * 36, 86 + Math.sin(a) * 36]], 2, 'currentColor'), circleEl(87, 86, 3.1, 1.4, 'currentColor')) : null));
    dialCache.set(key, el); return el.cloneNode(true);
  }

  // 浮标旁的“时刻 名称”给下一个浮标让位（原型只有相隔很远的两个日程；接上日历订阅后会挨得很近）：
  // 放得下就照原样；放不下名称就截短加省略号；连名称的开头都放不下就只留时刻；时刻也放不下就只留浮标。完整内容悬停时在浮标详情里看。
  let labelKey = '';
  function labels(){
    const copies = $$('#events .event-copy'); if (!copies.length) { labelKey = ''; return; }
    const W = $('#events')!.getBoundingClientRect(), key = W.width + '|' + copies.map(c => c.textContent).join('|') + '|' + sec.classList.contains('all-done');
    if (key === labelKey) return; labelKey = key;
    for (const c of copies) { c.classList.remove('is-clipped', 'is-terse', 'is-bare'); c.style.removeProperty('max-width'); }
    const m = copies.map(c => { const r = c.getBoundingClientRect(), icon = c.parentElement!.querySelector('.event-icon')!.getBoundingClientRect(); return {c, left: r.left, width: c.scrollWidth, icon: icon.left, time: c.querySelector('time')!.getBoundingClientRect().width + 10}; });
    const order = [...m].sort((a, b) => a.icon - b.icon);
    order.forEach((x, i) => {
      const room = (order[i + 1] ? order[i + 1].icon - 12 : W.right + 8) - x.left;
      if (x.width <= room) return;
      if (room >= x.time + 36) { x.c.classList.add('is-clipped'); x.c.style.maxWidth = Math.floor(room) + 'px'; }
      else if (room >= x.time - 6) x.c.classList.add('is-terse');
      else x.c.classList.add('is-bare');
    });
  }
  // 版式测量之后的几件事（原型 fitJournalViewport / fitOtherTasks / drawTrail）：都在同一帧里先读后写
  function fit(box: SheetBox, mode?: 'live' | 'settle'){
    const journal = $('#journal')!, form = $('#journal-form')!, wrap = $('.other-task-items');
    if (journalUserPending && journalExpectedTop !== null && Math.abs(journal.scrollTop - journalExpectedTop) > 1) {
      clearPendingTimer();
      journalUserPending = false;
      journalExpectedTop = null;
      const landed = measureJournal(journal);
      journalRest = landed;
      if (landed.maxScroll > 1) journalUserAway = !landed.pinned;
    }
    if (mode && !journalAnchor && !journalUserPending) journalAnchor = captureResizeAnchor(journal);
    const activeAnchor = journalUserPending ? null : journalAnchor;
    const followAtStart = !activeAnchor && !journalUserPending && !!ui.journalFollow;
    const top = journal.getBoundingClientRect().top, formH = form.getBoundingClientRect().height;
    const rows = wrap && !wrap.querySelector('.detail-inline') ? [...wrap.children] : [];
    if (wrap) { wrap.style.removeProperty('max-height'); wrap.classList.remove('tl-fit'); }
    // wrap 为空时 wtop 不用（rows 也为空）
    const wtop = wrap ? wrap.getBoundingClientRect().top : 0, limit = wrap ? $('#other-tasks')!.getBoundingClientRect().bottom - wtop : 0;
    let fitH = 0; for (const r of rows) { const end = r.getBoundingClientRect().bottom - wtop; if (end <= limit + .1) fitH = end; else break; }
    const items = [...$$('#trail .trail-item')], tb = $('#trail')!.getBoundingClientRect(), ys = items.map(b => b.getBoundingClientRect().top - tb.top + $('#trail')!.scrollTop + 19);
    // 写
    journalWriting = true;
    try {
      // 纸不滚动时，随手记撑到纸底；窄视图里纸会滚动，随手记用样式里的固定高度
      journal.style.maxHeight = box.scroll ? '' : Math.max(52, Math.floor(box.bottom - 48 - top - formH)) + 'px';
      if (followAtStart) { journal.scrollTop = journal.scrollHeight; ui.journalFollow = false; journalUserAway = false; }
      if (fitH > 0) { wrap!.style.maxHeight = fitH + 'px'; wrap!.classList.add('tl-fit'); } // tl-fit：flex 0 1 auto（container.css；原来写在行内）
      trail(ys);
      labels();
      alignJournal(journal, !activeAnchor && !journalUserPending);
      if (journalUserPending) {
        journalExpectedTop = journal.scrollTop;
      } else if (activeAnchor) {
        restoreJournal(journal, activeAnchor);
        journalExpectedTop = journal.scrollTop;
        if (mode !== 'live') endResize();
      } else {
        journalExpectedTop = null;
        const cur = measureJournal(journal);
        journalRest = cur;
        if (cur.maxScroll > 1) journalUserAway = !cur.pinned;
      }
    } finally {
      journalWriting = false;
    }
    placeEffortPop();
  }
  function placeEffortPop(){
    const pop = $('#today-effort-pop'), anchor = $('[data-today-group="investments"]');
    if (!pop || pop.hidden || !anchor) return;
    const base = sec.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
    // 窄视图里纸（#sheet）自己滚动、#today 比看得见的部分高：纸条只能放在 #today、#sheet 与根容器三者交出来的可见窗口里（坐标相对 #today）
    const clips = [base, sec.parentElement?.getBoundingClientRect(), root.getBoundingClientRect()].filter((r): r is DOMRect => !!r);
    const visTop = Math.max(...clips.map(r => r.top)) - base.top + 8, visBottom = Math.min(...clips.map(r => r.bottom)) - base.top - 8;
    const list = pop.querySelector<HTMLElement>('.effort-target-list');
    pop.style.removeProperty('--tl-effort-list-max');
    const pw = pop.offsetWidth || 332, ph = pop.offsetHeight || 240, lh = list?.offsetHeight || 0;
    const left = Math.max(8, Math.min(ar.left - base.left, base.width - pw - 8));
    const headBottom = (anchor.querySelector('.today-effort-mark') || anchor).getBoundingClientRect().bottom;
    const belowTop = headBottom - base.top + 6, aboveBottom = ar.top - base.top - 6;
    const below = visBottom - belowTop, above = aboveBottom - visTop;
    // 上下都放不下：挑空间大的一边，只把项目列表压矮（列表本来就能内部滚动），标题、× 与底部按钮始终留在纸条里
    let h = ph;
    if (ph > below && ph > above && list && lh > 64) { const keep = Math.max(64, lh - (ph - Math.max(below, above))); pop.style.setProperty('--tl-effort-list-max', keep + 'px'); h = ph - (lh - keep); }
    const top = h <= below ? belowTop : h <= above ? aboveBottom - h : Math.max(visTop, Math.min(below >= above ? belowTop : aboveBottom - h, visBottom - h));
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }
  // 随手记停在最新一条时，窗口从整行开始（原型 R31）：框高不是行距的整数倍，就在底部补上余数那么多的内边距
  function alignJournal(el: HTMLElement, keepEnd = true){
    const rows = [...el.children], cur = parseFloat(el.style.paddingBottom) || 0; let pad = 0;
    if (rows.length > 1) { const pitch = rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top, o = rows[0].getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop, end0 = el.scrollHeight - cur - el.clientHeight;
      if (pitch >= 8 && end0 > 1) pad = Math.round(((pitch - ((end0 - o) % pitch + pitch) % pitch) % pitch) * 10) / 10;
      // 窗口比一行还矮（窄栏里一条折成两行）时，补到最后一行顶着窗口上沿为止，不能把它推出窗口
      const avail = getComputedStyle(el).boxSizing === 'border-box' ? el.clientHeight : el.clientHeight - cur;
      pad = Math.min(pad, Math.max(0, Math.floor(avail - rows.at(-1)!.getBoundingClientRect().height))); }
    const atEnd = el.scrollHeight - el.clientHeight - el.scrollTop < 3;
    if (Math.abs(pad - cur) > .2) { el.style.paddingBottom = pad ? pad + 'px' : ''; if (keepEnd && atEnd) el.scrollTop = el.scrollHeight; }
  }
  function trail(ys: number[]){
    const t = $('#trail')!; let sketch = t.querySelector<SVGSVGElement>('.trail-sketch');
    sketch ??= t.createSvg('svg', {cls: 'trail-sketch', attr: {'aria-hidden': 'true'}, prepend: true});
    const key = ys.map(Math.round).join(','); if (sketch.dataset.key === key) return; sketch.dataset.key = key;
    const ht = Math.max(t.clientHeight, t.scrollHeight, 1); sketch.setAttribute('viewBox', `0 0 28 ${ht}`); sketch.style.height = ht + 'px';
    setNodes(sketch, () => [ys.length > 1 ? inkEl(ys.map((y, i): Point => [11 + Math.sin(i * .9) * 1.1, y]), 2.15, SECONDARY, {'data-route-stroke': true}) : null,
      ys.map(y => [svg('circle', {cx: 11, cy: y, r: 5, fill: PAPER}), circleEl(11, y, 3.2, 1.5)])]);
  }

  // 风景（原型 drawScenery 的 today 分支）：描述（见文件开头）。缓存的是与遮罩无关的那部分描述（描述不可变，可以反复用）
  const sceneCache = new Map<string, Part[]>();
  // 完成态海景的笔：带 data-draw-path / data-draw-width（原来的 draw 只收三个参数，第四个参数 attrs 不用，这里照旧）
  const marine = maritimeArt({inkV: art.LV, curveV: inkV, drawV(points: Point[], size?: number, color?: string){
    const center = smooth(points).map(point => point.map(n => n.toFixed(2)).join(',')).join('L');
    return inkV(points, size, color, {'data-draw-path': `M${center}`, 'data-draw-width': String(size)});
  }});
  function obstacles(base: SheetBox, completed: boolean){
    const out: Shape[] = [], m = 12, range = sec.doc.createRange();
    const add = (left: number, top: number, right: number, bottom: number) => {
      if (right > left && bottom > top) out.push(sh('rect', {x: (left - base.left - m).toFixed(1), y: (top - base.top - m).toFixed(1), width: (right - left + 2 * m).toFixed(1), height: (bottom - top + 2 * m).toFixed(1), fill: 'black'}));
    };
    walkVisible(sec, (n: Node, c: Clip | null) => { range.selectNode(n);
      for (const b of range.getClientRects()) { let {top, bottom, left, right} = b; if (c) { top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); left = Math.max(left, c.left); right = Math.min(right, c.right); }
        add(left, top, right, bottom); } });
    // 完成态的日程文字在浮标按钮外，滚动区遍历可能把它当成被按钮截去的文字。
    if (completed) for (const label of $$('.event-copy')) {
      if (getComputedStyle(label).visibility === 'hidden') continue;
      const clip = label.getBoundingClientRect();
      for (const text of label.children) for (const rect of text.getClientRects()) add(rect.left, rect.top, Math.min(rect.right, clip.right), rect.bottom);
    }
    return out;
  }
  // 下方各栏的范围：宽视图是三个栏容器；窄视图里栏容器不占位（display:contents），按小节的左边缘归成两栏
  function columns(): {left: number; right: number; bottom: number}[]{
    const cols = $$('.below > div').map(e => e.getBoundingClientRect());
    if (cols.some(c => c.width)) return cols;
    const by = new Map<number, {left: number; right: number; bottom: number}>();
    for (const s of $$('.below .today-subsection')) { const r = s.getBoundingClientRect(), k = Math.round(r.left), c = by.get(k); if (!r.width) continue;
      by.set(k, c ? {left: Math.min(c.left, r.left), right: Math.max(c.right, r.right), bottom: Math.max(c.bottom, r.bottom)} : {left: r.left, right: r.right, bottom: r.bottom}); }
    return [...by.values()].sort((a, b) => a.left - b.left);
  }
  let sceneBase: {w: number; h: number; x: number; y: number; scroll: boolean; allDone: boolean; dividers: number[]} | null = null;
  function scenery(v: DayView, box: SheetBox): Part[]{
    const tb = $('#timeline')!.getBoundingClientRect(), w = box.width, y = Math.round(tb.top - box.top + 60), x = ratio(v.time) * w;
    const above = $('.above')!.getBoundingClientRect(), focus = $('#focus')!.getBoundingClientRect(), other = $('#other-tasks')!.getBoundingClientRect(), below = $('.below')!.getBoundingClientRect(), cols = columns();
    const side = other.left > focus.right - 1; // 聚焦与其他任务左右并排（窄视图 < 820 时上下排，不画竖线）
    const divXs: number[] = [];
    if (!v.allDone && side) divXs.push((focus.right + other.left) / 2 - box.left);
    for (let i = 1; i < cols.length; i++) divXs.push((cols[i - 1].right + cols[i].left) / 2 - box.left);
    sceneBase = {w, h: box.height, x, y, scroll: box.scroll, allDone: v.allDone, dividers: divXs};
    const geo = [w, box.height, y, Math.round(focus.right), Math.round(other.left), Math.round(above.top - box.top), Math.round(above.bottom - box.top), Math.round(below.top - box.top), side, ...cols.map(c => Math.round(c.right) + ':' + Math.round(c.bottom))];
    const key = JSON.stringify([geo, v.time, v.journal.map(n => n.time), v.allDone, v.events.length]);
    const mask = obstacles(box, v.allDone); // 遮罩跟着文字走，便宜，不进缓存
    let body = sceneCache.get(key);
    if (!body) {
      const horizon = Array.from({length: 65}, (_, i): Point => { const t = i / 64; return [t * w, y + Math.sin(t * Math.PI * 2) * .6 + Math.sin(t * Math.PI * 8) * .16]; });
      const s: Parts[] = [sh('g', {'data-morph': 'horizon'}, inkV(horizon, 1.5, '#A3B4BA'), inkV(horizon.filter(q => q[0] < x).concat([[x, y + Math.sin(x / w * Math.PI * 2) * .6]]), 1.7))];
      for (const n of [0, 1 / 3, 2 / 3, 1]) s.push(inkV([[n * w, y - 3], [n * w, y + 5]], 1.15, TICK));
      for (const n of v.journal) { const xx = ratio(n.time) * w; s.push(inkV([[xx, y - 6], [xx, y + 4]], 1.25)); }
      const ship = art.shipV(x, y), shore = sh('g', {'data-today-shore': true, mask: 'url(#compass-shore-clear)'}, art.waterV(w, y, x, v.allDone));
      const hWrap = sh('g', {'data-today-horizon': true, 'data-bw': String(w), 'data-bx': x.toFixed(2), 'data-by': String(y), 'data-scroll': box.scroll ? '1' : '0', 'data-done': v.allDone ? '1' : '0', 'data-divs': divXs.map(n => n.toFixed(1)).join(',')}, s);
      // 完成风景里有填色的远岸。先画远岸，再画水线、刻度与小船。
      const all: Parts[] = v.allDone ? [shore, sh('g', {mask: 'url(#compass-shore-clear)'}, marine.completedV(w, y)), hWrap, ship] : [hWrap, ship, shore];
      if (v.allDone) all.push(sh('g', {'data-morph': 'water'}, inkV([[w * .82, y + 43], [w * .88, y + 42], [w * .97, y + 43]], 1.1, TICK), inkV([[w * .78, y + 55], [w * .84, y + 56], [w * .91, y + 55]], 1.05, TICK), inkV([[w * .89, y + 67], [w * .93, y + 66], [w * .99, y + 67]], 1, TICK)));
      const d: Parts[] = []; if (!v.allDone && side) { const xx = (focus.right + other.left) / 2 - box.left; d.push(art.LV([[xx, above.top - box.top], [xx, above.bottom - box.top - 4]], .8, TICK)); }
      for (let i = 1; i < cols.length; i++) { const xx = (cols[i - 1].right + cols[i].left) / 2 - box.left; d.push(art.LV([[xx, below.top - box.top + 2], [xx, Math.min(box.height - 30, Math.max(cols[i - 1].bottom, cols[i].bottom) - box.top - 3)]], .75, TICK)); }
      body = parts(all, sh('g', {'data-r14-dividers': true}, d));
      sceneCache.set(key, body); if (sceneCache.size > 8) sceneCache.delete(sceneCache.keys().next().value as string);
    }
    return parts(sh('defs', null, sh('mask', {id: 'compass-shore-clear', maskUnits: 'userSpaceOnUse', x: '-1', y: '0', width: w + 2, height: box.height}, sh('rect', {x: '-1', width: w + 2, height: box.height, fill: 'white'}), mask)), body);
  }
  /** 改尺寸过渡期超轻量同步今日页风景：小船、倒影、水线、栏分隔线原地改矩阵，零路径重算、零 DOM 重建 */
  function syncScenery(svgEl: SVGSVGElement, v: DayView, box: SheetBox, exact: boolean): boolean{
    if (exact) return false;
    const boat = svgEl.querySelector<SVGGElement>('[data-r12-boat]'), hWrap = svgEl.querySelector<SVGGElement>('[data-today-horizon]'), shore = svgEl.querySelector<SVGGElement>('[data-today-shore]');
    if (!boat || !hWrap || !shore) return false;
    const bw = Number(hWrap.dataset.bw) || sceneBase?.w || 0;
    const bx = Number(hWrap.dataset.bx ?? sceneBase?.x ?? 0), by = Number(hWrap.dataset.by ?? sceneBase?.y ?? 0);
    const bScroll = hWrap.dataset.scroll ? hWrap.dataset.scroll === '1' : !!sceneBase?.scroll;
    const bDone = hWrap.dataset.done ? hWrap.dataset.done === '1' : !!sceneBase?.allDone;
    const bDivs = hWrap.dataset.divs != null ? (hWrap.dataset.divs ? hWrap.dataset.divs.split(',').map(Number) : []) : (sceneBase?.dividers || []);
    if (!(bw > 0) || bDone !== v.allDone || bScroll !== box.scroll) return false;
    const tb = $('#timeline')?.getBoundingClientRect(); if (!tb) return false;
    const w = box.width, y = Math.round(tb.top - box.top + 60), x = ratio(v.time) * w;
    const focus = $('#focus')!.getBoundingClientRect(), other = $('#other-tasks')!.getBoundingClientRect(), cols = columns();
    const side = other.left > focus.right - 1;
    const divXs: number[] = [];
    if (!v.allDone && side) divXs.push((focus.right + other.left) / 2 - box.left);
    for (let i = 1; i < cols.length; i++) divXs.push((cols[i - 1].right + cols[i].left) / 2 - box.left);
    if (divXs.length !== bDivs.length) return false;
    const sx = w / bw, dy = y - by;
    const mask = svgEl.querySelector<SVGMaskElement>('#compass-shore-clear');
    if (mask) {
      mask.setAttribute('width', String(w + 2)); mask.setAttribute('height', String(box.height));
      const bg = mask.firstElementChild; if (bg) { bg.setAttribute('width', String(w + 2)); bg.setAttribute('height', String(box.height)); }
    }
    boat.setAttribute('transform', `translate(${(x - 29).toFixed(2)} ${(y - 48).toFixed(2)})`);
    hWrap.setAttribute('transform', `translate(0 ${y}) scale(${sx.toFixed(4)} 1) translate(0 ${-by})`);
    const refl = shore.querySelector<SVGGElement>('[data-r12-reflection]');
    if (refl) refl.setAttribute('transform', `translate(${(x - bx).toFixed(2)} ${dy})`);
    const coast = shore.querySelector<SVGGElement>('[data-today-left-coast]');
    if (coast) coast.setAttribute('transform', `translate(0 ${dy})`);
    const ripples = shore.querySelector<SVGGElement>('[data-r12-ripples]');
    if (ripples) ripples.setAttribute('transform', `translate(0 ${dy}) scale(${sx.toFixed(4)} 1)`);
    const birds = shore.querySelector<SVGGElement>('[data-r12-birds]');
    if (birds) birds.setAttribute('transform', `translate(0 ${dy}) scale(${sx.toFixed(4)} 1)`);
    const doneEl = svgEl.querySelector<SVGGElement>('[data-r14-completed]');
    if (doneEl) doneEl.setAttribute('transform', `translate(0 ${dy}) scale(${sx.toFixed(4)} 1)`);
    const divs = svgEl.querySelector<SVGGElement>('[data-r14-dividers]');
    if (divs) {
      const children = [...divs.children];
      for (let i = 0; i < divXs.length && i < children.length; i++) children[i].setAttribute('transform', `translate(${(divXs[i] - bDivs[i]).toFixed(1)} 0)`);
    }
    return true;
  }
  return {el: sec, render, fit, endResize, clearResizeAnchor, destroy, scenery, syncScenery, get events(){ return events; }, stats: () => ({scenes: sceneCache.size, dials: dialCache.size})};
}
