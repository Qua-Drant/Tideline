// 隐藏功能模块、关掉对话的时候：正在改的字都存进笔记，没答的确认都算没有同意。
// 走真实的 CompassView（go / applyDevice / openSettings）、侧栏、设置页、搜索与各页，点真的开关和按钮；仓库在内存里，界面建在 mini-dom 上，今日页与绘制换成空壳。
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault} from './mem-vault.mjs';
import {doc} from './mini-dom.mjs';
import {HOST, Index, sleep} from './idea-page.mjs';
import {NAV, normalizeHiddenModules} from '../src/frame.ts';

let n = 0;
const ok = async (what, fn) => { n++; try { await fn(); } catch (e) { console.error(`✗ ${what}\n  ${e.message}`); process.exitCode = 1; } };

await ok('normalizeHiddenModules 过滤非法项、去重并拒绝隐藏今日', () => {
  assert.deepEqual(normalizeHiddenModules(null), []);
  assert.deepEqual(normalizeHiddenModules('tasks'), []);
  assert.deepEqual(normalizeHiddenModules(['today', 'brain', 'unknown', 42, 'thought', 'brain']), ['thought', 'brain']);
});

// —— 真实的视图 ——
const STUB = 'data:text/javascript,' + ['ItemView', 'Scope', 'Notice', 'SecretComponent', 'PluginSettingTab', 'Setting', 'TFile'].map(x => `export class ${x} {}`).join(';') + ';export const requestUrl = null';
registerHooks({resolve: (spec, ctx, next) => spec === 'obsidian' ? {url: STUB, shortCircuit: true} : next(spec, ctx)});
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} }; globalThis.matchMedia ??= () => ({matches: true, addEventListener() {}}); window.matchMedia ??= globalThis.matchMedia;
Object.assign(Object.getPrototypeOf(doc.body), {getAnimations: () => [], isEqualNode: () => false, getAttributeNames() { return this.attributes.map(a => a.name); }}); doc.getSelection ??= () => ({rangeCount: 0, removeAllRanges() {}, addRange() {}}); doc.createRange ??= () => ({selectNodeContents() {}, collapse() {}}); window.setInterval = () => 0; window.requestAnimationFrame = () => 0;
const [{CompassView}, {buildFrame}, {createSettingsPage}, {createMapSearch}, {createOnboarding}, {createTaskPlus}, {createProjectPlus}, {createPeople}, {createTaskOverlays}, {DEFAULT_AI, DEFAULT_DEVICE}, {resolveProvider}] = await Promise.all(
  ['view', 'frame', 'pages/settings', 'ui/map-search', 'pages/onboarding', 'ui/task-plus', 'ui/project-plus', 'ui/people', 'ui/task-overlays', 'settings', 'ai/acp'].map(x => import(`../src/${x}.ts`)));
const hand = {textEl: s => Object.assign(doc.createElement('span'), {textContent: s})};

