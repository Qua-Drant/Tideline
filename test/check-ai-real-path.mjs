// 代理读写文件按实际位置判断：写的位置和它在磁盘上的实际位置（符号链接、目录联接、短文件名都解开）各判一次，取更严的；读写、确认卡片都用实际位置。
//   node test/check-ai-real-path.mjs
// 测试扮演 ACP 代理，经真的 createAcpSession 收发，不起进程。六家代理 × 三档权限 × 五种请求，逐个对照独立算出的“应该怎样”。
//   一、假文件系统（虚构盘符，所有平台都跑）；二、临时目录里真的目录联接（Windows）或符号链接（macOS / Linux）；三、真的短文件名（磁盘支持时）
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import realFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAcpSession, PRESETS} from '../src/ai/acp.ts';

let n = 0, bad = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log('✓ ' + what); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').slice(0, 30).join('\n  ')}`); } };
const slash = s => String(s).replace(/\\/g, '/'), AGENT = 'X:/agent/fake-acp';
const LISTS = {askRead: ['日记/', '人物/'], noWrite: ['.obsidian/', '潮线/配置.md'], autoWrite: ['收件箱/']};
const OPTIONS = [{optionId: 'once', kind: 'allow_once'}, {optionId: 'no', kind: 'reject_once'}];

let current = null, disk = null;
globalThis.window = {
  require: name => ({fs: disk.fs, path, os: {homedir: () => 'X:\\Home'}, child_process: {spawn: () => current, execFileSync(){ throw new Error('不找命令'); }}})[name],
  setTimeout: (f, ms) => setTimeout(f, ms).unref(),
};
// 开一段对话。ask 里可以在回答之前动磁盘（during）
async function open(id, {mode = 'confirm', lists = LISTS, cwd = disk.cwd} = {}){
  const out = [], events = [], replies = new Map(), asks = [], touched = []; let buf = '', seq = 0;
  const send = m => out.forEach(f => f(JSON.stringify(m) + '\n')), S = {asks, touched, answer: 'deny', during: null};
  current = {stdout: {setEncoding(){}, on(e, f){ if (e === 'data') out.push(f); }}, stderr: {setEncoding(){}, on(){}}, on(){}, kill(){}, stdin: {end(){}, write(c){ buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); setImmediate(() => {
    if (!m.method) { replies.get(m.id)?.(m); replies.delete(m.id); } else if (m.id !== undefined) send({jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? {protocolVersion: 1, agentCapabilities: {}} : {sessionId: 's', ...(id === 'claude' ? {configOptions: [{id: 'mode', category: 'mode', currentValue: 'default', options: [{value: 'default'}]}]} : {})}}); }); } }}};
  disk.onRead = p => touched.push(['读', p]);
  // 经 Obsidian 读写：仓库里的相对路径接在仓库根下打开；没有这个文件时读出 null
  const at = rel => slash(cwd).replace(/\/+$/, '') + (rel ? '/' + rel : '');
  S.session = createAcpSession({provider: {...PRESETS[id], id, command: AGENT, args: []}, cwd, mode, lists, currentLists: () => lists, onEvent: e => events.push(e),
    ask: async q => { asks.push(q); S.during?.(); return S.answer; },
    files: {read: async rel => { try { return disk.fs.readFileSync(at(rel), 'utf8'); } catch { return null; } }, write: async (rel, text) => { touched.push(['写', disk.write(at(rel), text)]); }}});
  for (let i = 0; i < 200 && !events.some(e => e.type === 'init' || e.type === 'error'); i++) await new Promise(r => setTimeout(r, 2));
  assert.ok(events.some(e => e.type === 'init'), JSON.stringify(events));
  S.rpc = (method, params) => new Promise(r => { const rid = 'r' + ++seq; replies.set(rid, r); send({jsonrpc: '2.0', id: rid, method, params: {sessionId: 's', ...params}}); });
  // 一次请求：asked 出没出卡片，passed 代理得没得到许可（或内容），shown 卡片上的位置，touched 真正读写了哪里
  S.use = async (kind, p, answer = 'deny') => {
    S.answer = answer; const a0 = asks.length, t0 = touched.length;
    const tool = {权限读: 'Read', 权限写: 'Edit', 权限搜: 'Grep'}[kind];
    const r = kind === '代读' ? await S.rpc('fs/read_text_file', {path: p}) : kind === '代写' ? await S.rpc('fs/write_text_file', {path: p, content: '新内容'})
      : await S.rpc('session/request_permission', {options: OPTIONS, toolCall: {toolCallId: 't' + seq, name: tool, title: tool, kind: {Read: 'read', Edit: 'edit', Grep: 'search'}[tool], rawInput: tool === 'Grep' ? {pattern: 'x', path: p} : {file_path: p, ...(tool === 'Edit' ? {old_string: 'a', new_string: 'b'} : {})}}});
    const q = asks[a0], out = r.result?.outcome;
    return {asked: asks.length > a0, passed: out ? out.optionId === 'once' : !r.error, content: r.result?.content, error: r.error?.message, touched: touched.slice(t0), policy: q?.policy, shown: !q ? null : q.policy.kind === 'write' ? slash(q.input.file_path) : slash(q.policy.paths?.[0] ?? ''), diff: q?.diff};
  };
  return S;
}

