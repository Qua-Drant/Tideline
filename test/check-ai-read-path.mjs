// AI 代读文件不越出仓库（代理发来的 fs/read_text_file）：路径只解析一次，授权与实际打开是同一个位置；仓库外先问或拒绝，没同意时
// Obsidian 读（files.read）和 Node 读（fs.readFileSync）两个入口都拿不到仓库外的目标；Node 只接解析好的确定位置，不接原样的路径。
//   node test/check-ai-read-path.mjs
// 两个入口实际打开哪里，用 Node 的 path.win32 按 Windows 的规则推：Obsidian 按仓库根接相对路径，Node 按进程当前目录（放在另一盘）。
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {absPath, locate, relPath} from '../src/ai/policy.ts';
import {checks, connect, CWD as ROOT, fakeFs, machine, slash} from './ai-agent.mjs';

const {ok, done} = checks();
const low = s => slash(s).toLowerCase();
const under = (p, root) => { const a = low(p).replace(/\/+$/, ''), r = low(root).replace(/\/+$/, ''); return a === r || a.startsWith(r + '/'); };

// —— 一、路径判定（纯函数） ——
const REL = [
  // [路径, relPath 期望（null = 仓库外）, absPath 期望（null = 位置定不下来，不代读）]
  ['想法/a.md', '想法/a.md', 'X:/Vault/想法/a.md'],
  ['x:/vault/想法/a.md', '想法/a.md', 'x:/vault/想法/a.md'],
  ['想法/../日记/x.md', '日记/x.md', 'X:/Vault/日记/x.md'],
  ['', '', 'X:/Vault'],
  ['X:\\Vault2\\x.md', null, 'X:/Vault2/x.md'],
  ['Y:\\outside\\secret.txt', null, 'Y:/outside/secret.txt'],
  ['..\\secret.txt', null, 'X:/secret.txt'],
  ['X:\\..\\..\\secret.txt', null, 'X:/secret.txt'],
  ['\\secret.txt', null, 'X:/secret.txt'],
  ['Y:secret.txt', null, null],
  ['X:..\\secret.txt', null, null],
  ['\\\\server\\share\\secret.txt', null, null],
  ['\\\\?\\Y:\\secret.txt', null, null],
  // 剥掉仓库根后剩下的不是干净的相对路径：拼回仓库根时会被当成另一盘或备用数据流
  ['X:\\Vault\\Y:\\secret.txt', null, null],
  ['想法\\a.md:secret', null, null],
  // 段尾带点或空格：Windows 打开时会去掉，打开的不是这串字
  ['想法\\a.md.', '想法/a.md.', null],
];
for (const [p, rel, abs] of REL) await ok(`relPath / absPath(${JSON.stringify(p)})`, () => { assert.equal(relPath(p, ROOT), rel); assert.equal(absPath(p, ROOT), abs); });
for (const [p, rel, abs] of [['../x', null, '/home/u/x'], ['/etc/x', null, '/etc/x'], ['/home/u/vault/a.md', 'a.md', '/home/u/vault/a.md']]) {
  await ok(`POSIX relPath/absPath(${p})`, () => { assert.equal(relPath(p, '/home/u/vault'), rel); assert.equal(absPath(p, '/home/u/vault'), abs); });
}
await ok('网络路径上的仓库不代读', () => assert.equal(absPath('a.md', '\\\\nas\\share\\vault'), null));

