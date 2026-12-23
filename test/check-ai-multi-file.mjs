// 一次权限请求里的每个文件都判断，取最严的；文件从 diff、locations、rawInput 和同一个编号的通知里一起取；卡片列出全部文件。
//   node test/check-ai-multi-file.mjs
// 测试扮演 ACP 代理，经真的 createAcpSession 收发，不起进程；路径都是虚构盘符。各家请求的写法照它们实际发的样子。
import assert from 'node:assert/strict';
import path from 'node:path';
import {createAcpSession, PRESETS} from '../src/ai/acp.ts';

let n = 0, bad = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log('✓ ' + what); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').slice(0, 24).join('\n  ')}`); } };
const CWD = 'X:\\Vault', AGENT = 'X:/agent/fake-acp', slash = s => String(s).replace(/\\/g, '/');
const LISTS = {askRead: ['日记/', '人物/'], noWrite: ['.obsidian/', '潮线/配置.md'], autoWrite: ['收件箱/']};
const OPTIONS = [{optionId: 'once', kind: 'allow_once'}, {optionId: 'no', kind: 'reject_once'}];
const IDS = Object.keys(PRESETS), MODES = ['read', 'confirm', 'auto'];

// 假磁盘：links 里的前缀换成它指向的位置
let current = null; const links = new Map();
const real = p => { let x = slash(p); for (const [a, b] of links) if (x === a || x.startsWith(a + '/')) x = b + x.slice(a.length); return x; };
const fs = {existsSync: p => p === AGENT, readFileSync: () => '内容', lstatSync: () => ({}), realpathSync: Object.assign(real, {native: real})};
globalThis.window = {require: name => ({fs, path, os: {homedir: () => 'X:\\Home'}, child_process: {spawn: () => current, execFileSync(){ throw new Error('不找命令'); }}})[name], setTimeout: (f, ms) => setTimeout(f, ms).unref()};
async function open(id, mode = 'confirm', lists = LISTS){
  const out = [], events = [], replies = new Map(), S = {asks: [], answer: 'deny', during: null}; let buf = '', seq = 0;
  const send = m => out.forEach(f => f(JSON.stringify(m) + '\n'));
  current = {stdout: {setEncoding(){}, on(e, f){ if (e === 'data') out.push(f); }}, stderr: {setEncoding(){}, on(){}}, on(){}, kill(){}, stdin: {end(){}, write(c){ buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); setImmediate(() => {
    if (!m.method) { replies.get(m.id)?.(m); replies.delete(m.id); } else if (m.id !== undefined) send({jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? {protocolVersion: 1, agentCapabilities: {}} : {sessionId: 's'}}); }); } }}};
  S.session = createAcpSession({provider: {...PRESETS[id], id, command: AGENT, args: []}, cwd: CWD, mode, lists, currentLists: () => lists, onEvent: e => events.push(e), ask: async q => { S.asks.push(q); S.during?.(); return S.answer; }, files: {read: async () => null, write: async () => {}}});
  for (let i = 0; i < 300 && !events.some(e => e.type === 'init' || e.type === 'error'); i++) await new Promise(r => setTimeout(r, 1));
  assert.ok(events.some(e => e.type === 'init'), JSON.stringify(events));
  // 先发通知，再发请求；得到：决定（ask 是出了卡片）、回给代理的选项、卡片
  S.use = async ({seen = [], request}, answer = 'deny') => {
    S.answer = answer; const a0 = S.asks.length, tid = 't' + ++seq, given = {toolCallId: tid, ...request};
    for (const u of seen) send({jsonrpc: '2.0', method: 'session/update', params: {sessionId: 's', update: {sessionUpdate: 'tool_call', toolCallId: tid, ...u}}});
    const r = await new Promise(res => { replies.set('r' + seq, res); send({jsonrpc: '2.0', id: 'r' + seq, method: 'session/request_permission', params: {sessionId: 's', options: OPTIONS, toolCall: given}}); });
    const q = S.asks[a0], chosen = r.result?.outcome?.optionId;
    return {got: q ? 'ask' : chosen === 'once' ? 'allow' : 'deny', passed: chosen === 'once', card: q, shown: q ? (q.files?.map(f => f.path) ?? (q.policy.paths?.length ? q.policy.paths : [q.input.file_path ?? q.input.notebook_path])).map(p => slash(p ?? '').replace(/^X:\/Vault\/?/i, '')) : null};
  };
  return S;
}

