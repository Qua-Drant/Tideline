// 项目页交互增强（1.1.0，#18）：
//   1. 里程碑航程：栏头 +、底部虚线快速新增、左侧圆点切换状态（未开始 → 进行中 → 完成）、点击标题原位改名、悬停 × 移除（5 秒可撤销）；
//   2. 相关想法（顶栏 .pd-links）：+ 置标题行防多芯片挤入滚动折页，单向写回 项目.ideas（内存派生 idea.projectIds，不改 想法.source）；
//   3. 相关文献（第 3 栏 .project-relations，<=1320px 仍全宽可见）：栏头 +、每条 × 解绑（5 秒可撤销），双向同步写 项目.literature + 文献.projects；
//   4. 选择器浮层统一直接挂载到 #projects 按坐标定位（不足向下空间时自动向上翻转），规避 .project-detail(overflow:hidden) 与 .pd-cols>section(overflow:auto) 裁切。
import {iconEl} from '../draw/ink.ts';
import {h, setNodes, replaceWithNodes} from '../draw/dom.ts';
import type {Child} from '../draw/dom.ts';
import {HOST} from '../host.ts';
import {ideaTitle} from '../data/ideas.ts';
import type {ProtoButtonEl} from '../host.ts';
import type {Model, ModelIdea, ModelLibraryItem, ModelProject, ModelStation} from '../data/types.ts';
import type {CompassView} from '../view.ts';

type PickKind = 'idea' | 'lit';
type StationWithDate = ModelStation & {date?: string};

const LIT_STAGE: Record<string, string> = {inbox: '待泛读', skimmed: '已泛读', 'to-deep': '待精读', 'deep-done': '已精读', dropped: '放弃'};
const IDEA_STAGE: Record<string, string> = {seed: '萌芽', growing: '发展中', ready: '成形', adopted: '已采用', parked: '搁置'};
const STATE_LABEL: Record<string, string> = {open: '未开始', in_progress: '进行中', done: '完成'};
const NEXT_STATE: Record<string, string> = {open: 'in_progress', in_progress: 'done', done: 'open'};
const stripCtrl = (s: string) => Array.from(s, ch => { const c = ch.charCodeAt(0); return c < 0x20 || c === 0x7f ? ' ' : ch; }).join('');
const cleanText = (raw: string, max = 80) => stripCtrl(String(raw ?? '')).replace(/\s+/g, ' ').trim().slice(0, max);
// 撤销取消关联：放回原来的位置（原位置超出现有长度时放到最后）
const insertAt = (arr: string[], at: number, id: string) => at < 0 || at >= arr.length ? [...arr, id] : [...arr.slice(0, at), id, ...arr.slice(at)];