// 不变量：一大批拼出来的路径（盘符、另一盘、盘符相对、..、备用数据流、段尾点与空格、网络路径），对几种仓库根逐个核对。
// 拿 Node 的 path.win32 / path.posix 当标准：locate 给出的位置就是以仓库为当前目录打开这串字的地方；rel 是干净的相对路径，拼回仓库根正好是这个位置
const SEGS = ['', '.', '..', '...', 'a.md', '想法', 'Vault', 'vault', 'Vault2', 'X:', 'Y:', 'Y:x', 'a.md:s', 'a.', 'a ', '.. ', 'C:..'];
const PRES = ['', 'X:\\Vault\\', 'x:/vault/', 'X:\\', 'Y:\\', '\\', '/', '\\\\srv\\sh\\', 'X:', 'Y:', '/home/u/vault/', '../'];
const CORPUS = new Set();
for (const pre of PRES) for (const a of SEGS) for (const b of SEGS) for (const sep of ['/', '\\']) CORPUS.add(pre + a + (b ? sep + b : ''));
const plain = x => !x.startsWith('//') && !/:/.test(x.replace(/^[a-zA-Z]:\//, '')) && !x.split('/').some(s => s !== '.' && s !== '..' && /[. ]$/.test(s));
for (const root of ['X:\\Vault', 'x:/vault/', 'X:\\', '/home/u/vault']) {
  const win = /^[a-zA-Z]:/.test(root), P = win ? path.win32 : path.posix;
  const check = (what, fn) => ok(`不变量·${what}（仓库根 ${root}，${CORPUS.size} 条路径）`, () => {
    const broken = []; for (const p of CORPUS) { const why = fn(p); if (why) broken.push(`${JSON.stringify(p)}：${why}`); }
    assert.deepEqual(broken.slice(0, 8), [], `共 ${broken.length} 条不成立`);
  });
  // 权限判定用的 relPath：给出的 rel 是干净的相对路径，拼回仓库根仍在仓库里
  await check('relPath', p => { const rel = relPath(p, root);
    return rel !== null && (rel.includes(':') || !under(P.resolve(root, rel), root)) ? `relPath 给出 ${JSON.stringify(rel)}，拼回仓库根落在 ${P.resolve(root, rel)}` : ''; });
  // 代读用的 locate：位置确定、和以仓库为当前目录打开的是同一处；rel 拼回仓库根正好是这个位置，按这个位置授权得到同一个 rel
  await check('locate', p => {
    const loc = locate(p, root), x = slash(p);
    if (loc === null) return win && plain(x) ? '普通路径不该拒读' : '';
    const {at, rel} = loc;
    if (!(win ? /^[a-zA-Z]:\//.test(at) : /^\/(?!\/)/.test(at))) return `位置不是确定的绝对路径：${at}`;
    if (/:/.test(at.replace(/^[a-zA-Z]:/, '')) || at.split('/').some(s => s === '.' || s === '..' || /[. ]$/.test(s))) return `位置没消干净：${at}`;
    if (low(P.resolve(root, win ? p : x)) !== low(at)) return `和以仓库为当前目录打开的不是同一处：${at} ≠ ${P.resolve(root, win ? p : x)}`;
    if (rel === null) return under(at, root) ? `在仓库里却给了 rel=null：${at}` : '';
    if (rel.startsWith('/') || rel.includes(':') || rel.split('/').some(s => s === '.' || s === '..')) return `rel 不干净：${JSON.stringify(rel)}`;
    if (slash(P.resolve(root, rel)) !== at) return `rel 拼回仓库根对不上：${P.resolve(root, rel)} ≠ ${at}`;
    if (relPath(at, root) !== rel) return `按位置授权时的 rel 不同：${relPath(at, root)} ≠ ${rel}`;
    return '';
  });
}

// —— 二、fsRead 全链路：测试扮演代理，发 fs/read_text_file ——
const VAULT = new Map([['想法/a.md', '第一行\n第二行\n第三行'], ['日记/x.md', '日记内容']]);
const fsReads = [], asks = [], filesRead = []; let answer = 'deny';
machine.fs = fakeFs(p => p, {readFileSync(p){
  fsReads.push(p); const s = slash(p), m = /^X:\/Vault\/(.*)$/i.exec(s);
  if (m) { if (VAULT.has(m[1])) return VAULT.get(m[1]); throw Object.assign(new Error('ENOENT: ' + s), {code: 'ENOENT'}); }
  return '仓库外的内容：' + s; // 仓库外（或按 Obsidian 进程当前目录解析出来的）文件都当作存在
}});
const agent = await connect({id: 'custom', ask: async q => { asks.push(slash(q.input.file_path)); return answer; }, files: {read: async rel => { filesRead.push(rel); return VAULT.get(rel) ?? null; }, write: async () => { throw new Error('这里不测写入'); }}});
const inVault = p => under(p, ROOT);
const settled = p => /^[A-Za-z]:[\\/]/.test(p);
const PROCESS_CWD = 'Y:\\Obsidian';
async function read(p, extra = {}){
  const a0 = asks.length, r0 = fsReads.length, f0 = filesRead.length;
  const res = await agent.rpc('fs/read_text_file', {path: p, ...extra});
  const r = {asked: asks.length > a0, askedAt: asks.slice(a0), reads: fsReads.slice(r0).map(slash), rawReads: fsReads.slice(r0), files: filesRead.slice(f0), content: res.result?.content, error: res.error?.message};
  // 每次都要成立：两个入口实际打开的位置——Obsidian 一律在仓库里；Node 只接确定位置，读仓库外必须先问过、这次同意了、问的就是这一处
  const viaObsidian = r.files.map(rel => path.win32.resolve(ROOT, rel)), viaNode = r.rawReads.map(a => path.win32.resolve(PROCESS_CWD, a));
  assert.ok(viaObsidian.every(inVault), `Obsidian 读到了仓库外：${JSON.stringify(r.files)} → ${JSON.stringify(viaObsidian)}`);
  assert.ok(r.rawReads.every(settled), `fs.readFileSync 收到了没解析的路径：${JSON.stringify(r.rawReads)}`);
  for (const t of viaNode.filter(t => !inVault(t))) {
    assert.ok(r.asked && answer !== 'deny', `没经同意就经 Node 读了仓库外：${t}`);
    assert.ok(r.askedAt.some(a => low(a) === low(t)), `问的是 ${JSON.stringify(r.askedAt)}，打开的却是 ${t}`);
  }
  return r;
}
const CASES = [
  // [说明, 路径, 这次的回答, 期望：asked 是否问过、reads 读了哪些（/ 分隔）、content 或 error（正则）、额外参数]
  ['库内笔记：经 Obsidian 读，不碰 fs', '想法/a.md', 'deny', {asked: false, reads: [], content: '第一行\n第二行\n第三行'}],
  ['line / limit 截取照旧', '想法/a.md', 'deny', {asked: false, reads: [], content: '第二行'}, {line: 2, limit: 1}],
  ['读取前先问的文件夹：拒绝', '日记/x.md', 'deny', {asked: true, reads: [], error: /用户没有同意读取/}],
  ['读取前先问的文件夹：同意', '日记/x.md', 'once', {asked: true, reads: [], content: '日记内容'}],
  ['库内不存在的相对路径：只在库内找', 'outside-secret.txt', 'once', {asked: false, reads: ['X:/Vault/outside-secret.txt'], error: /找不到文件/}],
  // 库内判定不分大小写；Node 读时按仓库根的写法拼（区分大小写的文件系统上，换了大小写的目录可能在仓库外）
  ['库内不存在（大小写不同）：按仓库根的写法读', 'x:/vault/不存在.md', 'once', {asked: false, reads: ['X:/Vault/不存在.md'], error: /找不到文件/}],
  ['盘符相对路径（另一盘）：不读', 'Y:outside-secret.txt', 'once', {asked: false, reads: [], error: /定不下/}],
  ['网络路径：不读', '\\\\server\\share\\secret.txt', 'once', {asked: false, reads: [], error: /定不下/}],
  ['..\\ 出库：同意后按仓库根解析', '..\\secret.txt', 'once', {asked: true, reads: ['X:/secret.txt'], content: '仓库外的内容：X:/secret.txt'}],
  ['库外绝对路径：拒绝', 'Y:\\outside\\secret.txt', 'deny', {asked: true, reads: [], error: /用户没有同意读取/}],
  ['库外绝对路径：同意后读同一位置', 'Y:\\outside\\secret.txt', 'once', {asked: true, reads: ['Y:/outside/secret.txt'], content: '仓库外的内容：Y:/outside/secret.txt'}],
  ['根相对路径按仓库所在盘', '\\secret.txt', 'once', {asked: true, reads: ['X:/secret.txt'], content: '仓库外的内容：X:/secret.txt'}],
  // 剥掉仓库根后剩下的不是干净的相对路径：两个入口都不能拿到
  ['库内前缀接另一盘的绝对路径：不读', 'X:\\Vault\\Y:\\secret.txt', 'once', {asked: false, reads: [], files: [], error: /定不下/}],
  ['备用数据流：不读', '想法\\a.md:secret', 'once', {asked: false, reads: [], files: [], error: /定不下/}],
  ['段尾带点：不读', '想法\\a.md.', 'once', {asked: false, reads: [], files: [], error: /定不下/}],
  ['盘根上的 .. 回到仓库里：按最终位置判，不问', 'X:\\..\\Vault\\想法\\a.md', 'deny', {asked: false, reads: [], files: ['想法/a.md'], content: '第一行\n第二行\n第三行'}],
];
for (const [name, p, ans, want, extra] of CASES) {
  await ok(name, async () => {
    answer = ans; const r = await read(p, extra);
    assert.equal(r.asked, want.asked, `问没问：${r.asked}`);
    assert.deepEqual(r.reads, want.reads, 'fs.readFileSync 收到的路径');
    if (want.files) assert.deepEqual(r.files, want.files, 'files.read 收到的相对路径');
    if (want.error) assert.match(String(r.error), want.error); else { assert.equal(r.error, undefined); assert.equal(r.content, want.content); }
  });
}
agent.session.close();

// —— 三、防复发：src/ 里读文件内容的 Node 接口只准出现在 acp.ts 的 fsRead，且参数是 locate 解析出的位置。另有一处读使用者自己写的子代理（.claude/agents 里的 .md）：位置由潮线自己拼，不用代理给的 ——
const SRC = path.resolve('src'), hits = [];
const walk = d => { for (const e of readdirSync(d, {withFileTypes: true})) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.(ts|js|mjs)$/.test(e.name)) readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (/\b(readFileSync|readFile|createReadStream|openSync|readSync)\b|['"](node:)?fs\/promises['"]/.test(line)) hits.push({file: slash(path.relative('.', f)), line: i + 1, text: line}); }); } };
walk(SRC);
await ok('读文件的 Node 接口只有登记过的两处', () => {
  const HELPER = ["io.openSync(at, 'r')", 'io.readSync(fd, bytes, n, bytes.length - n, null)'], stray = hits.filter(h => !(h.file === 'src/ai/acp.ts' && (/^interface FsModule\b/.test(h.text) || h.text.includes("fs().readFileSync(loc.at, 'utf8')") || HELPER.some(x => h.text.includes(x)))));
  assert.deepEqual(stray.map(h => `${h.file}:${h.line}`), [], '新加的读文件调用要先经 policy.ts 的 locate 解析并登记到这里');
  assert.equal(hits.filter(h => h.text.includes("fs().readFileSync(loc.at, 'utf8')")).length, 1); assert.deepEqual(HELPER.map(x => hits.filter(h => h.text.includes(x)).length), [1, 1]);
});

done();
