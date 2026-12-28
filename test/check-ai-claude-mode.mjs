// Claude 的权限模式固定在 default：开对话、每次发话前都切一次并核对，中途变了就切回，切不成就停下；其他代理只切一次，没切成就提醒。
// 各种工具在三档权限下该放行、该问、该拒绝，逐个对照一张表；使用者自己写的同名子代理先问。
//   node test/check-ai-claude-mode.mjs
import assert from 'node:assert/strict';
import realFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {PRESETS} from '../src/ai/acp.ts';
import {AGENT, checks, connect, fakeFs, machine, slash, tick} from './ai-agent.mjs';

const {ok, done} = checks(); machine.speed = 100; // 等代理回应的时限缩到百分之一
delete process.env.CLAUDE_CONFIG_DIR;
const DISK = new Map(), fail = code => Object.assign(new Error(code), {code});
const look = p => { const x = DISK.get(slash(p)); if (x instanceof Error) throw x; if (x === undefined) throw fail('ENOENT'); return x; };
const readdirSync = p => { const at = slash(p) + '/', under = [...DISK].filter(([k]) => k.startsWith(at)); if (DISK.get(slash(p)) instanceof Error) look(p); if (!under.length) throw fail('ENOENT');
  return [...new Set(under.map(([k]) => k.slice(at.length).split('/')[0]))].map(name => { const file = DISK.has(at + name); return {name, isDirectory: () => !file, isSymbolicLink: () => false}; }); };
const openSync = p => ({bytes: new TextEncoder().encode(look(p)), at: 0}), readSync = (fd, into, offset, length) => { const part = fd.bytes.subarray(fd.at, fd.at + length); into.set(part, offset); fd.at += part.length; return part.length; };
machine.fs = fakeFs(p => p, {existsSync: p => p === AGENT || [...DISK.keys()].some(k => k === slash(p) || k.startsWith(slash(p) + '/')), readFileSync: look, openSync, readSync, closeSync(){}, readdirSync, statSync: look});
const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
// set 决定代理怎么回应切换；configs / legacy 是它报不报配置项、是不是只有旧接口；gate 让卡片等着
async function open({id = 'claude', start = 'default', set, configs = true, legacy = false, modes = MODES, gate, ...rest} = {}){
  const asks = [], prompts = []; let seq = 0, answer = 'deny', a;
  const more = c => ({mode: start, asks, prompts, gate,
    configs: (now = c.mode) => [{id: 'mode', category: 'mode', currentValue: now, options: modes.map(value => ({value, name: value}))}, {id: 'model', category: 'model', currentValue: 'opus', options: [{value: 'opus', name: 'Opus'}, {value: 'haiku', name: 'Haiku'}]}],
    say(now){ c.mode = now; c.notify({sessionUpdate: 'current_mode_update', currentModeId: now}); if (!legacy) c.notify({sessionUpdate: 'config_option_update', configOptions: c.configs()}); },
    methods: () => c.sent.map(m => m.method + (m.params?.configId === 'mode' || m.method === 'session/set_mode' ? ':' + (m.params.value ?? m.params.modeId) : m.params?.configId ? ':' + m.params.configId : '')),
    // 发一次权限请求，返回回给代理的选项（回“取消”或没有回应时为 null）、是否出了卡片。more 并进请求，kind 是代理说的类别
    async use(tool, rawInput = {}, {reply = 'deny', kind = 'other', call, more} = {}){ answer = reply; const before = asks.length, at = {_meta: {claudeCode: {toolName: tool}}, toolCallId: 't' + ++seq, kind, title: tool};
      c.notify({sessionUpdate: 'tool_call', ...at, rawInput: {}}); c.notify({sessionUpdate: 'tool_call_update', ...at, rawInput, ...call}); const option = await c.permit({...at, name: tool, rawInput, ...more}); return {asked: asks.length > before, option, card: asks[before]}; }});
  return connect({id, ask: async q => { asks.push(q); await a.gate; return answer; }, ...rest, reply(m, c){
    a ??= Object.assign(c, more(c));
    if (/^session\/(new|resume|load)$/.test(m.method)) return {sessionId: 's', ...(legacy ? {modes: {currentModeId: a.mode, availableModes: modes.map(id => ({id, name: id}))}} : configs ? {configOptions: a.configs()} : {})};
    if (m.method === 'session/set_config_option' && m.params.configId === 'mode' || m.method === 'session/set_mode') { const want = m.params.value ?? m.params.modeId; if (set) return set(want, a); a.say(want); return legacy ? {} : {configOptions: a.configs()}; }
    if (m.method === 'session/set_config_option') return a.setModel ? a.setModel(m.params.value) : {configOptions: a.configs()};
    if (m.method === 'session/prompt') return new Promise((done, no) => prompts.push({text: m.params.prompt[0].text, end: () => done({stopReason: 'end_turn'}), fail: () => no(new Error('断了'))}));
  }});
}
const SET = 'session/set_config_option:default';
const stopped = async (a, why, prompts) => { await a.until(() => a.events.some(e => e.type === 'closed'), '停下'); await tick(20);
  const errors = a.events.filter(e => e.type === 'error'); assert.equal(errors.length, 1, JSON.stringify(a.events)); assert.equal(errors[0].code, 'MODE'); assert.match(errors[0].message, why); assert.ok(errors[0].message.length <= 300);
  assert.equal(a.events.filter(e => e.type === 'closed').length, 1); assert.ok(a.killed, '代理程序没有关'); assert.equal(a.methods().filter(m => m === 'session/prompt').length, prompts); };

// —— 一、模式固定在 default ——
for (const start of MODES) for (const [what, opt, method] of [['新开', {}, 'session/new'], ['续用', {resume: 'old', caps: {sessionCapabilities: {resume: {}}}}, 'session/resume'], ['载入', {resume: 'old', caps: {loadSession: true}}, 'session/load']])
  await ok(`${what}对话，一开始是 ${start}：切到 default，核对过才算开成`, async () => {
    const a = await open({start, ...opt}); assert.deepEqual(a.methods(), ['initialize', method, SET]); assert.equal(a.mode, 'default');
    a.session.send('你好'); await a.until(() => a.prompts.length, '提示'); assert.deepEqual(a.methods().slice(3), [SET, 'session/prompt'], '发话前再切一次');
  });
