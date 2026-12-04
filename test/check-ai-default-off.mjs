// AI 助手默认关闭：默认设置下，首次起航与指引页都不去探测本机的 AI 代理（找命令、ACP 握手）；使用者主动开启后才探测。  node test/check-ai-default-off.mjs
// 首次起航走真实的 createOnboarding().open() 与点按处理，界面建在一个极简的假 DOM 上；plugin.detectAI 换成计数的替身，不起任何进程。
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// src/settings.ts 运行时 import 了 obsidian（设置页的两个类）；Node 里没有 Obsidian，换成空壳，只为读 DEFAULT_AI / DEFAULT_DEVICE
registerHooks({resolve: (spec, ctx, next) => spec === 'obsidian' ? {url: 'data:text/javascript,export class PluginSettingTab{}export class Setting{}', shortCircuit: true} : next(spec, ctx)});
const {DEFAULT_AI, DEFAULT_DEVICE} = await import('../src/settings.ts');
const {PROVIDERS} = await import('../src/ai/acp.ts');
const aiPage = await import('../src/pages/ai.ts');
const {createOnboarding} = await import('../src/pages/onboarding.ts');

let n = 0;
const ok = async (what, fn) => { n++; try { await fn(); } catch (e) { console.error(`✗ ${what}\n  ${e.message}`); process.exitCode = 1; } };