/** 一个插件：hidden 是一开始就隐藏的模块。tab() 再开一个潮线标签页；原型模块的监听器跟着最后打开的那个（HOST） */
async function plug(hidden = []){
  const v = memVault(Object.entries(sandboxFiles())), index = new Index(v.source); await index.build();
  const opened = [], tabs = [], sessions = [], ai = {...structuredClone(DEFAULT_AI), enabled: true, provider: 'claude', providers: {claude: {on: true}}};
  const plugin = {index, writer: {...v.writer, open: p => { opened.push(p); }}, manifest: {version: '1.1.4'}, settings: {ai}, ai: {status: {}, checked: false},
    local: {device: {...DEFAULT_DEVICE, motion: 'off', hiddenModules: [...hidden]}, ai, examples: [], onboarded: true, zotero: {on: false, folder: ''}, lastPage: 'today'}, localStore: {load: () => null, save() {}}, clock: () => ({date: TODAY, time: NOW, seconds: '07'}),
    saveSettings: async () => {}, refreshAI() {}, detectAI: async () => plugin.ai, aiProviderInfo: id => resolveProvider(id), aiModels: () => null, aiApiKey: () => '', vaultRoot: () => 'X:\\Vault', readVaultFile: async p => v.files.get(p) ?? null, zotero: () => ({installed: false, enabled: false, folders: [], imports: []}), calendars: {list: () => []},
    applyDevice() { for (const t of tabs) t.view.applyDevice(); },
    aiProvider: {caps: {rewind: false}, create(o) { const s = {o, sent: 0, stopped: 0, closed: 0, allowed: new Set(), caps: {rewind: false}, send: () => `u${sessions.indexOf(s)}-${++s.sent}`, setModel: async () => {}, setEffort: async () => {}, setMode() {}, models: async () => [], commands: async () => [], mcp: async () => [], interrupt: async () => { s.stopped++; }, close() { s.closed++; }}; sessions.push(s); return s; }}};
  const before = new Map(v.files);
  function tab(){
    const root = doc.createElement('div'), said = [], keys = []; root.id = 'compass-test-root'; root.classList.add('compass-root'); if (tabs.length) doc.body.append(root); else doc.body.replaceChildren(root); HOST.attach(root);
    const view = Object.assign(Object.create(CompassView.prototype), {plugin, root, page: 'today', ui: {detail: null, journalFollow: true}, perf: {samples: []}, hand, motionPreference: {matches: true}, app: {workspace: {getActiveViewOfType: () => view}},
      registerDomEvent(el, type, fn, opts) { el.addEventListener(type, fn, opts); }, registerDocEvent(type, fn) { keys.push(fn); }, register() {}, registerInterval() {}, frames() {}, drawScenery() { this.taskPlus.layout(); this.projectPlus.layout(); }, sheetBox: () => ({width: 1280, height: 800}), sceneCacheKey: () => '', showScene() {}, saveCachedScene() {},
      today: {el: root, clearResizeAnchor() {}, render() {}, fit() {}, scenery: () => []}, todayReward: {leave() {}, settle() {}, show() {}}, eventMist: {dismiss() {}}, tooltipPreference: {apply() {}}, more: {update() {}, paint() {}}});
    view.frame = buildFrame(root, hand); view.today.el = root.querySelector('#today'); view.frame.feedback = m => { said.push(m); };
    view.settingsPage = createSettingsPage({view, plugin}); view.mapSearch = createMapSearch({view, plugin}); view.taskPlus = createTaskPlus(view); view.peopleUi = createPeople(view); view.projectPlus = createProjectPlus(view); view.taskOverlays = createTaskOverlays(view); view.onboarding = createOnboarding({view, plugin, hand});
    root.addEventListener('click', e => { if (view.onboarding.click(e)) e.stopImmediatePropagation(); }, {capture: true}); root.addEventListener('click', e => { void view.click(e); });
    view.applyDevice(false); view.render();
    const $ = s => root.querySelector(s), $$ = s => root.querySelectorAll(s), fire = (el, type, x = {}) => { assert(el, '没有要点的东西：' + type); const e = new Event(type, {bubbles: true, cancelable: true}); for (const [k, val] of Object.entries(x)) Object.defineProperty(e, k, {value: val, configurable: true}); return el.dispatchEvent(e); };
    const t = {view, root, $, $$, said, fire, click: s => fire(typeof s === 'string' ? $(s) : s, 'click'), rail: () => $$('#modules [data-page]').filter(b => !b.hidden).map(b => b.dataset.page), shown: () => $$('.page').filter(e => !e.hidden).map(e => e.id),
      /** 在 设置 › 设备 里点一个模块开关 */ async toggle(id) { if (!view.settingsPage.isOpen()) view.openSettings('device'); t.click(`[data-settings-act="module|${id}"]`); await sleep(0); }, on: id => $(`[data-settings-act="module|${id}"]`).getAttribute('aria-checked') ?? $(`[data-settings-act="module|${id}"]`).getAttribute('aria-pressed')};
    tabs.push(t); return t;
  }
  return {plugin, v, opened, sessions, tab, before, async done() { for (const t of tabs) await t.view.lower?.settle(); }};
}
const ALL = NAV.map(([id]) => id);
/** 对话区现在画着什么：每条一句（我说的、AI 答的、提示），最后是“正在回答”或“等待你的确认” */
const thread = d => { const el = doc.createElement('div'); HOST.ai.threadInto(el, d); return el; };
const talk = d => [...thread(d).childNodes].map(x => x.classList.contains('ai-user') ? '我：' + x.querySelector('p').textContent : x.classList.contains('ai-answer') ? 'AI：' + x.querySelector('.ai-md').textContent.trim() + (x.querySelector('.ai-meta')?.textContent ?? '') : x.classList.contains('ai-busy') ? x.querySelector('.ai-busy-label').textContent : x.textContent);
/** 代理要写一篇笔记，来问你 */
const write = path => ({tool: 'Write', input: {file_path: path, content: '新'}, policy: {decision: 'ask', kind: 'write', reason: ''}, reason: ''}), answer = x => Promise.race([x, sleep(100).then(() => '还等着')]);
const pick = (p, map) => [...p.plugin.index[map].keys()][0];