export function createProjectPlus(view: CompassView){
  const root = view.root, $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s);
  const data = () => view.lower?.data || null;
  const touch = () => view.lower?.touch?.();
  let allowRender = false;
  const render = () => { allowRender = true; try { view.render(true); } finally { allowRender = false; } };
  // ADR 1：所有下方页模型修改一律先 touch() 置 dirty，再 render()，防止索引回声覆盖内存修改
  const commit = () => { touch(); render(); };
  const announce = (msg: string, undo?: () => unknown) => view.frame.feedback(msg, undo);
  const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
  const onProjects = () => view.page === 'projects' && !!data();

  let picker: {kind: PickKind; projectId: string; query: string; focusQuery?: boolean} | null = null;
  let editStation: {pid: string; sid: string; idx: number; origTitle: string; draft: string; focus?: boolean} | null = null;
  const stationAddDrafts = new Map<string, string>();
  let wantStationAddFocus: string | null = null;
  let lastTypeAt = 0;

  function findStation(d: Model, key: string): {p: ModelProject; st: StationWithDate; idx: number} | null{
    const [pid, idxStr, sid] = key.split('|'), p = d.projects.find(x => x.id === pid);
    if (!p) return null;
    const byId = sid ? p.stations.findIndex(s => s.id === sid) : -1;
    if (byId >= 0) return {p, st: p.stations[byId], idx: byId};
    const idx = Number(idxStr);
    if (Number.isInteger(idx) && idx >= 0 && idx < p.stations.length) return {p, st: p.stations[idx], idx};
    return null;
  }

  function resolveEditingIndex(p: ModelProject): number{
    if (!editStation || editStation.pid !== p.id) return -1;
    const byIdAndTitle = p.stations.findIndex(s => s.id === editStation!.sid && s.title === editStation!.origTitle);
    if (byIdAndTitle >= 0) return byIdAndTitle;
    if (p.stations[editStation.idx]?.title === editStation.origTitle) return editStation.idx;
    return p.stations.findIndex(s => s.id === editStation!.sid);
  }

  // 想法的 projectIds 是由 项目.ideas 派生的内存只读属性（persist.ts 不写进想法笔记），关联变化时同步刷新内存视图
  function syncIdeaProjectRefs(d: Model){
    for (const idea of d.ideas) idea.projectIds = d.projects.filter(p => (p.ideaIds || []).includes(idea.id)).map(p => p.id);
  }

  // —— 1. 里程碑航程（第 2 栏 .pd-stations）——
  HOST.projectStations = (p: ModelProject, _d: Model, _B: ProtoButtonEl, dotEl: (state: string, now?: boolean) => Child, md: (d?: string | null) => string) => {
    const stations = p.stations as StationWithDate[], doneCount = stations.filter(s => s.state === 'done').length;
    const editingIdx = resolveEditingIndex(p);
    if (editingIdx >= 0 && editStation) { editStation.sid = stations[editingIdx].id; editStation.idx = editingIdx; }
    return h('section', {class: 'pd-stations'},
      h('header', null,
        h('span', null, '里程碑航程'),
        h('span', {class: 'mono'}, `${doneCount}/${stations.length}`),
        h('button', {type: 'button', class: 'pd-task-new pd-station-new', 'data-pstation-new': p.id, 'aria-label': `给 ${p.title} 添加里程碑`}, iconEl('plus', 15))),
      h('div', {class: 'project-progress-list'},
        stations.length ? stations.map((st, i) => {
          const key = `${p.id}|${i}|${st.id}`, editing = i === editingIdx;
          return h('div', {class: `pd-station pd-station-row state-${st.state}`, 'data-last': String(i === stations.length - 1)},
            h('button', {type: 'button', class: 'pd-station-dot', 'data-pstation-cycle': key, 'aria-label': `${st.title}，当前${STATE_LABEL[st.state] || '未开始'}，点击切换状态`}, dotEl(st.state, true)),
            editing
              ? h('form', {class: 'pd-station-edit', 'data-pstation-form': 'edit', 'data-key': key},
                  h('input', {name: 'title', class: 'pd-station-input', value: editStation!.draft, 'aria-label': '修改里程碑名称', autocomplete: 'off', spellcheck: 'false'}))
              : h('button', {type: 'button', class: 'pd-station-name', 'data-pstation-edit': key, 'aria-label': `编辑里程碑：${st.title}`}, st.title),
            st.date ? h('time', {class: 'mono'}, md(st.date)) : null,
            h('button', {type: 'button', class: 'pd-station-del', 'data-pstation-del': key, 'aria-label': `删除里程碑 ${st.title}`}, '×'));
        }) : h('p', {class: 'pd-empty'}, '还没有里程碑')),
      h('form', {class: 'project-task-add project-station-add', 'data-pstation-form': 'add', 'data-project': p.id},
        h('span', {class: 'project-task-add-box', 'aria-hidden': 'true'}, dotEl('open', false)),
        h('input', {name: 'title', value: stationAddDrafts.get(p.id) || '', placeholder: '添加里程碑，回车', 'aria-label': `给 ${p.title} 添加里程碑`, autocomplete: 'off'})));
  };

  // —— 2. 相关想法（顶栏 .pd-links 第 2 格：+ 紧贴标题行防被多芯片挤入滚动折页，单向写 项目.ideas）——
  HOST.projectIdeaChips = (p: ModelProject, d: Model, B: ProtoButtonEl) => {
    const ideas = (p.ideaIds || []).map(id => d.ideas.find(x => x.id === id)).filter((x): x is ModelIdea => !!x);
    const isOpen = picker?.kind === 'idea' && picker.projectId === p.id;
    return [
      h('button', {type: 'button', class: 'pd-task-new pd-idea-add', 'data-plink-open': 'idea', 'data-project': p.id, 'aria-expanded': String(isOpen), 'aria-label': '关联想法'}, iconEl('plus', 15)),
      ideas.length ? h('div', {class: 'pd-idea-chips'},
        ideas.map(idea => h('span', {class: 'pd-goal pd-idea-chip'},
          B('open-object', idea.id, `“${ideaTitle(idea)}”`, `查看想法 ${ideaTitle(idea)}`, {'data-kind': 'idea', class: 'pd-chip'}),
          h('button', {type: 'button', class: 'pd-goal-x', 'data-pidea-unlink': idea.id, 'data-project': p.id, 'aria-label': `取消关联想法 ${ideaTitle(idea)}`}, '×'))))
      : h('span', {class: 'pd-quote pd-empty'}, '还没有关联想法'),
    ];
  };

  // —— 3. 相关文献（第 3 栏 .project-relations：全宽可见 + 双向写 项目.literature & 文献.projects）——
  HOST.projectLitSection = (p: ModelProject, d: Model, B: ProtoButtonEl) => {
    const lits = (p.literatureIds || []).map(id => d.literature.find(x => x.id === id)).filter((x): x is ModelLibraryItem => !!x);
    const isOpen = picker?.kind === 'lit' && picker.projectId === p.id;
    return [
      h('header', {class: 'pd-sub pd-lit-head'},
        h('span', null, '相关文献'),
        h('span', {class: 'mono'}, String(lits.length)),
        h('button', {type: 'button', class: 'pd-task-new pd-lit-add', 'data-plink-open': 'lit', 'data-project': p.id, 'aria-expanded': String(isOpen), 'aria-label': '关联文献'}, iconEl('plus', 15))),
      h('div', {class: 'pd-files'},
        lits.length ? lits.map(lit => h('div', {class: 'pd-file-row'},
          B('open-object', lit.id, [iconEl('note', 16), h('span', null, lit.title)], `打开文献 ${lit.title}`, {'data-kind': 'literature', class: 'pd-file-open'}),
          h('button', {type: 'button', class: 'pd-file-x', 'data-plit-unlink': lit.id, 'data-project': p.id, 'aria-label': `取消关联文献 ${lit.title}`}, '×')))
        : h('p', {class: 'pd-empty'}, '还没有关联文献，点 + 从知识库挑选')),
    ];
  };

  // —— 4. 挂在 #projects 上的防裁切搜索选择器 ——
  function buildPickerItems(d: Model, p: ModelProject, kind: PickKind, rawQuery: string){
    const q = rawQuery.trim().toLowerCase();
    const match = (...parts: (string | number | null | undefined)[]) => !q || parts.some(x => x != null && String(x).toLowerCase().includes(q));
    if (kind === 'lit') {
      const taken = new Set(p.literatureIds || []);
      const candidates = d.literature.filter(lit => {
        if (taken.has(lit.id) || lit.stage === 'dropped') return false;
        const meta = d.libraryMeta?.['literature|' + lit.id];
        return match(lit.title, lit.citekey, meta?.authors, meta?.year, ...(meta?.keywords || []));
      });
      if (!candidates.length) return h('div', {class: 'goal-pick-items'}, h('p', null, q ? '没有匹配的未关联文献' : '知识库中的文献都已关联'));
      return h('div', {class: 'goal-pick-items'}, candidates.map(lit => {
        const meta = d.libraryMeta?.['literature|' + lit.id];
        const sub = [meta?.authors, meta?.year, lit.citekey ? `@${lit.citekey}` : ''].filter(Boolean).join(' · ');
        return h('button', {type: 'button', role: 'option', 'data-plink-pick': lit.id, 'data-kind': 'lit'},
          iconEl('note', 15),
          h('span', {class: 'plink-item-main'}, h('b', null, lit.title), sub ? h('small', null, sub) : null),
          h('small', {class: 'plink-item-tag'}, LIT_STAGE[lit.stage] || lit.stage));
      }));
    }
    const taken = new Set(p.ideaIds || []);
    const candidates = d.ideas.filter(idea => !taken.has(idea.id) && match(ideaTitle(idea), idea.body, ...(idea.tags || [])));
    if (!candidates.length) return h('div', {class: 'goal-pick-items'}, h('p', null, q ? '没有匹配的未关联想法' : '现有想法都已关联到该项目'));
    return h('div', {class: 'goal-pick-items'}, candidates.map(idea => {
      const tags = (idea.tags || []).filter(Boolean).map(t => '#' + t).join(' ');
      return h('button', {type: 'button', role: 'option', 'data-plink-pick': idea.id, 'data-kind': 'idea'},
        iconEl('star', 15),
        h('span', {class: 'plink-item-main'}, h('b', null, ideaTitle(idea)), tags ? h('small', null, tags) : null),
        h('small', {class: 'plink-item-tag'}, IDEA_STAGE[idea.stage] || '萌芽'));
    }));
  }

  // 摆完选择器后把它在不在页里记在根上：container.css 据此让开“还有 N 项”（不在根上用 :has()，原因见那条规则）
  function placePicker(){ placeFloatingPicker(); root.toggleAttribute('data-link-picker', !!$('#project-link-picker')); }
  function placeFloatingPicker(){
    const existing = $('#projects #project-link-picker');
    const d = data();
    if (!onProjects() || !d || !picker || d.ui.projectSelected !== picker.projectId) {
      existing?.remove();
      if (!onProjects()) picker = null;
      return;
    }
    const p = d.projects.find(x => x.id === picker!.projectId);
    const projectsEl = $('#projects');
    const trigger = projectsEl?.querySelector<HTMLElement>(`[data-plink-open="${picker.kind}"][data-project="${CSS.escape(picker.projectId)}"]`);
    if (!p || !projectsEl || !trigger) { existing?.remove(); return; }

    let pop = existing;
    const label = picker.kind === 'lit' ? '关联知识库文献' : '关联已有想法';
    const placeholder = picker.kind === 'lit' ? '搜索文献标题、作者或 citekey…' : '搜索想法标题或 #标签…';
    if (!pop || pop.dataset.kind !== picker.kind || pop.dataset.project !== p.id) {
      existing?.remove();
      pop = h('div', {id: 'project-link-picker', class: 'goal-pick project-link-pick hand-popup', role: 'listbox', 'aria-label': label, 'data-kind': picker.kind, 'data-project': p.id});
      setNodes(pop, () => [
        h('div', {class: 'plink-head'}, h('b', null, label), h('small', null, picker!.kind === 'lit' ? '双向同步至文献笔记' : '记入项目笔记')),
        h('label', {class: 'goal-pick-search'}, iconEl('search', 15),
          h('input', {'data-plink-query': 'true', value: picker!.query, placeholder, 'aria-label': label, autocomplete: 'off'})),
        buildPickerItems(d, p, picker!.kind, picker!.query),
      ]);
      projectsEl.append(pop);
    } else {
      const itemsEl = pop.querySelector('.goal-pick-items');
      if (itemsEl) replaceWithNodes(itemsEl, () => buildPickerItems(d, p, picker!.kind, picker!.query));
    }

    const pr = projectsEl.getBoundingClientRect(), tr = trigger.getBoundingClientRect();
    const pw = pop.offsetWidth || 308, ph = pop.offsetHeight || 220;
    const left = Math.max(8, Math.min(tr.left - pr.left, pr.width - pw - 8));
    const roomBelow = pr.bottom - tr.bottom - 10, roomAbove = tr.top - pr.top - 10;
    const top = ph <= roomBelow || roomBelow >= roomAbove
      ? Math.min(pr.height - ph - 8, Math.max(8, tr.bottom - pr.top + 6))
      : Math.max(8, tr.top - pr.top - ph - 6);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';

    if (picker.focusQuery) {
      picker.focusQuery = false;
      const input = pop.querySelector<HTMLInputElement>('[data-plink-query]');
      if (input) { input.focus({preventScroll: true}); input.setSelectionRange(input.value.length, input.value.length); }
    }
  }

  function saveStationEdit(commitChange: boolean, submittedValue?: string){
    if (!editStation) return;
    const snapshot = editStation;
    const liveInput = $<HTMLInputElement>('#projects .pd-station-input');
    const rawDraft = submittedValue ?? (liveInput ? liveInput.value : snapshot.draft);
    editStation = null;
    if (!commitChange) { render(); return; }
    const d = data(); if (!d) return;
    const p = d.projects.find(x => x.id === snapshot.pid);
    const idx = p ? (p.stations.findIndex(s => s.id === snapshot.sid && s.title === snapshot.origTitle) >= 0
      ? p.stations.findIndex(s => s.id === snapshot.sid && s.title === snapshot.origTitle)
      : (p.stations[snapshot.idx]?.title === snapshot.origTitle ? snapshot.idx : p.stations.findIndex(s => s.id === snapshot.sid))) : -1;
    const st = p && idx >= 0 ? p.stations[idx] : undefined;
    const nextTitle = cleanText(rawDraft, 80);
    if (!p || !st || !nextTitle || nextTitle === st.title) { render(); return; }
    const pid = p.id, sid = st.id, prevTitle = st.title;
    st.title = nextTitle;
    lastTypeAt = 0;
    commit();
    let undone = false;
    announce(`已修改里程碑 · ${nextTitle}`, () => {
      if (undone) return;
      undone = true;
      const cp = data()?.projects.find(x => x.id === pid);
      if (!cp) return;
      const cur = cp.stations.find(s => s.id === sid && s.title === nextTitle)
        || (cp.stations[idx]?.title === nextTitle ? cp.stations[idx] : cp.stations.find(s => s.title === nextTitle));
      if (cur) { cur.title = prevTitle; commit(); }
    });
  }

  // —— 事件绑定（capture 阶段优先拦截，防冒泡触发 phase2 的整栏折回）——
  view.registerDomEvent(root, 'click', e => {
    if (!onProjects()) return;
    const b = (e.target as Element).closest?.<HTMLButtonElement>('button');
    if (!b || b.disabled) return;
    const d = data()!, ds = b.dataset;

    if (ds.pstationNew) {
      stop(e);
      const input = root.querySelector<HTMLInputElement>(`#projects .project-station-add[data-project="${CSS.escape(ds.pstationNew)}"] input`);
      input?.scrollIntoView({block: 'nearest'});
      input?.focus();
      return;
    }
    if (ds.pstationCycle) {
      stop(e);
      const hit = findStation(d, ds.pstationCycle);
      if (!hit) return;
      hit.st.state = NEXT_STATE[hit.st.state] || 'open';
      commit();
      return;
    }
    if (ds.pstationEdit) {
      stop(e);
      const hit = findStation(d, ds.pstationEdit);
      if (!hit) return;
      editStation = {pid: hit.p.id, sid: hit.st.id, idx: hit.idx, origTitle: hit.st.title, draft: hit.st.title, focus: true};
      lastTypeAt = performance.now();
      render();
      return;
    }
    if (ds.pstationDel) {
      stop(e);
      const hit = findStation(d, ds.pstationDel);
      if (!hit) return;
      const {p, st: removed, idx} = hit, pid = p.id, sid = removed.id;
      p.stations.splice(idx, 1);
      if (editStation && editStation.pid === pid && (editStation.sid === sid || editStation.idx === idx)) editStation = null;
      commit();
      let undone = false;
      announce(`已移除里程碑 · ${removed.title}`, () => {
        if (undone) return;
        undone = true;
        const dd = data(), cur = dd?.projects.find(x => x.id === pid);
        if (dd && cur) {
          const restored: StationWithDate = {id: 'sn-' + dd.serial++, title: removed.title, state: removed.state};
          if (removed.date) restored.date = removed.date;
          if (removed.extra) restored.extra = removed.extra; // 笔记里这一站手写的其余字段（date、note……）随撤销一起回来
          cur.stations.splice(Math.min(idx, cur.stations.length), 0, restored);
          commit();
        }
      });
      return;
    }
    if (ds.plinkOpen) {
      stop(e);
      const kind = ds.plinkOpen as PickKind, pid = ds.project!;
      if (picker && picker.kind === kind && picker.projectId === pid) picker = null;
      else picker = {kind, projectId: pid, query: '', focusQuery: true};
      render();
      return;
    }
    if (ds.plinkPick && picker) {
      stop(e);
      const p = d.projects.find(x => x.id === picker!.projectId);
      if (!p) return;
      const kind = ds.kind as PickKind, targetId = ds.plinkPick, triggerSel = `[data-plink-open="${kind}"][data-project="${CSS.escape(p.id)}"]`;
      picker = null;
      if (kind === 'idea') {
        const idea = d.ideas.find(x => x.id === targetId);
        if (idea && !p.ideaIds.includes(idea.id)) {
          p.ideaIds = [...(p.ideaIds || []), idea.id];
          syncIdeaProjectRefs(d);
          commit();
          announce(`已关联想法 · ${ideaTitle(idea)}`, () => {
            const dd = data(), cp = dd?.projects.find(x => x.id === p.id);
            if (dd && cp) { cp.ideaIds = cp.ideaIds.filter(id => id !== idea.id); syncIdeaProjectRefs(dd); commit(); }
          });
        } else render();
      } else {
        const lit = d.literature.find(x => x.id === targetId);
        if (lit) {
          const hadProj = p.literatureIds.includes(lit.id), hadLit = (lit.projectIds || []).includes(p.id);
          if (!hadProj) p.literatureIds = [...(p.literatureIds || []), lit.id];
          if (!hadLit) lit.projectIds = [...(lit.projectIds || []), p.id];
          commit();
          announce(`已关联文献 · ${lit.title}`, () => {
            const dd = data(), cp = dd?.projects.find(x => x.id === p.id), cl = dd?.literature.find(x => x.id === lit.id);
            if (cp && !hadProj) cp.literatureIds = cp.literatureIds.filter(id => id !== lit.id);
            if (cl && !hadLit) cl.projectIds = (cl.projectIds || []).filter(id => id !== p.id);
            commit();
          });
        } else render();
      }
      $(triggerSel)?.focus({preventScroll: true});
      return;
    }
    if (ds.pideaUnlink) {
      stop(e);
      const p = d.projects.find(x => x.id === ds.project), idea = d.ideas.find(x => x.id === ds.pideaUnlink);
      if (!p || !p.ideaIds.includes(ds.pideaUnlink)) return;
      const gone = ds.pideaUnlink, at = p.ideaIds.indexOf(gone);
      p.ideaIds = p.ideaIds.filter(id => id !== gone);
      syncIdeaProjectRefs(d);
      commit();
      announce(`已取消关联想法 · ${idea ? ideaTitle(idea) : ''}`, () => {
        const dd = data(), cp = dd?.projects.find(x => x.id === p.id);
        if (dd && cp && !cp.ideaIds.includes(gone)) { cp.ideaIds = insertAt(cp.ideaIds, at, gone); syncIdeaProjectRefs(dd); commit(); }
      });
      return;
    }
    if (ds.plitUnlink) {
      stop(e);
      const p = d.projects.find(x => x.id === ds.project), lit = d.literature.find(x => x.id === ds.plitUnlink);
      if (!p) return;
      const gone = ds.plitUnlink;
      const hadProj = p.literatureIds.includes(gone), hadLit = !!lit?.projectIds?.includes(p.id), atProj = p.literatureIds.indexOf(gone), atLit = lit?.projectIds?.indexOf(p.id) ?? -1;
      p.literatureIds = p.literatureIds.filter(id => id !== gone);
      if (lit) lit.projectIds = (lit.projectIds || []).filter(id => id !== p.id);
      commit();
      announce(`已取消关联文献 · ${lit?.title || ''}`, () => {
        const dd = data(), cp = dd?.projects.find(x => x.id === p.id), cl = dd?.literature.find(x => x.id === gone);
        if (cp && hadProj && !cp.literatureIds.includes(gone)) cp.literatureIds = insertAt(cp.literatureIds, atProj, gone);
        if (cl && hadLit && !(cl.projectIds || []).includes(p.id)) cl.projectIds = insertAt(cl.projectIds || [], atLit, p.id);
        commit();
      });
    }
  }, {capture: true});

  view.registerDomEvent(root, 'submit', e => {
    if (!onProjects()) return;
    const f = (e.target as Element).closest?.<HTMLFormElement>('[data-pstation-form]');
    if (!f) return;
    stop(e);
    const kind = f.dataset.pstationForm;
    if (kind === 'edit') {
      const input = f.elements.namedItem('title') as HTMLInputElement | null;
      saveStationEdit(true, input?.value);
      return;
    }
    if (kind === 'add') {
      const pid = f.dataset.project!, dd = data(), p = dd?.projects.find(x => x.id === pid);
      const input = f.elements.namedItem('title') as HTMLInputElement | null;
      const title = cleanText(input?.value || '', 80);
      if (!dd || !p || !title) return;
      const st: ModelStation = {id: 'sn-' + dd.serial++, title, state: 'open'};
      p.stations.push(st);
      stationAddDrafts.delete(pid);
      if (input) input.value = '';
      lastTypeAt = 0;
      wantStationAddFocus = pid;
      commit();
      let undone = false;
      announce(`已添加里程碑 · ${title}`, () => {
        if (undone) return;
        undone = true;
        const cp = data()?.projects.find(x => x.id === pid);
        if (!cp) return;
        let at = cp.stations.findIndex(s => s.id === st.id);
        if (at < 0) for (let k = cp.stations.length - 1; k >= 0; k--) if (cp.stations[k].title === title) { at = k; break; }
        if (at >= 0) { cp.stations.splice(at, 1); commit(); }
      });
    }
  }, {capture: true});

  view.registerDomEvent(root, 'input', (e: Event) => {
    if (!onProjects()) return;
    const t = e.target as HTMLInputElement;
    if (t.matches?.('.pd-station-input') && editStation) { editStation.draft = t.value; lastTypeAt = performance.now(); return; }
    const addForm = t.closest?.<HTMLFormElement>('[data-pstation-form="add"]');
    if (addForm) { stationAddDrafts.set(addForm.dataset.project!, t.value); lastTypeAt = performance.now(); return; }
    if (t.matches?.('[data-plink-query]') && picker && !(e as InputEvent).isComposing) {
      picker.query = t.value;
      lastTypeAt = performance.now();
      placePicker();
      view.frames();
    }
  }, {capture: true});

  view.registerDomEvent(root, 'compositionend', e => {
    if ((e.target as Element).matches?.('[data-plink-query]')) e.target!.dispatchEvent(new Event('input', {bubbles: true}));
  }, {capture: true});

  view.registerDocEvent('keydown', e => {
    if (!root.isConnected || !onProjects()) return;
    const t = e.target as HTMLElement | null;
    if (t && root.contains(t) && t.matches?.('.pd-station-input, .project-station-add input, [data-plink-query]')) lastTypeAt = performance.now();
    if (e.key === 'Enter' && !e.isComposing && t && root.contains(t) && t.matches?.('[data-plink-query]')) {
      stop(e);
      $('#projects #project-link-picker [data-plink-pick]')?.click();
      return;
    }
    if (e.key !== 'Escape') return;
    if (editStation) { stop(e); saveStationEdit(false); return; }
    if (picker) {
      stop(e);
      const back = `[data-plink-open="${picker.kind}"][data-project="${CSS.escape(picker.projectId)}"]`;
      picker = null;
      render();
      $(back)?.focus({preventScroll: true});
    }
  }, {capture: true});

  view.registerDomEvent(root, 'focusout', e => {
    const t = e.target as HTMLElement;
    if (!t.matches?.('.pd-station-input')) return;
    window.setTimeout(() => {
      if (!t.isConnected || t === root.doc.activeElement) return;
      if (editStation) saveStationEdit(true);
    }, 0);
  }, {capture: true});

  view.registerDomEvent(root, 'pointerdown', e => {
    if (!onProjects() || !picker) return;
    const t = e.target as Element;
    if (!t.closest?.('#project-link-picker, [data-plink-open]')) {
      picker = null;
      render();
    }
  }, {capture: true});

  return {
    layout(){
      placePicker();
      if (!onProjects()) return;
      if (editStation?.focus) {
        editStation.focus = false;
        const input = $<HTMLInputElement>('#projects .pd-station-input');
        if (input) { input.focus({preventScroll: true}); input.select(); }
      }
      if (wantStationAddFocus) {
        const pid = wantStationAddFocus;
        wantStationAddFocus = null;
        const addInp = $<HTMLInputElement>(`#projects .project-station-add[data-project="${CSS.escape(pid)}"] input`);
        addInp?.scrollIntoView({block: 'nearest'});
        addInp?.focus({preventScroll: true});
      }
    },
    holdRender(){
      if (allowRender || !onProjects()) return 0;
      const ae = root.doc.activeElement;
      if (!ae?.matches?.('.pd-station-input, .project-station-add input, [data-plink-query]')) return 0;
      const left = 1200 - (performance.now() - lastTypeAt);
      return left > 0 ? Math.ceil(left) : 0;
    },
    /** 离开前存下正在改的里程碑名 */
    saveEdit(){ if (editStation) saveStationEdit(true); },
    close(){
      picker = null;
      editStation = null;
      $('#projects #project-link-picker')?.remove();
      root.toggleAttribute('data-link-picker', !!$('#project-link-picker'));
    },
  };
}
