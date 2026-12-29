// AI 供应商：使用者开启 AI 之前不碰本机的代理；找命令、用密钥登录；旧设置里已移除的那一家怎么收拾，旧对话不拿去别家续用。
//   node test/check-ai-provider.mjs
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import path from 'node:path';
import {doc} from './mini-dom.mjs';
import {AGENT, checks, fakeFs, machine, spawnAgent, tick} from './ai-agent.mjs';

// src/settings.ts 运行时要用 obsidian 的两个类；Node 里换成空壳
registerHooks({resolve: (spec, ctx, next) => spec === 'obsidian' ? {url: 'data:text/javascript,export class PluginSettingTab{}export class Setting{}', shortCircuit: true} : next(spec, ctx)});
const {DEFAULT_AI, DEFAULT_DEVICE} = await import('../src/settings.ts'), {aiAutoDetect} = await import('../src/pages/ai.ts'), {createOnboarding} = await import('../src/pages/onboarding.ts'), {createAIController} = await import('../src/ai/controller.ts'), {HOST} = await import('../src/host.ts');
const {createAcpSession, dismissGeminiRemovedNotice, findCommand, migrateAISettings, probe, PROVIDERS, resolveProvider} = await import('../src/ai/acp.ts');
const {ok, done} = checks(); globalThis.matchMedia ??= () => ({matches: true}); globalThis.MutationObserver = globalThis.ResizeObserver = class { observe(){} disconnect(){} }; window.requestAnimationFrame = () => 0;

// —— 一、默认关闭 ——
function setup(stored = {}){ // 首次起航：真的 createOnboarding，detectAI 换成计数的替身
  const ai = {...DEFAULT_AI, ...stored, providers: Object.fromEntries(PROVIDERS.map(id => [id, {on: id === 'claude', command: '', args: '', apiKeySecret: '', name: ''}]))}, calls = [];
  const plugin = {local: {device: {...DEFAULT_DEVICE}, ai, examples: [], onboarded: false, zotero: {on: true, folder: ''}}, settings: {ai}, ai: {status: {}, checked: false}, detectAI: async (...args) => { calls.push(args); return plugin.ai; },
    aiProviderInfo: id => ({name: id, install: ''}), aiModels: () => null, zotero: () => ({enabled: false, folders: [], imports: []}), clock: () => ({date: '2026-12-04', time: '12:00'}), index: {source: {files: () => []}, days: new Map(), setExamples(){}}, calendars: {}, writer: {exists: () => false}, saveSettings: async () => {}, refreshAI(){}};
  const root = doc.createElement('div'), sheet = doc.createElement('div'); sheet.id = 'sheet'; root.append(sheet);
  const ob = createOnboarding({view: {root, plugin, go(){}, frame: {feedback(){}}, frames(){}, toggleHelp(){}}, plugin, hand: {textEl: () => doc.createElement('span')}}); ob.open();
  return {ob, calls, press: async act => { const b = doc.createElement('button'); b.dataset.ob = act; root.querySelector('.onboarding').append(b); ob.click({target: b}); await tick(20); }};
}
await ok('AI 助手默认关闭，指引页只有开启了才自己去探测', () => { assert.equal(DEFAULT_AI.enabled, false); assert.deepEqual([DEFAULT_AI, null, {}, {...DEFAULT_AI, enabled: true}].map(aiAutoDetect), [false, false, false, true]); });
await ok('首次起航：打开、翻页、改别的偏好都不探测本机代理；使用者打开 AI 助手后才探测，只握手、不读模型，也不重复', async () => {
  const {ob, calls, press} = setup(), ids = PROVIDERS.filter(id => id !== 'custom'); await tick(20); assert.ok(ob.isOpen());
  for (const a of ['set|theme|night', 'set|motion|off', 'zotero', 'aiattach']) await press(a); assert.equal(calls.length, 0);
  await press('ai'); assert.deepEqual(calls.map(c => c[1]).sort(), [...ids].sort()); for (const c of calls) assert.deepEqual([c[0], c[2]], [true, {models: false}]);
  await press('ai'); await press('ai'); assert.equal(calls.length, ids.length);
});

