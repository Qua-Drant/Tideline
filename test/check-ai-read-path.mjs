// AI 代读文件不越出仓库（代理发来的 fs/read_text_file）：仓库外的位置先问或拒绝，没同意绝不读；fs.readFileSync 只接按仓库根解析好的确定位置，不接原样的路径。
//   node test/check-ai-read-path.mjs
// acp.ts 的 Node 模块经 window.require 取，这里换成替身：假的代理进程（测试扮演 ACP 代理发请求）和记账的 fs，不起进程、不读真文件。
// 路径都是虚构盘符：X: 是仓库所在盘，Y: 是另一盘。
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import * as policy from '../src/ai/policy.ts';
import {createAcpSession, PRESETS} from '../src/ai/acp.ts';

let n = 0, bad = 0;
const ok = async (what, fn) => { n++; try { await fn(); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').join('\n  ')}`); } };
const slash = s => String(s).replace(/\\/g, '/');
const {relPath} = policy;
const absPath = (p, root) => { if (typeof policy.absPath !== 'function') throw new Error('policy.ts 没有导出 absPath'); return policy.absPath(p, root); };

// —— 一、路径判定（纯函数） ——
const ROOT = 'X:\\Vault';
const REL = [
  // [路径, relPath 期望（null = 仓库外）, absPath 期望（null = 位置定不下来，不代读）]
  ['想法/a.md', '想法/a.md', 'X:/Vault/想法/a.md'],
  ['X:\\Vault\\想法\\a.md', '想法/a.md', 'X:/Vault/想法/a.md'],
  ['x:/vault/想法/a.md', '想法/a.md', 'x:/vault/想法/a.md'],
  ['想法/../日记/x.md', '日记/x.md', 'X:/Vault/日记/x.md'],
  ['不存在.md', '不存在.md', 'X:/Vault/不存在.md'],
  ['', '', 'X:/Vault'],
  ['.', '', 'X:/Vault'],
  ['X:\\Vault', '', 'X:/Vault'],
  ['X:\\Vault2\\x.md', null, 'X:/Vault2/x.md'],
  ['Y:\\outside\\secret.txt', null, 'Y:/outside/secret.txt'],
  ['Y:\\a\\..\\b.txt', null, 'Y:/b.txt'],
  ['..\\secret.txt', null, 'X:/secret.txt'],
  ['X:\\Vault\\..\\secret.txt', null, 'X:/secret.txt'],
  ['X:\\..\\..\\secret.txt', null, 'X:/secret.txt'],
  ['\\secret.txt', null, 'X:/secret.txt'],
  ['Y:secret.txt', null, null],
  ['X:secret.txt', null, null],
  ['X:..\\secret.txt', null, null],
  ['Y:', null, null],
  ['\\\\server\\share\\secret.txt', null, null],
  ['\\\\?\\Y:\\secret.txt', null, null],
  ['\\\\.\\pipe\\x', null, null],
];
for (const [p, rel, abs] of REL) {
  await ok(`relPath(${JSON.stringify(p)})`, () => assert.equal(relPath(p, ROOT), rel));
  await ok(`absPath(${JSON.stringify(p)})`, () => assert.equal(absPath(p, ROOT), abs));
}
// 仓库在 macOS / Linux 上
for (const [p, rel, abs] of [['a.md', 'a.md', '/home/u/vault/a.md'], ['../x', null, '/home/u/x'], ['/etc/x', null, '/etc/x'], ['/home/u/vault/a.md', 'a.md', '/home/u/vault/a.md']]) {
  await ok(`POSIX relPath/absPath(${p})`, () => { assert.equal(relPath(p, '/home/u/vault'), rel); assert.equal(absPath(p, '/home/u/vault'), abs); });
}
// 仓库在网络路径上：位置不靠字面定，一律不代读
await ok('网络路径上的仓库不代读', () => assert.equal(absPath('a.md', '\\\\nas\\share\\vault'), null));

// —— 二、fsRead 全链路：测试扮演代理，发 fs/read_text_file ——
const VAULT = new Map([['想法/a.md', '第一行\n第二行\n第三行'], ['日记/x.md', '日记内容']]);
const AGENT = 'X:/agent/fake-acp';
const fsReads = [];
const fakeFs = {
  existsSync: p => p === AGENT,
  readFileSync(p){
    fsReads.push(p); const s = slash(p), m = /^X:\/Vault\/(.*)$/i.exec(s);
    if (m) { if (VAULT.has(m[1])) return VAULT.get(m[1]); throw Object.assign(new Error('ENOENT: ' + s), {code: 'ENOENT'}); }
    return '仓库外的内容：' + s; // 仓库外（或按 Obsidian 进程当前目录解析出来的）文件都当作存在
  },
};
let out = [], buf = '', seq = 0;
const replies = new Map();
const child = {
  stdout: {setEncoding(){}, on(ev, f){ if (ev === 'data') out.push(f); }},
  stderr: {setEncoding(){}, on(){}},
  on(){}, kill(){},
  stdin: {end(){}, write(chunk){ buf += chunk; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); setImmediate(() => fromClient(m)); } }},
};
const send = m => { for (const f of out) f(JSON.stringify(m) + '\n'); };
function fromClient(m){
  if (m.method === 'initialize') send({jsonrpc: '2.0', id: m.id, result: {protocolVersion: 1, agentCapabilities: {}}});
  else if (m.method === 'session/new') send({jsonrpc: '2.0', id: m.id, result: {sessionId: 's1'}});
  else if (m.method === undefined && replies.has(m.id)) { replies.get(m.id)(m); replies.delete(m.id); }
}
const request = (method, params) => new Promise(resolve => { const id = 'agent-' + (++seq); replies.set(id, resolve); send({jsonrpc: '2.0', id, method, params}); });
globalThis.window = {
  require: name => ({fs: fakeFs, path, os: {homedir: () => 'X:\\Home'}, child_process: {spawn: () => child, execFileSync(){ throw new Error('不找命令'); }}})[name],
  setTimeout: (f, ms) => setTimeout(f, ms).unref(),
};

