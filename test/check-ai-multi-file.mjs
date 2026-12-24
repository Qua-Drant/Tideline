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

// 假磁盘：links 里的前缀换成它指向的位置，stuck 里的查不出实际位置
let current = null; const links = new Map(), stuck = new Set();
const real = p => { let x = slash(p); if (stuck.has(x)) throw Object.assign(new Error('EACCES'), {code: 'EACCES'}); for (const [a, b] of links) if (x === a || x.startsWith(a + '/')) x = b + x.slice(a.length); return x; };
const fs = {existsSync: p => p === AGENT, readFileSync: () => '内容', lstatSync: () => ({}), realpathSync: Object.assign(real, {native: real})};
globalThis.window = {require: name => ({fs, path, os: {homedir: () => 'X:\\Home'}, child_process: {spawn: () => current, execFileSync(){ throw new Error('不找命令'); }}})[name], setTimeout: (f, ms) => setTimeout(f, ms).unref()};
async function open(id, mode = 'confirm', lists = LISTS, cwd = CWD){
  const out = [], events = [], replies = new Map(), S = {asks: [], answer: 'deny', during: null}; let buf = '', seq = 0;
  const send = m => out.forEach(f => f(JSON.stringify(m) + '\n'));
  current = {stdout: {setEncoding(){}, on(e, f){ if (e === 'data') out.push(f); }}, stderr: {setEncoding(){}, on(){}}, on(){}, kill(){}, stdin: {end(){}, write(c){ buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); setImmediate(() => {
    if (!m.method) { replies.get(m.id)?.(m); replies.delete(m.id); } else if (m.id !== undefined) send({jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? {protocolVersion: 1, agentCapabilities: {}} : {sessionId: 's', ...(id === 'claude' ? {configOptions: [{id: 'mode', category: 'mode', currentValue: 'default', options: [{value: 'default'}]}]} : {})}}); }); } }}};
  S.session = createAcpSession({provider: {...PRESETS[id], id, command: AGENT, args: []}, cwd, mode, lists, currentLists: () => lists, onEvent: e => events.push(e), ask: async q => { S.asks.push(q); S.during?.(); return S.answer; }, files: {read: async () => null, write: async () => {}}});
  for (let i = 0; i < 300 && !events.some(e => e.type === 'init' || e.type === 'error'); i++) await new Promise(r => setTimeout(r, 1));
  assert.ok(events.some(e => e.type === 'init'), JSON.stringify(events));
  S.tell = u => send({jsonrpc: '2.0', method: 'session/update', params: {sessionId: 's', update: {sessionUpdate: 'tool_call_update', toolCallId: 't' + seq, ...u}}});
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
// 等回答时代理写的那个路径（经过链接）改指到别处：卡片上写的位置没变，也不算数
const LINK = 'X:/Vault/想法/链', D = '日记/c.md', SEARCH = {
  Grep: (id, p) => ({request: {...(id === 'claude' ? {_meta: {claudeCode: {toolName: 'Grep'}}} : {name: 'Grep'}), kind: 'search', title: '搜', rawInput: {pattern: 'x', path: p}}}),
  Glob: (id, p) => ({request: {...(id === 'claude' ? {_meta: {claudeCode: {toolName: 'Glob'}}} : {name: 'Glob'}), kind: 'search', title: '找', rawInput: {pattern: p + '/*.md'}}}),
};
await ok('等回答时，代理写的路径改指到别处：读、改、搜索，一个和几个文件都拒绝；没变的照常', async () => {
  const wrong = [], via = ['想法/链/c.md'], some = ['想法/a.md', '想法/链/c.md', '项目/b.md'];
  for (const id of IDS) for (const [what, shape] of [['读一个', READ[id](via)], ['读几个', READ[id](some)], ['改一个', WRITE[id](via)], ['改几个', WRITE[id](some)], ['搜索', SEARCH.Grep(id, '想法/链')], ['按名字找', SEARCH.Glob(id, '想法/链')]])
    for (const [how, during, passed] of [['没变', () => {}, true], ['改指到别处', () => links.set(LINK, 'X:/Vault/.obsidian'), false], ['链接没了', () => links.delete(LINK), false], ['变得说不准', () => { stuck.add('X:/Vault/想法/链/c.md'); stuck.add('X:/Vault/想法/链'); }, false], ['仓库根改指到别处', () => links.set('X:/Vault', 'Z:/别的库'), false]]) {
      links.set(LINK, 'X:/Vault/日记'); const s = await open(id); s.during = during; const r = await s.use(shape, 'once'); links.clear(); stuck.clear();
      if (r.got !== 'ask' || r.passed !== passed) wrong.push(`${id}·${what}·${how}：${r.got} ${r.passed}`); s.session.close(); }
  assert.deepEqual(wrong.slice(0, 12), [], `共 ${wrong.length} 项`);
});
await ok('判断时说不准在哪里：回答时还说不准的按回答，变得说得准了就拒绝', async () => {
  const wrong = []; for (const id of IDS) for (const set of [['想法/a.md'], ['想法/a.md', '想法/b.md']]) for (const clears of [false, true]) {
    stuck.add('X:/Vault/想法/a.md'); const s = await open(id); s.during = () => { if (clears) stuck.clear(); }; const r = await s.use(READ[id](set), 'once'); stuck.clear();
    if (r.got !== 'ask' || r.passed === clears) wrong.push(`${id}·${set.length}·${clears}：${r.got} ${r.passed}`); s.session.close(); }
  assert.deepEqual(wrong, []);
});
await ok('区分大小写的磁盘：只差大小写的两个写法各判断一次，卡片上分开列；不区分的合成一个', async () => {
  const root = '/home/u/vault', lists = {askRead: ['日记/'], noWrite: ['潮线/配置.md'], autoWrite: ['想法/']}; links.set(root + '/想法/A.md', root + '/潮线/配置.md'); links.set(root + '/想法/B.md', root + '/日记/x.md');
  try { for (const id of IDS) { const s = await open(id, 'auto', lists, root), e = fs => ({request: {kind: 'edit', rawInput: {file_path: fs[0]}, locations: fs.map(path => ({path}))}});
    assert.equal((await s.use(e(['想法/a.md', '想法/A.md']))).got, 'deny', id); assert.equal((await s.use({request: {_meta: {claudeCode: {toolName: 'Read'}}, kind: 'read', rawInput: {file_path: '想法/b.md'}, locations: [{path: '想法/B.md'}]}})).got, 'ask', id);
    assert.deepEqual((await s.use(e(['项目/c.md', '项目/C.md']))).shown, ['项目/c.md', '项目/C.md'], id); s.session.close(); } } finally { links.clear(); }
  const s = await open('custom'), r = await s.use({request: {kind: 'edit', locations: at(['项目/c.md', '项目/C.md'])}}); assert.equal(r.card.files, undefined); s.session.close();
});

