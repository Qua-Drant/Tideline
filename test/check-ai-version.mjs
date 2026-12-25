// 接入程序的版本提醒：安装命令写明测过的版本；连上后报的版本比测过的旧或新，供应商卡和指引页各提一次，点了“知道了”这一版不再提；
// 程序版本变了，模型清单自动重新读。只提醒，不联网、不安装、不更新。
//   node test/check-ai-version.mjs
// 真的 CompassPlugin、设置页、指引页，加假的代理程序和 DOM 替身；不起进程，不开浏览器。
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import path from 'node:path';

const OBSIDIAN = 'data:text/javascript,' + encodeURIComponent(`export class Plugin { constructor(app, manifest){ this.app = app; this.manifest = manifest; } async loadData(){ return null; } async saveData(){} addSettingTab(){} registerView(){} addRibbonIcon(){} addCommand(){} registerEvent(){} registerInterval(){} }
export class PluginSettingTab {} export class Setting {} export class ItemView {} export class Scope {} export class MarkdownView {} export class TFile {} export class Notice {} export const SecretComponent = null, Platform = {isMacOS: false}; export function parseYaml(){ return null; } export async function requestUrl(){ throw new Error('不联网'); }`);
registerHooks({resolve: (spec, ctx, next) => spec === 'obsidian' ? {url: OBSIDIAN, shortCircuit: true} : next(spec, ctx)});
globalThis.ResizeObserver ??= class { observe(){} disconnect(){} };
const {open} = await import('./idea-page.mjs'), {default: CompassPlugin} = await import('../src/main.ts'), {createSettingsPage} = await import('../src/pages/settings.ts');
const {PRESETS, resolveProvider} = await import('../src/ai/acp.ts'), {compareVersions, versionNotice} = await import('../src/ai/versions.ts');

let n = 0, bad = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log('✓ ' + what); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').join('\n  ')}`); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// —— 一、预设 ——
await ok('预设写明测过的版本，安装命令用最后一个；没测过的家不写', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(PRESETS).map(([id, p]) => [id, p.tested])), {claude: ['0.94.0', '0.119.2'], codex: ['2.2.2'], antigravity: ['1.6.1', '1.6.4'], codebuddy: ['2.191.6'], deepseek: undefined, custom: undefined});
  assert.deepEqual(['claude', 'codex', 'codebuddy'].map(id => PRESETS[id].install), ['npm install -g @agentclientprotocol/claude-agent-acp@0.119.2', 'npm install -g @agentclientprotocol/codex-acp@2.2.2', 'npm install -g @tencent-ai/codebuddy-code@2.191.6']);
  for (const [id, p] of Object.entries(PRESETS)) { for (let i = 1; i < (p.tested?.length ?? 0); i++) assert.ok(compareVersions(p.tested[i - 1], p.tested[i]) < 0, id); if (p.install) assert.ok(p.latestOnly || p.install.endsWith('@' + p.tested.at(-1)), id); }
});
await ok('比较版本：按数字比，预发布的比正式版旧，认不出的不比', () => {
  for (const [a, b, want] of [['0.94.0', '0.119.2', -1], ['0.119.2', '0.119.2', 0], ['v0.119.2', '0.119.2', 0], ['1.10.0', '1.9.9', 1], ['2.2', '2.2.0', 0], ['2.2.2', '2.2', 1], ['1.0.0-rc.1', '1.0.0', -1], ['1.0.0', '1.0.0-rc.1', 1], ['1.0.0-rc.2', '1.0.0-rc.10', -1], ['1.0.0-rc.1', '1.0.0-rc.1.1', -1], ['1.0.0-1', '1.0.0-beta', -1], ['1.0.0-alpha', '1.0.0-beta', -1], ['1.0.0+a', '1.0.0+b', 0]]) assert.equal(Math.sign(compareVersions(a, b)), want, `${a} ${b}`);
  for (const x of ['', 'latest', '1', 'abc 1.2.3', '1.2.x']) assert.equal(compareVersions(x, '1.0.0'), null, x);
});
await ok('提醒：旧的给写明版本的更新命令，新的说还没测过；一样、认不出、没报、没测过的家不提；知道了的不再提', () => {
  const claude = resolveProvider('claude'), of = (v, conf, p = claude) => versionNotice(p, p.name, v, conf), old = of('0.94.0'), newer = of('0.130.0');
  assert.equal(old.kind, 'older'); assert.match(old.text, /有潮线测过的新版 0\.119\.2.*0\.94\.0/); assert.equal(old.command, claude.install); assert.match(old.text, /退出 Obsidian/);
  assert.equal(newer.kind, 'newer'); assert.match(newer.text, /还没测过.*0\.130\.0.*0\.119\.2/); assert.equal(newer.command, '');
  for (const v of ['0.119.2', 'v0.119.2', '', undefined, 'dev']) assert.equal(of(v), null, String(v));
  for (const id of ['deepseek', 'custom']) assert.equal(of('0.0.1', {}, resolveProvider(id)), null, id);
  assert.equal(of('0.94.0', {versionSeen: [old.key]}), null); assert.equal(of('0.100.0', {versionSeen: [old.key]}), null, '新版还是那一个，不再提'); assert.equal(of('0.130.0', {versionSeen: [old.key]}).kind, 'newer');
  assert.equal(of('0.130.0', {versionSeen: [newer.key]}), null); assert.equal(of('0.131.0', {versionSeen: [newer.key]}).kind, 'newer', '又换了一版，再提'); assert.equal(of('0.94.0', {versionSeen: '坏了'}).kind, 'older');
});
await ok('提醒：不能指定版本的写明装的是最新版；自己填了启动命令的写明按原来的办法更新', () => {
  const agy = resolveProvider('antigravity'); assert.match(versionNotice(agy, agy.name, '1.6.1').text, /不能指定版本/); assert.doesNotMatch(versionNotice(resolveProvider('codex'), 'Codex', '2.0.0').text, /不能指定版本/);
  assert.match(versionNotice(resolveProvider('claude', {claude: {command: 'X:/x/claude-agent-acp.cmd'}}), 'Claude Agent', '0.94.0', {command: 'X:/x/claude-agent-acp.cmd'}).text, /自己填的/);
});

