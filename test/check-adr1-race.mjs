// 下方页回声竞态回归测试（ARCHITECTURE ADR 1：先 lower.touch() 后 render()）。  node test/check-adr1-race.mjs
// 验证 1.1.0 新增的全部下方页写入交互（项目里程碑增/切态/改名/删与撤销、项目关联/取消文献、项目关联/取消想法）：
//   当索引版本在写回刚结束（!dirty）时因外部笔记变动而前进（stale() === true），
//   由于 createProjectPlus 的捕获监听器登记在 createLower 的 commit 钩子之前并调用了 stopImmediatePropagation()，
//   如果任何一处写入忘了先调用 lower.touch() 就触发 view.render(true)，lower.model() 会立即按旧索引 rebuild() 冲掉刚做的修改。
//   本测试在纯 Node 中构造这一精确竞态时序，断言每次操作都先置 dirty、不丢编辑并最终准确落盘。
import assert from 'node:assert/strict';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault} from './mem-vault.mjs';

const toCamel = s => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const toKebab = s => s.replace(/[A-Z]/g, c => '-' + c.toLowerCase());

class MiniNode {
  constructor(nodeType, doc) { this.nodeType = nodeType; this.ownerDocument = doc; this.parentNode = null; this.childNodes = []; }
  get doc() { return this.ownerDocument; }
  get win() { return globalThis.window; }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get lastChild() { return this.childNodes.at(-1) || null; }
  get firstElementChild() { return this.childNodes.find(c => c.nodeType === 1) || null; }
  get children() { return this.childNodes.filter(c => c.nodeType === 1); }
  get isConnected() { let cur = this; while (cur.parentNode) cur = cur.parentNode; return cur === this.ownerDocument?.body; }
  appendChild(child) {
    if (!child) return child;
    if (child.nodeType === 11) { for (const x of [...child.childNodes]) this.appendChild(x); return child; }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this; this.childNodes.push(child); return child;
  }
  removeChild(child) { const idx = this.childNodes.indexOf(child); if (idx >= 0) { this.childNodes.splice(idx, 1); child.parentNode = null; } return child; }
  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    if (child.nodeType === 11) { for (const x of [...child.childNodes]) this.insertBefore(x, ref); return child; }
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this; this.childNodes.splice(idx, 0, child); return child;
  }
  append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n); }
  prepend(...nodes) { const first = this.childNodes[0] || null; for (const n of nodes) this.insertBefore(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n, first); }
  replaceChildren(...nodes) { for (const c of this.childNodes) c.parentNode = null; this.childNodes = []; this.append(...nodes); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  before(...nodes) { if (this.parentNode) for (const n of nodes) this.parentNode.insertBefore(n, this); }
  after(...nodes) { if (!this.parentNode) return; const next = this.parentNode.childNodes[this.parentNode.childNodes.indexOf(this) + 1] || null; for (const n of nodes) this.parentNode.insertBefore(n, next); }
  replaceWith(...nodes) { this.before(...nodes); this.remove(); }
  contains(other) { let cur = other; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; }
}

class MiniText extends MiniNode {
  constructor(data, doc) { super(3, doc); this.data = String(data); }
  appendData(s) { this.data += String(s); }
  get textContent() { return this.data; }
}