await ok('等回答时同一个编号又来了通知：说了别的文件或别的类别就拒绝；只是换个写法、重复一遍的照常', async () => {
  const wrong = []; for (const id of IDS) for (const [what, shape, later, passed] of [['改，多一个文件', WRITE[id]([G, '想法/a.md']), {locations: at(['想法/b.md'])}, false], ['改，多一个没写明的', WRITE[id]([G, '想法/a.md']), {locations: [{}]}, false], ['读，后来说要改', READ[id]([D]), {kind: 'edit'}, false], ['读，多一个文件', READ[id]([D]), {rawInput: {file_path: '日记/d.md'}}, false],
    ['改，重复一遍', WRITE[id]([G, '想法/a.md']), {kind: 'edit', locations: at([G])}, true], ['读，换个写法', READ[id]([D]), {kind: 'read', locations: [{path: 'x:/vault/' + D}]}, true], ['只有状态', READ[id]([D]), {status: 'in_progress'}, true]]) {
    const s = await open(id); s.during = () => s.tell(later); const r = await s.use(shape, 'once'); if (r.got !== 'ask' || r.passed !== passed) wrong.push(`${id}·${what}：${r.got} ${r.passed}`); s.session.close(); }
  assert.deepEqual(wrong, []);
});

// —— 补丁里前面有空格的指令 ——
const lines = (...x) => ['*** Begin Patch', ...x, '*** End Patch'].join('\n');
await ok('补丁：正文里带空格的指令是笔记内容；其余地方缩进的指令照样算', async () => {
  const wrong = [], sent = {request: input => ({request: {kind: 'edit', rawInput: {input}, locations: at([G])}}), notice: input => ({seen: [{kind: 'other', title: 'apply_patch', rawInput: {input}}], request: {}})};
  const cases = [
    ['正文里的上下文行', lines(`*** Update File: ${G}`, '@@', ' 说明', ` *** Delete File: ${B}`, ` *** Move to: ${B}`, ' *** End Patch', ` *** Add File: ${B}`, '-旧', '+新'), false], ['增删的行', lines(`*** Update File: ${G}`, '@@', `-*** Delete File: ${B}`, `+*** Update File: ${B}`), false], ['新笔记的正文', lines(`*** Add File: ${G}`, `+*** Delete File: ${B}`, `+ *** Delete File: ${B}`), false],
    ['正文第一行像移动', lines(`*** Update File: ${G}`, ` *** Move to: ${B}`, '-旧', '+新'), false], ['增删的行像 diff 的开头', lines(`*** Update File: ${G}`, '@@', `--- ${B}`, `+++ ${B}`, '@@', '-旧', '+新'), false], ['缩进的 Update 之后的正文', lines(` *** Update File: ${G}`, '@@', ` *** Delete File: ${B}`, '-旧', '+新'), false],
    ['diff 的上下文行', `diff --git a/${G} b/${G}\n--- a/${G}\n+++ b/${G}\n@@ -1,2 +1,2 @@\n *** Delete File: ${B}\n-旧\n+新\n`, false], ['没有 diff --git 的', `--- a/${G}\n+++ b/${G}\n@@ -1,2 +1,2 @@\n *** Delete File: ${B}\n-旧\n+新\n`, false],
    ['紧跟开头', lines(` *** Delete File: ${B}`), true], ['制表符', lines(`\t*** Delete File: ${B}`), true], ['特殊空格', lines(`\u0085\u00a0*** Delete File: ${B}\u0085`), true], ['Add 之后', lines(`*** Add File: ${G}`, '+x', ` *** Delete File: ${B}`), true], ['Delete 之后', lines(`*** Delete File: ${G}`, `  *** Update File: ${B}`, '@@', '-旧', '+新'), true], ['正文之后顶格的', lines(`*** Update File: ${G}`, '@@', ' x', '-旧', '+新', `*** Delete File: ${B}`), true],
    ['下一段补丁里缩进的', lines(`*** Update File: ${G}`, '@@', '-旧', '+新') + '\n' + lines(` *** Delete File: ${B}`), true], ['行尾多一个回车', lines(`*** Delete File: ${B}\r`).replace(/\n/g, '\r\n'), true], ['名字里有制表符', lines(`*** Delete File: 收件箱/x\t/../../${B}`), true], ['没写名字', lines(`*** Update File: ${G}`, '@@', '-旧', '+新', '*** Delete File:  '), true],
  ];
  for (const id of IDS) { const s = await open(id, 'auto'), r = await s.use({request: {kind: 'edit', locations: at([G]), rawInput: lines(` *** Delete File: ${B}`)}}); assert.equal(r.got, 'deny', '参数整个是补丁'); for (const [what, text, no] of cases) for (const [how, f] of Object.entries(sent)) { const r = await s.use(f(text)), want = no ? 'deny' : how === 'notice' ? 'ask' : 'allow'; if (r.got !== want) wrong.push(`${id}·${what}·${how}：应 ${want}，得 ${r.got}`); } s.session.close(); }
  assert.deepEqual(wrong, []);
});
await ok('普通笔记的正文写着补丁指令、diff --git 或不能改的文件名：照常能改', async () => {
  const wrong = [], bodies = [` *** Delete File: ${B}\n*** Delete File: ${B}`, `diff --git a/${B} b/${B}\n--- a/${B}\n+++ b/${B}\n@@ -1 +1 @@\n-a\n+b`, `配置在 ${B}，不要改\n${abs(B)}`];
  for (const id of IDS) for (const mode of ['confirm', 'auto']) { const s = await open(id, mode);
    for (const body of bodies) for (const [how, shape] of [['替换', {request: {kind: 'edit', name: 'Edit', _meta: {claudeCode: {toolName: 'Edit'}}, rawInput: {file_path: abs(G), old_string: body, new_string: body + '\n新'}, content: [{...diff(G), oldText: body, newText: body + '\n新'}], locations: at([G])}}], ['整篇写', {request: {kind: 'edit', name: 'Write', _meta: {claudeCode: {toolName: 'Write'}}, rawInput: {file_path: abs(G), content: body}, content: [{...diff(G), newText: body}], locations: at([G])}}],
      ['补丁', {request: {kind: 'edit', rawInput: {input: lines(`*** Update File: ${G}`, '@@', ...body.split('\n').map(l => ' ' + l), '-旧', '+新')}, locations: at([G])}}], ['补丁里新增', {request: {kind: 'edit', rawInput: {input: lines(`*** Add File: ${G}`, ...body.split('\n').map(l => '+' + l))}, locations: at([G])}}]])
      { const r = await s.use(shape, 'once'), want = mode === 'auto' ? 'allow' : 'ask'; if (r.got !== want || !r.passed) wrong.push(`${id}·${mode}·${how}·${body.slice(0, 12)}：${r.got}`); }
    s.session.close(); }
  assert.deepEqual(wrong, []);
});