await ok('换模型、换思考强度之后再切；换模型时模式跟着变了也算', async () => {
  const a = await open({model: 'haiku'}); assert.deepEqual(a.methods().slice(2), ['session/set_config_option:model', SET]);
  a.setModel = () => { a.mode = 'auto'; return {configOptions: a.configs()}; }; await a.session.setModel('opus'); await a.until(() => a.mode === 'default', '切回');
});
await ok('只报 modes、没有配置项的代理：用 set_mode 切，等它的通知确认', async () => {
  const a = await open({legacy: true, start: 'auto'}); assert.deepEqual(a.methods().slice(2), ['session/set_mode:default']);
  a.session.send('你好'); await a.until(() => a.prompts.length, '提示');
});
const FAILS = [
  ['它拒绝切换', {set: async () => { throw new Error('mode not allowed'); }}, /mode not allowed/],
  ['它一直不回应', {set: () => new Promise(() => {})}, /没有回应/],
  ['它说切了，报的仍是 auto', {start: 'auto', set: async (_, a) => ({configOptions: a.configs()})}, /“auto”/],
  ['它回应了，没有说现在是什么模式', {start: 'auto', set: async () => ({})}, /“auto”/],
  ['它没有 default 这个模式', {start: 'auto', modes: ['auto', 'plan']}, /没有这个模式/],
  ['它什么模式都不报', {configs: false}, /没有说明/],
  ['只报 modes 的，切了没有说', {legacy: true, start: 'auto', set: async () => ({})}, /“auto”/],
  ['回应说是 default，紧跟着又通知说不是', {start: 'auto', set: async (_, a) => { setImmediate(() => a.notify({sessionUpdate: 'current_mode_update', currentModeId: 'auto'})); a.notify({sessionUpdate: 'current_mode_update', currentModeId: 'auto'}); return {configOptions: a.configs('default')}; }}, /“auto”|一再/],
];
for (const [what, opt, why] of FAILS) await ok(`开对话时${what}：不开成，不发提示`, async () => {
  const a = await open({...opt, expect: 'error'}); a.session.send('你好'); await stopped(a, why, 0); assert.ok(!a.events.some(e => e.type === 'init'));
});
await ok('对话开成以后，下一次发话前切不成：这句不发，停下', async () => {
  let fail = false; const a = await open({set: async (want, a) => { if (fail) throw new Error('busy'); a.say(want); return {configOptions: a.configs()}; }});
  a.session.send('一'); await a.until(() => a.prompts.length === 1, '第一句'); a.prompts[0].end(); await a.until(() => a.events.some(e => e.type === 'result'), '第一轮结束');
  fail = true; a.session.send('二'); await stopped(a, /busy/, 1);
});
await ok('回答到一半关掉对话：之后到的文字、工具和结果都不再报；没关的照常报', async () => {
  const chunk = text => ({sessionUpdate: 'agent_message_chunk', content: {type: 'text', text}});
  for (const shut of [true, false]) for (const refuse of [false, true]) {
    const a = await open(); a.session.send('一'); await a.until(() => a.prompts.length, '提示'); a.notify(chunk('答到')); a.notify(chunk('一半')); await a.until(() => a.events.filter(e => e.type === 'delta').length === 2, '文字');
    machine.child.kill = () => {}; const before = a.events.length; if (shut) { void a.session.interrupt(); a.session.close(); } // 代理程序退出之前，还有话在路上
    a.notify(chunk('迟到')); a.notify({sessionUpdate: 'tool_call', toolCallId: 't9', kind: 'read', title: '读', rawInput: {}}); a.notify({sessionUpdate: 'tool_call_update', toolCallId: 't9', status: 'completed'}); if (refuse) a.prompts[0].fail(); else a.prompts[0].end(); await tick(30);
    assert.deepEqual(a.events.slice(before).map(e => e.type + (e.text ? '：' + e.text : '')), shut ? [] : ['delta：迟到', 'text：答到一半迟到', 'tool', 'tool-done', 'result']);
  }
});
await ok('切换的时候点了停下：这句不发，对话还在，下一句照常', async () => {
  const a = await open(); a.session.send('一'); void a.session.interrupt(); await a.until(() => a.events.some(e => e.type === 'result'), '结束'); assert.equal(a.prompts.length, 0); assert.equal(a.events.at(-1).error, '已停下');
  a.session.send('二'); await a.until(() => a.prompts.length === 1, '第二句'); assert.equal(a.prompts[0].text, '二');
});
await ok('自己关掉对话时，等着的切换不再报错', async () => {
  let hang = false; const a = await open({set: async (want, a) => { if (hang) return new Promise(() => {}); a.say(want); return {configOptions: a.configs()}; }});
  hang = true; a.session.send('一'); await tick(20); a.session.close(); await tick(300); assert.ok(!a.events.some(e => e.type === 'error'), JSON.stringify(a.events)); assert.equal(a.prompts.length, 0);
});
for (const [what, reply] of [['配置里少了模式这一项', a => ({configOptions: a.configs().slice(1)})], ['配置是空的', () => ({configOptions: []})], ['没有配置', () => ({})], ['什么也没有', () => null]]) {
  const later = say => open({set: async (want, a) => { if (!a.drop) { a.say(want); return {configOptions: a.configs()}; } say?.(want, a); return reply(a); }}).then(a => { a.drop = true; return a; });
  await ok(`开对话时切成了，发话前再切，回应里${what}：不沿用上一次的结果，这句不发`, async () => { const a = await later(); a.session.send('你好'); await stopped(a, /没有说/, 0); });
  await ok(`回应里${what}，但随后的通知说是 default：算切成`, async () => { const a = await later((want, a) => { setTimeout(() => a.say(want), 5); }); a.session.send('你好'); await a.until(() => a.prompts.length, '提示'); assert.ok(!a.killed); });
}
const talking = async opt => { const a = await open(opt); a.session.send('一'); await a.until(() => a.prompts.length === 1, '提示'); return a; };
for (const now of MODES.slice(1)) await ok(`回答到一半模式变成 ${now}：切回 default，这一轮接着走`, async () => {
  const a = await talking(), before = a.methods().length; a.say(now); await a.until(() => a.mode === 'default', '切回'); await tick(20);
  assert.deepEqual([...new Set(a.methods().slice(before))], [SET]); a.prompts[0].end(); await a.until(() => a.events.some(e => e.type === 'result' && e.ok), '这一轮结束');
});
await ok('变了以后来的权限请求，等切回了才回答', async () => {
  let go; const gate = new Promise(r => { go = r; }); let held = false;
  const a = await talking({set: async (want, a) => { if (held) await gate; a.say(want); return {configOptions: a.configs()}; }}); held = true; a.say('acceptEdits');
  let done = null; void a.use('Write', {file_path: '收件箱/a.md', content: 'x'}, {reply: 'once', kind: 'edit'}).then(r => { done = r; }); await tick(60); assert.equal(done, null, '还没切回就回答了'); assert.equal(a.asks.length, 0);
  go(); await a.until(() => done, '回答'); assert.deepEqual([done.option, a.mode], ['once', 'default']);
});
await ok('切不回来：停下，等着的权限请求不同意', async () => {
  let stuck = false; const a = await talking({set: async (want, a) => { if (stuck) { await tick(30); throw new Error('no'); } a.say(want); return {configOptions: a.configs()}; }}); stuck = true; a.say('bypassPermissions');
  let done = null; void a.use('Write', {file_path: '收件箱/a.md', content: 'x'}, {reply: 'once', kind: 'edit'}).then(r => { done = r; }); await stopped(a, /no/, 1); assert.equal(done?.option ?? null, null); assert.equal(a.asks.length, 0); assert.ok(a.methods().includes('session/cancel'));
});
await ok('一轮里一再变成别的模式：停下；下一轮重新数', async () => {
  const a = await talking(); for (let i = 0; i < 3; i++) { a.say('auto'); await a.until(() => a.mode === 'default', '切回'); await tick(10); }
  a.prompts[0].end(); await a.until(() => a.events.some(e => e.type === 'result'), '第一轮结束'); a.session.send('二'); await a.until(() => a.prompts.length === 2, '第二句');
  for (let i = 0; i < 4 && !a.killed; i++) { a.say('auto'); await tick(30); } await stopped(a, /一再/, 2);
});
const opened = () => { let press; const gate = new Promise(r => { press = r; }); return {gate, press}; };
await ok('卡片开着时模式变了：点了允许，等切回了才同意', async () => {
  let go, held = false; const back = new Promise(r => { go = r; }), {gate, press} = opened();
  const a = await talking({gate, set: async (want, a) => { if (held) await back; a.say(want); return {configOptions: a.configs()}; }});
  let done = null; void a.use('Write', {file_path: '想法/a.md', content: 'x'}, {reply: 'once', kind: 'edit'}).then(r => { done = r; }); await a.until(() => a.asks.length, '卡片'); held = true; a.say('acceptEdits'); await tick(10);
  press(); await tick(60); assert.equal(done, null, '还没切回就同意了'); go(); await a.until(() => done, '回答'); assert.deepEqual([done.option, a.mode], ['once', 'default']);
});
await ok('卡片开着时模式变了又切不回：点了允许也不同意，停下', async () => {
  let stuck = false; const {gate, press} = opened(), a = await talking({gate, set: async (want, a) => { if (stuck) { await tick(40); throw new Error('no'); } a.say(want); return {configOptions: a.configs()}; }});
  let done = null; void a.use('Write', {file_path: '想法/a.md', content: 'x'}, {reply: 'once', kind: 'edit'}).then(r => { done = r; }); await a.until(() => a.asks.length, '卡片'); stuck = true; a.say('auto'); await tick(5); press();
  await stopped(a, /no/, 1); assert.equal(done?.option ?? null, null);
});
const chunk = text => ({sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: {type: 'text', text}}), results = a => a.events.filter(e => e.type === 'result');
const flip = async (a, times) => { for (let i = 0; i < times; i++) { a.say('auto'); await a.until(() => a.mode === 'default', '切回'); await tick(10); } };
await ok('连发两句：第二句不把第一句已经变过的次数清零', async () => {
  const a = await talking(); await flip(a, 3); a.session.send('二'); await a.until(() => a.prompts.length === 2, '第二句'); a.say('auto'); await stopped(a, /一再/, 2);
});
await ok('连发两句：第一句变过的次数不算到第二句头上', async () => {
  const a = await talking(); await flip(a, 3); a.session.send('二'); await a.until(() => a.prompts.length === 2, '第二句'); a.prompts[0].end(); await a.until(() => results(a).length, '第一句结束');
  await flip(a, 3); assert.ok(!a.killed); a.say('auto'); await stopped(a, /一再/, 2);
});
await ok('连发两句，第一句先答完：第二句还在答的时候切不回来，照“已经停下”报错', async () => {
  let stuck = false; const a = await talking({set: async (want, a) => { if (stuck) throw new Error('no'); a.say(want); return {configOptions: a.configs()}; }}); a.session.send('二'); await a.until(() => a.prompts.length === 2, '第二句');
  a.prompts[0].end(); await a.until(() => results(a).length, '第一句结束'); stuck = true; a.say('auto'); await stopped(a, /已经停下/, 2);
});
await ok('连发两句：每一句的结束写明是哪一句；先答的那句的文字不丢', async () => {
  const a = await open(), one = a.session.send('一'); await a.until(() => a.prompts.length === 1, '第一句'); a.notify(chunk('第一句的回答')); await a.until(() => a.events.some(e => e.type === 'delta'), '文字');
  const two = a.session.send('二'); await a.until(() => a.prompts.length === 2, '第二句'); a.prompts[0].end(); await a.until(() => results(a).length === 1, '第一句结束'); a.prompts[1].end(); await a.until(() => results(a).length === 2, '第二句结束');
  assert.deepEqual(results(a).map(e => e.uuid), [one, two]); assert.equal(a.events.filter(e => e.type === 'text').map(e => e.text).join(''), '第一句的回答');
});
await ok('切换的时候点了停下，紧接着发第二句：停下的只是第一句', async () => {
  const a = await open(), one = a.session.send('一'); void a.session.interrupt(); a.session.send('二'); await a.until(() => a.prompts.length === 1, '第二句'); assert.equal(a.prompts[0].text, '二'); assert.deepEqual(results(a).map(e => [e.uuid, e.error]), [[one, '已停下']]);
});