// —— 极简假 DOM：只够 dom.ts 建节点、onboarding 挂上 / 换掉起航纸、点按找到 data-ob ——
class Node {
  constructor(doc, type, name){ this.ownerDocument = doc; this.nodeType = type; this.tagName = name; this.attrs = new Map(); this.children = []; this.parentNode = null; this.data = ''; }
  setAttribute(k, v){ this.attrs.set(k, String(v)); }
  getAttribute(k){ return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k){ return this.attrs.has(k); }
  removeAttribute(k){ this.attrs.delete(k); }
  get lastChild(){ return this.children.at(-1) ?? null; }
  appendData(s){ this.data += s; }
  get classList(){ const list = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    return {contains: c => list().includes(c), add: (...cs) => this.setAttribute('class', [...new Set([...list(), ...cs])].join(' ')), remove: (...cs) => this.setAttribute('class', list().filter(c => !cs.includes(c)).join(' '))}; }
  get dataset(){ const out = {}; for (const [k, v] of this.attrs) if (k.startsWith('data-')) out[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v; return out; }
  #take(nodes){ return nodes.flatMap(c => typeof c === 'string' ? [this.ownerDocument.createTextNode(c)] : c.nodeType === 11 ? c.children.splice(0) : [c]).map(c => { c.parentNode?.children.splice(c.parentNode.children.indexOf(c), 1); c.parentNode = this; return c; }); }
  appendChild(c){ this.append(c); return c; }
  append(...cs){ this.children.push(...this.#take(cs)); }
  prepend(...cs){ this.children.unshift(...this.#take(cs)); }
  replaceChildren(...cs){ for (const c of this.children) c.parentNode = null; this.children = []; this.append(...cs); }
  remove(){ const p = this.parentNode; if (p) { p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; } }
  replaceWith(...cs){ const p = this.parentNode, i = p.children.indexOf(this); this.remove(); const add = p.#take(cs); p.children.splice(i, 0, ...add); }
  matches(sel){ if (this.nodeType !== 1) return false; const m = /^\[([\w-]+)\]$/.exec(sel); if (m) return this.hasAttribute(m[1]);
    if (sel[0] === '#') return this.getAttribute('id') === sel.slice(1); if (sel[0] === '.') return this.classList.contains(sel.slice(1)); return this.tagName === sel; }
  querySelector(sel){ for (const c of this.children) { if (c.matches(sel)) return c; const d = c.querySelector(sel); if (d) return d; } return null; }
  querySelectorAll(sel){ const out = []; const walk = el => { for (const c of el.children) { if (c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; }
  closest(sel){ for (let el = this; el; el = el.parentNode) if (el.matches?.(sel)) return el; return null; }
  getBoundingClientRect(){ return {left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0}; }
  animate(){ return {cancel(){}, finished: Promise.resolve()}; }
}
const doc = {createElement: t => new Node(doc, 1, t), createElementNS: (_, t) => new Node(doc, 1, t), createTextNode: s => Object.assign(new Node(doc, 3, '#text'), {data: s}), createDocumentFragment: () => new Node(doc, 11, '#fragment')};
globalThis.window ??= globalThis;
globalThis.matchMedia ??= () => ({matches: true});

const flush = () => new Promise(r => setTimeout(r, 20));
// 一次插件的替身：local.ai 照 main.ts onload 的拼法（DEFAULT_AI ← 本机存的 ai；providers 按 PROVIDERS 补齐，claude 默认开）
function setup(stored = {}){
  const ai = Object.assign({}, DEFAULT_AI, stored);
  ai.providers = Object.fromEntries(PROVIDERS.map(id => [id, {on: id === 'claude', command: '', args: '', apiKeySecret: '', name: ''}]));
  const calls = [];
  const plugin = {
    local: {device: {...DEFAULT_DEVICE}, ai, examples: [], onboarded: false, zotero: {on: true, folder: ''}},
    settings: {ai}, ai: {status: {}, checked: false},
    detectAI: (...args) => { calls.push(args); return Promise.resolve(plugin.ai); },
    aiProviderInfo: id => ({name: id, install: ''}), aiModels: () => null,
    zotero: () => ({enabled: false, folders: [], imports: []}), clock: () => ({date: '2026-12-04', time: '12:00'}),
    index: {source: {files: () => []}, days: new Map(), setExamples(){}}, calendars: {}, writer: {exists: () => false},
    saveSettings: async () => {}, refreshAI(){},
  };
  const root = doc.createElement('div'), sheet = doc.createElement('div'); sheet.setAttribute('id', 'sheet'); root.append(sheet);
  const view = {root, plugin, go(){}, frame: {feedback(){}}, frames(){}, toggleHelp(){}};
  const ob = createOnboarding({view, plugin, hand: {textEl: () => doc.createElement('span')}});
  // 点一下起航纸上的某个 data-ob 按钮（与真插件一样由 onboarding.click 处理）
  const press = act => { const b = doc.createElement('button'); b.setAttribute('data-ob', act); root.querySelector('.onboarding').append(b); return ob.click({target: b}); };
  return {plugin, ob, calls, press};
}

await ok('默认设置：AI 助手关闭', () => {
  assert.equal(DEFAULT_AI.enabled, false);
  assert.equal(Object.assign({}, DEFAULT_AI, undefined, {}).enabled, false, '新装（data.json 与本机存储都没有 ai）时也是关的');
});

await ok('指引页：只有开启了 AI 助手才自己去探测', () => {
  assert.equal(typeof aiPage.aiAutoDetect, 'function', 'pages/ai.ts 要导出 aiAutoDetect（指引页的 detect() 与首次起航共用的判定）');
  assert.equal(aiPage.aiAutoDetect(DEFAULT_AI), false, '默认设置');
  assert.equal(aiPage.aiAutoDetect(null), false);
  assert.equal(aiPage.aiAutoDetect({}), false);
  assert.equal(aiPage.aiAutoDetect({...DEFAULT_AI, enabled: true}), true, '使用者开启后');
});

await ok('首次起航：默认设置下打开不探测本机 AI 代理', async () => {
  const {ob, calls} = setup();
  ob.open(); await flush();
  assert.ok(ob.isOpen(), '起航纸挂上了');
  assert.equal(calls.length, 0, `打开时调用了 detectAI ${calls.length} 次：${JSON.stringify(calls)}`);
});

await ok('首次起航：翻页、改别的偏好也不探测', async () => {
  const {ob, calls, press} = setup();
  ob.open(); await flush();
  for (const a of ['set|theme|night', 'set|motion|off', 'zotero', 'aiattach']) press(a);
  await flush();
  assert.equal(calls.length, 0, `调用了 detectAI ${calls.length} 次`);
});

await ok('首次起航：使用者在第 3 步打开 AI 助手后才探测（只握手、不读模型），关掉再开不重复', async () => {
  const {ob, calls, press} = setup();
  ob.open(); await flush();
  press('ai'); await flush();
  const ids = PROVIDERS.filter(id => id !== 'custom');
  assert.equal(calls.length, ids.length, `应探测 ${ids.length} 家，实际 ${calls.length} 次`);
  assert.deepEqual(calls.map(c => c[1]).sort(), [...ids].sort());
  for (const c of calls) { assert.equal(c[0], true, 'force'); assert.deepEqual(c[2], {models: false}); }
  press('ai'); press('ai'); await flush();
  assert.equal(calls.length, ids.length, '同一次起航里不重复探测');
});

await ok('首次起航：之前已在设置里开启 AI 助手（重新起航）时，打开就探测', async () => {
  const {ob, calls} = setup({enabled: true});
  ob.open(); await flush();
  assert.equal(calls.length, PROVIDERS.filter(id => id !== 'custom').length);
});

if (!process.exitCode) console.log(`✓ AI 默认关闭与探测时机：${n} 项全部通过`);