// —— 类别互相矛盾、缺路径 ——
const named = (tool, more) => ({_meta: {claudeCode: {toolName: tool}}, name: tool, ...more});
await ok('Claude 找文件和搜索：没写 path 的，别处写的整个仓库、之前通知里的另一个模式都算；写了的由模式定范围', async () => {
  const s = await open('claude'), glob = (rawInput, more = {}, seen = []) => ({seen, request: named('Glob', {kind: 'search', rawInput, ...more})}), P = '想法/*.md';
  for (const [what, shape, want] of [['只有模式', glob({pattern: P}), 'allow'], ['自己写了整个仓库，locations 照抄', glob({pattern: P, path: CWD}, {locations: [{path: CWD}]}), 'allow'], ['locations 是仓库根', glob({pattern: P}, {locations: [{path: CWD}]}), 'ask'], ['locations 是 .', glob({pattern: P}, {locations: [{path: '.'}]}), 'ask'], ['search_path 是仓库根', glob({pattern: P, search_path: CWD}), 'ask'], ['path 是空的', glob({pattern: P, path: ''}, {locations: [{path: CWD}]}), 'ask'],
    ['path 是想法，locations 是仓库根', glob({pattern: '*.md', path: '想法'}, {locations: [{path: CWD}]}), 'ask'], ['locations 顶不了没写的 path', glob({pattern: '日记/*.md'}, {locations: at(['想法'])}), 'ask'], ['搜索：locations 顶不了没写的 path', {request: named('Grep', {kind: 'search', rawInput: {pattern: 'x'}, locations: at(['想法'])})}, 'ask'],
    ['之前的模式不一样', glob({pattern: P}, {}, [named('Glob', {kind: 'search', rawInput: {pattern: '日记/*.md'}})]), 'ask'], ['之前的模式一样', glob({pattern: P}, {}, [named('Glob', {kind: 'search', rawInput: {}}), named('Glob', {kind: 'search', rawInput: {pattern: P}})]), 'allow'], ['之前的通知没有工具名', glob({pattern: P}, {}, [{kind: 'search', title: 'Glob', rawInput: {pattern: P}}]), 'allow'], ['之前搜的是整个仓库', {seen: [named('Grep', {kind: 'search', rawInput: {pattern: 'x'}})], request: named('Read', {kind: 'read', rawInput: {file_path: '想法/a.md'}})}, 'ask'],
    ['读整个仓库', {request: named('Read', {kind: 'read', rawInput: {file_path: '.'}})}, 'ask'], ['读整个仓库（绝对路径）', {request: named('Read', {kind: 'read', rawInput: {file_path: CWD}, locations: [{path: CWD}]})}, 'ask'], ['读普通文件，locations 是整个仓库', {request: named('Read', {kind: 'read', rawInput: {file_path: '想法/a.md'}, locations: [{path: CWD}]})}, 'ask'], ['读，一个路径都没写', {request: named('Read', {kind: 'read', rawInput: {}})}, 'ask'], ['读，路径只有空格', {request: named('Read', {kind: 'read', rawInput: {file_path: ' '}})}, 'ask'], ['读，路径不是字符串', {request: named('Read', {kind: 'read', rawInput: {file_path: 3}})}, 'ask']])
    assert.equal((await s.use(shape)).got, want, what);
  s.session.close(); const t = await open('claude', 'confirm', {...LISTS, askRead: ['项目/私密/']}); assert.equal((await t.use({request: named('Read', {kind: 'read', rawInput: {file_path: '项目'}})})).got, 'ask', '读的文件夹里有先问的'); t.session.close();
  const u = await open('claude', 'confirm', {...LISTS, askRead: []}); assert.equal((await u.use({request: named('Read', {kind: 'read', rawInput: {file_path: '.'}})})).got, 'ask', '名单为空'); u.session.close();
});
await ok('写、删、移没写明是哪个文件：拒绝；几个里有一个没写明也拒绝。六家 × 三档', async () => {
  const wrong = []; for (const id of IDS) for (const mode of MODES) { const s = await open(id, mode);
    for (const kind of ['edit', 'delete', 'move']) for (const shape of [{request: {kind}}, ...['', ' ', '\t\n', 3, null, {}, []].flatMap(v => [{request: {kind, rawInput: {path: v}}}, {request: {kind, rawInput: {file_path: v}, locations: []}}]), {request: {kind, rawInput: {paths: [G, '']}}}, {request: {kind, rawInput: {paths: [G, 3]}}}, {request: {kind, rawInput: {files: [{path: G}, {path: ' '}]}}}, {request: {kind, rawInput: {files: [{path: G}, {content: 'x'}]}}}, {request: {kind, rawInput: {source: G, destination: ''}}}, {request: {kind, locations: [...at([G]), {path: ' '}]}},
      {request: {kind, content: [diff(G), {type: 'diff', oldText: 'a', newText: 'b'}], locations: at(['收件箱/乙.md'])}}, {seen: [{kind}], request: {}}, {seen: [{kind, rawInput: {path: ''}}], request: {kind: 'read', name: 'Read'}}]) { const r = await s.use(shape, 'once'); if (r.got !== 'deny' || r.passed) wrong.push(`${id}·${mode}·${JSON.stringify(shape)}：${r.got}`); }
    s.session.close(); }
  assert.deepEqual(wrong.slice(0, 12), [], `共 ${wrong.length} 项`);
});
// 标准：每一处说法单独写成一个信息齐全的单文件请求，各得一个决定；整个请求不能比其中最严的松
await ok('类别从几处来、互相矛盾：不比任何一处单独说时松。六家 × 三档', async () => {
  const wrong = []; let count = 0;
  const TYPE = [['kind', k => ({kind: k}), ['read', 'search', 'edit', 'delete', 'move', 'other']], ['工具名', n => named(n), ['Read', 'Grep', 'Glob', 'Edit', 'apply_patch', 'delete_file']], ['diff', () => ({}), ['diff']], ['参数', () => ({}), ['params']]].flatMap(([src, make, all]) => all.map(v => ({src, what: `${src} ${v}`, v, make: () => make(v)})));
  const put = (t, p) => { const m = t.make(), key = /^(search|Grep|Glob)$/.test(t.v) ? 'path' : 'file_path'; if (t.v === 'diff') return {...m, content: [diff(p)]}; return {...m, rawInput: {[key]: abs(p), ...(t.v === 'params' ? {old_string: 'a', new_string: 'b'} : {}), ...(t.v === 'Glob' ? {pattern: '*.md'} : t.v === 'Grep' ? {pattern: 'x'} : {})}}; };
  const says = t => /^(edit|delete|move|Edit|apply_patch|delete_file|diff|params)$/.test(t.v) ? 'write' : t.v === 'other' ? null : 'read';
  for (const id of IDS) for (const mode of MODES) { const s = await open(id, mode);
    for (const a of TYPE) for (const b of TYPE) for (const [p, q] of [[G, G], [G, B], [B, G], ['日记/a.md', '日记/a.md'], ['日记/a.md', G]]) for (const how of ['同一个请求', '之前的通知']) {
      const x = put(a, p), y = put(b, q); if ((!says(a) && !says(b)) || (how === '同一个请求' && a.src === b.src)) continue; count++;
      const one = how === '之前的通知' ? {seen: [y], request: x} : {request: {...y, ...x, rawInput: {...y.rawInput, ...x.rawInput}, content: [...(y.content || []), ...(x.content || [])], locations: at([p, q])}};
      const want = strictest([a, b].flatMap(t => says(t) ? [p, q].map(f => alone(f, says(t) === 'write', mode, id)) : [])), r = await s.use(one, 'once'); if (RANK.indexOf(r.got) < RANK.indexOf(want)) wrong.push(`${id}·${mode}·${how}·${a.what}（${p}）+ ${b.what}（${q}）：至少 ${want}，得 ${r.got}`); }
    s.session.close(); }
  assert.deepEqual(wrong.slice(0, 12), [], `共 ${wrong.length} / ${count} 项偏松`);
});
await ok('命令带着改动内容：改动也按文件判断，卡片写明要改哪些；不带的照旧', async () => {
  for (const id of IDS) for (const mode of MODES) { const s = await open(id, mode), cmd = {kind: 'execute', title: 'x', rawInput: {command: 'x'}}, no = mode === 'read' ? 'deny' : 'ask';
    assert.equal((await s.use({request: cmd})).got, no); assert.equal((await s.use({request: {...cmd, content: [diff(B)]}})).got, 'deny'); assert.equal((await s.use({seen: [{kind: 'edit', content: [diff(B)]}], request: cmd})).got, 'deny'); assert.equal((await s.use({request: {...cmd, content: [{type: 'diff', oldText: '', newText: 'x'}]}})).got, 'deny');
    const r = await s.use({request: {...cmd, content: [diff(G)]}}); assert.equal(r.got, no); if (r.card) assert.deepEqual([r.card.tool, r.card.input.command, r.card.reason], ['Bash', 'x', '还要改：' + G]); s.session.close(); }
});
await ok('一条消息里写了两个工具名：都算', async () => { const s = await open('claude', 'auto'); assert.equal((await s.use({request: {_meta: {claudeCode: {toolName: 'Read'}}, name: 'Edit', kind: 'read', rawInput: {file_path: B}}})).got, 'deny'); s.session.close(); });
await ok('一处说看、一处说改：按改文件出卡片；说法矛盾的都不给“这次对话都允许”', async () => {
  for (const id of IDS) { const s = await open(id), r = await s.use({request: named('Read', {kind: 'read', rawInput: {file_path: '日记/a.md'}, content: [diff('日记/a.md')]})}); assert.deepEqual([r.got, r.card.policy.kind, r.card.policy.folders, r.card.diff?.newText], ['ask', 'write', undefined, '新'], id);
    const t = await s.use({request: named('Grep', {kind: 'read', rawInput: {pattern: 'x', path: '日记'}})}); assert.deepEqual([t.got, t.card.policy.folders], ['ask', undefined], id); s.session.close(); }
});
await ok('写法经过链接：按实际位置判断，其中一个指向不能改的地方就拒绝', async () => {
  links.set('X:/Vault/链接', 'X:/Vault/.obsidian'); try { for (const id of IDS) for (const i of [0, 1, 2]) { const s = await open(id, 'auto'), r = await s.use(WRITE[id](put('链接/app.json', i)), 'once'); assert.equal(r.got, 'deny', `${id} ${i}`); s.session.close(); } } finally { links.clear(); }
});