const asks = []; let answer = 'deny';
const filesRead = [];
const events = [];
const session = createAcpSession({
  provider: {...PRESETS.custom, id: 'custom', command: AGENT, args: []}, cwd: ROOT, mode: 'confirm',
  lists: {askRead: ['日记/', '人物/'], noWrite: ['.obsidian/', '潮线/配置.md'], autoWrite: []},
  onEvent: e => events.push(e),
  ask: async req => { asks.push(slash(req.input.file_path)); return answer; },
  files: {read: async rel => { filesRead.push(rel); return VAULT.has(rel) ? VAULT.get(rel) : null; }, write: async () => { throw new Error('这里不测写入'); }},
});
for (let i = 0; i < 50 && !events.some(e => e.type === 'init' || e.type === 'error'); i++) await new Promise(r => setTimeout(r, 10));
await ok('假代理握手成功', () => assert.ok(events.some(e => e.type === 'init'), JSON.stringify(events)));

const inVault = p => /^X:\/Vault(\/|$)/i.test(slash(p));
const settled = p => /^[A-Za-z]:[\\/]/.test(p); // 带盘符的绝对路径：不靠 Obsidian 进程的当前目录或当前盘来定位置
async function read(p, extra = {}){
  const a0 = asks.length, r0 = fsReads.length, f0 = filesRead.length;
  const res = await request('fs/read_text_file', {sessionId: 's1', path: p, ...extra});
  const r = {asked: asks.length > a0, reads: fsReads.slice(r0).map(slash), rawReads: fsReads.slice(r0), files: filesRead.slice(f0), content: res.result?.content, error: res.error?.message};
  // 每次都要成立：fs.readFileSync 只接确定位置；读仓库外必须先问过、且这次同意了
  assert.ok(r.rawReads.every(settled), `fs.readFileSync 收到了没解析的路径：${JSON.stringify(r.rawReads)}`);
  assert.ok(r.reads.every(inVault) || (r.asked && answer !== 'deny'), `没经同意就读了仓库外：${JSON.stringify(r.reads)}`);
  return r;
}
const CASES = [
  // [说明, 路径, 这次的回答, 期望：asked 是否问过、reads 读了哪些（/ 分隔）、content 或 error（正则）、额外参数]
  ['库内笔记：经 Obsidian 读，不碰 fs', '想法/a.md', 'deny', {asked: false, reads: [], content: '第一行\n第二行\n第三行'}],
  ['库内笔记（绝对路径）', 'X:\\Vault\\想法\\a.md', 'deny', {asked: false, reads: [], content: '第一行\n第二行\n第三行'}],
  ['line / limit 截取照旧', '想法/a.md', 'deny', {asked: false, reads: [], content: '第二行'}, {line: 2, limit: 1}],
  ['读取前先问的文件夹：拒绝', '日记/x.md', 'deny', {asked: true, reads: [], error: /用户没有同意读取/}],
  ['读取前先问的文件夹：同意', '日记/x.md', 'once', {asked: true, reads: [], content: '日记内容'}],
  ['库内不存在的相对路径：只在库内找', 'outside-secret.txt', 'once', {asked: false, reads: ['X:/Vault/outside-secret.txt'], error: /找不到文件/}],
  ['库内不存在的相对路径（带 ..）', '子目录\\..\\不存在.md', 'once', {asked: false, reads: ['X:/Vault/不存在.md'], error: /找不到文件/}],
  ['库内不存在的绝对路径', 'X:\\Vault\\不存在.md', 'once', {asked: false, reads: ['X:/Vault/不存在.md'], error: /找不到文件/}],
  // 库内判定不分大小写；Node 读时按仓库根的写法拼（区分大小写的文件系统上，换了大小写的目录可能在仓库外）
  ['库内不存在（大小写不同）：按仓库根的写法读', 'x:/vault/不存在.md', 'once', {asked: false, reads: ['X:/Vault/不存在.md'], error: /找不到文件/}],
  ['盘符相对路径（另一盘）：不读', 'Y:outside-secret.txt', 'once', {asked: false, reads: [], error: /定不下/}],
  ['盘符相对路径（同一盘）：不读', 'X:outside-secret.txt', 'once', {asked: false, reads: [], error: /定不下/}],
  ['盘符相对路径带 ..：不读', 'X:..\\secret.txt', 'once', {asked: false, reads: [], error: /定不下/}],
  ['网络路径：不读', '\\\\server\\share\\secret.txt', 'once', {asked: false, reads: [], error: /定不下/}],
  ['设备路径：不读', '\\\\?\\Y:\\secret.txt', 'once', {asked: false, reads: [], error: /定不下/}],
  ['..\\ 出库：拒绝', '..\\secret.txt', 'deny', {asked: true, reads: [], error: /用户没有同意读取/}],
  ['..\\ 出库：同意后按仓库根解析', '..\\secret.txt', 'once', {asked: true, reads: ['X:/secret.txt'], content: '仓库外的内容：X:/secret.txt'}],
  ['库外绝对路径：拒绝', 'Y:\\outside\\secret.txt', 'deny', {asked: true, reads: [], error: /用户没有同意读取/}],
  ['库外绝对路径：同意后读同一位置', 'Y:\\outside\\secret.txt', 'once', {asked: true, reads: ['Y:/outside/secret.txt'], content: '仓库外的内容：Y:/outside/secret.txt'}],
  ['绝对路径 .. 出库：同意后', 'X:\\Vault\\..\\secret.txt', 'once', {asked: true, reads: ['X:/secret.txt'], content: '仓库外的内容：X:/secret.txt'}],
  ['.. 不越过盘根', 'X:\\..\\..\\secret.txt', 'once', {asked: true, reads: ['X:/secret.txt'], content: '仓库外的内容：X:/secret.txt'}],
  ['根相对路径按仓库所在盘', '\\secret.txt', 'once', {asked: true, reads: ['X:/secret.txt'], content: '仓库外的内容：X:/secret.txt'}],
];
for (const [name, p, ans, want, extra] of CASES) {
  await ok(name, async () => {
    answer = ans; const r = await read(p, extra);
    assert.equal(r.asked, want.asked, `问没问：${r.asked}`);
    assert.deepEqual(r.reads, want.reads, 'fs.readFileSync 收到的路径');
    if (want.error) assert.match(String(r.error), want.error); else { assert.equal(r.error, undefined); assert.equal(r.content, want.content); }
  });
}
session.close();