await ok('设置里的开关：侧栏、小地图、搜索一起变；正在看的页被隐藏就回到今日；再点一次恢复。仓库一个字节不变', async () => {
  const p = await plug(), t = p.tab(); assert.deepEqual(t.rail(), ALL); t.view.go('library'); assert.deepEqual(t.shown(), ['library']);
  await t.toggle('library'); assert.deepEqual([t.view.page, t.view.lower.data.ui.page, p.plugin.local.lastPage], ['today', 'today', 'today']); assert.deepEqual(t.shown(), ['today']); assert.deepEqual(t.rail(), ALL.filter(x => x !== 'library')); assert.equal(t.$('#modules [aria-current]').dataset.page, 'today');
  t.view.settingsPage.close(false); t.view.mapSearch.toggleMap(true); assert.deepEqual(t.$$('.map-row').map(b => b.dataset.page), ALL.filter(x => x !== 'library'));
  const title = p.plugin.index.literature.get(pick(p, 'literature')).title, found = () => { t.view.mapSearch.showSearch(); t.$('#global-query').value = title; t.fire(t.$('#global-query'), 'input'); return t.$$('.search-result').filter(b => b.textContent.includes(title)).length; };
  assert.equal(found(), 0); await t.toggle('library'); assert.deepEqual(t.rail(), ALL); assert(found() > 0); t.view.go('library'); assert.deepEqual(t.shown(), ['library']);
  await p.done(); assert.deepEqual(p.v.files, p.before); assert.deepEqual(p.v.writes, []);
});

await ok('从另一个标签页隐藏：正在改的任务名、项目名、里程碑名都存进笔记', async () => {
  // 第二轮：正在改的是先打开的标签页（HOST 已经归后来那个）
  for (const older of [false, true]) { const p = await plug(); let other = older ? null : p.tab(); const t = p.tab(); t.view.go('tasks'); const id = t.view.lower.data.tasks.find(x => x.status === 'open' && x.id.includes('/')).id; t.view.lower.openObject('task', id); const el = t.$('#tasks [data-tp-title]'); assert(el, '任务详情开着'); el.focus(); el.textContent = '改到一半的任务名'; t.fire(el, 'input');
    other ??= p.tab(); await other.toggle('tasks'); assert.equal(t.view.page, 'today'); await p.done(); assert([...p.v.files].some(([k, x]) => (k + x).includes('改到一半的任务名')), '任务名'); }
  { const p = await plug(), other = p.tab(), t = p.tab(); t.view.go('projects'); const id = t.view.lower.data.projects.find(x => x.stations.length).id; t.view.lower.openObject('project', id); t.click('#projects [data-pstation-edit]'); const el = t.$('#projects .pd-station-input'); el.focus(); el.value = '改到一半的里程碑'; t.fire(el, 'input');
    await other.toggle('projects'); assert.equal(t.view.page, 'today'); await p.done(); assert(p.v.files.get(id).includes('改到一半的里程碑'), '里程碑名'); }
  { const p = await plug(), other = p.tab(), t = p.tab(); t.view.go('projects'); const id = t.view.lower.data.projects.find(x => x.id.includes('/')).id; t.view.lower.openObject('project', id); const el = t.$('#projects [data-pp-title]'); assert(el, '项目名'); el.focus(); el.textContent = '改到一半的项目名'; t.fire(el, 'input');
    await other.toggle('projects'); await p.done(); assert([...p.v.files].some(([k, x]) => (k + x).includes('改到一半的项目名')), '项目名'); }
});

