// Claude 的读取、搜索和命令都先来问插件，由插件按当时的名单决定：不碰“读取前先问”的位置直接放行，碰到就出卡片；命令一律出卡片。
// 其他代理的权限请求照旧：该问的都问，名单用开对话时的那一份。
//   node test/check-ai-claude-read.mjs
// 测试扮演 ACP 代理，经真的 createAcpSession 收发；不起进程，不读真文件。请求的样子照 claude-agent-acp 0.94.0（带 name）与 0.40.0（不带 name，之前的 tool_call 里有）。
// 路径都是虚构的：X: 是仓库所在盘，Y: 是另一盘。
import assert from 'node:assert/strict';
import path from 'node:path';
import {createAcpSession, PRESETS} from '../src/ai/acp.ts';

let n = 0, bad = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log('✓ ' + what); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').join('\n  ')}`); } };

const WIN = 'X:\\Vault', MAC = '/home/u/Vault', AGENT = 'X:/agent/fake-acp';
const DEFAULT = {askRead: ['日记/', '人物/'], noWrite: ['.obsidian/', '潮线/配置.md'], autoWrite: ['收件箱/']};
// 实际位置和写法不同的几处：目录联接、短文件名、指到仓库外的链接；不存在的文件；读不出实际位置的
const REAL = {'X:/Vault/想法/链接': 'X:\\Vault\\日记', 'X:/Vault/想法/链接/a.md': 'X:\\Vault\\日记\\a.md', 'X:/Vault/RIJI~1/a.md': 'X:\\Vault\\日记\\a.md', 'X:/Vault/想法/外面.md': 'Y:\\别处\\外面.md', 'X:/Vault/想法/内链.md': 'X:\\Vault\\想法\\b.md', 'X:/Vault/想法/内部链接': 'X:\\Vault\\任务'};
const realpath = p => { const s = String(p).replace(/\\/g, '/'); if (/没有这个文件/.test(s)) throw Object.assign(new Error('ENOENT'), {code: 'ENOENT'}); if (/没有权限/.test(s)) throw Object.assign(new Error('EACCES'), {code: 'EACCES'}); return REAL[s] ?? p; };
let current = null;
globalThis.window = {
  require: name => ({fs: {existsSync: p => p === AGENT, readFileSync(){ throw new Error('不读文件'); }, lstatSync: realpath, realpathSync: Object.assign(p => realpath(p), {native: realpath})}, path, os: {homedir: () => 'X:\\Home'},
    child_process: {spawn: () => current.child, execFileSync(){ throw new Error('不找命令'); }}})[name],
  setTimeout: (f, ms) => setTimeout(f, ms).unref(),
};
const OPTIONS = [{optionId: 'always', kind: 'allow_always'}, {optionId: 'once', kind: 'allow_once'}, {optionId: 'no', kind: 'reject_once'}];
const KIND = {Read: 'read', Grep: 'search', Glob: 'search', Bash: 'execute', PowerShell: 'execute', Edit: 'edit', Write: 'edit', WebFetch: 'fetch', WebSearch: 'search', Skill: 'read'};