// —— 二、其他代理 ——
for (const [id, want] of [['codex', 'read-only'], ['antigravity', 'default'], ['codebuddy', 'default']]) await ok(`${PRESETS[id].name}：照旧，只在开对话时切一次；发话前、中途都不再切`, async () => {
  const modes = ['read-only', 'default', 'auto'];
  for (const [opt, tried] of [[{}, 'session/set_config_option:' + want], [{set: async () => { throw new Error('no'); }}, 'session/set_config_option:' + want], [{legacy: true, set: async () => { throw new Error('no'); }}, 'session/set_mode:' + want], [{configs: false}, null], [{modes: ['auto']}, null]]) {
    const a = await open({id, start: 'auto', modes, ...opt}); assert.deepEqual(a.methods(), ['initialize', 'session/new', ...(tried ? [tried] : [])]);
    a.session.send('你好'); await a.until(() => a.prompts.length, '提示'); a.say('auto'); await tick(20); assert.deepEqual(a.methods().slice(tried ? 3 : 2), ['session/prompt']); assert.ok(!a.events.some(e => e.type === 'error'));
  }
});
const modesSaid = a => a.events.filter(e => e.type === 'mode').map(e => e.asks);
for (const [id, want] of [['codex', 'read-only'], ['antigravity', 'default'], ['codebuddy', 'default']]) {
  const modes = ['read-only', 'default', 'auto'], base = {id, start: 'auto', modes};
  await ok(`${PRESETS[id].name}：切成了，不提醒`, async () => { for (const more of [{}, {legacy: true}]) { const a = await open({...base, ...more}); a.session.send('你好'); await a.until(() => a.prompts.length, '提示'); await tick(60); assert.deepEqual(modesSaid(a), [true], JSON.stringify(more)); } });
  for (const [what, opt] of [['拒绝切换', {set: async () => { throw new Error('no'); }}], ['一直不回应', {set: () => new Promise((_, no) => { setTimeout(() => no(new Error('late')), 30); })}], ['什么模式都不报', {configs: false}], ['说切了，报的仍是 auto', {set: async (_, a) => ({configOptions: a.configs()})}],
    ['回应里没有说现在是什么模式', {set: async () => ({})}], ['旧接口切了没有说', {legacy: true, set: async () => ({})}]]) await ok(`${PRESETS[id].name}，开对话时${what}：照常开始，提醒`, async () => {
      const a = await open({...base, ...opt}); a.session.send('你好'); await a.until(() => a.prompts.length, '提示'); await a.until(() => modesSaid(a).length, '提醒'); await tick(40);
      assert.deepEqual(modesSaid(a), [false]); assert.ok(!a.killed && !a.events.some(e => e.type === 'error' || e.type === 'closed'));
    });
  await ok(`${PRESETS[id].name}：中途离开了这个模式就提醒，回来了就收起；换模型时跟着变了也算`, async () => {
    const a = await open(base); a.session.send('你好'); await a.until(() => a.prompts.length, '提示'); a.say('auto'); await tick(20); a.say('auto'); await tick(20); a.say(want); await tick(20); assert.deepEqual(modesSaid(a), [true, false, true]);
    a.setModel = () => { a.mode = 'auto'; return {configOptions: a.configs()}; }; await a.session.setModel('haiku'); await tick(20); assert.deepEqual(modesSaid(a), [true, false, true, false]); assert.ok(!a.killed);
  });
  await ok(`${PRESETS[id].name}：没切成时，放行和询问照旧`, async () => { const a = await open({...base, set: async () => { throw new Error('no'); }}), b = await open(base);
    for (const [t, i, kind] of [['Write', {file_path: '想法/a.md', content: 'x'}, 'edit'], ['Write', {file_path: '潮线/配置.md', content: 'x'}, 'edit'], ['Read', {file_path: '日记/a.md'}, 'read'], ['Bash', {command: 'ls'}, 'execute']]) { const [x, y] = [await a.use(t, i, {kind}), await b.use(t, i, {kind})]; assert.deepEqual([x.asked, x.option], [y.asked, y.option], t); } });
}
for (const id of ['claude', 'deepseek', 'custom']) await ok(`${PRESETS[id].name}：没有这种提醒`, async () => { const a = await open({id, start: 'auto'}); a.say('auto'); await tick(40); assert.deepEqual(modesSaid(a), []); });
for (const id of ['deepseek', 'custom']) await ok(`${PRESETS[id].name}：不切模式`, async () => { const a = await open({id, start: 'auto'}); assert.deepEqual(a.methods(), ['initialize', 'session/new']); });