await ok('隐藏时正在改的任务名、项目名没能改成：笔记还是原来那篇，再保存就改过去，不多出一篇', async () => {
  for (const [page, kind, box] of [['tasks', 'task', '[data-tp-title]'], ['projects', 'project', '[data-pp-title]']]) {
    const p = await plug(), other = p.tab(), t = p.tab(), NEW = '改到一半的名字', mine = id => [...p.v.files.keys()].filter(k => k === id || k.includes(NEW)); t.view.go(page); const x = t.view.lower.data[page].find(y => y.id.includes('/') && y.status !== 'done'), {id} = x, was = p.v.files.get(id); t.view.lower.openObject(kind, id); const el = t.$(`#${page} ${box}`); el.focus(); el.textContent = NEW; t.fire(el, 'input');
    const {rename} = p.plugin.writer, error = console.error; p.plugin.writer.rename = async () => { p.plugin.writer.rename = rename; throw new Error('EBUSY'); }; console.error = () => {};
    try { await other.toggle(page); await t.view.lower.settle(); } finally { console.error = error; } assert.equal(p.plugin.writer.rename, rename, '改过一次名'); assert.deepEqual([mine(id), x.id, p.v.files.get(id)], [[id], id, was], page); assert.match(t.said.at(-1), /写回失败/);
    await p.done(); const to = id.replace(/[^/]+$/, NEW + '.md'); assert.deepEqual([mine(id), x.id, p.v.files.get(to)], [[to], to, was], page + '：再保存');
  }
});

await ok('隐藏指引页：对话停下、会话关掉；开着的和正在准备的确认都算没有同意；重新显示后能再开一段', async () => {
  const p = await plug(), t = p.tab(); t.view.go('ai'); const d = t.view.lower.data; HOST.ai.send('改一下', d); const s = p.sessions[0], policy = {decision: 'ask', kind: 'write', reason: ''}, q = path => ({tool: 'Write', input: {file_path: path, content: '新'}, policy, reason: ''});
  const open = s.o.ask(q('任务/甲.md')); await sleep(5); assert(HOST.ai.busy); let go; const slow = new Promise(r => { go = r; }), read = p.plugin.readVaultFile; p.plugin.readVaultFile = async () => { await slow; return null; }; const preparing = s.o.ask(q('任务/乙.md'));
  t.view.go('review'); await t.toggle('ai'); go(); const answer = x => Promise.race([x, sleep(200).then(() => '还等着')]); assert.deepEqual([await answer(open), await answer(preparing)], ['deny', 'deny']); assert.deepEqual([s.stopped, s.closed, HOST.ai.busy], [1, 1, false]);
  assert.equal(await answer(s.o.ask(q('任务/丙.md'))), 'deny', '停下以后再来问的'); p.plugin.readVaultFile = read; assert.deepEqual(p.v.writes, []);
  await t.toggle('ai'); t.view.go('ai'); HOST.ai.send('再来', d); assert.equal(p.sessions.length, 2); const again = p.sessions[1].o.ask(q('任务/丁.md')); assert.equal(await answer(again), '还等着', '新的一段照常出卡片');
  p.sessions[1].o.onEvent({type: 'result', uuid: 'u1-1', ok: true, ms: 1}); assert.equal(HOST.ai.busy, false, '停下的那句不再算没答完');
});

await ok('等你确认时、正在准备确认时换一家：旧卡片收起，再点也不算同意，准备好的不再出；新的回答照常答完，新的卡片照常出', async () => {
  for (const preparing of [false, true]) {
    const p = await plug(); p.plugin.settings.ai.providers.codex = {on: true}; const t = p.tab(); t.view.go('ai'); const d = t.view.lower.data; let ready; const read = new Promise(r => { ready = () => r(null); }); p.plugin.readVaultFile = () => read;
    HOST.ai.send('改一下', d); const [s] = p.sessions, tell = (i, ...es) => es.forEach(e => p.sessions[i].o.onEvent(e)), old = s.o.ask(write('任务/甲.md')); if (!preparing) { ready(); await sleep(5); }
    const el = thread(d), yes = el.querySelector('[data-answer="once"]'); t.root.append(el); assert.deepEqual([!!yes, talk(d).at(-1)], preparing ? [false, '正在回答'] : [true, '等待你的确认']);
    d.ai.model = 'Codex · 默认'; HOST.ai.send('再来', d); ready(); if (yes) t.click(yes); await sleep(5); const SAID = ['我：改一下', ...preparing ? [] : ['没有同意：新建 任务/甲.md'], '换到 Codex，从这里开始是新的一段会话', '我：再来'];
    assert.deepEqual(talk(d), [...SAID, '正在回答']); assert.deepEqual([await answer(old), await answer(s.o.ask(write('任务/乙.md'))), s.closed], ['deny', 'deny', 1]);
    tell(0, {type: 'text', text: '迟到'}, {type: 'error', message: '代理程序已退出（1）', code: 'EXIT'}, {type: 'closed'}, {type: 'result', uuid: 'u0-1', ok: true, ms: 300}, {type: 'result', ok: true, ms: 1}); assert.deepEqual([HOST.ai.busy, talk(d)], [true, [...SAID, '正在回答']], '旧会话再来的');
    const again = p.sessions[1].o.ask(write('任务/丙.md')); await sleep(5); assert.equal(talk(d).at(-1), '等待你的确认'); const now = thread(d); t.root.append(now); t.click(now.querySelector('[data-answer="once"]')); assert.equal(await answer(again), 'once');
    tell(1, {type: 'text', text: '好'}, {type: 'result', uuid: 'u1-1', ok: true, ms: 100}); assert.equal(HOST.ai.busy, false); assert.deepEqual(talk(d), [...SAID, '已同意：新建 任务/丙.md', 'AI：好用时 0.1 秒']); assert.deepEqual(p.v.writes, []);
  }
});

