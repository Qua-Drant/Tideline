// 假的 ACP 代理：测试扮演代理，经真的 createAcpSession 收发，不起进程、不读真文件。各项 AI 权限检查共用。路径都是虚构盘符。
import assert from 'node:assert/strict';
import path from 'node:path';
import {createAcpSession, PRESETS} from '../src/ai/acp.ts';

export const AGENT = 'X:/agent/fake-acp', CWD = 'X:\\Vault', IDS = Object.keys(PRESETS), slash = s => String(s).replace(/\\/g, '/'), tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
export const LISTS = {askRead: ['日记/', '人物/'], noWrite: ['.obsidian/', '潮线/配置.md'], autoWrite: ['收件箱/']};
export const OPTIONS = [{optionId: 'always', kind: 'allow_always'}, {optionId: 'once', kind: 'allow_once'}, {optionId: 'no', kind: 'reject_once'}];
export const mode = (now, all = [now]) => ({id: 'mode', category: 'mode', currentValue: now, options: all.map(value => ({value, name: value}))});

/** 登记和汇总：ok(说明, 做法) 逐项跑，done() 收尾 */
export function checks(){ let n = 0, bad = 0;
  return {ok: async (what, fn) => { n++; try { await fn(); console.log('✓ ' + what); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').slice(0, 24).join('\n  ')}`); } }, done(){ console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0; }};
}
/** 假磁盘：real 把写的位置换成实际位置，查不出就抛错 */
export const fakeFs = (real = p => p, more) => ({existsSync: p => p === AGENT, readFileSync: () => '内容', lstatSync: real, realpathSync: Object.assign(p => real(p), {native: real}), ...more});
/** 这台“电脑”：fs 随时可换；speed 把插件等代理回应的时限缩短 */
export const machine = {fs: fakeFs(), path, speed: 1, child: null, spawned: null, where(){ throw new Error('不找命令'); }};
globalThis.window = {require: name => ({fs: machine.fs, path: machine.path, os: {homedir: () => 'X:\\Home'}, child_process: {spawn: (...args) => { machine.spawned = args; return machine.child; }, execFileSync: () => machine.where()}})[name], clearTimeout, setTimeout: (f, ms) => setTimeout(f, ms / machine.speed).unref()};

/** 换上一个代理进程。reply(m, a) 决定怎么回客户端的请求，返回 undefined 用默认的 */
export function spawnAgent({id = 'claude', reply = () => {}, caps = {}} = {}){
  const out = [], sent = [], events = [], replies = new Map(); let buf = '', seq = 0;
  const a = {sent, events, killed: false, send: m => { if (!a.killed) for (const f of out) f(JSON.stringify(m) + '\n'); }, notify: update => a.send({jsonrpc: '2.0', method: 'session/update', params: {sessionId: 's', update}}),
    rpc: (method, params) => new Promise(r => { const rid = 'r' + ++seq; replies.set(rid, r); a.send({jsonrpc: '2.0', id: rid, method, params: {sessionId: 's', ...params}}); }),
    /** 请求权限：回给代理的选项，没有选就是 null */ permit: async toolCall => (await a.rpc('session/request_permission', {options: OPTIONS, toolCall})).result?.outcome?.optionId ?? null,
    until: async (f, what) => { for (let i = 0; i < 3000; i++) { if (f()) return; await (i < 2000 ? new Promise(setImmediate) : tick(1)); } assert.fail(`没有等到：${what}；${JSON.stringify(events.slice(-3))}`); }};
  const normal = m => m.method === 'initialize' ? {protocolVersion: 1, agentCapabilities: caps} : {sessionId: 's', ...(id === 'claude' ? {configOptions: [mode('default')]} : {})};
  machine.child = {stdout: {setEncoding(){}, on(e, f){ if (e === 'data') out.push(f); }}, stderr: {setEncoding(){}, on(){}}, on(){}, kill(){ a.killed = true; }, stdin: {end(){}, write(c){ buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); setImmediate(async () => {
    if (!m.method) { replies.get(m.id)?.(m); replies.delete(m.id); return; }
    sent.push(m); if (m.id === undefined) return;
    try { const r = await reply(m, a); a.send({jsonrpc: '2.0', id: m.id, result: r === undefined ? normal(m) : r}); } catch (e) { a.send({jsonrpc: '2.0', id: m.id, error: {code: e.code ?? -32603, message: e.message}}); }
  }); } }}};
  return a;
}
/** 开一段对话：其余参数交给 createAcpSession */
export async function connect({id = 'claude', reply, caps, expect = 'init', files, ...rest} = {}){
  const a = spawnAgent({id, reply, caps}), {events} = a;
  a.session = createAcpSession({provider: {...PRESETS[id], id, command: AGENT, args: []}, cwd: CWD, mode: 'confirm', lists: LISTS, onEvent: e => events.push(e), files: files ?? {read: async () => null, write: async () => null}, ...rest});
  const first = () => events.find(e => e.type === 'init' || e.type === 'error'); await a.until(first, '开成或报错'); assert.equal(first().type, expect, JSON.stringify(events)); return a;
}