// —— 三、各种工具在三档权限下的结果 ——
const YES = 'yes', CARD = 'card', NO = 'no', word = r => r.asked ? CARD : r.option === 'once' ? YES : r.option === 'no' ? NO : '没有回答';
const rulesOf = a => a.sent.find(m => m.method === 'session/new').params._meta.claudeCode.options.settings.permissions;
await ok('规则：没有列到的工具也先问；改文件的几种工具都先问，“不能改”的名单对它们都拒绝；不进计划模式', async () => {
  const {ask, deny} = rulesOf(await open());
  for (const t of ['*', 'Read(./**)', 'Grep', 'Glob', 'Bash', 'PowerShell', 'Monitor', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']) assert.ok(ask.includes(t), t);
  for (const t of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) for (const f of ['./.obsidian/**', './潮线/配置.md']) assert.ok(deny.includes(`${t}(${f})`), `${t}(${f})`);
  for (const t of ['EnterPlanMode', 'ExitPlanMode']) assert.ok(deny.includes(t), t);
});
await ok('发给 Claude 的会话说明：只写仓库里有的潮线文件夹，使用者自己的文件夹名、“读取前先问”和“不能改”的名单都不写进去', async () => {
  for (const p of ['想法', '任务', '私人文件夹']) DISK.set(`X:/Vault/${p}/a.md`, '');
  const a = await open({lists: {askRead: ['日记/', '私人文件夹/'], noWrite: ['.obsidian/', '潮线/配置.md', '项目/保密合同.md'], autoWrite: ['收件箱/']}}); DISK.clear();
  const said = a.sent.find(m => m.method === 'session/new').params._meta.systemPrompt.append; for (const x of ['想法', '任务']) assert.ok(said.includes(x), x);
  for (const x of ['私人文件夹', '保密合同', '日记', '收件箱', '.obsidian', '配置.md', '文献']) assert.ok(!said.includes(x), x);
});
const V = 'X:\\Vault\\';
const TOOLS = [
  ['Read', {file_path: V + '想法\\a.md'}, 'read', [YES, YES, YES]], ['Read', {file_path: V + '日记\\a.md'}, 'read', [CARD, CARD, CARD]], ['Read', {file_path: 'Y:\\外面\\a.md'}, 'read', [CARD, CARD, CARD]],
  ['Grep', {pattern: '潮'}, 'search', [CARD, CARD, CARD]], ['Grep', {pattern: '潮', path: V + '想法'}, 'search', [YES, YES, YES]], ['Glob', {pattern: '想法/*.md'}, 'search', [YES, YES, YES]], ['Glob', {pattern: '**/*.md'}, 'search', [CARD, CARD, CARD]],
  ...['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].flatMap(t => { const k = t === 'NotebookEdit' ? 'notebook_path' : 'file_path', kind = t === 'NotebookEdit' ? 'other' : 'edit';
    return [['想法\\a.md', [NO, CARD, CARD]], ['日记\\a.md', [NO, CARD, CARD]], ['收件箱\\a.md', [NO, CARD, YES]], ['潮线\\配置.md', [NO, NO, NO]], ['.obsidian\\a.json', [NO, NO, NO]]].map(([p, want]) => [t, {[k]: V + p}, kind, want]).concat([[t, {[k]: 'Y:\\外面\\a.md'}, kind, [NO, NO, NO]]]); }),
  ['Bash', {command: 'ls'}, 'execute', [NO, CARD, CARD]], ['Bash', {command: 'ls', run_in_background: true}, 'execute', [NO, CARD, CARD]], ['PowerShell', {command: 'ls'}, 'execute', [NO, CARD, CARD]],
  ['Monitor', {description: 'x', command: 'ls'}, 'other', [NO, CARD, CARD]], ['Monitor', {description: 'x', ws: {url: 'ws://example.org'}}, 'other', [NO, CARD, CARD]], ['REPL', {code: '1'}, 'other', [NO, CARD, CARD]],
  // 只影响这段对话自己
  ...[['TodoWrite', {todos: [{content: '一', status: 'pending', activeForm: '一'}]}, 'think'], ['TaskCreate', {subject: '一', description: '一'}], ['TaskGet', {taskId: '1'}], ['TaskList'], ['TaskUpdate', {taskId: '1', status: 'completed'}], ['TaskOutput', {task_id: '1'}], ['TaskStop', {task_id: '1'}], ['BashOutput', {bash_id: '1'}], ['KillShell', {shell_id: '1'}],
    ['ToolSearch', {query: 'x'}], ['ToolSearch', {query: 'x'}, 'search'], ['ListAgents'], ['ReportFindings', {findings: [{file: 'a.md', summary: 'x'}]}], ['CronList'], ['WaitForMcpServers'], ['RefreshMcpTools'], ['SubagentHandback'], ['StructuredOutput', {x: 1}],
    ['Agent', {description: 'x', prompt: 'x', run_in_background: false}, 'think'], ['Agent', {description: 'x', prompt: 'x', subagent_type: 'Explore', model: 'haiku'}, 'think'], ['Task', {description: 'x', prompt: 'x', subagent_type: 'general-purpose'}, 'think']].map(([t, i = {}, k = 'other']) => [t, i, k, [YES, YES, YES]]),
  // 会在仓库里留下东西
  ...[['EnterWorktree', {name: 'x'}], ['ExitWorktree', {action: 'keep'}], ['CronCreate', {cron: '0 0 1 1 *', prompt: 'x'}], ['CronDelete', {id: 'x'}], ['Agent', {description: 'x', prompt: 'x', isolation: 'worktree'}, 'think']].map(([t, i = {}, k = 'other']) => [t, i, k, [NO, CARD, CARD]]),
  ['EnterPlanMode', {}, 'other', [NO, NO, NO]], ['ExitPlanMode', {plan: 'x'}, 'switch_mode', [NO, NO, NO]],
  // 联网、发到别处、另起一件事，或者不认得的
  ...[['WebFetch', {url: 'https://example.org', prompt: 'x'}, 'fetch'], ['WebSearch', {query: 'x'}, 'fetch'], ['Skill', {skill: 'x'}], ['Skill', {skill: 'x'}, 'read'], ['Agent', {description: 'x', prompt: 'x', subagent_type: 'my-agent'}, 'think'], ['Agent', {description: 'x', prompt: 'x', isolation: 'remote'}, 'think', [NO, CARD, CARD]], ['Agent', {description: 'x', prompt: 'x', cwd: 'Y:\\外面'}, 'think'],
    ['Workflow', {script: 'x'}], ['ScheduleWakeup', {delaySeconds: 60, prompt: 'x', reason: 'x'}], ['SendMessage', {to: 'x', message: 'x'}], ['ListMcpResourcesTool'], ['ReadMcpResourceTool', {server: 'x', uri: 'x'}], ['ReadMcpResourceDirTool', {server: 'x', uri: 'x'}], ['mcp__x__look', {path: '想法'}], ['Artifact', {action: 'list'}], ['AskUserQuestion', {questions: []}], ['LSP', {operation: 'hover', filePath: '想法/a.md'}],
    ['PushNotification', {message: 'x'}], ['RemoteTrigger', {action: 'list'}], ['SendUserFile', {files: ['想法/a.md']}], ['Projects'], ['SlashCommand', {command: '/x'}, 'other', [CARD, CARD, CARD]], ['没见过的工具', {x: 1}], ['没见过的工具', {file: '想法/a.md'}, 'read']].map(([t, i = {}, k = 'other', want = [CARD, CARD, CARD]]) => [t, i, k, want]),
];
for (const [k, mode] of ['read', 'confirm', 'auto'].entries()) await ok(`${TOOLS.length} 种用法，${['只读', '改前确认', '自动接受改动'][k]}：结果和表上一样`, async () => {
  const a = await open({mode}), wrong = []; for (const [tool, input, kind, want] of TOOLS) { const got = word(await a.use(tool, input, {kind})); if (got !== want[k]) wrong.push(`${tool} ${JSON.stringify(input)}：应 ${want[k]}，得 ${got}`); }
  assert.deepEqual(wrong, []);
});
await ok('只影响对话自己的工具，通知里另说了要改文件、运行命令的：不直接放行', async () => {
  const a = await open(); for (const call of [{kind: 'edit'}, {kind: 'execute'}, {content: [{type: 'diff', path: '想法/a.md', oldText: 'a', newText: 'b'}]}]) assert.notEqual(word(await a.use('TodoWrite', {todos: []}, {call})), YES, JSON.stringify(call));
});
await ok('会在仓库里留下东西的，卡片写明后果；其余的写明是哪个工具', async () => {
  const a = await open(); for (const [t, i, why] of [['EnterWorktree', {}, /复制/], ['Agent', {description: 'x', prompt: 'x', isolation: 'worktree'}, /复制/], ['CronCreate', {}, /\.claude/], ['Skill', {skill: 'x'}, /./], ['WebFetch', {url: 'https://example.org'}, /./]]) { const {card} = await a.use(t, i); assert.match(card.reason, why); assert.equal(card.policy.kind, 'other'); assert.equal(card.tool, t); }
});
await ok('Grep 的 file_path、Write 的 path / file_text / file_content、Edit 的 path / old_str / new_str：和正名同样判断，卡片也一样', async () => {
  for (const mode of ['read', 'confirm', 'auto']) { const a = await open({mode}), told = async (tool, said, real, kind) => { const r = await a.use(tool, said, {kind, more: {rawInput: real}}); return [word(r), r.card?.reason, r.card?.policy.folders, r.card?.policy.paths, r.card?.input]; };
    for (const p of ['想法', '日记', '.', 'Y:\\外面']) assert.deepEqual(await told('Grep', {pattern: 'x', file_path: p}, {pattern: 'x', path: p}, 'search'), await told('Grep', {pattern: 'x', path: p}, {pattern: 'x', path: p}, 'search'), `${mode} Grep ${p}`);
    for (const p of ['想法/a.md', '收件箱/a.md', '潮线/配置.md', 'Y:\\外面\\a.md']) {
      const w = {file_path: p, content: '新'}, e = {file_path: p, old_string: '旧', new_string: '新'};
      for (const said of [{path: p, content: '新'}, {file_path: p, file_text: '新'}, {path: p, file_content: '新'}]) for (const real of [said, w]) assert.deepEqual(await told('Write', said, real, 'edit'), await told('Write', w, w, 'edit'), `${mode} Write ${JSON.stringify(said)}`);
      for (const real of [{path: p, old_str: '旧', new_str: '新'}, e]) assert.deepEqual(await told('Edit', {path: p, old_str: '旧', new_str: '新'}, real, 'edit'), await told('Edit', e, e, 'edit'), `${mode} Edit ${p}`);
    } }
});
await ok('通知里没有工具名：用同一个编号之前记下的名字，判断和有名字时一样', async () => {
  const a = await open(), bare = {_meta: undefined}; for (const [tool, said, real, kind, want] of [['Grep', {pattern: 'x', file_path: '想法'}, {pattern: 'x', path: '想法'}, 'search', YES], ['Grep', {pattern: 'x', file_path: '日记'}, {pattern: 'x', path: '日记'}, 'search', CARD], ['Write', {path: '潮线/配置.md', content: 'x'}, {file_path: '潮线/配置.md', content: 'x'}, 'edit', NO]])
    for (const call of [undefined, bare]) assert.equal(word(await a.use(tool, said, {kind, call, more: {rawInput: real}})), want, `${tool} ${call ? '没有' : '有'}名字`);
});
await ok('正名和另一种写法都写了、位置不同：两处都判断', async () => {
  const a = await open(); assert.equal(word(await a.use('Grep', {pattern: 'x', path: '想法', file_path: '日记'}, {kind: 'search'})), CARD); assert.equal(word(await a.use('Write', {path: '潮线/配置.md', file_path: '想法/a.md', content: 'x'}, {kind: 'edit'})), NO);
});

// —— 四、使用者自己写的子代理 ——
const agentFile = (name, more = '') => `---\n${name === null ? '' : `name: ${name}\n`}description: 虚构的子代理\n${more}---\n正文\n`, HOME = 'X:/Home/.claude/agents/', REPO = 'X:/Vault/.claude/agents/';
const helper = (type, more) => ['Agent', {description: 'x', prompt: 'x', ...(type ? {subagent_type: type} : {}), ...more}, {kind: 'think'}];
const threeWays = async (files, use) => { const got = []; for (const mode of ['read', 'confirm', 'auto']) { DISK.clear(); for (const [k, v] of Object.entries(files)) DISK.set(k, v); got.push(word(await (await open({mode})).use(...use))); } DISK.clear(); return got; };
const ASKS = [CARD, CARD, CARD], COPIES = [NO, CARD, CARD], PASSES = [YES, YES, YES];
for (const [what, files, use, want] of [
  ['仓库里有同名的', {[REPO + 'Explore.md']: agentFile('Explore')}, helper('Explore'), ASKS], ['文件名不同，名字相同', {[REPO + 'a.md']: agentFile('Explore')}, helper('Explore'), ASKS], ['在子文件夹里', {[REPO + 'x/y/a.md']: agentFile('Plan')}, helper('Plan'), ASKS],
  ['使用者自己的文件夹里有', {[HOME + 'a.md']: agentFile('Explore')}, helper('Explore'), ASKS], ['仓库上一级文件夹里有', {'X:/.claude/agents/a.md': agentFile('Explore')}, helper('Explore'), ASKS],
  ['名字加了引号、大小写不同、后面有注释、Windows 换行、有 BOM', {[REPO + 'a.md']: '\ufeff' + agentFile('"explore"  # 说明').replace(/\n/g, '\r\n')}, helper('Explore'), ASKS], ['名字写在下一行', {[REPO + 'a.md']: agentFile('\n  Explore')}, helper('Explore'), ASKS], ['名字的写法认不出', {[REPO + 'a.md']: agentFile('>-\n  Explore')}, helper('Explore'), ASKS],
  ['没写用哪种，默认那种有同名的', {[REPO + 'a.md']: agentFile('general-purpose')}, helper(), ASKS],
  ['同名，并且要另外复制仓库', {[REPO + 'a.md']: agentFile('Explore', 'isolation: worktree\n')}, helper('Explore'), COPIES], ['名字不同的自己写的子代理要另外复制仓库', {[REPO + 'a.md']: agentFile('my-agent', 'isolation: "worktree"\n')}, helper('my-agent'), COPIES], ['自己写的子代理要在别处另开环境', {[HOME + 'a.md']: agentFile('Explore', 'isolation: remote\n')}, helper('Explore'), COPIES],
  // isolation 这个键出现了，就要认得出它的值；认不出的都按会复制仓库算
  ...[['值写在下一行', 'isolation:\n  worktree\n'], ['值隔了空行', 'isolation:\n\n  worktree\n'], ['值是空的', 'isolation:\n'], ['值是空引号', 'isolation: ""\n'], ['先空后写，写了两次', 'isolation: ""\nisolation: worktree\n'], ['写了两次', 'isolation: remote\nisolation: worktree\n'], ['折叠写法', 'isolation: >-\n  worktree\n'], ['remote 后面还接着一行', 'isolation: remote\n  worktree\n'], ['认不出的值', 'isolation: *x\n'],
    ['键带引号', '"isolation": worktree\n'], ['键写在 {} 里', 'more: {isolation: worktree}\n'], ['键缩进了', 'more:\n  isolation: worktree\n'], ['键用 ? 写', '? isolation\n: worktree\n'], ['键名里有转义', '"isol\\u0061tion": worktree\n']].map(([how, more]) => [`同名，isolation ${how}`, {[REPO + 'a.md']: agentFile('Explore', more)}, helper('Explore'), COPIES]),
  ['整个开头属性写在 {} 里，要另外复制仓库', {[REPO + 'a.md']: '---\n{name: Explore, description: x, isolation: worktree}\n---\n正文\n'}, helper('Explore'), COPIES], ['isolation 整行注释掉了', {[REPO + 'a.md']: agentFile('Explore', '# isolation: worktree\n')}, helper('Explore'), ASKS], ['isolation 只在正文里', {[REPO + 'a.md']: agentFile('Explore') + 'isolation: worktree\n'}, helper('Explore'), ASKS],
  ['开头属性很长，读到上限还没有完', {[REPO + 'a.md']: agentFile('my-agent', 'more: ' + 'x'.repeat(20000) + '\n')}, helper('Explore'), COPIES], ['正文很长，开头属性在上限以内', {[REPO + 'a.md']: agentFile('Explore') + 'x'.repeat(50000)}, helper('Explore'), ASKS], ['很长、不是子代理的说明文件', {[REPO + 'Explore.md']: '# Explore\n' + 'x'.repeat(50000)}, helper('Explore'), PASSES],
  ['正好 1000 项', Object.fromEntries(Array.from({length: 1000}, (_, i) => [`${REPO}${i}.md`, agentFile('a' + i)])), helper('Explore'), PASSES], ['多于 1000 项', Object.fromEntries(Array.from({length: 1001}, (_, i) => [`${REPO}${i}.md`, agentFile('a' + i)])), helper('Explore'), COPIES],
  ['读不了那个文件夹', {'X:/Vault/.claude/agents': fail('EACCES')}, helper('Explore'), COPIES], ['读不了其中一份', {[REPO + 'a.md']: fail('EACCES')}, helper('Explore'), COPIES],
  ['只有别的名字', {[REPO + 'a.md']: agentFile('my-agent', 'isolation: worktree\n')}, helper('Explore'), PASSES], ['文件名相同但没有名字', {[REPO + 'Explore.md']: agentFile(null)}, helper('Explore'), PASSES], ['不是子代理的说明文件', {[REPO + 'Explore.md']: '# Explore\n'}, helper('Explore'), PASSES], ['不是 .md', {[REPO + 'a.txt']: agentFile('Explore')}, helper('Explore'), PASSES],
]) await ok(`自己写的子代理，${what}`, async () => assert.deepEqual(await threeWays(files, use), want));
await ok('自己写的同名子代理：开对话以后才写的也算；开对话时有、后来删掉的仍先问；卡片写明是自己写的', async () => {
  const a = await open(); assert.equal(word(await a.use(...helper('Explore'))), YES); DISK.set(REPO + 'a.md', agentFile('Explore')); const r = await a.use(...helper('Explore')); assert.equal(word(r), CARD); assert.match(r.card.reason, /Explore.*自己写的/);
  const b = await open(); DISK.clear(); assert.equal(word(await b.use(...helper('Explore'))), CARD); assert.equal(word(await a.use(...helper('Explore'))), YES);
});
await ok('自己写的同名子代理：按 CLAUDE_CONFIG_DIR 找', async () => {
  process.env.CLAUDE_CONFIG_DIR = 'X:/别处/claude'; try { assert.deepEqual(await threeWays({'X:/别处/claude/agents/a.md': agentFile('Explore')}, helper('Explore')), ASKS); } finally { delete process.env.CLAUDE_CONFIG_DIR; }
});
await ok('自己写的子代理：isolation 写明 worktree 和认不出的，卡片都说会复制仓库；写明 remote 的说会另开环境', async () => {
  for (const [more, why] of [['isolation: worktree', /复制/], ['isolation:\n  worktree', /复制/], ['isolation: ""\nisolation: worktree', /复制/], ['isolation: none', /复制/], ['isolation: remote # 说明', /这台电脑之外/], ['isolation: "remote"', /这台电脑之外/]]) { DISK.set(REPO + 'a.md', agentFile('Explore', more + '\n')); assert.match((await (await open()).use(...helper('Explore'))).card.reason, why, more); DISK.clear(); }
});

// 真实磁盘：链接绕圈、断掉的链接、很大的文件，都看得到该看到的，每处只看一次
const box = realFs.mkdtempSync(path.join(realFs.realpathSync.native(os.tmpdir()), 'tl-helpers-')), dir = (...p) => { const at = path.join(...p); realFs.mkdirSync(at, {recursive: true}); return at; }, link = (to, at) => realFs.symlinkSync(to, at, 'junction');
const seen = {folders: 0, files: 0, bytes: 0}, inBox = f => (p, ...more) => { if (!slash(p).startsWith(slash(box))) throw fail('ENOENT'); return f(p, ...more); };
const REAL = {...realFs, existsSync: p => p === AGENT || realFs.existsSync(p), statSync: inBox(realFs.statSync), realpathSync: Object.assign(inBox(realFs.realpathSync), {native: inBox(realFs.realpathSync.native)}), readdirSync: inBox((p, o) => { seen.folders++; return realFs.readdirSync(p, o); }),
  readFileSync: inBox((p, o) => { const text = realFs.readFileSync(p, o); seen.files++; seen.bytes += text.length; return text; }), openSync: inBox((p, o) => { seen.files++; return realFs.openSync(p, o); }), readSync: (...x) => { const got = realFs.readSync(...x); seen.bytes += got; return got; }};
const TROUBLE = [
  ['链接绕回自己和上一级', at => { const sub = dir(at, 'sub'); realFs.writeFileSync(path.join(at, 'mine.md'), agentFile('my-agent')); link(at, path.join(at, 'self')); link(at, path.join(sub, 'up')); link(sub, path.join(sub, 'again')); }, PASSES, [2, 1]],
  ['绕圈的文件夹里有同名的', at => { const sub = dir(at, 'sub'); realFs.writeFileSync(path.join(sub, 'a.md'), agentFile('Explore')); link(at, path.join(sub, 'up')); }, ASKS, [2, 1]],
  ['每一层都有三个链接指着下一层', (at, far) => { let up = at; for (let i = 0; i < 7; i++) { const next = dir(far, String(i)); for (const k of ['a', 'b', 'c']) link(next, path.join(up, k)); up = next; } realFs.writeFileSync(path.join(up, 'a.md'), agentFile('Explore')); }, ASKS, [8, 1]],
  ['一份 64 MB 的定义', at => { const p = path.join(at, 'a.md'); realFs.writeFileSync(p, agentFile('Explore')); realFs.truncateSync(p, 64 * 1024 * 1024); }, ASKS, [1, 1]],
  ['链接指着已经没有的位置', (at, far) => { link(path.join(far, '没有'), path.join(at, 'a.md')); link(path.join(far, '没有'), path.join(at, 'b')); }, PASSES, [1, 0]],
  ['叫 .md 的链接指着文件夹，里面有同名的', (at, far) => { realFs.writeFileSync(path.join(dir(far, 'x'), 'x.md'), agentFile('Explore')); link(path.join(far, 'x'), path.join(at, 'a.md')); }, ASKS, [2, 1]],
];
const FAKE = machine.fs; try { machine.fs = REAL; for (const [i, [what, build, want, [folders, files]]] of TROUBLE.entries()) await ok(`自己写的子代理，真实磁盘上${what}`, async () => {
  const cwd = dir(box, String(i), 'vault'); build(dir(cwd, '.claude', 'agents'), dir(box, String(i), 'far')); const got = [], most = {folders: 0, files: 0, bytes: 0};
  for (const mode of ['read', 'confirm', 'auto']) { const a = await open({mode, cwd}); Object.assign(seen, {folders: 0, files: 0, bytes: 0}); got.push(word(await a.use(...helper('Explore')))); for (const k in most) most[k] = Math.max(most[k], seen[k]); a.session.close(); }
  assert.deepEqual(got, want); assert.deepEqual([most.folders, most.files], [folders, files], '每处只看一次'); assert.ok(most.bytes <= 16384, `读了 ${most.bytes} 字节`);
}); } finally { machine.fs = FAKE; realFs.rmSync(box, {recursive: true, force: true}); }

done();