function matchSingle(el, seg) {
  if (!el || el.nodeType !== 1) return false;
  let rem = seg.trim();
  if (!rem || rem === '*') return true;
  const attrRe = /\[\s*([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]*)["']?)?\s*\]/g;
  let m;
  while ((m = attrRe.exec(rem)) !== null) {
    const [, name, val] = m;
    if (!el.hasAttribute(name)) return false;
    if (val !== undefined && el.getAttribute(name) !== val.replace(/\\(.)/g, '$1')) return false;
  }
  rem = rem.replace(attrRe, '');
  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(rem);
  if (idMatch && el.id !== idMatch[1]) return false;
  rem = rem.replace(/#[a-zA-Z0-9_-]+/g, '');
  for (const x of rem.matchAll(/\.([a-zA-Z0-9_-]+)/g)) if (!el.classList.contains(x[1])) return false;
  rem = rem.replace(/\.[a-zA-Z0-9_-]+/g, '').trim();
  return !rem || el.localName === rem.toLowerCase();
}

function matchSelectorChain(el, selector) {
  for (const part of selector.split(',').map(s => s.trim()).filter(Boolean)) {
    const tokens = part.split(/\s+/).filter(Boolean);
    let cur = el, ok = matchSingle(cur, tokens.at(-1));
    for (let i = tokens.length - 2; ok && i >= 0; i--) {
      cur = cur.parentElement;
      while (cur && !matchSingle(cur, tokens[i])) cur = cur.parentElement;
      if (!cur) ok = false;
    }
    if (ok) return true;
  }
  return false;
}

class MiniElement extends MiniNode {
  constructor(tag, doc) {
    super(1, doc);
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
    this._attrs = new Map();
    this._listeners = [];
    this.value = '';
    this.clientWidth = 1440;
    this.clientHeight = 900;
    this.offsetWidth = 320;
    this.offsetHeight = 220;
    this.style = { removeProperty(k) { delete this[toCamel(k)]; }, setProperty(k, v) { this[k] = v; } };
    const self = this;
    this.dataset = new Proxy({}, {
      get(_, prop) { return typeof prop === 'string' ? self._attrs.get('data-' + toKebab(prop)) : undefined; },
      set(_, prop, val) { self.setAttribute('data-' + toKebab(String(prop)), String(val)); return true; },
    });
    this.classList = {
      _set() { return new Set((self._attrs.get('class') || '').split(/\s+/).filter(Boolean)); },
      _save(s) { if (s.size) self._attrs.set('class', [...s].join(' ')); else self._attrs.delete('class'); },
      add(...cls) { const s = this._set(); for (const c of cls) if (c) s.add(c); this._save(s); },
      remove(...cls) { const s = this._set(); for (const c of cls) s.delete(c); this._save(s); },
      contains(c) { return this._set().has(c); },
      toggle(c, f) { const s = this._set(), on = f !== undefined ? !!f : !s.has(c); if (on) s.add(c); else s.delete(c); this._save(s); return on; },
    };
    this.elements = {
      namedItem: name => self.querySelector(`[name="${name}"]`),
    };
  }
  get id() { return this._attrs.get('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get hidden() { return this._attrs.has('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this._attrs.has('disabled'); }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  setAttribute(k, v) { const s = String(v); this._attrs.set(k, s); if (k === 'value') this.value = s; }
  getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
  hasAttribute(k) { return this._attrs.has(k); }
  removeAttribute(k) { this._attrs.delete(k); }
  toggleAttribute(k, f) { const on = f !== undefined ? !!f : !this._attrs.has(k); if (on) this.setAttribute(k, ''); else this.removeAttribute(k); return on; }
  matches(sel) { return matchSelectorChain(this, sel); }
  closest(sel) { let cur = this; while (cur && cur.nodeType === 1) { if (cur.matches(sel)) return cur; cur = cur.parentElement; } return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = n => { for (const c of n.childNodes) if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getBoundingClientRect() { return {left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight}; }
  focus() { this.ownerDocument.activeElement = this; }
  select() {}
  setSelectionRange() {}
  scrollIntoView() {}
  click() { this.dispatchEvent(new Event('click', {bubbles: true, cancelable: true})); }
  requestSubmit() { this.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})); }
  addEventListener(type, fn, opts) { this._listeners.push({type, fn, capture: typeof opts === 'boolean' ? opts : !!opts?.capture}); }
  removeEventListener(type, fn, opts) { const cap = typeof opts === 'boolean' ? opts : !!opts?.capture; this._listeners = this._listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === cap)); }
  dispatchEvent(rawEv) {
    const ev = Object.create(rawEv);
    Object.defineProperty(ev, 'target', {value: rawEv.target ?? this, configurable: true});
    const path = [];
    for (let cur = this; cur; cur = cur.parentNode) if (cur._listeners) path.push(cur);
    let stopped = false, immediate = false, prevented = false;
    ev.stopPropagation = () => { stopped = true; };
    ev.stopImmediatePropagation = () => { stopped = true; immediate = true; };
    ev.preventDefault = () => { prevented = true; };
    for (let i = path.length - 1; i >= 0 && !stopped; i--) {
      for (const l of [...path[i]._listeners]) if (l.type === rawEv.type && l.capture) { l.fn(ev); if (immediate) break; }
    }
    if (rawEv.bubbles !== false && !stopped) {
      for (let i = 0; i < path.length && !stopped; i++) {
        for (const l of [...path[i]._listeners]) if (l.type === rawEv.type && !l.capture) { l.fn(ev); if (immediate) break; }
      }
    }
    return !prevented;
  }
}

const doc = {
  body: null, activeElement: null, _listeners: [],
  createElement: t => new MiniElement(t, doc),
  createElementNS: (_, t) => new MiniElement(t, doc),
  createTextNode: s => new MiniText(s, doc),
  createDocumentFragment: () => new MiniNode(11, doc),
  addEventListener(type, fn, opts) { this._listeners.push({type, fn, capture: typeof opts === 'boolean' ? opts : !!opts?.capture}); },
  removeEventListener() {},
};
doc.body = new MiniElement('body', doc);
doc.activeElement = doc.body;

globalThis.Node = {DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4};
globalThis.CSS = {escape: s => String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&')};
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.getComputedStyle = () => ({rowGap: '8px'});
globalThis.window = { document: doc, innerHeight: 900, performance, setTimeout, clearTimeout };

const {HOST} = await import('../src/host.ts');
const {Index} = await import('../src/data/index.ts');
const {createLower} = await import('../src/pages/lower.ts');
const {createPeople} = await import('../src/ui/people.ts');
const {createProjectPlus} = await import('../src/ui/project-plus.ts');
const {thoughtShell} = await import('../src/pages/thought.ts');
const {aiShell} = await import('../src/pages/ai.ts');

// 带实时变更通知的内存仓库，便于模拟外部改动推进 index.version
const baseVault = memVault(Object.entries(sandboxFiles()));
const changeListeners = [];
const liveSource = {
  ...baseVault.source,
  onChange(cb) { changeListeners.push(cb); return () => {}; },
};
const liveWriter = {
  ...baseVault.writer,
  async create(p, t) { await baseVault.writer.create(p, t); for (const cb of changeListeners) await cb(p, 'change'); },
  async frontmatter(p, fn, init) { await baseVault.writer.frontmatter(p, fn, init); for (const cb of changeListeners) await cb(p, 'change'); },
  async body(p, fn, init) { await baseVault.writer.body(p, fn, init); for (const cb of changeListeners) await cb(p, 'change'); },
  async rename(p, to) { await baseVault.writer.rename(p, to); for (const cb of changeListeners) { await cb(p, 'delete'); await cb(to, 'change'); } },
  async trash(p) { await baseVault.writer.trash(p); for (const cb of changeListeners) await cb(p, 'delete'); },
};

const index = new Index(liveSource);
await index.build();

const root = doc.createElement('div');
root.classList.add('compass-root');
doc.body.appendChild(root);
const sheet = doc.createElement('main'); sheet.id = 'sheet';
const sky = doc.createElement('div'); sky.id = 'sky';
const help = doc.createElement('div'); help.id = 'help';
const feedback = doc.createElement('div'); feedback.id = 'feedback';
sheet.append(sky, thoughtShell(), aiShell(), help);
root.append(sheet, feedback);
HOST.attach(root);

let lastUndo = null;
const view = {
  root,
  page: 'projects',
  perf: {writes: 0},
  plugin: {index, writer: liveWriter, clock: () => ({date: TODAY, time: NOW}), settings: {ai: {enabled: false, providers: {}}}, local: {ai: {enabled: false}, device: {motion: 'off'}}, localStore: {load: () => null, save() {}}, vaultRoot: () => 'X:/sandbox'},
  registerDomEvent(el, type, fn, opts) { el.addEventListener(type, fn, opts); },
  registerDocEvent(type, fn, opts) { doc.addEventListener(type, fn, opts); },
  frame: { feedback(_msg, undo) { lastUndo = undo || null; } },
  drawScenery() {},
  frames() { view.projectPlus?.layout(); },
  go(pg) { view.page = pg; view.render(true); },
  render() { view.lower.render(view.page, false, 1440, 900); view.frames(); },
};

// 严格模拟 view.ts 真实装配顺序：projectPlus 在 onOpen() 先挂捕获监听器，lower 在首次切下方页时后挂 commit 监听器
view.peopleUi = createPeople(view);
view.projectPlus = createProjectPlus(view);
view.lower = createLower(view);
view.render(true);

const d = view.lower.data;
const unrelatedTask = d.tasks.find(t => t.id.includes('/')).id;
let tick = 0;

// 构造 ADR 1 回声竞态：先 settle 清空 dirty → 外部改另一篇笔记推进 index.version → 同一事件循环内立刻执行 UI 动作
async function runUnderEchoRace(act) {
  await view.lower.settle();
  const v0 = index.version;
  await liveWriter.frontmatter(unrelatedTask, fm => { fm['tl-race'] = ++tick; });
  assert.notEqual(index.version, v0, '外部笔记改动应使 index.version 前进');
  act();
  await view.lower.settle();
}

const projId = d.ui.projectSelected;
assert.ok(projId, '项目页默认应选中一个活跃项目');

// 1. 回声竞态下添加里程碑 + 撤销（即使已经写回并触发 index 重建编号为 s0..sN，撤销仍应生效）
{
  const addInput = root.querySelector('#projects .project-station-add input');
  addInput.value = '竞态新增里程碑甲';
  await runUnderEchoRace(() => addInput.closest('form').requestSubmit());
  assert.ok(baseVault.source.frontmatter(projId).milestones.some(m => m.title === '竞态新增里程碑甲'), '回声竞态下新增里程碑未写进项目笔记');
  assert.ok(lastUndo, '新增里程碑应提供撤销回调');

  // 触发一次真实模型按索引重建（里程碑 id 全部重新编为 s0..sN），再在竞态下执行撤销
  view.render(true);
  const undoAdd = lastUndo;
  await runUnderEchoRace(() => undoAdd());
  assert.equal(baseVault.source.frontmatter(projId).milestones.some(m => m.title === '竞态新增里程碑甲'), false, '索引重建后撤销新增里程碑仍应精准移除该条');
  console.log('✓ 项目里程碑新增与重建后撤销：在 ADR 1 回声竞态下均不丢改动');
}

// 2. 回声竞态下里程碑切态、原位改名、移除与重建后撤销恢复
{
  const addInput = root.querySelector('#projects .project-station-add input');
  addInput.value = '待改名里程碑乙';
  addInput.closest('form').requestSubmit();
  await view.lower.settle();

  await runUnderEchoRace(() => root.querySelectorAll('#projects [data-pstation-cycle]').at(-1).click());
  assert.equal(baseVault.source.frontmatter(projId).milestones.at(-1).state, 'in_progress', '回声竞态下切态应落盘 in_progress');

  root.querySelectorAll('#projects [data-pstation-edit]').at(-1).click();
  const editInput = root.querySelector('#projects .pd-station-input');
  editInput.value = '已改名里程碑丙';
  editInput.dispatchEvent(new Event('input', {bubbles: true}));
  await runUnderEchoRace(() => root.querySelector('#projects .pd-station-input').closest('form').requestSubmit());
  assert.equal(baseVault.source.frontmatter(projId).milestones.at(-1).title, '已改名里程碑丙', '回声竞态下原位改名应落盘新标题');

  await runUnderEchoRace(() => root.querySelectorAll('#projects [data-pstation-del]').at(-1).click());
  assert.equal(baseVault.source.frontmatter(projId).milestones.some(m => m.title === '已改名里程碑丙'), false, '回声竞态下移除里程碑应落盘');

  // 重建模型后（其余里程碑重编号 s0..sN）执行撤销移除：验证不会因旧 sN id 冲突而静默失效
  view.render(true);
  const undoDel = lastUndo;
  await runUnderEchoRace(() => undoDel());
  assert.ok(baseVault.source.frontmatter(projId).milestones.some(m => m.title === '已改名里程碑丙'), '索引重建后撤销移除里程碑应可靠恢复原条目');
  console.log('✓ 项目里程碑切态、原位改名、移除及重建后撤销：在 ADR 1 回声竞态下全部落盘');
}

// 3. 回声竞态下项目↔文献双向关联与取消关联
{
  root.querySelector('#projects [data-plink-open="lit"]').click();
  const pickBtn = root.querySelector('#projects #project-link-picker [data-plink-pick][data-kind="lit"]');
  assert.ok(pickBtn, '应有未关联文献可选');
  const litId = pickBtn.dataset.plinkPick;
  const litTitle = d.literature.find(l => l.id === litId).title;
  const projTitle = d.projects.find(p => p.id === projId).title;

  await runUnderEchoRace(() => root.querySelector(`#projects #project-link-picker [data-plink-pick="${litId}"]`).click());
  assert.ok((baseVault.source.frontmatter(projId).literature || []).includes(`[[${litTitle}]]`), '回声竞态下项目 literature 应写入');
  assert.ok((baseVault.source.frontmatter(litId).projects || []).includes(`[[${projTitle}]]`), '回声竞态下文献 projects 应同步写入');

  await runUnderEchoRace(() => root.querySelector(`#projects [data-plit-unlink="${litId}"]`).click());
  assert.equal((baseVault.source.frontmatter(projId).literature || []).includes(`[[${litTitle}]]`), false, '回声竞态下取消关联应清除项目 literature');
  assert.equal((baseVault.source.frontmatter(litId).projects || []).includes(`[[${projTitle}]]`), false, '回声竞态下取消关联应清除文献 projects');
  console.log('✓ 项目↔文献双向关联与解绑：在 ADR 1 回声竞态下双文件均一致落盘');
}

// 4. 回声竞态下项目↔想法单向关联与取消关联
{
  root.querySelector('#projects [data-plink-open="idea"]').click();
  const pickBtn = root.querySelector('#projects #project-link-picker [data-plink-pick][data-kind="idea"]');
  assert.ok(pickBtn, '应有未关联想法可选');
  const ideaId = pickBtn.dataset.plinkPick;
  const ideaTitle = d.ideas.find(i => i.id === ideaId).title;
  const ideaRawBefore = baseVault.files.get(ideaId);

  await runUnderEchoRace(() => root.querySelector(`#projects #project-link-picker [data-plink-pick="${ideaId}"]`).click());
  assert.ok((baseVault.source.frontmatter(projId).ideas || []).includes(`[[${ideaTitle}]]`), '回声竞态下项目 ideas 应写入');
  assert.equal(baseVault.files.get(ideaId), ideaRawBefore, '关联想法不应改动想法笔记本身');

  await runUnderEchoRace(() => root.querySelector(`#projects [data-pidea-unlink="${ideaId}"]`).click());
  assert.equal((baseVault.source.frontmatter(projId).ideas || []).includes(`[[${ideaTitle}]]`), false, '回声竞态下取消关联应清除项目 ideas');
  console.log('✓ 项目↔想法单向关联与解绑：在 ADR 1 回声竞态下准确落盘且不触碰想法笔记');
}

await view.lower.close();
HOST.detach();
console.log('✓ ADR 1 回声竞态检查（1.1.0 下方页全部新增写入路径）：4 组全部通过');