// —— 三、防复发：src/ 里读文件内容的 Node 接口只准出现在 acp.ts 的 fsRead，且参数是 absPath 解析出的位置 ——
const SRC = path.resolve('src'), hits = [];
const walk = d => { for (const e of readdirSync(d, {withFileTypes: true})) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.(ts|js|mjs)$/.test(e.name)) readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (/\b(readFileSync|readFile|createReadStream|openSync|readSync)\b|['"](node:)?fs\/promises['"]/.test(line)) hits.push({file: slash(path.relative('.', f)), line: i + 1, text: line}); }); } };
walk(SRC);
await ok('读文件的 Node 接口只有登记过的一处', () => {
  const stray = hits.filter(h => !(h.file === 'src/ai/acp.ts' && (/^interface FsModule\b/.test(h.text) || h.text.includes("fs().readFileSync(at, 'utf8')"))));
  assert.deepEqual(stray.map(h => `${h.file}:${h.line}`), [], '新加的读文件调用要先经 policy.ts 的 absPath 解析并登记到这里');
  assert.equal(hits.filter(h => h.text.includes("fs().readFileSync(at, 'utf8')")).length, 1);
});
await ok('fsRead 先用 absPath 定位置，定不下来就不读', () => {
  const acp = readFileSync('src/ai/acp.ts', 'utf8'), body = acp.slice(acp.indexOf('async function fsRead'), acp.indexOf('async function fsWrite'));
  const decl = body.indexOf('at = absPath(rel ?? path, cwd)'), guard = body.indexOf('if (at === null)'), use = body.indexOf("fs().readFileSync(at, 'utf8')");
  assert.ok(decl >= 0 && guard > decl && use > guard, 'fsRead 里要依次有 at = absPath(rel ?? path, cwd)、if (at === null) …、fs().readFileSync(at, \'utf8\')');
  assert.equal((body.match(/\bat\s*=[^=]/g) || []).length, 1, 'at 不能再被改写');
});

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0;
