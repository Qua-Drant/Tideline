// 想法页检查共用的一页：真实的视图模块 + 内存仓库 + DOM 替身，不开浏览器
import YAML from 'yaml';
import assert from 'node:assert/strict';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault} from './mem-vault.mjs';
import {doc} from './mini-dom.mjs';
import {splitFm} from '../src/data/frontmatter.ts';

export const {HOST} = await import('../src/host.ts'), {Index} = await import('../src/data/index.ts'), {createLower} = await import('../src/pages/lower.ts'), {thoughtShell} = await import('../src/pages/thought.ts');
export const {aiShell} = await import('../src/pages/ai.ts'), {createDrafts, DRAFTS_KEY} = await import('../src/data/idea-drafts.ts'), {createUnwritten, UNWRITTEN_KEY} = await import('../src/data/unwritten.ts'), {createDoubts} = await import('../src/data/doubts.ts'), {createPeople} = await import('../src/ui/people.ts'), {createProjectPlus} = await import('../src/ui/project-plus.ts'), {noticesShell, createDoubtBar} = await import('../src/ui/doubt-bar.ts');
export const note = (fm, body) => `---\n${fm}\n---\n${body}\n`, A = '想法/flomo/2026/2026-10-20 080000 甲.md', B = '想法/flomo/2026/2026-10-19 080000 乙.md', C = '想法/丙.md', SOUND = '想法/flomo/附件/0123456789abcdef0123.m4a';
export const IDEAS = {
  [A]: note('untitled: true\ncreated: "2026-10-20 08:00:00"\ntags: [方法/实验]', '甲的开头。\n\n第二段 [[丙]]\n\n#方法/实验\n\n![[想法/flomo/附件/a.png]]\n![[' + SOUND + ']]'),
  [B]: note('untitled: true\ncreated: "2026-10-19 08:00:00"\ntags: [方法, 生活]', '乙的开头。'),
  [C]: note('stage: growing\nreview: true\ncreated: 2026-10-18\ntags: [生活]', '丙的正文，提到甲。'),
  '想法/老的.md': note('untitled: true\npinned: true\ncreated: "2020-01-01 10:00:00"', '五年前的一句。'),
};
export const others = Object.entries(sandboxFiles()).filter(([p]) => !p.startsWith('想法/')), sleep = ms => new Promise(r => setTimeout(r, ms));

// 风景的底色要画布：替身只收下调用，不画
const pen = new Proxy({}, {get: (_, k) => k === 'createImageData' ? (w, h) => ({data: new Uint8ClampedArray(w * h * 4), width: w, height: h}) : () => pen, set: () => true});
globalThis.createEl = name => Object.assign(doc.createElement(name), {getContext: () => pen, toDataURL: () => 'data:,'});

globalThis.MutationObserver ??= class { observe() {} disconnect() {} };

// Obsidian 的按键表：登记了具体按键的，不管返回什么都到此为止；按键和修饰键都是 null 的，返回 undefined 才接着问下一个、再问上一层。返回 false 时 Obsidian 拦下这次按键
class Scope {
  keys = []; constructor(parent) { this.parent = parent; }
  register(mods, key, func) { const k = {modifiers: mods?.map(m => m === 'Mod' ? 'Ctrl' : m).sort().join(',') ?? null, key, func}; this.keys.push(k); return k; }
  unregister(k) { this.keys = this.keys.filter(x => x !== k); }
  handleKey(e, c) { for (const k of this.keys) { if ((k.modifiers !== null && k.modifiers !== c.modifiers) || (k.key && k.key.toLowerCase() !== c.key.toLowerCase())) continue; const r = k.func(e, c); if (r !== undefined || k.key !== null || k.modifiers !== null) return r; } return this.parent?.handleKey(e, c); }
}