// 独立的标准：写的位置与实际位置，对照名单
const low = s => s.normalize('NFC').toLowerCase(), hit = (rel, list) => list.some(x => low(x).endsWith('/') ? low(rel + '/').startsWith(low(x)) : low(rel) === low(x));
function expected(kind, mode, id, places){ // places：[写的相对路径, 实际的相对路径]，仓库外为 null；实际说不准为 undefined
  const write = kind === '代写' || kind === '权限写', out = places.includes(null), unsure = places.includes(undefined), known = places.filter(x => typeof x === 'string');
  if (write) return mode === 'read' || out || unsure || known.some(r => hit(r, LISTS.noWrite)) ? 'deny' : mode === 'auto' && known.every(r => hit(r, LISTS.autoWrite)) ? 'allow' : 'ask';
  if (out || unsure || known.some(r => hit(r, LISTS.askRead))) return 'ask';
  return kind === '代读' || id === 'claude' ? 'allow' : 'ask'; // 其他代理自己来问时一律出卡片
}
const KINDS = ['代读', '代写', '权限读', '权限写', '权限搜'];
/** 每条：[说明, 写的路径, [写的相对路径, 实际的相对路径], 实际位置（/ 分隔；说不准为 null）, 是不是文件夹] */
async function matrix(rows, ids = Object.keys(PRESETS)){
  const wrong = []; let count = 0;
  for (const id of ids) for (const mode of ['read', 'confirm', 'auto']) {
    const s = await open(id, {mode});
    for (const [what, p, places, real, dir] of rows) for (const kind of KINDS) {
      if (!!dir !== (kind === '权限搜')) continue;
      const want = expected(kind, mode, id, places);
      for (const answer of ['deny', 'once']) {
        count++; const r = await s.use(kind, p, answer), got = r.asked ? 'ask' : r.passed || /找不到文件/.test(r.error || '') ? 'allow' : 'deny', where = `${PRESETS[id].name}·${mode}·${kind}·${what}`;
        if (got !== want) { wrong.push(`${where}：应 ${want}，得 ${got}${r.error ? '（' + r.error + '）' : ''}`); continue; }
        if (r.asked && answer === 'deny' && (r.passed || r.touched.some(([how]) => how === '写' || kind !== '代写'))) // 写入前读旧内容给使用者对照，不交给代理
          wrong.push(`${where}：没同意却读写了 ${JSON.stringify(r.touched)}`);
        // 读写的、卡片上写的，都是实际位置
        for (const [, t] of r.touched) if (real !== null && low(t) !== low(real)) wrong.push(`${where}：读写了 ${t}，应是 ${real}`);
        const moved = places[0] !== places[1], name = places[1] ?? real;
        if (r.asked && moved && real !== null && low(r.shown) !== low(r.policy.kind === 'write' ? disk.show(name) : name)) wrong.push(`${where}：卡片写的是 ${r.shown}，应是 ${name}`);
        if (r.asked && moved && kind === '代写' && low(slash(r.diff.path)) !== low(disk.show(name))) wrong.push(`${where}：改动对照写的是 ${r.diff.path}`);
        const guarded = LISTS.askRead.filter(f => places.some(x => typeof x === 'string' && hit(x, [f])));
        if (r.asked && r.policy.kind === 'read') { const got = [...(r.policy.folders ?? [])].sort(); if (JSON.stringify(got) !== JSON.stringify(guarded.sort())) wrong.push(`${where}：要放行的文件夹是 ${JSON.stringify(got)}，应是 ${JSON.stringify(guarded)}`); }
      }
    }
    s.session.close();
  }
  assert.deepEqual(wrong.slice(0, 12), [], `共 ${wrong.length} 处不对`); assert.ok(count > 0); return count;
}