async function open(id, {cwd = WIN, lists = DEFAULT, mode = 'confirm', caps = {}, resume, ...rest} = {}){
  const out = [], sent = [], asks = [], events = [], replies = new Map(); let buf = '', seq = 0, answer = 'deny';
  const send = m => { for (const f of out) f(JSON.stringify(m) + '\n'); };
  current = {child: {stdout: {setEncoding(){}, on(ev, f){ if (ev === 'data') out.push(f); }}, stderr: {setEncoding(){}, on(){}}, on(){}, kill(){},
    stdin: {end(){}, write(chunk){ buf += chunk; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); setImmediate(() => {
      if (m.method) { sent.push(m); if (m.id !== undefined) send({jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? {protocolVersion: 1, agentCapabilities: caps} : {sessionId: 's1', ...(id === 'claude' ? {configOptions: [{id: 'mode', category: 'mode', currentValue: 'default', options: [{value: 'default'}]}]} : {})}}); }
      else { replies.get(m.id)?.(m); replies.delete(m.id); } }); } }}}};
  const session = createAcpSession({provider: {...PRESETS[id], id, command: AGENT, args: []}, cwd, mode, lists, resume, onEvent: e => events.push(e), ask: async q => { asks.push(q); return answer; }, files: {read: async () => null, write: async () => null}, ...rest});
  for (let i = 0; i < 100 && !events.some(e => e.type === 'init' || e.type === 'error'); i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(events.some(e => e.type === 'init'), JSON.stringify(events));
  return {session, sent, asks, send,
    // 发一次权限请求：asked 是否出了卡片，option 是回给代理的选项。call 是请求之前的 tool_call，then 是它之后、请求之前的各条 tool_call_update，more 并进请求
    async use(tool, rawInput, {reply = 'deny', named = true, call, then = [], more} = {}){
      answer = reply; const before = asks.length, rid = 'r' + (++seq), toolCallId = 't' + seq;
      if (call) send({jsonrpc: '2.0', method: 'session/update', params: {sessionId: 's1', update: {sessionUpdate: 'tool_call', toolCallId, kind: KIND[tool], title: tool, rawInput: {}, ...call}}});
      for (const u of then) send({jsonrpc: '2.0', method: 'session/update', params: {sessionId: 's1', update: {sessionUpdate: 'tool_call_update', toolCallId, _meta: {claudeCode: {toolName: tool}}, ...u}}});
      const m = await new Promise(r => { replies.set(rid, r); send({jsonrpc: '2.0', id: rid, method: 'session/request_permission', params: {sessionId: 's1', options: OPTIONS, toolCall: {toolCallId, ...(named ? {name: tool} : {}), kind: KIND[tool], title: tool, rawInput, ...more}}}); });
      return {asked: asks.length > before, option: m.result?.outcome?.optionId ?? null, card: asks[before]};
    }};
}
const same = (r, want) => assert.deepEqual({asked: r.asked, option: r.option}, want);
const PASS = {asked: false, option: 'once'}, ASKED = {asked: true, option: 'no'}, DENIED = {asked: false, option: 'no'};