// 打开一个潮线页。files、store 传进来就接着用（相当于关掉再开）；beside 是已经开着的一页：同一个 Obsidian 里再开一个；live：像真的视图那样，索引一变就重画；page 可以是 projects；extend 换掉插件的替身
export async function open({beside = null, files = new Map([...others, ...Object.entries(IDEAS)]), store = beside?.store ?? new Map(), mac = false, live = false, page = 'thought', zotero = [], extend = x => x} = {}){
  const v = beside?.v ?? memVault(files), subs = [], waiting = [], asked = [], sayings = [], app = new Scope(), hotkeys = [], broken = new Map(), tell = async (p, kind = 'change') => { if (lag?.(p)) waiting.push([p, kind]); else await Promise.all(subs.map(f => f(p, kind))); }, writer = {...v.writer, exists: p => p === SOUND || v.writer.exists(p), open: p => { opened.push(p); }}, opened = []; let fail = false, full = false, lag = null, renders = 0;
  for (const k of ['create', 'frontmatter', 'body', 'edit', 'trash']) writer[k] = async (p, ...a) => { const f = broken.get(k); if (f && await f(p, ...a)) throw new Error('磁盘满了'); if (fail && k === 'edit') { fail = false; throw new Error('文件正被别的程序占用'); } const r = await v.writer[k](p, ...a); await tell(p); return r; };
  const index = beside?.view.plugin.index ?? new Index({...v.source, onChange(cb) { subs.push(cb); return () => {}; }}); if (!beside) { if (zotero.length) await index.setZoteroFolders(zotero); await index.build(); }
  const root = doc.createElement('div'); root.id = 'compass-test-root'; root.classList.add('compass-root'); if (beside) doc.body.append(root); else doc.body.replaceChildren(root); doc.activeElement = doc.body;
  const sheet = doc.createElement('main'), sky = doc.createElement('div'), feedback = doc.createElement('div'), help = doc.createElement('div'); sheet.id = 'sheet'; sky.id = 'sky'; feedback.id = 'feedback'; help.id = 'help'; sheet.append(sky, thoughtShell(), aiShell(), help); root.append(noticesShell(), sheet, feedback); HOST.attach(root);
  const local = {load: k => structuredClone(store.get(k) ?? null), save: (k, x) => { if (full) throw new Error('满了'); store.set(k, JSON.parse(JSON.stringify(x))); }}, drafts = beside?.drafts ?? createDrafts(local), unwritten = beside?.unwritten ?? createUnwritten(local, writer, YAML.parse), doubts = beside?.view.plugin.doubts ?? createDoubts(local, writer), media = (p, id) => (asked.push(p), find(p, id)), find = p => p.endsWith('.png') || p === SOUND ? {path: p, src: 'app://' + p} : [...v.files.keys()].filter(k => k === p || k.endsWith(`/${p}.md`)).map(k => ({path: k, src: ''}))[0] ?? null;
  app.register(null, null, (e, c) => { hotkeys.push([c.modifiers, c.key].join('+')); return false; }); let now = NOW, seconds = '07', undo = null, said = ''; const cleanups = [], view = {root, scope: new Scope(app), page, perf: {writes: 0}, plugin: beside?.view.plugin ?? extend({mac, index, writer, media, drafts, unwritten, doubts, settings: {ai: {enabled: false, providers: {}}}, local: {ai: {enabled: false}, device: {motion: 'off'}}, localStore: {load: () => null, save() {}}, clock: () => ({date: TODAY, time: now, seconds})}), registerDomEvent(el, type, fn, opts) { el.addEventListener(type, fn, opts); }, registerDocEvent() {}, register(f) { cleanups.push(f); },
    frame: {feedback(m, u) { said = m; sayings.push(m); undo = u ?? null; }}, drawScenery() {}, frames() {}, go() {}, render() { renders++; lower.render(page, false, 1280, 800); view.projectPlus?.layout(); }}; if (page === 'projects') { view.peopleUi = createPeople(view); view.projectPlus = createProjectPlus(view); } const lower = createLower(view); // 真的视图也是先挂项目页的监听，再挂写回的
  view.lower = lower; createDoubtBar({view, plugin: view.plugin}); if (live) cleanups.push(index.subscribe(() => setTimeout(() => { if (root.isConnected) view.render(); }, 0)));
  const d = lower.model(); d.ui.lamp = false; d.ui.page = page; view.render();
  const $ = s => root.querySelector(s), all = s => root.querySelectorAll(s), card = id => all('.idea-card').find(c => c.dataset.ideaCard === id), fire = (el, type, x = {}) => { assert(el, '没有要点的东西：' + type); const e = new Event(type, {bubbles: true, cancelable: true}); for (const [k, val] of Object.entries(x)) Object.defineProperty(e, k, {value: val, configurable: true}); return el.dispatchEvent(e); };
  return {d, v, asked, sayings, hotkeys, files: v.files, store, view, lower, tell, root, $, all, card, fire, opened, drafts, unwritten, order: () => all('.idea-card').map(c => c.dataset.ideaCard), text: () => $('.idea-editor textarea'), says: () => $('.idea-editor-note')?.textContent ?? '', said: () => said, /** 提醒条上列着的几篇 */ bar: () => all('[data-doubt-open]').map(b => b.dataset.doubtOpen),
    click: (el, s) => fire(s ? (typeof el === 'string' ? card(el) : el).querySelector(s) : typeof el === 'string' ? $(el) : el, 'click'), act: a => fire($(`[data-action="idea-${a}"]`), 'click'), key: (el, key, x) => fire(el, 'keydown', {key, ...x}),
    edit(id) { fire(card(id).querySelector('[data-action="idea-edit"]'), 'click'); return $('.idea-editor textarea'); }, type(s) { const t = $('.idea-editor textarea'); t.value = s; fire(t, 'input'); }, async save() { fire($('.idea-editor'), 'submit'); await sleep(5); await lower.settle(); }, undoing: () => undo, async undo() { assert(undo, '应能撤销'); await undo(); await sleep(5); await lower.settle(); },
    async outside(p, f) { await lower.settle(); v.files.set(p, f(v.files.get(p))); await tell(p); view.render(); }, failSave() { fail = true; }, /** 让某一种写入失败：f 返回 true 就抛错 */ breaks(k, f = () => true) { broken.set(k, f); }, mends() { broken.clear(); }, tick(s) { seconds = s; },
    /** 像 Obsidian 那样按键：先问按键表，没拦下才到页面 */ press(key, x = {}) { const el = doc.activeElement, mods = [x.ctrlKey && 'Ctrl', x.metaKey && 'Meta', x.altKey && 'Alt', x.shiftKey && 'Shift'].filter(Boolean).sort().join(','); let stopped = false; const e = {key, target: el, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, repeat: false, ...x, preventDefault() {}, stopPropagation() {}}; if ((view.scope ?? app).handleKey(e, {modifiers: mods, key}) === false) stopped = true; else fire(el, 'keydown', {key, ...x}); return stopped; }, fullStore(x) { full = x; }, get renders() { return renders; }, /** 这些路径的改动通知先压着，arrive 时再送到 */ lags(f) { lag = f; }, async arrive() { lag = null; for (const [p, kind] of waiting.splice(0)) await tell(p, kind); },
    /** 此刻断电会留下的东西 */ snap: () => ({files: new Map(v.files), store: structuredClone(store)}), async close() { await lower.close(); for (const f of cleanups) f(); if (HOST.root === root) HOST.detach(); root.remove(); }};
}
/** 想法里写着这几个字的笔记 */
export const named = (p, t) => [...p.files].filter(([k, v]) => k.startsWith('想法/') && (k.includes(t) || v.includes(t))).map(([k]) => k), quiet = async f => { const e = console.error; console.error = () => {}; try { return await f(); } finally { console.error = e; } };
/** 写全以后，盘上可能变成的样子：在每个字节上截断；只剩正文；少一行、多一个属性（结尾的换行在或不在）；换行换成另一种 */
export function shapes(full){
  const bytes = Buffer.from(full), {fm, body} = splitFm(full), eol = full.includes('\r\n') ? '\r\n' : '\n', lines = fm.split(eol), more = lines.toSpliced(-2, 0, 'note: 我加的').join(eol);
  return [...new Set([...Array.from({length: bytes.length}, (_, n) => bytes.subarray(0, n).toString()), body, ...lines.slice(1, -2).map((_, i) => lines.toSpliced(i + 1, 1).join(eol) + body), more + body, (more + body).trimEnd(), full.trimEnd(), full + eol, eol === '\n' ? full.replaceAll('\n', '\r\n') : full.replaceAll('\r\n', '\n')])].filter(x => x !== full).concat(full);
}