// —— 等确认时改了搜索条件 ——
await ok('等确认的时候搜索条件变了：新的范围不在卡片写的位置里，点了允许也不算数；范围没变、只是补全的照常', async () => {
  const wrong = [], glob = (pattern, path) => ({kind: 'search', name: 'Glob', title: '找', rawInput: {pattern, ...(path ? {path} : {})}}), grep = (pattern, path) => ({kind: 'search', name: 'Grep', title: '搜', rawInput: {pattern, ...(path ? {path} : {})}});
  for (const id of IDS) for (const [what, request, later, passed] of [
    ['没变', glob('日记/*.md'), glob('日记/*.md'), true], ['同一个文件夹，换了文件名', glob('日记/*.md'), glob('日记/2026*.md'), true], ['换了要搜的字，文件夹没变', grep('甲', '日记'), grep('乙', '日记'), true],
    ['换成整个仓库', glob('日记/*.md'), glob('**/*.md'), false], ['换了文件夹', glob('日记/*.md'), glob('人物/*.md'), false], ['换到仓库之外', glob('日记/*.md'), glob('Y:/别处/*.md'), false], ['往上一级', glob('日记/*.md'), glob('日记/../人物/*.md'), false], ['去掉了文件夹', grep('甲', '日记'), grep('甲'), false], ['改成 ~ 开头', glob('日记/*.md'), glob('~/*.md'), false],
  ]) { const s = await open(id); s.during = () => s.tell(later); const r = await s.use({request}, 'once'); if (r.got !== 'ask' || r.passed !== passed) wrong.push(`${id}·${what}：${r.got} ${r.passed}`); s.session.close(); }
  assert.deepEqual(wrong, []);
});