// —— 一、交给 Claude Code 的规则 ——
const ASK = ['*', 'Read(./**)', 'Grep', 'Glob', 'Bash', 'PowerShell', 'Monitor', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'], WRITERS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const settingsOf = (s, method) => s.sent.find(m => m.method === method)?.params._meta?.claudeCode?.options?.settings;
for (const [what, lists] of [['默认名单', DEFAULT], ['名单为空', {askRead: [], noWrite: [], autoWrite: []}]]) await ok(`交给 Claude 的规则固定（${what}），不能改的位置照名单拒绝`, async () => {
  const s = await open('claude', {lists});
  assert.deepEqual(settingsOf(s, 'session/new'), {permissions: {ask: ASK, deny: [...(lists.noWrite.length ? ['./.obsidian/**', './潮线/配置.md'] : []).flatMap(p => WRITERS.map(t => `${t}(${p})`)), 'EnterPlanMode', 'ExitPlanMode']}});
});
await ok('接着以前的会话时交的规则一样', async () => {
  assert.deepEqual(settingsOf(await open('claude', {resume: 'old', caps: {sessionCapabilities: {resume: {}}}}), 'session/resume').permissions.ask, ASK);
  assert.deepEqual(settingsOf(await open('claude', {resume: 'old', caps: {loadSession: true}}), 'session/load').permissions.ask, ASK);
});

// —— 二、逐次判断 ——
const CASES = [
  // [说明, 工具, 参数, 期望, 仓库根]
  ['读普通笔记', 'Read', {file_path: 'X:\\Vault\\想法\\a.md'}, PASS],
  ['读还没有的文件', 'Read', {file_path: 'X:\\Vault\\没有这个文件.md'}, PASS],
  ['在想法里搜索', 'Grep', {pattern: '方法', path: 'X:\\Vault\\想法'}, PASS],
  ['在想法里找文件', 'Glob', {pattern: '想法/**/*.md'}, PASS],
  ['链接指到仓库里不受保护的笔记', 'Read', {file_path: 'X:\\Vault\\想法\\内链.md'}, PASS],
  ['读日记', 'Read', {file_path: 'X:\\Vault\\日记\\a.md'}, ASKED],
  ['搜索整个仓库', 'Grep', {pattern: '方法'}, ASKED],
  ['在整个仓库里找文件', 'Glob', {pattern: '**/*.md'}, ASKED],
  ['模式指向日记', 'Glob', {pattern: '日记/*.md'}, ASKED],
  ['目录联接指到日记：读', 'Read', {file_path: 'X:\\Vault\\想法\\链接\\a.md'}, ASKED],
  ['目录联接指到日记：搜索', 'Grep', {pattern: '方法', path: 'X:\\Vault\\想法\\链接'}, ASKED],
  ['短文件名指到日记', 'Read', {file_path: 'X:\\Vault\\RIJI~1\\a.md'}, ASKED],
  ['链接指到仓库外', 'Read', {file_path: 'X:\\Vault\\想法\\外面.md'}, ASKED],
  ['查不出实际位置', 'Read', {file_path: 'X:\\Vault\\想法\\没有权限.md'}, ASKED],
  ['读仓库外', 'Read', {file_path: 'Y:\\别处\\a.md'}, ASKED],
  ['~ 开头的路径', 'Read', {file_path: '~/Vault/日记/a.md'}, ASKED],
  ['段尾带点', 'Read', {file_path: 'X:\\Vault\\日记.\\a.md'}, ASKED],
  ['通配符之后还有 ..', 'Glob', {pattern: '*/../日记/*.md', path: 'X:\\Vault\\想法'}, ASKED],
  ['模式以 ! 开头', 'Glob', {pattern: '!没有这个文件夹/**'}, ASKED],
  ['模式以 ! 开头，后面是想法', 'Glob', {pattern: '!想法/**'}, ASKED],
  ['模式以 # 开头', 'Glob', {pattern: '#想法/**'}, ASKED],
  ['模式只有文件名', 'Glob', {pattern: '没有这个文件.md'}, ASKED],
  ['模式只有文件名，path 是想法', 'Glob', {pattern: 'a.md', path: 'X:\\Vault\\想法'}, PASS],
  ['模式里是反斜杠', 'Glob', {pattern: '想法\\a*.md'}, ASKED],
  ['绝对模式：仓库根加文件名', 'Glob', {pattern: 'X:/Vault/没有这个文件.md'}, ASKED],
  ['绝对模式指向想法', 'Glob', {pattern: 'X:\\Vault\\想法\\*.md'}, PASS],
  ['找文件的文件夹不存在', 'Glob', {pattern: '没有这个文件夹/*.md'}, ASKED],
  ['搜索的文件夹不存在', 'Grep', {pattern: '方法', path: 'X:\\Vault\\没有这个文件夹'}, ASKED],
  ['模式经过链接', 'Glob', {pattern: '想法/内部链接/*.md'}, ASKED],
  ['没写路径的读取', 'Read', {}, ASKED],
  ['macOS：绝对模式指向日记', 'Glob', {pattern: '/home/u/Vault/日记/*.md'}, ASKED, MAC],
  ['macOS：反斜杠', 'Glob', {pattern: '日\\记/*.md'}, ASKED, MAC],
  ['macOS：读普通笔记', 'Read', {file_path: '/home/u/Vault/想法/a.md'}, PASS, MAC],
  ['命令 ls', 'Bash', {command: 'ls'}, ASKED],
  ['命令 cat 普通笔记', 'Bash', {command: 'cat 想法/a.md'}, ASKED],
  ['PowerShell 命令', 'PowerShell', {command: 'Get-ChildItem'}, ASKED],
  ['打开网页', 'WebFetch', {url: 'https://example.org'}, ASKED],
  ['名字不是读取类、类别是搜索', 'WebSearch', {query: 'x'}, ASKED],
  ['名字不是读取类、类别是读', 'Skill', {skill: 'x'}, ASKED],
  ['外部工具', 'mcp__x__read', {path: '想法'}, ASKED],
  ['改普通笔记', 'Edit', {file_path: 'X:\\Vault\\想法\\a.md', old_string: 'a', new_string: 'b'}, ASKED],
  ['改不能改的位置', 'Edit', {file_path: 'X:\\Vault\\潮线\\配置.md'}, DENIED],
];
for (const [what, tool, input, want, cwd] of CASES) await ok(`Claude：${what}`, async () => same(await (await open('claude', {cwd})).use(tool, input), want));
await ok('Claude：名单为空时读取和搜索都放行，命令照问', async () => {
  const s = await open('claude', {lists: {askRead: [], noWrite: [], autoWrite: []}});
  same(await s.use('Grep', {pattern: '方法'}), PASS); same(await s.use('Read', {file_path: 'X:\\Vault\\日记\\a.md'}), PASS); same(await s.use('Bash', {command: 'ls'}), ASKED);
});
await ok('Claude：只读档不运行命令，读取照名单', async () => {
  const s = await open('claude', {mode: 'read'}); same(await s.use('Bash', {command: 'ls'}), DENIED); same(await s.use('Read', {file_path: '想法/a.md'}), PASS); same(await s.use('Grep', {pattern: 'x'}), ASKED);
});
await ok('Claude：自动档只直接改允许的文件夹，命令照问', async () => {
  const s = await open('claude', {mode: 'auto'}); same(await s.use('Write', {file_path: '收件箱/a.md', content: 'x'}), PASS); same(await s.use('Write', {file_path: '想法/a.md', content: 'x'}), ASKED); same(await s.use('Bash', {command: 'ls'}), ASKED);
});
await ok('Claude：选了“这次对话都允许”以后，同一文件夹不再问，别的文件夹照问', async () => {
  const s = await open('claude'); const first = await s.use('Read', {file_path: '日记/a.md'}, {reply: 'session'});
  same(first, {asked: true, option: 'once'}); assert.deepEqual(first.card.policy.folders, ['日记/']);
  same(await s.use('Read', {file_path: '日记/b.md'}), PASS); same(await s.use('Read', {file_path: '人物/a.md'}), ASKED);
});
await ok('Claude：“这次对话都允许”的文件夹移出名单再加回来，重新问；还在名单里的不受影响', async () => {
  let now = DEFAULT; const s = await open('claude', {lists: now, currentLists: () => now});
  await s.use('Read', {file_path: '日记/a.md'}, {reply: 'session'}); await s.use('Read', {file_path: '人物/a.md'}, {reply: 'session'});
  now = {...DEFAULT, askRead: ['人物/']}; same(await s.use('Read', {file_path: '日记/a.md'}), PASS);
  now = DEFAULT; same(await s.use('Read', {file_path: '日记/a.md'}), ASKED); same(await s.use('Read', {file_path: '人物/a.md'}), PASS);
});
await ok('Claude：@ 提到的单篇笔记放行，同一文件夹的别的笔记照问', async () => {
  const s = await open('claude'); s.session.allowed.add('日记/a.md'); same(await s.use('Read', {file_path: 'X:\\Vault\\日记\\a.md'}), PASS); same(await s.use('Read', {file_path: 'X:\\Vault\\日记\\b.md'}), ASKED);
});
await ok('Claude：对话中途改名单，下一次就按新的', async () => {
  let now = {...DEFAULT, askRead: []}; const s = await open('claude', {lists: now, currentLists: () => now});
  same(await s.use('Grep', {pattern: '方法'}), PASS); now = {...now, askRead: ['想法/']};
  same(await s.use('Grep', {pattern: '方法'}), ASKED); same(await s.use('Read', {file_path: '想法/a.md'}), ASKED); same(await s.use('Read', {file_path: '任务/a.md'}), PASS);
  assert.equal(s.sent.filter(m => m.method.startsWith('session/') && /new|load|resume/.test(m.method)).length, 1, '不重开会话');
});
await ok('Claude：权限请求里没有工具名时，用之前 tool_call 里的；都没有就照问', async () => {
  const s = await open('claude'), call = tool => ({_meta: {claudeCode: {toolName: tool}}});
  same(await s.use('Read', {file_path: '想法/a.md'}, {named: false, call: call('Read')}), PASS);
  same(await s.use('Glob', {pattern: '想法/*.md'}, {named: false, call: call('Glob')}), PASS);
  same(await s.use('Glob', {pattern: '日记/*.md'}, {named: false, call: call('Glob')}), ASKED);
  same(await s.use('Read', {file_path: '想法/a.md'}, {named: false}), ASKED);
});

// —— 三、参数分几次报 ——
// claude-agent-acp 0.94.0 边收边报：tool_call 是空参数，之后每收完一个字段报一次已有的字段，收全后再报一次，最后才是请求。
// locations 按它的写法跟着参数走（Read、Edit、Write、Glob 有，其余没有）；路径模型写的是相对的，Read、Edit、Write 的请求里会换成绝对的
const PLACE = {Read: 'file_path', Edit: 'file_path', Write: 'file_path', Glob: 'path'};
const frame = (tool, rawInput) => { const p = rawInput[PLACE[tool]]; return {rawInput, ...(PLACE[tool] ? {locations: p ? [{path: p}] : []} : {})}; };
const streamed = (s, tool, parts, last, opt = {}) => s.use(tool, last, {call: {_meta: {claudeCode: {toolName: tool}}, ...frame(tool, {})}, then: parts.map(p => 'rawInput' in p ? p : frame(tool, p)), more: frame(tool, last), ...opt});
const verdict = r => ({asked: r.asked, option: r.option, reason: r.card?.reason, folders: r.card?.policy.folders, paths: r.card?.policy.paths, files: r.card?.files?.map(f => f.path)});
await ok('Claude：先报模式、后报文件夹：搜普通文件夹直接放行；没写文件夹的照问；卡片只列真的会碰到的文件夹', async () => {
  const s = await open('claude'), grep = {pattern: '潮汐站'}, at = p => ({...grep, path: p}), all = x => ({...x, output_mode: 'content'});
  same(await streamed(s, 'Grep', [grep, at('想法'), all(at('想法'))], all(at('想法'))), PASS);
  same(await streamed(s, 'Glob', [{pattern: '*.md'}, {pattern: '*.md', path: '想法'}], {pattern: '*.md', path: '想法'}), PASS);
  const whole = await streamed(s, 'Grep', [grep, all(grep)], all(grep)); same(whole, ASKED); assert.deepEqual(whole.card.policy.folders, ['日记/', '人物/']);
  same(await streamed(s, 'Glob', [{pattern: '*.md'}], {pattern: '*.md'}), ASKED);
  for (const [tool, first] of [['Grep', grep], ['Glob', {pattern: '*.md'}]]) { const r = await streamed(s, tool, [first, {...first, path: '日记'}], {...first, path: '日记'}); same(r, ASKED); assert.deepEqual(r.card.policy.folders, ['日记/']); }
});
const orders = xs => xs.length < 2 ? [xs] : xs.flatMap((x, i) => orders(xs.toSpliced(i, 1)).map(r => [x, ...r]));
const FULL = {
  Read: p => ({file_path: p, offset: 3, limit: 20}), Edit: p => ({file_path: p, old_string: '旧', new_string: '新', replace_all: true}), MultiEdit: p => ({file_path: p, edits: [{old_string: '旧', new_string: '新'}, {old_string: '一', new_string: '二'}]}),
  Write: p => ({file_path: p, content: '新'}), Bash: p => ({command: `cat "${p}"`, description: '看一眼', timeout: 1000}), LS: p => ({path: p, ignore: ['*.png']}), Glob: p => ({pattern: '*.md', path: p}), Grep: p => ({pattern: '方法', path: p, glob: '*.md', output_mode: 'content'}),
  NotebookEdit: p => ({notebook_path: p, new_source: 'x', cell_id: 'c1', edit_mode: 'replace'}),
};
await ok(`Claude：${Object.keys(FULL).join('、')} 的参数按任何先后逐个报，决定和卡片都与一次报全相同`, async () => {
  const wrong = []; let count = 0;
  for (const mode of ['read', 'confirm', 'auto']) { const s = await open('claude', {mode});
    for (const [tool, make] of Object.entries(FULL)) for (const p of ['想法', '想法/a.md', '收件箱/a.md', '日记', '日记/a.md', '.', '潮线/配置.md', '想法/链接', '想法/没有权限.md', 'Y:\\别处\\a.md', null]) {
      const full = make(p); if (p === null) for (const k of ['file_path', 'path', 'notebook_path']) delete full[k];
      const want = verdict(await s.use(tool, full, {call: {_meta: {claudeCode: {toolName: tool}}, ...frame(tool, full)}, more: frame(tool, full)}));
      for (const keys of orders(Object.keys(full))) { count++; const parts = keys.map((_, i) => Object.fromEntries(keys.slice(0, i + 1).map(k => [k, full[k]]))), got = verdict(await streamed(s, tool, parts, full));
        try { assert.deepEqual(got, want); } catch { wrong.push(`${mode}·${tool}·${p}·${keys.join('、')}：应 ${JSON.stringify(want)}，得 ${JSON.stringify(got)}`); } }
    }
    s.session.close(); }
  assert.deepEqual(wrong.slice(0, 8), [], `共 ${wrong.length} / ${count} 项不对`);
});
await ok('Claude：模型写相对路径、请求换成绝对路径：和一次报全相同', async () => {
  for (const mode of ['read', 'confirm', 'auto']) { const s = await open('claude', {mode});
    for (const tool of ['Read', 'Edit', 'Write']) for (const p of ['想法/a.md', '收件箱/a.md', '日记/a.md', '潮线/配置.md']) { const last = FULL[tool]('X:\\Vault\\' + p.replace('/', '\\')), keys = Object.keys(last), said = {...last, file_path: p};
      const want = verdict(await s.use(tool, last, {more: frame(tool, last)})), got = verdict(await streamed(s, tool, keys.map((_, i) => Object.fromEntries(keys.slice(0, i + 1).map(k => [k, said[k]]))), last)); assert.deepEqual(got, want, `${mode}·${tool}·${p}`); }
    s.session.close(); }
});
await ok('Claude：参数改了、少了，或换了工具：说过的范围都留着，按最严的判断', async () => {
  const s = await open('claude'), x = {pattern: '方法'}, safe = {...x, path: '想法'}, wrong = [];
  for (const [what, tool, parts, last = safe] of [
    ['文件夹改了：日记 → 想法', 'Grep', [{...x, path: '日记'}]], ['文件夹改了：整个仓库 → 想法', 'Grep', [{...x, path: '.'}]], ['文件夹从空的改成想法', 'Grep', [{...x, path: ''}]],
    ['模式改了，同时补上文件夹', 'Grep', [{pattern: '别的'}]], ['模式改了：日记 → 想法', 'Glob', [{pattern: '日记/*.md'}], {pattern: '想法/*.md'}],
    ['少了文件夹，再补回来', 'Grep', [safe, x]], ['少了别的字段，再补上文件夹', 'Grep', [{...x, '-n': true}, x]], ['中途报了空的', 'Grep', [x, {}]], ['先改过一次，再从头逐个报', 'Grep', [{pattern: '别的', path: '想法'}, x]],
    ['locations 说过日记', 'Grep', [{rawInput: x, locations: [{path: '日记'}]}]], ['换了工具', 'Grep', [{rawInput: x, _meta: {claudeCode: {toolName: 'Glob'}}}]], ['换了工具又换回来', 'Grep', [{glob: '*.md'}, {rawInput: {glob: '*.md', '-n': true}, _meta: {claudeCode: {toolName: 'Read'}}}], {...safe, glob: '*.md', '-n': true}],
    ['做完了又来请求', 'Grep', [x, {rawInput: safe, status: 'completed'}, x]], ['请求比通知少了文件夹', 'Grep', [safe], x],
  ]) { const r = await streamed(s, tool, parts, last); if (!r.asked) wrong.push(what); }
  assert.deepEqual(wrong, []);
});

// —— 四、其他代理照旧 ——
for (const id of Object.keys(PRESETS).filter(x => x !== 'claude')) await ok(`${PRESETS[id].name}：不传 Claude 的规则；发来的请求都问；名单用开对话时的`, async () => {
  let now = DEFAULT; const s = await open(id, {currentLists: () => now});
  assert.equal(s.sent.find(m => m.method === 'session/new').params._meta, undefined);
  same(await s.use('Read', {file_path: '想法/a.md'}), ASKED); same(await s.use('Grep', {pattern: 'x', path: '想法'}), ASKED); same(await s.use('Bash', {command: 'ls'}), ASKED);
  now = {...DEFAULT, askRead: ['想法/']}; assert.equal((await s.use('Read', {file_path: '想法/a.md'})).card.policy.folders, undefined);
  assert.deepEqual((await s.use('Read', {file_path: '日记/a.md'})).card.policy.folders, ['日记/']);
});

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0;
