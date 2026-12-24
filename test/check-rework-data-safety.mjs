// PR #25 返工第 1 轮数据安全先红后绿回归测试（Z1 / G1 / G2）。  node test/check-rework-data-safety.mjs
// 覆盖 Silas 审查报告复现的全部三项数据丢失/撤销失效场景：
//   Z1（重大）：项目↔文献（含 Zotero）双向写与项目↔想法单向写按差量增删，项目侧（literature / ideas）与文献侧（projects）
//              原有的未解析链接（[[旧项目已改名]]、[[某本书-不在文献夹]]、[[已删除的想法]]）、纯文本（"某课题组合作"）、
//              带别名/路径写法（[[标题|别名]]、[[citekey|别名]]）、单字符串属性在关联、取消关联、5 秒撤销及双文件半失败重试后均逐项原样保留；
//   G1（一般）：当日记最后一项投入归零移除（effort 块被删）后，5 秒撤销能重新挂回 fm.effort 并完整恢复该项数值；
//   G2（一般）：项目里程碑原站手写的 date / note 等额外字段在新增、切态、原位改名、删除与 5 秒撤销后完整保留，
//              同时渲染期内存生成的展示假日期（paper-projects.ts 插值 st.date）与新站绝不虚造持久化 date。
import assert from 'node:assert/strict';
import YAML from 'yaml';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault, split} from './mem-vault.mjs';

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
  const attrRe = /\[\s*([a-zA-Z0-9_-]+)(?:([~|^$*]?=)["']?([^"'\]]*)["']?)?\s*\]/g;
  let m;
  while ((m = attrRe.exec(rem)) !== null) {
    const [, name, op, rawVal] = m;
    if (!el.hasAttribute(name)) return false;
    if (op) {
      const actual = el.getAttribute(name) ?? '', val = rawVal.replace(/\\(.)/g, '$1');
      if (op === '=' && actual !== val) return false;
      if (op === '$=' && !actual.endsWith(val)) return false;
      if (op === '^=' && !actual.startsWith(val)) return false;
      if (op === '*=' && !actual.includes(val)) return false;
    }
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
    const tokens = part.split(/\s+/).filter(Boolean).filter(t => t !== '>');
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
    this.scrollTop = 0;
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
    this.elements = { namedItem: name => self.querySelector(`[name="${name}"]`) };
  }
  get className() { return this._attrs.get('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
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
globalThis.getComputedStyle = () => ({rowGap: '8px', overflowY: 'visible'});
globalThis.window = {document: doc, innerHeight: 900, performance, setTimeout, clearTimeout};

const {HOST} = await import('../src/host.ts');
const {Index, FOLDERS} = await import('../src/data/index.ts');
const {buildModel} = await import('../src/data/model.ts');
const {createPersist} = await import('../src/data/persist.ts');
const {todayActions} = await import('../src/data/write.ts');
const {createLower} = await import('../src/pages/lower.ts');
const {createPeople} = await import('../src/ui/people.ts');
const {createProjectPlus} = await import('../src/ui/project-plus.ts');
const {thoughtShell} = await import('../src/pages/thought.ts');
const {aiShell} = await import('../src/pages/ai.ts');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (e) {
    failures.push(`${name}\n  ${e.message}`);
    console.error(`✗ ${name}\n  ${e.message}`);
  }
}

function makeLiveHarness(initialEntries, zoteroFolders = ['Zotero']) {
  const baseVault = memVault(initialEntries);
  const listeners = [];
  const liveSource = {
    ...baseVault.source,
    onChange(cb) { listeners.push(cb); return () => {}; },
  };
  const liveWriter = {
    ...baseVault.writer,
    async create(p, t) { await baseVault.writer.create(p, t); for (const cb of listeners) await cb(p, 'change'); },
    async frontmatter(p, fn, init) { await baseVault.writer.frontmatter(p, fn, init); for (const cb of listeners) await cb(p, 'change'); },
    async body(p, fn, init) { await baseVault.writer.body(p, fn, init); for (const cb of listeners) await cb(p, 'change'); },
    async rename(p, to) { await baseVault.writer.rename(p, to); for (const cb of listeners) { await cb(p, 'delete'); await cb(to, 'change'); } },
    async trash(p) { await baseVault.writer.trash(p); for (const cb of listeners) await cb(p, 'delete'); },
  };
  return {baseVault, liveSource, liveWriter, zoteroFolders};
}

async function mountProjectView(initialEntries) {
  const {baseVault, liveSource, liveWriter, zoteroFolders} = makeLiveHarness(initialEntries);
  const index = new Index(liveSource);
  await index.setZoteroFolders(zoteroFolders);
  await index.build();

  doc.body.replaceChildren();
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
  view.peopleUi = createPeople(view);
  view.projectPlus = createProjectPlus(view);
  view.lower = createLower(view);
  view.render(true);

  const settleAndRebuild = async () => {
    await view.lower.settle();
    view.render(true);
  };
  return {baseVault, index, root, view, getUndo: () => lastUndo, settleAndRebuild};
}

// —— Z1-A：UI 端到端双向关联文献（含 Zotero）与单向关联想法，保留所有未解析链接、书籍链接、纯文本、别名及顺序 ——
await check('Z1-A 项目↔文献（含 Zotero）与项目↔想法关联/取消关联/5秒撤销：保留未解析旧链接、书籍链接、已删想法与纯文本', async () => {
  const entries = new Map(Object.entries(sandboxFiles()));
  entries.set('项目/论文修改.md', entries.get('项目/论文修改.md')
    .replace(
      'literature: ["[[论证与研究设计]]", "[[一张图只回答一个问题]]", "[[写作中的不确定性]]"]',
      'literature: ["[[论证与研究设计|核心设计]]", "[[一张图只回答一个问题]]", "[[写作中的不确定性]]", "[[某本书-不在文献夹]]"]'
    )
    .replace(
      'ideas: ["[[先写假设，再讲方法]]", "[[把验证和解释分开写]]"]',
      'ideas: ["[[先写假设，再讲方法]]", "[[把验证和解释分开写]]", "[[已删除的想法]]"]'
    ));
  entries.set('文献/边界误差的稳健评价.md', entries.get('文献/边界误差的稳健评价.md')
    .replace(/projects: \[[^\n]*\]/, 'projects: ["[[旧项目已改名]]", "某课题组合作"]'));
  entries.set('Zotero/zhang2024sar.md', [
    '---',
    'citekey: zhang2024sar',
    'title: "Dual-Polarimetric SAR and Optical Coastline Registration"',
    'itemType: journalArticle',
    'year: 2024',
    'authors: "Zhang, L.; Chen, H."',
    'projects: ["[[已结题旧专项]]", "院级联合攻关"]',
    '---',
    '## Annotations',
    '- 相位一致性约束降低误检。',
    '',
  ].join('\n'));

  const h = await mountProjectView([...entries]);
  try {
    h.view.lower.openObject('project', '项目/论文修改.md');
    h.view.render(true);

    // 1) 关联普通文献「边界误差的稳健评价」：两边未解析链接与纯文本必须原样保留
    h.root.querySelector('#projects [data-plink-open="lit"]').click();
    h.root.querySelector('#projects #project-link-picker [data-plink-pick="文献/边界误差的稳健评价.md"]').click();
    await h.settleAndRebuild();

    assert.deepEqual(h.baseVault.source.frontmatter('项目/论文修改.md').literature, [
      '[[论证与研究设计|核心设计]]',
      '[[一张图只回答一个问题]]',
      '[[写作中的不确定性]]',
      '[[某本书-不在文献夹]]',
      '[[边界误差的稳健评价]]',
    ]);
    assert.deepEqual(h.baseVault.source.frontmatter('文献/边界误差的稳健评价.md').projects, [
      '[[旧项目已改名]]',
      '某课题组合作',
      '[[论文修改]]',
    ]);

    // 2) 关联 Zotero 文献「Zotero/zhang2024sar.md」→ 取消关联 → 5 秒撤销
    h.root.querySelector('#projects [data-plink-open="lit"]').click();
    h.root.querySelector('#projects #project-link-picker [data-plink-pick="Zotero/zhang2024sar.md"]').click();
    await h.settleAndRebuild();

    assert.equal(h.baseVault.files.has('Zotero/zhang2024sar.md'), true, 'Zotero 文件名不得改变');
    assert.deepEqual(h.baseVault.source.frontmatter('项目/论文修改.md').literature, [
      '[[论证与研究设计|核心设计]]',
      '[[一张图只回答一个问题]]',
      '[[写作中的不确定性]]',
      '[[某本书-不在文献夹]]',
      '[[边界误差的稳健评价]]',
      '[[zhang2024sar]]',
    ]);
    assert.deepEqual(h.baseVault.source.frontmatter('Zotero/zhang2024sar.md').projects, [
      '[[已结题旧专项]]',
      '院级联合攻关',
      '[[论文修改]]',
    ]);

    h.root.querySelector('#projects [data-plit-unlink="Zotero/zhang2024sar.md"]').click();
    await h.settleAndRebuild();
    assert.equal(h.baseVault.source.frontmatter('项目/论文修改.md').literature.includes('[[某本书-不在文献夹]]'), true);
    assert.equal(h.baseVault.source.frontmatter('项目/论文修改.md').literature.some(x => x.includes('zhang2024sar')), false);
    assert.deepEqual(h.baseVault.source.frontmatter('Zotero/zhang2024sar.md').projects, [
      '[[已结题旧专项]]',
      '院级联合攻关',
    ], '取消关联 Zotero 后应只移除 [[论文修改]]，保留其原有的未解析项与纯文本');

    // 5 秒撤销取消关联 Zotero
    await h.getUndo()();
    await h.settleAndRebuild();
    assert.equal(h.baseVault.source.frontmatter('项目/论文修改.md').literature.includes('[[zhang2024sar]]'), true);
    assert.deepEqual(h.baseVault.source.frontmatter('Zotero/zhang2024sar.md').projects, [
      '[[已结题旧专项]]',
      '院级联合攻关',
      '[[论文修改]]',
    ]);

    // 3) 取消关联首项带别名的「[[论证与研究设计|核心设计]]」→ 5 秒撤销：精确匹配带别名链接且撤销恢复原位
    h.root.querySelector('#projects [data-plit-unlink="文献/论证与研究设计.md"]').click();
    await h.settleAndRebuild();
    assert.deepEqual(h.baseVault.source.frontmatter('项目/论文修改.md').literature, [
      '[[一张图只回答一个问题]]',
      '[[写作中的不确定性]]',
      '[[某本书-不在文献夹]]',
      '[[边界误差的稳健评价]]',
      '[[zhang2024sar]]',
    ]);
    assert.equal(h.baseVault.source.frontmatter('文献/论证与研究设计.md').projects, undefined, '无其他未解析项时清空后应删除空 projects 键');

    await h.getUndo()();
    await h.settleAndRebuild();
    assert.equal(h.baseVault.source.frontmatter('项目/论文修改.md').literature[0], '[[论证与研究设计|核心设计]]', '撤销取消关联应恢复原首项位置与别名写法');
    assert.equal(h.baseVault.source.frontmatter('项目/论文修改.md').literature.includes('[[某本书-不在文献夹]]'), true);
    assert.deepEqual(h.baseVault.source.frontmatter('文献/论证与研究设计.md').projects, ['[[论文修改]]']);

    // 4) 项目↔想法单向关联/取消关联/5秒撤销：保留 [[已删除的想法]] 且不改想法笔记
    const ideaRawBefore = h.baseVault.files.get('想法/把失败样本排成一页.md');
    h.root.querySelector('#projects [data-plink-open="idea"]').click();
    h.root.querySelector('#projects #project-link-picker [data-plink-pick="想法/把失败样本排成一页.md"]').click();
    await h.settleAndRebuild();

    assert.deepEqual(h.baseVault.source.frontmatter('项目/论文修改.md').ideas, [
      '[[先写假设，再讲方法]]',
      '[[把验证和解释分开写]]',
      '[[已删除的想法]]',
      '[[把失败样本排成一页]]',
    ]);
    assert.equal(h.baseVault.files.get('想法/把失败样本排成一页.md'), ideaRawBefore, '想法笔记自身必须逐字节零改动');

    h.root.querySelector('#projects [data-pidea-unlink="想法/把失败样本排成一页.md"]').click();
    await h.settleAndRebuild();
    assert.deepEqual(h.baseVault.source.frontmatter('项目/论文修改.md').ideas, [
      '[[先写假设，再讲方法]]',
      '[[把验证和解释分开写]]',
      '[[已删除的想法]]',
    ]);

    await h.getUndo()();
    await h.settleAndRebuild();
    assert.deepEqual(h.baseVault.source.frontmatter('项目/论文修改.md').ideas, [
      '[[先写假设，再讲方法]]',
      '[[把验证和解释分开写]]',
      '[[已删除的想法]]',
      '[[把失败样本排成一页]]',
    ]);
  } finally {
    await h.view.lower.close();
    HOST.detach();
  }
});

// —— Z1-C：项目页的目标与人物：关联、取消关联、撤销、换一个，写出的链接和整组重写时一样，只多留下认不出的 ——
await check('Z1-C 项目页关联、取消、撤销、更换目标与人物：结果与整组写回相同，没有笔记的、带别名的、没加引号的链接留在原处', async () => {
  const P = '项目/论文修改.md', kept = {goals: ['[[改名前的目标]]', [['没加引号的目标']]], people: ['[[没有笔记的人]]', [['没加引号的人']]]};
  // 同样的点击在两个仓库里各做一遍：一个只有认得出的链接，一个掺着认不出的
  const run = async extra => {
    const entries = new Map(Object.entries(sandboxFiles())), [fm, body] = split(entries.get(P)), plain = {goals: fm.goals, people: fm.people};
    if (extra) for (const k of ['goals', 'people']) fm[k] = [kept[k][0], ...fm[k].map(x => x.replace(']]', '|别名]]')), kept[k][1]];
    entries.set(P, '---\n' + YAML.stringify(fm) + '---\n' + body);
    const h = await mountProjectView([...entries]), steps = [], $ = q => { const el = h.root.querySelector('#projects ' + q); assert.ok(el, '页面上没有 ' + q); return el; };
    const names = k => { const list = h.baseVault.source.frontmatter(P)[k] ?? []; if (extra) for (const x of kept[k]) assert.ok(list.some(y => JSON.stringify(y) === JSON.stringify(x)), k + ' 丢了 ' + JSON.stringify(x) + '：' + JSON.stringify(list));
      return list.filter(x => !extra || !kept[k].some(y => JSON.stringify(y) === JSON.stringify(x))).map(x => x.replace('|别名', '')); };
    const step = async (what, act) => { await act(); await h.settleAndRebuild(); steps.push([what, names('goals'), names('people')]); };
    try {
      h.view.lower.openObject('project', P); h.view.render(true);
      const ids = {goal: h.view.lower.data.projects.find(p => p.id === P).goalIds[0], person: h.view.lower.data.projects.find(p => p.id === P).peopleIds[0]};
      const pick = async (add, attr) => { $(add).click(); const b = h.root.querySelectorAll('#projects [' + attr + ']').sort((a, c) => (a.getAttribute(attr) < c.getAttribute(attr) ? -1 : 1))[0]; assert.ok(b, '选单里没有 ' + attr); b.click(); };
      await step('多关联一个目标', () => pick('[data-pgoal-add]', 'data-goal-pick'));
      await step('取消第一个目标', () => $(`[data-pgoal-unlink="${ids.goal}"]`).click());
      await step('再关联一个目标', () => pick('[data-pgoal-add]', 'data-goal-pick'));
      await step('多关联一个人', () => pick('[data-pperson-add]', 'data-person-pick'));
      await step('取消第一个人', () => $(`[data-pperson-unlink="${ids.person}"]`).click());
      await step('撤销', () => h.getUndo()());
      for (const id of h.view.lower.data.projects.find(p => p.id === P).goalIds.slice()) await step('逐个取消目标', () => $(`[data-pgoal-unlink="${id}"]`).click());
      return {plain, steps};
    } finally { HOST.detach(); }
  };
  const a = await run(false), b = await run(true);
  assert.notDeepEqual(a.steps[0][1], a.plain.goals); assert.notDeepEqual(a.steps[1][1], a.steps[0][1]); assert.deepEqual(a.steps.at(-1)[1], []);
  assert.deepEqual(b.steps, a.steps);
});

// —— Z1-B：单字符串属性兼容、别名/citekey/路径匹配去重、双文件半失败幂等重试均不丢未解析原值 ——
await check('Z1-B 单字符串 frontmatter、[[citekey|alias]]/路径写法匹配去重与双文件半失败重试均保留未解析原值', async () => {
  const projPath = `${FOLDERS.projects}/项目甲.md`;
  const litSinglePath = `${FOLDERS.literature}/单字符串文献.md`;
  const zoteroAliasPath = 'Zotero/li2025coast.md';
  const vault = memVault([
    [projPath, [
      '---',
      'status: active',
      'literature:',
      '  - "[[li2025coast|李等 2025]]"',
      '  - "[[书籍/某本参考书]]"',
      'ideas: "[[已归档旧想法]]"',
      '---',
      '项目说明。',
      '',
    ].join('\n')],
    [litSinglePath, '---\nstage: inbox\nprojects: "[[旧项目已改名]]"\n---\n结论。\n'],
    [zoteroAliasPath, '---\ncitekey: li2025coast\ntitle: Subpixel Coastline Extraction\nyear: 2025\nprojects:\n  - "[[项目/项目甲|甲]]"\n  - 外部合作课题\n---\n'],
    [`${FOLDERS.ideas}/新想法.md`, '---\nstage: seed\n---\n内容。\n'],
  ]);
  const ix = new Index(vault.source);
  await ix.setZoteroFolders(['Zotero']);
  await ix.build();
  const m = buildModel(ix, {date: TODAY, time: NOW}, null);
  const ps = createPersist(vault.writer);
  ps.reset(m);

  const p = m.projects.find(x => x.id === projPath);
  const litSingle = m.literature.find(x => x.id === litSinglePath);
  const litZot = m.literature.find(x => x.id === zoteroAliasPath);
  const ideaNew = m.ideas.find(x => x.id === `${FOLDERS.ideas}/新想法.md`);
  assert.ok(p && litSingle && litZot && ideaNew);

  // 1) 双文件半失败重试：项目关联单字符串文献 + 单字符串 ideas 追加新想法
  p.literatureIds = [...p.literatureIds, litSingle.id];
  litSingle.projectIds = [...litSingle.projectIds, p.id];
  p.ideaIds = [...p.ideaIds, ideaNew.id];
  vault.failNext(FOLDERS.literature + '/');
  const origErr = console.error; console.error = () => {};
  try {
    await assert.rejects(() => ps.commit(m), /写回失败/);
  } finally {
    console.error = origErr;
  }
  // 重试：项目侧不得重复追加 [[单字符串文献]]，且 [[li2025coast|李等 2025]] 与 [[书籍/某本参考书]] 原样保留；文献侧单字符串升级为含原值数组
  await ps.commit(m);
  assert.deepEqual(vault.source.frontmatter(projPath).literature, [
    '[[li2025coast|李等 2025]]',
    '[[书籍/某本参考书]]',
    '[[单字符串文献]]',
  ]);
  assert.deepEqual(vault.source.frontmatter(projPath).ideas, [
    '[[已归档旧想法]]',
    '[[新想法]]',
  ]);
  assert.deepEqual(vault.source.frontmatter(litSinglePath).projects, [
    '[[旧项目已改名]]',
    '[[项目甲]]',
  ]);

  // 2) 移除带 citekey 别名 [[li2025coast|李等 2025]] 与带路径别名 [[项目/项目甲|甲]] 的 Zotero 关联：精准删除目标且保留 [[书籍/某本参考书]] 与 外部合作课题
  p.literatureIds = p.literatureIds.filter(id => id !== zoteroAliasPath);
  litZot.projectIds = litZot.projectIds.filter(id => id !== projPath);
  await ps.commit(m);
  assert.deepEqual(vault.source.frontmatter(projPath).literature, [
    '[[书籍/某本参考书]]',
    '[[单字符串文献]]',
  ]);
  assert.deepEqual(vault.source.frontmatter(zoteroAliasPath).projects, ['外部合作课题']);
});

// —— G1：最后一项投入归零移除（删除 effort 块）后，5 秒撤销完整恢复 effort 块与数值 ——
await check('G1 最后一项投入归零移除（删除 fm.effort）后，5 秒撤销完整恢复 effort 块与原值且保留异常类型守卫', async () => {
  const date = '2026-12-09', p = `${FOLDERS.journal}/${date}.md`;
  // 场景 1：唯一一项归零 → effort 块被删 → 撤销完整恢复原 CRLF 笔记
  const rawSingle = '---\r\nquote: 原样保留\r\neffort:\r\n  项目甲: 2\r\n---\r\n## 随手记\r\n- 10:00 正文不变\r\n';
  const v1 = memVault([[p, rawSingle]]);
  const a1 = todayActions(v1.writer, () => ({date, time: '10:05'}));
  const undoSingle = await a1.setEffort(date, '项目甲', 0);
  assert.equal('effort' in split(v1.files.get(p))[0], false, '唯一一项归零后应删除 effort 属性块');
  await undoSingle();
  const [fmRestored, bodyRestored] = split(v1.files.get(p));
  assert.deepEqual(fmRestored.effort, {'项目甲': 2}, '撤销唯一一项归零必须重新挂回 fm.effort 并恢复数值 2');
  assert.equal(fmRestored.quote, '原样保留');
  assert.ok(!v1.files.get(p).replace(/\r\n/g, '').includes('\n'), 'CRLF 换行保持不变');
  assert.ok(bodyRestored.includes('- 10:00 正文不变'));

  // 场景 2：多项依次归零直至清空 effort 块，再撤销最后一项
  const v2 = memVault([[p, '---\neffort:\n  论文修改: 1.5\n  阅读与整理: 0.75\n  组会排练: 1\n---\n']]);
  const a2 = todayActions(v2.writer, () => ({date, time: '11:00'}));
  await a2.setEffort(date, '论文修改', 0);
  await a2.setEffort(date, '阅读与整理', 0);
  const undoLast = await a2.setEffort(date, '组会排练', 0);
  assert.equal('effort' in split(v2.files.get(p))[0], false, '最后一项归零后 effort 块已删除');
  await undoLast();
  assert.deepEqual(split(v2.files.get(p))[0].effort, {'组会排练': 1}, '撤销最后一项归零应恢复 组会排练: 1');

  // 场景 3：归零后若外部把 effort 手写改成非键值表坏类型，撤销仍安全跳过不覆盖坏类型
  const undoGuard = await a2.setEffort(date, '组会排练', 0);
  v2.files.set(p, '---\neffort: "手写异常文本"\n---\n');
  await undoGuard();
  // 内存仓库的 frontmatter() 回调不改值也会按 YAML 重新序列化（引号样式可能变化），所以比对解析后的值
  assert.equal(split(v2.files.get(p))[0].effort, '手写异常文本', '外部改成非键值表时撤销不得盲目覆写');
});

// —— G2：里程碑原站手写的 date / note 等其余字段在增/切态/改名/删+撤销后完整保留，且绝不虚造持久化 date ——
await check('G2 项目里程碑新增、切态、改名、删除与 5 秒撤销后保留手写 date/note 等额外字段，且不写出渲染期假 date', async () => {
  const entries = new Map(Object.entries(sandboxFiles()));
  entries.set('项目/论文修改.md', [
    '---',
    'status: active',
    'client: 某合作方',
    'due: "2026-11-18"',
    'milestones:',
    '  - title: "厘清问题与假设"',
    '    state: done',
    '    date: "2026-10-01"',
    '    note: 手写备注',
    '    owner: "[[林老师]]"',
    '  - title: "整理关键对照"',
    '    state: done',
    '  - title: "写顺方法论证"',
    '    state: in_progress',
    '    note: 第二站备注',
    '  - title: "收紧局限与结论"',
    '    state: open',
    '---',
    '把问题、假设、方法和证据放到同一条论证线上。',
    '',
  ].join('\n'));

  const h = await mountProjectView([...entries]);
  try {
    h.view.lower.openObject('project', '项目/论文修改.md');
    h.view.render(true);

    // 确认渲染期 paper-projects.ts 确实给无手写 date 的第 2 站填了内存展示假日期
    const pMem = h.view.lower.data.projects.find(x => x.id === '项目/论文修改.md');
    assert.ok(pMem.stations[1].date, 'paper-projects.ts 渲染期会在内存里生成插值展示 date');

    // 1) 新增里程碑「补充对照实验」
    const addInp = h.root.querySelector('#projects .project-station-add input');
    addInp.value = '补充对照实验';
    addInp.closest('form').requestSubmit();
    await h.settleAndRebuild();

    // 2) 圆点切态第 4 站（收紧局限与结论 open → in_progress）
    h.root.querySelector('#projects [data-pstation-cycle$="|s3"]').click();
    await h.settleAndRebuild();

    // 3) 原位改名带手写 note 的第 3 站（写顺方法论证 → 写顺方法与理论论证）
    h.root.querySelector('#projects [data-pstation-edit$="|s2"]').click();
    const editInp = h.root.querySelector('#projects .pd-station-input');
    editInp.value = '写顺方法与理论论证';
    editInp.dispatchEvent(new Event('input', {bubbles: true}));
    editInp.closest('form').requestSubmit();
    await h.settleAndRebuild();

    // 4) 删除带手写 date/note/owner 的第 1 站，并在索引重建后执行 5 秒撤销恢复！
    h.root.querySelector('#projects [data-pstation-del$="|s0"]').click();
    await h.settleAndRebuild();
    assert.equal(h.baseVault.source.frontmatter('项目/论文修改.md').milestones.some(m => m.title === '厘清问题与假设'), false);

    await h.getUndo()();
    await h.settleAndRebuild();

    const ms = h.baseVault.source.frontmatter('项目/论文修改.md').milestones;
    assert.deepEqual(ms, [
      {title: '厘清问题与假设', state: 'done', date: '2026-10-01', note: '手写备注', owner: '[[林老师]]'},
      {title: '整理关键对照', state: 'done'},
      {title: '写顺方法与理论论证', state: 'in_progress', note: '第二站备注'},
      {title: '收紧局限与结论', state: 'in_progress'},
      {title: '补充对照实验', state: 'open'},
    ]);
    assert.equal('date' in ms[1], false, '原本无 date 的站点绝不能把渲染期插值假 date 落盘');
    assert.equal('date' in ms[4], false, '界面新增的里程碑绝不能虚造持久化 date');
  } finally {
    await h.view.lower.close();
    HOST.detach();
  }
});

if (failures.length) {
  console.error(`\ncheck-rework-data-safety：通过 ${passed} 项，失败 ${failures.length} 项`);
  process.exitCode = 1;
} else {
  console.log(`✓ PR #25 返工数据安全回归（Z1 / G1 / G2）：${passed} 项全部通过`);
}