await ok('关掉会话的别的几处（开新对话、新对话里换权限、打开以前的对话、回到某句之前、停用这一家、关掉页面）：没答的都算没有同意，正在准备的不再出，旧会话再来的都不算', async () => {
  const OLD = {id: 'old', title: '以前的', created: 1, updated: 1, sessionId: null, model: 'Claude Agent · 默认', label: 'Claude Agent · 默认', providerId: 'claude', effort: 'high', mode: 'confirm', mentions: [], items: [{role: 'user', text: '以前的', uuid: 'x', after: null}]};
  const press = (t, name, x = {}) => { const b = doc.createElement('button'); Object.assign(b.dataset, {ai: name, ...x}); t.root.append(b); t.click(b); b.remove(); };
  // 每处之后，对话区里该有什么
  const WAYS = {
    开新对话: [(t, d) => { d.ai.thread = []; HOST.ai.send('另一段', d); }, ['我：另一段', '正在回答']],
    新对话里换权限: [(t, d) => { d.ai.thread = []; press(t, 'perm'); }, []],
    打开以前的对话: [t => press(t, 'open', {id: 'old'}), ['我：以前的']],
    回到某句之前: [async (t, d) => { press(t, 'rewind', {at: thread(d).querySelectorAll('.ai-rewind').at(-1).dataset.at}); await sleep(5); press(t, 'rewind-go'); }, ['我：改一下', '没有同意：新建 任务/甲.md', '已回到“顺便问一句”之前']],
    停用这一家: [async t => { t.view.openSettings('guidance'); t.click('[data-set="ai.providers.claude.on|toggle"]'); await sleep(5); }, null],
    关掉页面: [t => t.view.lower.close(), null],
  };
  for (const [how, [leave, left]] of Object.entries(WAYS)) {
    const p = await plug(); p.plugin.aiProvider.caps.rewind = how === '回到某句之前'; p.plugin.settings.ai.providers.codex = {on: true}; p.plugin.localStore.load = () => [structuredClone(OLD)]; const t = p.tab(); p.plugin.refreshAI = () => t.view.refreshAI(); t.view.go('ai'); const d = t.view.lower.data;
    HOST.ai.send('改一下', d); const [s] = p.sessions; s.rewindFiles = async () => ({canRewind: true, filesChanged: []}); const open = s.o.ask(write('任务/甲.md')); await sleep(5); HOST.ai.send('顺便问一句', d); let ready; const read = new Promise(r => { ready = () => r(null); }); p.plugin.readVaultFile = () => read; const preparing = s.o.ask(write('任务/乙.md'));
    s.o.onEvent({type: 'result', ok: true, ms: 1}); await leave(t, d); ready(); assert.deepEqual([await answer(open), await answer(preparing), await answer(s.o.ask(write('任务/丙.md'))), s.closed], ['deny', 'deny', 'deny', 1], how); // 答完了还开着的确认：后台的任务会来问
    if (left) { for (const e of [{type: 'text', text: '迟到'}, {type: 'result', ok: true, ms: 1}, {type: 'closed'}]) s.o.onEvent(e); assert.deepEqual(talk(d), left, how); }
  }
});

if (!process.exitCode) console.log(`✓ 隐藏功能模块、关掉对话：${n} 项`);
process.exit();