// —— 二、找命令和登录 ——
const realPlatform = process.platform, realEnv = {...process.env}, setEnv = env => { for (const k of Object.keys(process.env)) delete process.env[k]; Object.assign(process.env, env); };
const onWindows = async fn => { Object.defineProperty(process, 'platform', {value: 'win32'}); setEnv({APPDATA: 'X:\\AppData', LOCALAPPDATA: 'X:\\Local', USERPROFILE: 'X:\\Users\\u'}); machine.path = path.win32;
  try { await fn(); } finally { Object.defineProperty(process, 'platform', {value: realPlatform}); setEnv(realEnv); machine.path = path; } };
await ok('找命令：PATH 里靠前的文件夹先算，同一文件夹里 .exe 优先；PATH 没有就看常见安装位置；都没有就说没找到', () => onWindows(() => {
  const at = (files, where) => { machine.fs = fakeFs(p => p, {existsSync: p => files.includes(p)}); machine.where = () => { if (where) return where.join('\r\n'); throw new Error('没有'); }; return findCommand('agy'); };
  const LOCAL = 'X:\\Local\\agy\\bin\\agy';
  assert.equal(at([LOCAL + '.cmd', LOCAL + '.exe'], [LOCAL + '.cmd', LOCAL + '.exe']).path, LOCAL + '.exe'); assert.equal(at(['X:\\别处\\agy.cmd', LOCAL + '.exe'], ['X:\\别处\\agy.cmd']).path, 'X:\\别处\\agy.cmd');
  for (const p of [LOCAL + '.exe', 'X:\\Local\\Programs\\Antigravity\\agy.exe', 'X:\\Users\\u\\.local\\bin\\agy.exe', 'X:\\AppData\\npm\\agy.cmd']) assert.equal(at([p]).path, p);
  const none = at([]); assert.equal(none.path, null); assert.match(none.error, /没有找到 agy/);
}));
await ok('只有填了密钥才用密钥登录，密钥只经环境变量交给它；登录不成就说要登录，不接着开会话', async () => {
  machine.fs = fakeFs(); const agy = {...resolveProvider('antigravity'), command: AGENT}, login = {protocolVersion: 1, authMethods: [{id: 'oauth-personal'}, {id: 'gemini-api-key'}]};
  const run = async (apiKey, refuse) => { const a = spawnAgent({id: 'antigravity', reply: m => { if (m.method === 'initialize') return login; if (m.method === refuse) throw Object.assign(new Error('不行'), {code: -32000}); if (m.method === 'session/new') return {sessionId: 's', configOptions: [{id: 'model', category: 'model', currentValue: 'm', options: [{value: 'm', name: 'M'}]}]}; }});
    const r = await probe(agy, {cwd: 'X:\\Vault', apiKey, models: true}); return {methods: a.sent.map(m => m.method), auth: r.authRequired, models: r.models, key: machine.spawned[2].env.GEMINI_API_KEY}; };
  assert.deepEqual(await run('虚构密钥'), {methods: ['initialize', 'authenticate', 'session/new'], auth: undefined, models: [{value: 'm', name: 'M'}], key: '虚构密钥'}); assert.deepEqual((await run()).methods, ['initialize', 'session/new']);
  assert.deepEqual(await run('虚构密钥', 'authenticate'), {methods: ['initialize', 'authenticate'], auth: true, models: null, key: '虚构密钥'}); assert.deepEqual([(await run(undefined, 'session/new')).auth], [true]);
});