// —— 说法矛盾的请求 ——
await ok('通知说要运行命令，请求说的是读文件：卡片写出那条命令，也列出文件；没写明命令的不留空', async () => {
  for (const id of IDS) for (const [rawInput, want] of [[{command: 'del 想法'}, 'del 想法'], [{cmd: 'del 想法'}, 'del 想法'], [{argv: ['del', '想法']}, 'del 想法'], [{CommandLine: 'del 想法'}, 'del 想法'], [{}, '']]) {
    const s = await open(id), r = await s.use({seen: [{kind: 'execute', title: '运行', rawInput}], request: {kind: 'read', title: '读', rawInput: {file_path: abs('想法/a.md')}}}), q = r.card; assert.equal(r.got, 'ask');
    assert.deepEqual([q.policy.kind, q.input.command, q.files?.map(f => f.path)], ['shell', want, ['想法/a.md']], `${id} ${JSON.stringify(rawInput)}`); s.session.close(); }
});
await ok('通知说要运行命令，请求说的是改文件：照改文件出卡片，另外写出那条命令', async () => {
  for (const id of IDS) { const s = await open(id), seen = [{kind: 'execute', title: '运行', rawInput: {command: 'del 想法'}}]; assert.equal((await s.use({seen, request: {kind: 'edit', rawInput: {file_path: abs('想法/a.md')}, content: [diff('想法/a.md')]}})).card.commands.join(), 'del 想法', id);
    assert.equal((await s.use({request: {kind: 'edit', rawInput: {file_path: abs('想法/a.md')}, content: [diff('想法/a.md')]}})).card.commands, undefined, id); s.session.close(); }
});
const run = (rawInput, title = '运行') => ({kind: 'execute', title, rawInput}), LS = 'ls 想法', RM = 'rm -rf 想法';
await ok('卡片上的命令以写明的为准：请求里只有标题时用通知里的命令；一条命令也没有时写明没有，标题只当标题', async () => {
  for (const id of IDS) { const s = await open(id), of = async shape => { const {got, card} = await s.use(shape); assert.equal(got, 'ask'); return [card.policy.kind, card.input.command, card.commands, card.title]; };
    for (const raw of [{command: RM}, {cmd: RM}, {argv: ['rm', '-rf', '想法']}, {CommandLine: RM}]) for (const request of [run({}, '查看列表'), run(undefined, '查看列表')]) assert.deepEqual(await of({seen: [run(raw)], request}), ['shell', RM, [RM], '查看列表'], `${id} ${JSON.stringify(raw)}`);
    for (const shape of [{request: run({}, '查看列表')}, {seen: [run({command: ' '})], request: run({command: ''}, '查看列表')}]) assert.deepEqual(await of(shape), ['shell', '', [], '查看列表'], id); s.session.close(); }
});
await ok('同一个编号先后写过不同的命令：全部写在卡片上，按先后；写法一样的只写一次；原因按全部命令算', async () => {
  for (const id of IDS) { const s = await open(id); for (const [shape, want] of [
    [{seen: [run({command: LS})], request: run({command: RM})}, [LS, RM]], [{seen: [run({command: RM}), run({command: LS})], request: run({}, LS)}, [RM, LS]], [{seen: [run({command: LS}), run({cmd: LS})], request: run({argv: ['ls', '想法']})}, [LS]], [{request: run({command: LS, CommandLine: RM})}, [LS, RM]]]) {
    const {card} = await s.use(shape); assert.deepEqual([card.commands, card.input.command], [want, want.join('\n')], `${id} ${JSON.stringify(shape)}`); }
    assert.match((await s.use({seen: [run({command: 'cat 日记/a.md'})], request: run({command: LS})})).card.reason, /受保护的位置：日记/, id);
    const w = (await s.use({seen: [run({command: LS}), run({command: RM})], request: {kind: 'edit', rawInput: {file_path: abs(G)}, content: [diff(G)]}})).card; assert.deepEqual([w.policy.kind, w.commands], ['write', [LS, RM]], id); s.session.close(); }
});
await ok('等确认的时候命令变了：点了允许也不算数，哪种卡片都一样；只是又说了一遍的照常', async () => {
  const wrong = [], write = {kind: 'edit', rawInput: {file_path: abs(G)}, content: [diff(G)]}, read = {kind: 'read', title: '读', rawInput: {file_path: abs('想法/a.md')}};
  for (const id of IDS) for (const [what, shape, later, passed] of [
    ['没变', {request: run({command: LS})}, run({command: LS}), true], ['换了参数名，命令没变', {request: run({command: LS})}, run({cmd: LS}), true], ['只说了做完', {request: run({command: LS})}, {status: 'in_progress'}, true],
    ['换成别的', {request: run({command: LS})}, run({command: RM}), false], ['换成别的，换了参数名', {request: run({command: LS})}, run({argv: ['rm', '-rf', '想法']}), false], ['加了一段', {request: run({command: LS})}, run({command: LS + '; ' + RM}), false], ['通知里没有类别', {request: run({command: LS})}, {rawInput: {command: RM}}, false],
    ['卡片上没有命令，这时才写明', {request: run({}, '查看列表')}, run({command: RM}), false], ['卡片上只有标题，标题变了', {request: run({}, '查看列表')}, run({}, '删掉想法'), false], ['卡片上只有标题，标题没变', {request: run({}, '查看列表')}, run({}, '查看列表'), true], ['有命令的，只是标题变了', {request: run({command: LS}, '查看列表')}, run({command: LS}, '看看想法'), true],
    ['改文件的卡片上另有命令，命令变了', {seen: [run({command: LS})], request: write}, run({command: RM}), false], ['读文件，另有命令，命令变了', {seen: [run({command: LS})], request: read}, run({command: RM}), false],
    ['从工具名看出是命令，这时才写明类别', {request: {name: 'exec_command', title: 'x', rawInput: {cmd: LS}}}, run({command: LS}), false], ['先说搜整个仓库，又说运行命令', {seen: [{kind: 'search', name: 'Glob', title: '搜', rawInput: {pattern: '**/*.md'}}], request: {name: 'run_shell_command', title: 'x', rawInput: {command: RM}}}, {rawInput: {command: RM}}, false],
  ]) { const s = await open(id); s.during = () => s.tell(later); const r = await s.use(shape, 'once'); if (r.got !== 'ask' || r.passed !== passed) wrong.push(`${id}·${what}：${r.got} ${r.passed}`); s.session.close(); }
  assert.deepEqual(wrong, []);
});
await ok('同一次请求还要运行命令或用外部工具：不给“这次对话都允许”，也不会记下放行的文件夹；单独读的照给', async () => {
  const diary = {kind: 'read', title: '读', rawInput: {file_path: abs('日记/a.md')}}, find = {kind: 'search', name: 'Grep', title: '搜', rawInput: {pattern: 'x', path: abs('日记')}};
  for (const id of IDS) for (const request of [diary, find]) { const s = await open(id);
    for (const seen of [[run({command: RM})], [run({})], [{name: 'exec_command', title: 'x', rawInput: {cmd: RM}}], [{name: 'run_shell_command', title: 'x', rawInput: {command: RM}}], [{name: 'mcp__x__y', title: 'x', rawInput: {}}]]) {
      const what = `${id} ${request.kind} ${JSON.stringify(seen)}`, {got, card} = await s.use({seen, request}, 'session'); assert.equal(got, 'ask', what); assert.ok(!card.policy.folders?.length, what); if (/mcp__/.test(seen[0].name)) assert.match(card.reason, /外部工具/, what); else assert.ok(card.commands, what); }
    const {got, card} = await s.use({request}, 'session'); assert.equal(got, 'ask', `${id}：上面点的不能放行后面的`); assert.deepEqual([card.policy.folders, card.commands], [['日记/'], undefined], id); assert.equal((await s.use({request})).card?.policy.folders, undefined, `${id}：单独点的才放行`); s.session.close(); }
});

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0;