// —— 二、版本变了，模型清单自动重新读 ——
// 假的代理程序：agents[命令] 是 {version, models, fail}；calls 记下它收到的请求
const agents = {}, calls = [];
const spawn = command => { const a = agents[command], out = []; let buf = ''; return {stdout: {setEncoding(){}, on(e, f){ if (e === 'data') out.push(f); }}, stderr: {setEncoding(){}, on(){}}, on(){}, kill(){}, stdin: {end(){}, write(c){ buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.id === undefined) continue; calls.push(command + ' ' + m.method);
  const r = m.method === 'initialize' ? {result: {protocolVersion: 1, agentInfo: {name: command, ...(a.version ? {version: a.version} : {})}}} : a.fail ? {error: {code: -32603, message: '出错'}} : {result: {sessionId: 's', configOptions: [{id: 'mode', category: 'mode', currentValue: 'default', options: [{value: 'default'}]}, {id: 'model', category: 'model', currentValue: a.models[0], options: a.models.map(value => ({value, name: value}))}]}};
  setImmediate(() => out.forEach(f => f(JSON.stringify({jsonrpc: '2.0', id: m.id, ...r}) + '\n'))); } }}}; };
const fs = {existsSync: p => /^X:\/bin\//.test(p), readFileSync(){ throw Object.assign(new Error('ENOENT'), {code: 'ENOENT'}); }, readdirSync(){ throw Object.assign(new Error('ENOENT'), {code: 'ENOENT'}); }, lstatSync: () => ({}), realpathSync: Object.assign(p => p, {native: p => p})};
globalThis.window = Object.assign(globalThis.window ?? {}, {require: name => ({fs, path, os: {homedir: () => 'X:/Home'}, child_process: {spawn: (c, args) => c.startsWith('X:/bin/') ? spawn(c.replace(/^X:\/bin\/|\.exe$/g, '')) : {on(){}, kill(){}, args}, execFileSync(){ throw new Error('不找命令'); }}})[name], setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout, setInterval: () => 0, clearInterval(){}, requestAnimationFrame: () => 0});
async function plugin(providers, ai = {}){
  const store = new Map([['tideline-local', {ai: {enabled: true, provider: 'claude', providers: Object.fromEntries(Object.entries(providers).map(([id, x]) => [id, {on: true, command: `X:/bin/${id}.exe`, args: '', apiKeySecret: '', name: '', ...x}])), ...ai}}]]);
  const p = new CompassPlugin({loadLocalStorage: k => structuredClone(store.get(k) ?? null), saveLocalStorage: (k, v) => { store.set(k, structuredClone(v)); }, workspace: {on: () => ({}), onLayoutReady(){}, getLeavesOfType: () => [], getActiveViewOfType: () => null}, vault: {on: () => ({}), getMarkdownFiles: () => [], adapter: {basePath: 'X:/Vault', exists: async () => false}}, metadataCache: {on: () => ({}), offref(){}, getFileCache: () => null}, fileManager: {}}, {id: 'tideline', version: '1.2.0'});
  await p.onload(); calls.length = 0; return Object.assign(p, {kept: id => store.get('tideline-local').ai.providers[id]});
}
const OLD = [{value: 'old', name: 'old'}], asked = id => calls.filter(c => c === `${id} session/new`).length;
await ok('打开指引页只握手：版本和记清单时的一样就不重读，变了（或没记过是哪一版）自动重读一次并记下', async () => {
  agents.claude = {version: '0.94.0', models: ['a', 'b']};
  const p = await plugin({claude: {models: OLD, modelsFrom: '0.94.0'}}); await p.detectAI(); assert.equal(asked('claude'), 0); assert.deepEqual(p.aiModels('claude'), OLD);
  agents.claude.version = '0.119.2'; await p.detectAI(true); assert.equal(asked('claude'), 1); assert.deepEqual(p.kept('claude').models.map(m => m.value), ['a', 'b']); assert.equal(p.kept('claude').modelsFrom, '0.119.2'); assert.equal(p.ai.status.claude.version, '0.119.2');
  await p.detectAI(true); assert.equal(asked('claude'), 1, '同一版不再读');
  const q = await plugin({claude: {models: OLD}}); await q.detectAI(); assert.equal(asked('claude'), 1); assert.equal(q.kept('claude').modelsFrom, '0.119.2');
});
await ok('清单没变也记下是哪一版报的，下次不再读', async () => { agents.claude = {version: '0.119.2', models: ['old']}; const p = await plugin({claude: {models: OLD, modelsFrom: '0.94.0'}}); await p.detectAI(); await p.detectAI(true); assert.equal(asked('claude'), 1); assert.equal(p.kept('claude').modelsFrom, '0.119.2'); });
await ok('重读失败：旧清单留着，下次再读；没读过清单的、它不报版本的，不自动读', async () => {
  agents.claude = {version: '0.119.2', models: ['a'], fail: true}; const p = await plugin({claude: {models: OLD, modelsFrom: '0.94.0'}}); await p.detectAI(); assert.deepEqual(p.aiModels('claude'), OLD); assert.equal(p.kept('claude').modelsFrom, '0.94.0'); assert.equal(p.ai.status.claude.ok, true);
  agents.claude.fail = false; await p.detectAI(true); assert.deepEqual(p.aiModels('claude').map(m => m.value), ['a']);
  agents.codex = {version: '2.2.2', models: ['x']}; agents.codebuddy = {models: ['x']}; const q = await plugin({claude: {on: false}, codex: {}, codebuddy: {models: OLD}}); await q.detectAI(); assert.equal(asked('codex') + asked('codebuddy'), 0);
});
await ok('重读后默认模型不在新清单里：改回“代理默认”', async () => { agents.claude = {version: '0.119.2', models: ['a']}; const p = await plugin({claude: {models: OLD, modelsFrom: '0.94.0', model: 'old'}}); await p.detectAI(); assert.equal(p.kept('claude').model, ''); });

// —— 三、供应商卡和指引页 ——
async function pages(providers, ai){
  const p = await plugin(providers, ai), copied = [], t = await open({extend: x => Object.assign(p, {index: x.index, writer: x.writer, media: x.media, drafts: x.drafts, clock: x.clock})}), {view, root, d, lower} = t;
  Object.defineProperty(globalThis, 'navigator', {value: {clipboard: {writeText: async x => { copied.push(x); }}}, configurable: true}); d.ui.page = 'ai'; const settings = createSettingsPage({view, plugin: p});
  const show = async () => { lower.render('ai', false, 1280, 800); await sleep(30); lower.render('ai', false, 1280, 800); await sleep(5); }; await show();
  const $ = s => root.querySelector(s), tap = async s => { t.fire(typeof s === 'string' ? $(s) : s, 'click'); await sleep(10); };
  return {p, d, $, show, copied, tap, guide: () => $('#ai-migration-notice'), card: id => $(`.settings-view [data-version-notice="${id}"]`), async settings(){ settings.open('guidance'); await sleep(5); }, close: () => t.close()};
}
await ok('比测过的旧：两处都提一次，命令写明版本、可以复制；在指引页点“知道了”，两处都收起，重开也不再提', async () => {
  agents.claude = {version: '0.94.0', models: ['a']}; const t = await pages({claude: {}}), cmd = PRESETS.claude.install; try {
    assert.equal(t.guide().hidden, false); assert.match(t.guide().textContent, /Claude Agent 有潮线测过的新版 0\.119\.2/); assert.ok(t.guide().textContent.includes(cmd)); await t.tap('[data-ai-notice="copy"]'); assert.deepEqual(t.copied, [cmd]);
    await t.settings(); assert.ok(t.card('claude').textContent.includes(cmd)); await t.tap(t.card('claude').querySelectorAll('[data-settings-act]').find(b => b.dataset.settingsAct === 'copy|' + cmd)); assert.deepEqual(t.copied, [cmd, cmd]);
    await t.tap('[data-ai-notice="version"]'); assert.equal(t.guide().hidden, true); await t.settings(); assert.equal(t.card('claude'), null); assert.deepEqual(t.p.kept('claude').versionSeen, ['older:0.119.2']); await t.p.detectAI(true); await t.show(); assert.equal(t.guide().hidden, true);
  } finally { await t.close(); }
});
await ok('比测过的新：写还没测过，没有命令；在供应商卡点“知道了”，指引页也收起；换了新的一版再提', async () => {
  agents.claude = {version: '0.130.0', models: ['a']}; const t = await pages({claude: {}}); try {
    assert.match(t.guide().textContent, /还没测过/); assert.equal(t.$('[data-ai-notice="copy"]'), null); await t.settings(); await t.tap('[data-settings-act="version-seen|claude"]'); assert.equal(t.card('claude'), null); assert.equal(t.guide().hidden, true);
    agents.claude.version = '0.131.0'; await t.p.detectAI(true); await t.show(); assert.match(t.guide().textContent, /0\.131\.0/);
  } finally { await t.close(); }
});
await ok('一样的、没测过的家、AI 助手没开：不提', async () => {
  agents.claude = {version: '0.119.2', models: ['a']}; agents.deepseek = {version: '0.0.1', models: ['a']}; const t = await pages({claude: {}, deepseek: {}}); try { assert.equal(t.guide().hidden, true); await t.settings(); assert.equal(t.$('.settings-view [data-version-notice]'), null); } finally { await t.close(); }
  agents.claude.version = '0.94.0'; const u = await pages({claude: {}}, {enabled: false}); try { assert.equal(u.guide().hidden, true); } finally { await u.close(); }
});
await ok('几家都要提：指引页一次一家，默认的在前；供应商卡各写各的', async () => {
  agents.claude = {version: '0.94.0', models: ['a']}; agents.codex = {version: '2.17.0', models: ['a']}; const t = await pages({claude: {}, codex: {}}, {provider: 'codex'}); try {
    assert.match(t.guide().textContent, /Codex/); assert.doesNotMatch(t.guide().textContent, /Claude/); await t.tap('[data-ai-notice="version"]'); assert.match(t.guide().textContent, /Claude Agent/); await t.settings(); assert.equal(t.card('codex'), null); assert.ok(t.card('claude'));
  } finally { await t.close(); }
});
await ok('关了 Obsidian 才换程序的不用等：开对话时的握手报了新版本，提醒跟着变', async () => {
  agents.claude = {version: '0.94.0', models: ['a']}; const t = await pages({claude: {}}); try {
    assert.equal(t.guide().hidden, false); agents.claude = {version: '0.119.2', models: ['a', 'b']}; const {HOST} = await import('../src/host.ts'); HOST.ai.send('你好', t.d); for (let i = 0; i < 100 && !t.guide().hidden; i++) await sleep(5);
    assert.equal(t.guide().hidden, true); assert.equal(t.p.ai.status.claude.version, '0.119.2'); await sleep(20); assert.equal(t.p.kept('claude').modelsFrom, '0.119.2'); assert.equal(t.p.kept('claude').models.length, 2);
  } finally { await t.close(); }
});
// Claude Agent 完整测过，写“测过”；另外三家只试过连接和切换模式，写“试连过”。改一处（预设里的 connectOnly）就换回来
await ok('只试过连接的三家：提醒写“试连过”，不写“测过”；去掉预设里的 connectOnly 就写“测过”', () => {
  assert.deepEqual(Object.entries(PRESETS).filter(([, p]) => p.connectOnly).map(([id]) => id), ['codex', 'antigravity', 'codebuddy']);
  for (const id of ['codex', 'antigravity', 'codebuddy']) { const p = resolveProvider(id), v = p.tested.at(-1); for (const [now, said] of [['0.0.1', `有潮线试连过的新版 ${v}`], ['99.0.0', `潮线还没试连过 ${p.name} 的这一版（99.0.0），试连过的是 ${v}`]]) {
    const {text} = versionNotice(p, p.name, now); assert.ok(text.includes(said), text); assert.doesNotMatch(text, /测过/); assert.equal(versionNotice({...p, connectOnly: undefined}, p.name, now).text, text.replaceAll('试连过', '测过')); } }
  for (const now of ['0.94.0', '0.130.0']) assert.doesNotMatch(versionNotice(resolveProvider('claude'), 'Claude Agent', now).text, /试连/);
});
await ok('开关关掉的那家：供应商卡也不提；再打开照样提', async () => {
  agents.claude = {version: '0.94.0', models: ['a']}; agents.codex = {version: '2.0.0', models: ['a']}; const t = await pages({claude: {}, codex: {}}), on = async (id, v) => { t.p.settings.ai.providers[id].on = v; await t.settings(); await t.show(); }; try {
    await t.settings(); assert.ok(t.card('claude') && t.card('codex')); await on('claude', false); assert.ok(!t.card('claude'), 'Claude 关了还在提'); assert.ok(t.card('codex')); assert.match(t.guide().textContent, /Codex/); assert.doesNotMatch(t.guide().textContent, /Claude/);
    await on('codex', false); assert.ok(!t.card('codex'), 'Codex 关了还在提'); assert.equal(t.guide().hidden, true); await on('claude', true); assert.ok(t.card('claude')); assert.equal(t.guide().hidden, false);
  } finally { await t.close(); }
});
await ok('安装一栏写明是测过的哪一版；不能指定版本的、没有报版本号的，照实写', async () => {
  agents.codebuddy = {models: ['a']}; agents.antigravity = {version: '1.6.4', models: ['a']}; const t = await pages({claude: {on: false}, codebuddy: {}, antigravity: {}}, {provider: 'codebuddy'}), ONLY = '，只试过连接和切换模式，没有试过完整对话'; try {
    await t.settings(); await t.tap('[data-settings-act="card|codebuddy"]'); assert.ok(t.$('.settings-view').textContent.includes(`2.191.6 是潮线试连过的版本${ONLY}。它没有报自己的版本号`)); await t.tap('[data-settings-act="card|antigravity"]'); assert.ok(t.$('.settings-view').textContent.includes(`不能指定版本；潮线试连过的是 1.6.4${ONLY}`));
    await t.tap('[data-settings-act="card|claude"]'); const own = t.$('.settings-view').textContent; assert.ok(own.includes('0.119.2 是潮线测过的版本')); assert.ok(!own.includes('没有试过完整对话'));
  } finally { await t.close(); }
});
await ok('提醒只用握手报的版本：源码里不联网、不运行安装命令', () => {
  for (const f of ['src/ai/versions.ts', 'src/pages/ai.ts', 'src/ai/acp.ts']) assert.doesNotMatch(readFileSync(f, 'utf8'), /\bfetch\(|requestUrl|XMLHttpRequest|spawn\([^)]*(npm|install)/, f);
});

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0; process.exit();