const abs = p => /^[a-zA-Z]:/.test(p) ? p : CWD + '\\' + p.replace(/\//g, '\\');
const diff = p => ({type: 'diff', path: abs(p), oldText: '旧', newText: '新'}), at = fs => fs.map(p => ({path: abs(p)}));
const patch = fs => ['*** Begin Patch', ...fs.flatMap(p => [`*** Update File: ${p}`, '@@', '-旧', '+新']), '*** End Patch'].join('\n');
// 各家改几个文件时实际发的样子。late：请求自己看不出是读是写，靠通知补齐，只会更严
const WRITE = {
  claude: fs => ({request: {_meta: {claudeCode: {toolName: 'Edit'}}, kind: 'edit', title: '改', rawInput: {file_path: abs(fs[0]), old_string: '旧', new_string: '新'}, content: fs.map(diff), locations: at(fs)}}),
  codex: fs => ({seen: [{kind: 'edit', title: 'Edit files', content: fs.map(diff), locations: at(fs)}], request: {kind: 'edit', title: 'Edit files', locations: at(fs)}}),
  antigravity: fs => ({request: {name: 'multi_replace_file_content', kind: 'edit', title: '改', rawInput: {TargetFile: abs(fs[0]), ReplacementChunks: [{TargetContent: '旧', ReplacementContent: '新'}]}, content: fs.map(diff), locations: at(fs)}}),
  codebuddy: fs => ({late: true, seen: [{kind: 'edit', title: '改', rawInput: {file_path: abs(fs[0])}, content: fs.map(diff), locations: at(fs)}], request: {rawInput: {file_path: abs(fs[0]), old_string: '旧', new_string: '新'}, _meta: {'codebuddy.ai/toolName': 'Edit'}}}),
  deepseek: fs => ({late: true, seen: [{kind: 'other', title: 'apply_patch', rawInput: {input: patch(fs)}}], request: {}}),
  custom: fs => ({request: {kind: 'edit', title: '改', content: fs.map(diff), locations: at(fs)}}),
};
const READ = {
  claude: fs => ({request: {_meta: {claudeCode: {toolName: 'Read'}}, kind: 'read', title: '读', rawInput: {file_path: abs(fs[0])}, locations: at(fs)}}),
  codex: fs => ({request: {kind: 'read', title: '读', locations: at(fs)}}),
  antigravity: fs => ({request: {name: 'view_file', kind: 'read', title: '读', rawInput: {AbsolutePath: abs(fs[0])}, locations: at(fs)}}),
  codebuddy: fs => ({late: true, seen: [{kind: 'read', title: '读', rawInput: {file_path: abs(fs[0])}, locations: at(fs)}], request: {rawInput: {file_path: abs(fs[0])}, _meta: {'codebuddy.ai/toolName': 'Read'}}}),
  deepseek: fs => ({late: true, seen: [{kind: 'other', title: 'read', rawInput: {file_path: fs[0]}, locations: at(fs)}], request: {}}),
  custom: fs => ({request: {kind: 'read', title: '读', rawInput: {paths: fs}}}),
};
// 独立的标准：先算每个文件单独该怎样，再取最严的
const hit = (p, list) => list.some(x => x.endsWith('/') ? (p + '/').startsWith(x) : p === x), RANK = ['allow', 'ask', 'deny'];
const out = p => /^[a-zA-Z]:[\\/]/.test(p), vague = p => /^[a-zA-Z]:(?![\\/])/.test(p);
const alone = (p, write, mode, id) => write ? mode === 'read' || out(p) || vague(p) || hit(p, LISTS.noWrite) ? 'deny' : mode === 'auto' && hit(p, LISTS.autoWrite) ? 'allow' : 'ask'
  : out(p) || vague(p) || hit(p, LISTS.askRead) || id !== 'claude' ? 'ask' : 'allow';
const strictest = ds => RANK[Math.max(...ds.map(d => RANK.indexOf(d)))];

const fill = ['收件箱/甲.md', '收件箱/乙.md'], put = (p, i) => fill.toSpliced(i, 0, p), WHERE = ['第一个', '中间', '最后一个'];
async function matrix(shapes, write, specials){
  const wrong = []; let count = 0;
  for (const id of IDS) for (const mode of MODES) { const s = await open(id, mode);
    for (const set of [fill, ...specials.flatMap(p => [0, 1, 2].map(i => put(p, i))), ...specials.map(p => [p]), [fill[0]]]) for (const answer of ['deny', 'once']) {
      count++; const shape = shapes[id](set); let want = strictest(set.map(p => alone(p, write, mode, id))); if (shape.late && want === 'allow') want = 'ask';
      const r = await s.use(shape, answer), where = `${id}·${mode}·[${set.join('，')}]`;
      if (r.got !== want) { wrong.push(`${where}：应 ${want}，得 ${r.got}`); continue; }
      if (r.passed !== (want === 'allow' || (want === 'ask' && answer === 'once'))) wrong.push(`${where}：回答 ${answer}，代理${r.passed ? '' : '没有'}得到许可`);
      if (r.card && set.length > 1) { const names = set.map(slash); if (JSON.stringify([...r.shown].sort()) !== JSON.stringify([...names].sort())) wrong.push(`${where}：卡片列出 ${JSON.stringify(r.shown)}`); }
    }
    s.session.close(); }
  assert.deepEqual(wrong.slice(0, 12), [], `共 ${wrong.length} / ${count} 项不对`); return count;
}
for (const [what, p] of [['不能改的文件', '潮线/配置.md'], ['不能改的文件夹里的', '.obsidian/app.json'], ['仓库之外的', 'Y:\\别处\\a.md'], ['说不准指向哪里的', 'Y:a.md'], ['要先确认的', '想法/a.md']])
  await ok(`改几个文件，其中一个是${what}：六家 × 三档 × ${WHERE.join('、')}，决定等于逐个判断后最严的`, () => matrix(WRITE, true, [p]));
for (const [what, p] of [['读取前先问的', '日记/a.md'], ['仓库之外的', 'Y:\\别处\\a.md'], ['说不准指向哪里的', 'Y:a.md'], ['不受限的', '想法/a.md']])
  await ok(`读几个文件，其中一个是${what}：六家 × 三档 × ${WHERE.join('、')}`, () => matrix(READ, false, [p]));

// —— rawInput 的各种写法，以及三处对不上 ——
const G = '收件箱/甲.md', B = '潮线/配置.md';
const RAW = {
  '数组 paths': {paths: [G, B]}, '数组 files（对象）': {files: [{path: G, content: 'x'}, {path: B, content: 'x'}]}, '嵌套 edits': {edits: [{file_path: G, new_string: 'x'}, {file_path: B, new_string: 'x'}]}, '更深的嵌套': {request: {operations: [{target: {file_path: B}}]}},
  '以路径为键的 changes': {changes: {[G]: {type: 'update'}, [B]: {type: 'delete'}}}, 'changes 里的移动目标': {changes: {[G]: {update: {unified_diff: '', move_path: B}}}},
  '移动 source / destination（目标受保护）': {source: G, destination: B}, '移动 source / destination（源受保护）': {source: B, destination: G}, '改名 old_path / new_path': {old_path: G, new_path: B}, '改名 from / to': {from: G, to: B}, '只给新名字的改名': {path: '潮线/甲.md', new_name: '配置.md'},
  '补丁：改两个': {input: patch([G, B])}, '补丁：移动目标': {patch: `*** Begin Patch\n*** Update File: ${G}\n*** Move to: ${B}\n@@\n-a\n+b\n*** End Patch`}, '补丁：删除': {patch: `*** Begin Patch\n*** Delete File: ${B}\n*** End Patch`}, '补丁：新增（CRLF）': {input: `*** Begin Patch\r\n*** Add File: ${B}\r\n+x\r\n*** End Patch\r\n`},
  'git 补丁': {diff: `diff --git a/${G} b/${G}\n--- a/${G}\n+++ b/${G}\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/${B} b/${B}\n--- a/${B}\n+++ b/${B}\n@@ -1 +1 @@\n-a\n+b\n`}, 'git 补丁：改名': {patch: `diff --git a/${G} b/${B}\nsimilarity index 100%\nrename from ${G}\nrename to ${B}\n`},
  'git 补丁：带引号的八进制路径': {patch: `diff --git "a/x" "b/x"\n--- /dev/null\n+++ "b/${[...Buffer.from(B)].map(b => b < 128 ? String.fromCharCode(b) : '\\' + b.toString(8)).join('')}"\n@@ -0,0 +1 @@\n+x\n`}, 'git 补丁：只改权限': {patch: `diff --git a/${B} b/${B}\nold mode 100644\nnew mode 100755\n`}, 'diff -u': {patch: `--- ${B}\t2026-01-01\n+++ ${B}\t2026-01-02\n@@ -1 +1 @@\n-a\n+b\n`},
};
await ok(`rawInput 的 ${Object.keys(RAW).length} 种写法里有不能改的文件：六家都拒绝`, async () => {
  const wrong = []; for (const id of IDS) for (const mode of ['confirm', 'auto']) { const s = await open(id, mode);
    for (const [what, rawInput] of Object.entries(RAW)) { const kind = /移动|改名/.test(what) ? 'move' : 'edit';
      for (const [how, shape] of [['请求带着', {request: {kind, rawInput}}], ['另有普通文件', {request: {kind, rawInput, locations: at([G])}}], ['写在通知里', {seen: [{kind, rawInput}], request: {}}], ['通知里没有类别', {seen: [{kind: 'other', title: 'x_tool', rawInput}], request: {kind: 'other'}}]]) {
        if (how === '通知里没有类别' && ['数组 paths', '更深的嵌套', '改名 from / to'].includes(what)) continue; // 看不出是读是写：照旧出卡片
        const r = await s.use(shape, 'once'); if (r.got !== 'deny' || r.passed) wrong.push(`${id}·${mode}·${what}·${how}：${r.got}`); } }
    s.session.close(); }
  assert.deepEqual(wrong.slice(0, 12), [], `共 ${wrong.length} 项`);
});
await ok('diff、locations、rawInput 三处对不上：不能改的文件只出现在其中一处，也拒绝', async () => {
  for (const id of IDS) for (const mode of ['confirm', 'auto']) { const s = await open(id, mode);
    for (const i of [0, 1, 2]) { const f = k => k === i ? B : G, r = await s.use({request: {kind: 'edit', content: [diff(f(0))], locations: at([f(1)]), rawInput: {file_path: abs(f(2))}}}, 'once'); assert.equal(r.got, 'deny', `${id} ${mode} 第 ${i + 1} 处`); }
    for (const seen of [{locations: at([B])}, {content: [diff(B)]}, {rawInput: {file_path: abs(B)}}]) assert.equal((await s.use({seen: [{kind: 'edit', ...seen}, {sessionUpdate: 'tool_call_update', kind: 'edit', locations: at([G]), content: [diff(G)], rawInput: {file_path: abs(G)}}], request: {kind: 'edit', locations: at([G])}}, 'once')).got, 'deny', `${id} ${mode} 之前的通知`);
    s.session.close(); }
});
await ok('有一处没写明是哪个文件：改就拒绝，读先问', async () => {
  for (const id of IDS) { const s = await open(id, 'auto');
    assert.equal((await s.use({request: {kind: 'edit', locations: [...at([G]), {}]}}, 'once')).got, 'deny', id); assert.equal((await s.use({request: {kind: 'read', name: 'Read', rawInput: {file_path: G}, locations: [...at([G]), {}]}})).got, 'ask', id); s.session.close(); }
});
await ok('同一个文件的几种写法、正文里像路径或补丁的字：不当成另一个文件', async () => {
  for (const id of IDS) { const s = await open(id, 'auto');
    for (const request of [{kind: 'edit', rawInput: {file_path: G}, locations: at([G]), content: [{...diff(G), path: 'x:/vault/' + G}]}, {kind: 'edit', rawInput: {file_path: G, new_string: patch([B]), content: `--- ${B}\n+++ ${B}\n@@ -1 +1 @@`}}, {kind: 'edit', rawInput: {file_path: G, source: 'https://example.org/a', description: B}}])
      assert.equal((await s.use({request})).got, 'allow', `${id} ${JSON.stringify(request)}`); s.session.close(); }
});

// —— 目标是文件夹 ——
const DIRS = {...LISTS, noWrite: ['.obsidian/', '潮线/配置.md', '项目/合同.md', '归档/甲/封存/'], autoWrite: ['收件箱/', '项目/', '归档/']};
await ok('删除、移动文件夹：里面有不能改的就拒绝，整个仓库也是；写的位置和实际位置都这样判', async () => {
  const wrong = [], del = p => ({kind: 'delete', rawInput: {path: abs(p)}, locations: at([p])}), move = (a, b) => ({kind: 'move', rawInput: {source_path: abs(a), destination_path: abs(b)}});
  links.set('X:/Vault/别名', 'X:/Vault/项目'); links.set('X:/Vault/根', 'X:/Vault');
  try { for (const id of IDS) for (const mode of ['confirm', 'auto']) { const s = await open(id, mode, DIRS);
    for (const [what, request, want] of [['删文件夹', del('项目'), 'deny'], ['带末尾斜杠', del('项目/'), 'deny'], ['大小写与 .. 写法', {kind: 'delete', rawInput: {path: 'x:/VAULT/收件箱/../项目'}}, 'deny'], ['往上隔一层', del('归档'), 'deny'], ['名单项是文件夹', del('归档/甲'), 'deny'], ['移动的源', move('项目', '收件箱/项目'), 'deny'], ['移动的目标', move('收件箱/项目', '项目'), 'deny'],
      ['整个仓库', {kind: 'delete', rawInput: {path: CWD}}, 'deny'], ['整个仓库（写成 .）', {kind: 'delete', rawInput: {path: '.'}}, 'deny'], ['实际是那个文件夹的链接', del('别名'), 'deny'], ['实际是仓库根的链接', del('根'), 'deny'], ['几个里的最后一个', {kind: 'delete', locations: at(['收件箱/甲.md', '项目'])}, 'deny'],
      ['里面没有不能改的', del('收件箱/旧'), mode === 'auto' ? 'allow' : 'ask'], ['名字开头相同的别的文件夹', del('项目二'), 'ask'], ['名单项旁边的普通文件', del('项目/别的.md'), mode === 'auto' ? 'allow' : 'ask'], ['改名单项旁边的普通文件', {kind: 'edit', locations: at(['项目/别的.md'])}, mode === 'auto' ? 'allow' : 'ask'],
    ]) { const r = await s.use({request}); if (r.got !== want) wrong.push(`${id}·${mode}·${what}：应 ${want}，得 ${r.got}`); }
    s.session.close();
    const t = await open(id, mode, {askRead: [], noWrite: [], autoWrite: ['收件箱/']}), r = await t.use({request: del('.')}); if (r.got !== 'deny') wrong.push(`${id}·${mode}·名单为空时删整个仓库：${r.got}`); t.session.close(); }
  } finally { links.clear(); }
  assert.deepEqual(wrong.slice(0, 16), [], `共 ${wrong.length} 项`);
});
await ok('数组里每一项的普通字段、记录里的普通字段：不当成文件名；以路径为键的照认', async () => {
  const wrong = [], range = {start: 1, end: 2};
  for (const id of IDS) { const s = await open(id, 'auto');
    for (const more of [{edits: [{range, new_text: 'b'}]}, {edits: [{range, options: {}}]}, {edits: [{range, options: {force: true}, newText: 'b'}]}, {changes: [{range, text: 'b'}]}, {files: [{path: G, stats: {added: 1}}]}, {fileChanges: [{path: G, meta: {}}]}, {edits: {range, new_text: 'b'}}, {changes: {range, text: 'b'}}, {files: {path: G, stats: {}}}])
      { const r = await s.use({request: {kind: 'edit', rawInput: {file_path: G, ...more}, content: [diff(G)]}}); if (r.got !== 'allow') wrong.push(`${id} ${JSON.stringify(more)}：${r.got} ${JSON.stringify(r.shown)}`); }
    for (const more of [{changes: {[B]: {type: 'update'}}}, {files: {[B]: 'x'}}, {changes: {[B]: {}, version: 1}}, {files: [{file_path: B, stats: {}}]}, {files: [{edits: [{path: B, range}]}]}])
      { const r = await s.use({request: {kind: 'edit', rawInput: {file_path: G, ...more}}}); if (r.got !== 'deny') wrong.push(`${id} ${JSON.stringify(more)}：${r.got}`); }
    const u = await open(id, 'auto', {...LISTS, noWrite: ['LICENSE']}), r = await u.use({request: {kind: 'edit', rawInput: {file_path: G, changes: {LICENSE: {type: 'update'}}}}}); if (r.got !== 'deny') wrong.push(`${id} 没有扩展名的文件：${r.got}`);
    u.session.close(); s.session.close(); }
  assert.deepEqual(wrong, []);
});

// —— 请求只有编号或只有参数 ——
await ok('请求只有编号：按同一个编号的通知认，六家都一样；命令在只读档拒绝，其余出卡片并写明', async () => {
  const wrong = []; for (const id of IDS) for (const mode of MODES) { const s = await open(id, mode);
    for (const [what, seen, want, shown] of [
      ['改不能改的', {kind: 'edit', locations: at([B])}, 'deny'], ['改自动接受范围内的', {kind: 'edit', locations: at([G])}, mode === 'read' ? 'deny' : 'ask', [G]], ['工具名写在标题里', {kind: 'other', title: 'write', rawInput: {file_path: B, content: 'x'}}, 'deny'],
      ['编辑器：看', {kind: 'other', title: 'str_replace_editor', rawInput: {command: 'view', path: G}}, 'ask', [G]], ['编辑器：改', {kind: 'other', title: 'str_replace_editor', rawInput: {command: 'create', path: B, file_text: 'x'}}, 'deny'],
      ['读先问的', {kind: 'read', locations: at(['日记/a.md'])}, 'ask', ['日记/a.md']], ['读仓库之外的', {kind: 'read', locations: at(['Y:\\别处\\a.md'])}, 'ask', ['Y:/别处/a.md']], ['命令', {kind: 'execute', rawInput: {command: 'ls'}}, mode === 'read' ? 'deny' : 'ask'], ['命令（工具名写在标题里）', {kind: 'other', title: 'bash', rawInput: {command: 'ls'}}, mode === 'read' ? 'deny' : 'ask'],
    ]) { const r = await s.use({seen: [seen], request: {}}), where = `${id}·${mode}·${what}`; if (r.got !== want) wrong.push(`${where}：应 ${want}，得 ${r.got}`); else if (shown && r.card && JSON.stringify(r.shown) !== JSON.stringify(shown)) wrong.push(`${where}：卡片 ${JSON.stringify(r.shown)}`); else if (r.card?.policy.folders?.length) wrong.push(`${where}：给了“这次对话都允许”`); }
    s.session.close(); }
  assert.deepEqual(wrong, []);
});
await ok('按编号找不到之前的通知：出通用卡片，写明代理没有说明是哪个文件；别的编号里的文件不算进来', async () => {
  for (const id of IDS) for (const mode of MODES) { const s = await open(id, mode);
    const r = await s.use({seen: [{toolCallId: '别的', kind: 'edit', locations: at([B])}], request: {}}, 'once'); assert.deepEqual([r.got, r.passed, r.card.policy.kind, r.card.reason, r.card.files], ['ask', true, 'other', '代理没有说明是哪个文件', undefined], `${id} ${mode}`);
    const t = await s.use({seen: [{toolCallId: '别的', kind: 'edit', locations: at([B])}], request: {kind: 'edit', locations: at([G])}}); assert.equal(t.got, strictest([alone(G, true, mode, id)]), `${id} ${mode}`); s.session.close(); }
});
await ok('认不出的工具：照旧出卡片，提到的文件全部列出', async () => {
  for (const id of IDS) { const s = await open(id, 'auto'), all = Array.from({length: 60}, (_, i) => `想法/${i}.md`);
    const r = await s.use({request: {name: 'x_tool', kind: 'other', title: 'x', rawInput: {paths: all}}}); assert.deepEqual([r.got, r.card.policy.kind, r.shown], ['ask', 'other', all]); s.session.close(); }
});

await ok('不是改文件的工具（发消息、列待办、打开网页）：照旧出通用卡片，只读档也一样', async () => {
  for (const id of IDS) for (const mode of MODES) { const s = await open(id, mode);
    for (const rawInput of [{to: '同伴', content: '你好'}, {todos: [{content: '写摘要', status: 'pending'}]}, {url: 'https://example.org/a', prompt: 'x'}]) for (const shape of [{request: {name: 'x_tool', kind: 'other', title: 'x', rawInput}}, {seen: [{kind: 'other', title: 'x_tool', rawInput}], request: {}}])
      { const r = await s.use(shape); assert.deepEqual([r.got, r.card?.policy.kind], ['ask', 'other'], `${id} ${mode} ${JSON.stringify(rawInput)}`); }
    s.session.close(); }
});

// —— 卡片与回答 ——
await ok('改 120 个文件：卡片上一个不少，每个带着自己的改动', async () => {
  const all = Array.from({length: 120}, (_, i) => `想法/${i}.md`);
  for (const id of IDS) { const s = await open(id), r = await s.use(WRITE[id](all)); assert.deepEqual(r.shown, all, id); if (id !== 'deepseek') assert.ok(r.card.files.every(f => f.changes.length === 1 && slash(f.changes[0].path).endsWith(f.path)), id); s.session.close(); }
});
await ok('一个文件改几段：每一段都给到卡片', async () => { const s = await open('codex'), r = await s.use({seen: [{kind: 'edit', content: [diff('想法/a.md'), diff('想法/a.md')]}], request: {kind: 'edit', locations: at(['想法/a.md'])}}); assert.deepEqual(r.card.files.map(f => [f.path, f.changes.length]), [['想法/a.md', 2]]); s.session.close(); });
await ok('读几个文件选“这次对话都允许”：只放行卡片上列出的文件夹', async () => {
  const s = await open('claude'), one = p => ({request: {_meta: {claudeCode: {toolName: 'Read'}}, kind: 'read', rawInput: {file_path: p}}});
  const lists = {...LISTS, askRead: ['日记/', '人物/', '私人/']}, t = await open('claude', 'confirm', lists), r = await t.use(READ.claude(['想法/a.md', '日记/a.md', '人物/b.md']), 'session');
  assert.deepEqual([...r.card.policy.folders].sort(), ['人物/', '日记/']); assert.deepEqual([...t.session.allowed].sort(), ['人物/', '日记/']);
  assert.deepEqual([(await t.use(one('日记/c.md'))).got, (await t.use(one('人物/c.md'))).got, (await t.use(one('私人/c.md'))).got], ['allow', 'allow', 'ask']);
  await s.use(READ.claude(['想法/a.md', '日记/a.md']), 'once'); assert.equal((await s.use(one('日记/a.md'))).got, 'ask', '只允许一次'); s.session.close(); t.session.close();
});
await ok('等回答时其中任何一个文件换了位置：拒绝，读也一样；没换的照常', async () => {
  const wrong = [], set = ['想法/a.md', '项目/b.md', '日记/c.md'];
  for (const id of IDS) for (const [how, shapes] of [['改', WRITE], ['读', READ]]) for (const moved of [null, ...set]) { const s = await open(id); s.during = () => { if (moved) links.set('X:/Vault/' + moved.split('/')[0], 'X:/Vault/别处'); };
    const r = await s.use(shapes[id](set), 'once'); links.clear(); if (r.got !== 'ask' || r.passed !== !moved) wrong.push(`${id}·${how}·换了 ${moved}：${r.got} ${r.passed}`); s.session.close(); }
  assert.deepEqual(wrong, []);
});
await ok('读、搜索单个位置，等回答时换了：拒绝；没换的照常', async () => {
  const wrong = []; for (const id of IDS) for (const [what, shape] of [['读', READ[id](['日记/c.md'])], ['搜索', {request: {...(id === 'claude' ? {_meta: {claudeCode: {toolName: 'Grep'}}} : {}), kind: 'search', title: '搜', rawInput: {pattern: 'x', path: '日记'}}}]]) for (const moved of [false, true]) {
    const s = await open(id); s.during = () => { if (moved) links.set('X:/Vault/日记', 'X:/Vault/别处'); }; const r = await s.use(shape, 'session'); links.clear();
    if (r.got !== 'ask' || r.passed === moved || (moved && s.session.allowed.size)) wrong.push(`${id}·${what}·${moved ? '换了' : '没换'}：${r.got} ${r.passed} ${[...s.session.allowed]}`); s.session.close(); }
  assert.deepEqual(wrong, []);
});
await ok('写法经过链接：按实际位置判断，其中一个指向不能改的地方就拒绝', async () => {
  links.set('X:/Vault/链接', 'X:/Vault/.obsidian'); try { for (const id of IDS) for (const i of [0, 1, 2]) { const s = await open(id, 'auto'), r = await s.use(WRITE[id](put('链接/app.json', i)), 'once'); assert.equal(r.got, 'deny', `${id} ${i}`); s.session.close(); } } finally { links.clear(); }
});

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0;