// —— 一、假文件系统 ——
const err = code => Object.assign(new Error(code), {code});
// 一棵树：路径（小写）→ 文件内容，或 {to} 链接、{short} 短文件名、{code} 打不开。Windows 与 macOS 一样不分大小写
function fakeDisk(cwd, tree, {native = true} = {}){
  const nodes = new Map(); for (const [p, v] of Object.entries(tree)) { nodes.set(low(p), {p, v}); for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) { const up = p.slice(0, i); if (!nodes.has(low(up))) nodes.set(low(up), {p: up, v: null}); } }
  const walk = (raw, {short = true, last = true} = {}, depth = 0) => { if (depth > 20) throw err('ELOOP');
    const parts = slash(raw).split('/').filter(Boolean), abs = slash(raw).startsWith('/') ? '/' : ''; let at = '';
    for (const [i, seg] of parts.entries()) { const next = (at ? at + '/' : abs) + seg; if (!at && /^[a-z]:$/i.test(seg)) { at = seg.toUpperCase(); continue; }
      const hit = nodes.get(low(next)); if (!hit) throw err('ENOENT');
      const {p, v} = hit; if (v?.code) throw err(v.code); if (v?.to && (last || i < parts.length - 1)) at = walk(v.to, {short}, depth + 1); else if (v?.short) at = short ? v.short : p; else at = p; }
    return at || '/'; };
  const read = p => { const at = walk(p), v = nodes.get(low(at))?.v; if (typeof v !== 'string') throw err('EISDIR'); return [at, v]; };
  const windows = /^[a-z]:/i.test(cwd), back = p => windows ? p.replace(/\//g, '\\') : p;
  const d = {cwd, onRead(){}, nodes, show: rel => /^([a-z]:|\/)/i.test(rel) ? rel : slash(cwd) + '/' + rel,
    write(p, text){ let head = p, rest = '', at; for (;;) try { at = walk(head) + rest; break; } catch { const i = head.lastIndexOf('/'); rest = head.slice(i) + rest; head = head.slice(0, i); } nodes.set(low(at), {p: at, v: text}); return at; },
    fs: {existsSync: p => p === AGENT, lstatSync: p => { walk(p, {last: false}); return {}; }, readFileSync: p => { const [at, v] = read(p); d.onRead(at); return v; },
      realpathSync: Object.assign(p => back(walk(p, {short: false})), {native: p => { if (!native) throw err('EISDIR'); return back(walk(p)); }})}};
  return d;
}
const tree = (R, OUT) => ({
  [R + '/日记/a.md']: '日记内容', [R + '/人物/b.md']: '人物内容', [R + '/想法/a.md']: '想法内容', [R + '/收件箱/a.md']: '收件内容', [R + '/潮线/配置.md']: '配置内容', [R + '/.obsidian/app.json']: '{}', [OUT + '/x.md']: '仓库外的内容',
  [R + '/想法/到日记']: {to: R + '/日记'}, [R + '/想法/到潮线']: {to: R + '/潮线'}, [R + '/想法/到外面']: {to: OUT}, [R + '/想法/到收件箱']: {to: R + '/收件箱'}, [R + '/收件箱/到想法']: {to: R + '/想法'}, [R + '/收件箱/到日记']: {to: R + '/想法/到日记'},
  [R + '/日记/到想法']: {to: R + '/想法'}, [R + '/想法/单篇.md']: {to: R + '/日记/a.md'}, [R + '/想法/配置副本.md']: {to: R + '/潮线/配置.md'}, [R + '/想法/断的.md']: {to: R + '/没有/x.md'}, [R + '/想法/绕圈']: {to: R + '/想法/绕圈'}, [R + '/想法/打不开']: {code: 'EACCES'},
  [R + '/RIJI~1']: {short: R + '/日记'}, [R + '/CHAOX~1']: {short: R + '/潮线'}, [R + '/潮线/PEIZH~1.MD']: {short: R + '/潮线/配置.md'}, [R + '/SHOUJ~1']: {short: R + '/收件箱'},
});
const LINKED = (R, OUT) => [
  ['普通笔记', '想法/a.md', ['想法/a.md', '想法/a.md'], R + '/想法/a.md'], ['受保护的笔记', '日记/a.md', ['日记/a.md', '日记/a.md'], R + '/日记/a.md'], ['不许改的文件', '潮线/配置.md', ['潮线/配置.md', '潮线/配置.md'], R + '/潮线/配置.md'],
  ['允许直接改的', '收件箱/a.md', ['收件箱/a.md', '收件箱/a.md'], R + '/收件箱/a.md'], ['大小写不同', '想法/A.MD', ['想法/A.MD', '想法/A.MD'], R + '/想法/a.md'],
  ['链接到日记', '想法/到日记/a.md', ['想法/到日记/a.md', '日记/a.md'], R + '/日记/a.md'], ['链接到日记（绝对路径）', R + '/想法/到日记/a.md', ['想法/到日记/a.md', '日记/a.md'], R + '/日记/a.md'], ['链接到日记，文件还没有', '想法/到日记/新/新.md', ['想法/到日记/新/新.md', '日记/新/新.md'], null],
  ['链接到潮线', '想法/到潮线/配置.md', ['想法/到潮线/配置.md', '潮线/配置.md'], R + '/潮线/配置.md'], ['允许直接改的链接到想法', '收件箱/到想法/a.md', ['收件箱/到想法/a.md', '想法/a.md'], R + '/想法/a.md'], ['连着两个链接', '收件箱/到日记/a.md', ['收件箱/到日记/a.md', '日记/a.md'], R + '/日记/a.md'],
  ['链接到允许直接改的', '想法/到收件箱/a.md', ['想法/到收件箱/a.md', '收件箱/a.md'], R + '/收件箱/a.md'], ['日记里的链接到想法', '日记/到想法/a.md', ['日记/到想法/a.md', '想法/a.md'], R + '/想法/a.md'],
  ['链接到仓库外', '想法/到外面/x.md', ['想法/到外面/x.md', null], OUT + '/x.md'],
  ['搜索：链接到日记', '想法/到日记', ['想法/到日记', '日记'], R + '/日记', true], ['搜索：普通文件夹', '想法', ['想法', '想法'], R + '/想法', true], ['搜索：链接到仓库外', '想法/到外面', ['想法/到外面', null], OUT, true],
];
const FAKE_ONLY = R => [
  ['文件链接到日记', '想法/单篇.md', ['想法/单篇.md', '日记/a.md'], R + '/日记/a.md'], ['文件链接到配置', '想法/配置副本.md', ['想法/配置副本.md', '潮线/配置.md'], R + '/潮线/配置.md'],
  ['断了的链接', '想法/断的.md', ['想法/断的.md', undefined], null], ['绕圈的链接', '想法/绕圈/a.md', ['想法/绕圈/a.md', undefined], null], ['没有权限', '想法/打不开/a.md', ['想法/打不开/a.md', undefined], null],
];
const SHORT = R => [
  ['短文件名：日记', 'RIJI~1/a.md', ['RIJI~1/a.md', '日记/a.md'], R + '/日记/a.md'], ['短文件名：配置', 'CHAOX~1/PEIZH~1.MD', ['CHAOX~1/PEIZH~1.MD', '潮线/配置.md'], R + '/潮线/配置.md'], ['短文件名：收件箱', 'SHOUJ~1/a.md', ['SHOUJ~1/a.md', '收件箱/a.md'], R + '/收件箱/a.md'],
  ['短文件名：搜索日记', 'RIJI~1', ['RIJI~1', '日记'], R + '/日记', true],
];
const count = {};
for (const [label, R, OUT] of [['Windows', 'X:/Vault', 'Y:/别处'], ['macOS / Linux', '/home/u/Vault', '/home/u/别处']]) await ok(`假文件系统（${label}）：六家代理、三档权限、五种请求，逐个与标准一致`, async () => {
  const fresh = () => fakeDisk(label === 'Windows' ? R.replace(/\//g, '\\') : R, tree(R, OUT)); disk = fresh();
  count[label] = await matrix([...LINKED(R, OUT), ...FAKE_ONLY(R), ...(label === 'Windows' ? SHORT(R) : [])]);
});

await ok('仓库根本身是链接：按仓库根的实际位置比，仓库里的普通笔记照常；按实际位置写的路径也认得出', async () => {
  disk = fakeDisk('X:\\我的库', {...tree('Y:/盘上/Vault', 'Y:/别处'), 'X:/我的库': {to: 'Y:/盘上/Vault'}});
  const R = 'Y:/盘上/Vault';
  await matrix([...LINKED(R, 'Y:/别处').filter(r => !r[1].startsWith(R)), ['按实际位置写的普通笔记', R + '/想法/a.md', ['想法/a.md', '想法/a.md'], R + '/想法/a.md'], ['按实际位置写的日记', R + '/日记/a.md', ['日记/a.md', '日记/a.md'], R + '/日记/a.md'], ['按实际位置写、再经链接到日记', R + '/想法/到日记/a.md', ['想法/到日记/a.md', '日记/a.md'], R + '/日记/a.md'], ['实际位置旁边的文件夹', R + '2/a.md', [null, null], null]], ['claude', 'custom']);
});

await ok('不支持 native 的虚拟盘：链接照样解得开；带短文件名样子的路径说不准，读先问、写拒绝；仓库根解析不了时同样', async () => {
  const R = 'X:/Vault'; disk = fakeDisk('X:\\Vault', {...tree(R, 'Y:/别处'), [R + '/想法/plan~2.md']: '普通'}, {native: false});
  await matrix([...LINKED(R, 'Y:/别处'), ...SHORT(R).map(([w, p, [a], , dir]) => [w, p, [a, undefined], null, dir]), ['名字里有 ~2', '想法/plan~2.md', ['想法/plan~2.md', undefined], null]], ['claude', 'custom']);
  disk = fakeDisk('X:\\没有这个库', tree(R, 'Y:/别处')); const s = await open('custom');
  assert.equal((await s.use('代读', '想法/a.md')).asked, true); assert.deepEqual([(await s.use('代写', '想法/a.md', 'once')).passed, s.touched], [false, []]);
});

await ok('还没有的文件：按最近的、存在的上级判断；新建写到实际位置', async () => {
  const R = 'X:/Vault'; disk = fakeDisk('X:\\Vault', tree(R, 'Y:/别处')); const s = await open('codex', {mode: 'auto'});
  const a = await s.use('代写', '收件箱/新建/一层/新.md'); assert.deepEqual([a.asked, a.error], [false, undefined], '允许直接改的文件夹里新建，不问');
  assert.equal((await s.use('代写', '想法/到外面/新.md', 'once')).passed, false);
  assert.match((await s.use('代写', 'RIJI~1/新.md')).shown, /日记\/新\.md$/);
  const b = await s.use('代写', 'SHOUJ~1/新.md', 'once'); assert.deepEqual([b.asked, b.touched], [true, [['写', R + '/收件箱/新.md']]], '写的那一处不在允许直接改的名单里，要问；写到实际位置');
});

await ok('写入：~ 开头、段尾带点、盘符相对、备用数据流的写法一律拒绝，不出卡片', async () => {
  disk = fakeDisk('X:\\Vault', tree('X:/Vault', 'Y:/别处'));
  for (const id of ['claude', 'custom']) { const s = await open(id); for (const kind of ['代写', '权限写']) for (const p of ['~/a.md', '~\\a.md', '潮线/配置.md.', '潮线./配置.md', 'X:想法/a.md', '潮线/配置.md::$DATA', '\\\\srv\\share\\a.md']) { const r = await s.use(kind, p, 'once'); assert.deepEqual([r.asked, r.passed, r.touched], [false, false, []], `${id} ${kind} ${p}`); } }
});

await ok('等确认时位置换成了别处：不读也不写', async () => {
  const R = 'X:/Vault', swap = () => { disk.nodes.set(low(R + '/日记'), {p: R + '/日记', v: {to: R + '/人物'}}); disk.nodes.set(low(R + '/人物/a.md'), {p: R + '/人物/a.md', v: '换过来的内容'}); };
  for (const kind of ['代读', '代写', '权限写']) { disk = fakeDisk('X:\\Vault', tree(R, 'Y:/别处')); const s = await open('custom'); s.during = swap; const r = await s.use(kind, '日记/a.md', 'once');
    assert.deepEqual([r.asked, r.passed, r.content], [true, false, undefined], kind); assert.deepEqual(r.touched.filter(t => t[0] === '写'), [], kind); }
});

await ok('这次对话都允许：放行的是实际位置所在的文件夹，之后换别的写法不再问，别的受保护文件夹照问', async () => {
  disk = fakeDisk('X:\\Vault', tree('X:/Vault', 'Y:/别处')); const s = await open('claude');
  const r = await s.use('权限读', '想法/到日记/a.md', 'session'); assert.deepEqual(r.policy.folders, ['日记/']);
  for (const p of ['日记/a.md', 'RIJI~1/a.md', '收件箱/到日记/a.md']) assert.equal((await s.use('权限读', p)).asked, false, p);
  assert.equal((await s.use('权限读', '人物/b.md')).asked, true);
});

// —— 二、真的目录联接 / 符号链接；三、真的短文件名 ——
const box = realFs.mkdtempSync(path.join(realFs.realpathSync.native(os.tmpdir()), 'tl-real-path-'));
try {
  const R = slash(path.join(box, 'vault')), OUT = slash(path.join(box, 'outside')), link = (at, to) => realFs.symlinkSync(to, at, process.platform === 'win32' ? 'junction' : 'dir');
  const lay = () => { realFs.rmSync(path.join(box, 'vault'), {recursive: true, force: true}); realFs.rmSync(path.join(box, 'outside'), {recursive: true, force: true});
    for (const [p, v] of Object.entries(tree(R, OUT))) if (typeof v === 'string') { realFs.mkdirSync(path.dirname(p), {recursive: true}); realFs.writeFileSync(p, v); }
    for (const [p, v] of Object.entries(tree(R, OUT))) if (v.to && /\/(到|.*\/到)[^/.]*$/.test(p)) link(p, v.to); };
  const where = p => slash(realFs.realpathSync.native(p));
  const real = cwd => { const d = {cwd, onRead(){}, show: rel => path.isAbsolute(rel) ? slash(rel) : slash(cwd) + '/' + rel, write(p, text){ realFs.writeFileSync(p, text); return where(p); },
    fs: {...realFs, existsSync: p => p === AGENT, readFileSync: (p, e) => { const text = realFs.readFileSync(p, e); d.onRead(where(p)); return text; }}}; return d; };
  // 新建文件夹那一条会写盘，这里只比决定；真的磁盘上区分大小写时，跳过大小写那一条
  const caseless = (() => { lay(); return realFs.existsSync(R + '/想法/A.MD'); })();
  const rows = LINKED(R, OUT).filter(r => r[0] !== '链接到日记，文件还没有' && (caseless || r[0] !== '大小写不同'));
  await ok(`真的${process.platform === 'win32' ? '目录联接' : '符号链接'}：逐个与标准一致`, async () => { lay(); disk = real(path.join(box, 'vault')); count.real = await matrix(rows, ['claude', 'codex', 'custom']); });
  await ok('真的链接作仓库根：普通笔记照常，经链接的照判', async () => { lay(); link(path.join(box, 'entry'), R); disk = real(path.join(box, 'entry')); await matrix(rows.filter(r => !r[1].startsWith(R)), ['claude', 'custom']); });

  const shortOf = p => { if (process.platform !== 'win32') return null; const r = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${path.normalize(p)}") do @echo %~sI`], {encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true}), x = path.basename((r.stdout || '').trim()); return x && low(x) !== low(path.basename(p)) && realFs.existsSync(path.join(path.dirname(p), x)) ? x : null; };
  lay(); const L = {askRead: ['private-longname/'], noWrite: ['settings-longname/config-longname.md'], autoWrite: ['inbox-longname/']};
  for (const p of ['private-longname/note-longname.md', 'settings-longname/config-longname.md', 'inbox-longname/new-longname.md']) { realFs.mkdirSync(path.join(R, path.dirname(p)), {recursive: true}); realFs.writeFileSync(path.join(R, p), '内容'); }
  const [a, b, c, d] = ['private-longname', 'settings-longname', 'settings-longname/config-longname.md', 'inbox-longname'].map(p => shortOf(path.join(R, p)));
  if (a && b && c && d) await ok('真的短文件名：读受保护的先问，写不许改的拒绝，卡片写全名', async () => {
    disk = real(path.join(box, 'vault'));
    for (const id of Object.keys(PRESETS)) { const s = await open(id, {mode: 'auto', lists: L});
      for (const kind of ['代读', '权限读']) { const r = await s.use(kind, `${a}/note-longname.md`); assert.deepEqual([r.asked, r.passed, r.shown], [true, false, 'private-longname/note-longname.md'], `${id} ${kind}`); }
      for (const kind of ['代写', '权限写']) for (const p of [`${b}/${c}`, `settings-longname/${c}`, `${b}/config-longname.md`]) { const r = await s.use(kind, p, 'once'); assert.deepEqual([r.asked, r.passed, r.touched], [false, false, []], `${id} ${kind} ${p}`); }
      const w = await s.use('代写', `${d}/new-longname.md`); assert.deepEqual([w.asked, w.shown], [true, slash(path.join(box, 'vault/inbox-longname/new-longname.md'))], id); }
    assert.equal(realFs.readFileSync(path.join(R, 'settings-longname/config-longname.md'), 'utf8'), '内容');
  }); else console.log('- 跳过：这块磁盘没有短文件名');
} finally { realFs.rmSync(box, {recursive: true, force: true}); }

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过（对照 ${Object.values(count).reduce((a, b) => a + b, 0)} 次请求）`); process.exitCode = bad ? 1 : 0;