// —— 三、旧设置和旧对话 ——
const old = (provider, on, more) => ({enabled: true, provider, providers: Object.fromEntries(Object.entries(on).map(([id, x]) => [id, {on: x, command: '', args: '', apiKeySecret: '', name: ''}])), ...more});
await ok('旧设置里已移除的那一家：换到开着的，没有开着的就提示一次；不替使用者打开别家，别的设置不动', () => {
  const one = migrateAISettings(old('gemini', {claude: false, gemini: true, antigravity: false}, {extra: '留着'})); assert.deepEqual([one.changed, one.ai.provider, one.ai.geminiRemovedNotice, one.ai.extra, 'gemini' in one.ai.providers], [true, 'claude', true, '留着', false]); for (const id of PROVIDERS) assert.equal(one.ai.providers[id].on, false, id);
  const two = migrateAISettings(old('gemini', {claude: false, gemini: true, antigravity: true})); assert.deepEqual([two.ai.provider, two.ai.providers.claude.on, two.ai.geminiRemovedNotice], ['antigravity', false, undefined]);
  assert.equal(migrateAISettings(two.ai).changed, false); assert.deepEqual([dismissGeminiRemovedNotice(one.ai), dismissGeminiRemovedNotice(one.ai)], [true, false]);
});
await ok('存坏了的设置：收拾成能用的，不崩；带 __proto__ 的不改原型链', () => {
  for (const bad of [null, '坏', 123, [], {provider: 'gemini', providers: null}, {provider: 'toString', providers: {gemini: '坏', claude: '坏'}}, {provider: 'gemini', providers: {gemini: {on: 'yes'}, claude: null}}]) { const {ai} = migrateAISettings(bad); assert.ok(PROVIDERS.includes(ai.provider), JSON.stringify(bad)); for (const id of PROVIDERS) assert.equal(typeof ai.providers[id].on, 'boolean'); }
  const {ai} = migrateAISettings(JSON.parse('{"__proto__":{"dirty":1},"provider":"gemini","providers":{"__proto__":{"evil":{"command":"calc"}},"constructor":{"on":true},"claude":{"__proto__":{"dirty":1},"on":true},"gemini":{"on":true}}}'));
  for (const x of [ai, ai.providers, ai.providers.claude]) { assert.equal(Object.getPrototypeOf(x), Object.prototype); assert.equal(x.dirty, undefined); } assert.equal(Object.hasOwn(ai.providers, 'constructor'), false);
  assert.equal(resolveProvider('evil', Object.create({evil: {command: 'calc'}})).command, '');
});
await ok('用已移除的那一家聊过的旧对话：打开后换成现在的，从新会话开始，不把旧会话编号交给别家；只提示一次', async () => {
  for (const by of [{providerId: 'gemini', label: 'Gemini CLI · 默认'}, {providerId: 'claude', label: 'Gemini CLI · 默认'}]) {
    let stored = [{id: 'c1', title: '旧对话', created: 1, updated: 2, sessionId: 'old', resumeAt: null, model: by.label, effort: 'high', mode: 'confirm', mentions: [], items: [{role: 'user', text: '旧问题'}], ...by}], click = null; machine.fs = fakeFs();
    const a = spawnAgent({id: 'antigravity', caps: {loadSession: true, sessionCapabilities: {resume: {}}}, reply: m => m.method === 'session/new' ? {sessionId: 'new'} : m.method === 'session/prompt' ? {stopReason: 'end_turn'} : undefined});
    const d = {ai: {thread: [], model: 'Antigravity · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: true}}}, ai = {...migrateAISettings(old('antigravity', {antigravity: true, claude: false})).ai, effort: 'high', permission: 'confirm', archiveDays: 30, saveFolder: '收件箱/'};
    HOST.aiProviders = () => ({antigravity: ['Antigravity', ['默认']]});
    const ctl = createAIController({view: {root: {ownerDocument: doc, querySelector: () => null}, lower: {data: d, ai: {render(){}}}, frame: {feedback(){}}, frames(){}, registerDomEvent(_, type, f){ if (type === 'click') click = f; }},
      plugin: {settings: {ai}, index: {config: {ai: {askRead: [], noWrite: [], autoWrite: []}}, source: {files: () => []}}, vaultRoot: () => 'X:\\Vault', localStore: {load: () => structuredClone(stored), save(_, v){ stored = structuredClone(v); }}, aiApiKey: () => '', aiModels: () => null, aiProviderInfo: id => resolveProvider(id)},
      provider: {caps: {rewind: false}, create: o => createAcpSession({...o, provider: {...resolveProvider(o.providerId), command: AGENT, args: []}, files: {read: async () => null, write: async () => null}})}});
    const b = {dataset: {ai: 'open', id: 'c1'}, closest: q => q.includes('[data-ai]') ? b : null}, now = () => { const c = stored.find(x => x.id === 'c1'); return [c.sessionId, c.providerId, c.items.filter(x => x.role === 'note').length]; };
    click({target: b}); assert.deepEqual(now(), [null, 'antigravity', 1]);
    for (const text of ['一', '二']) { ctl.send(text, d); await a.until(() => a.sent.filter(m => m.method === 'session/prompt').length === (text === '一' ? 1 : 2), '提示'); await tick(20); } assert.equal(a.killed, false); ctl.close(); assert.equal(a.killed, true, '关掉对话，代理进程也关掉');
    assert.deepEqual(a.sent.map(m => m.method).filter(m => /new|load|resume/.test(m)), ['session/new']); assert.deepEqual(now(), ['new', 'antigravity', 1]);
  }
});

done();
