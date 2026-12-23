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
const KIND = {Read: 'read', Grep: 'search', Glob: 'search', Bash: 'execute', PowerShell: 'execute', Edit: 'edit', Write: 'edit', WebFetch: 'fetch', ToolSearch: 'search', Skill: 'read'};

async function open(id, {cwd = WIN, lists = DEFAULT, mode = 'confirm', caps = {}, resume, ...rest} = {}){
  const out = [], sent = [], asks = [], events = [], replies = new Map(); let buf = '', seq = 0, answer = 'deny';
  const send = m => { for (const f of out) f(JSON.stringify(m) + '\n'); };
  current = {child: {stdout: {setEncoding(){}, on(ev, f){ if (ev === 'data') out.push(f); }}, stderr: {setEncoding(){}, on(){}}, on(){}, kill(){},
    stdin: {end(){}, write(chunk){ buf += chunk; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); setImmediate(() => {
      if (m.method) { sent.push(m); if (m.id !== undefined) send({jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? {protocolVersion: 1, agentCapabilities: caps} : {sessionId: 's1'}}); }
      else { replies.get(m.id)?.(m); replies.delete(m.id); } }); } }}}};
  const session = createAcpSession({provider: {...PRESETS[id], id, command: AGENT, args: []}, cwd, mode, lists, resume, onEvent: e => events.push(e), ask: async q => { asks.push(q); return answer; }, files: {read: async () => null, write: async () => null}, ...rest});
  for (let i = 0; i < 100 && !events.some(e => e.type === 'init' || e.type === 'error'); i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(events.some(e => e.type === 'init'), JSON.stringify(events));
  return {session, sent, asks, send,
    // 发一次权限请求：asked 是否出了卡片，option 是回给代理的选项
    async use(tool, rawInput, {reply = 'deny', named = true, call} = {}){
      answer = reply; const before = asks.length, rid = 'r' + (++seq), toolCallId = 't' + seq;
      if (call) send({jsonrpc: '2.0', method: 'session/update', params: {sessionId: 's1', update: {sessionUpdate: 'tool_call', toolCallId, kind: KIND[tool], title: tool, rawInput: {}, ...call}}});
      const m = await new Promise(r => { replies.set(rid, r); send({jsonrpc: '2.0', id: rid, method: 'session/request_permission', params: {sessionId: 's1', options: OPTIONS, toolCall: {toolCallId, ...(named ? {name: tool} : {}), kind: KIND[tool], title: tool, rawInput}}}); });
      return {asked: asks.length > before, option: m.result?.outcome?.optionId ?? null, card: asks[before]};
    }};
}
const same = (r, want) => assert.deepEqual({asked: r.asked, option: r.option}, want);
const PASS = {asked: false, option: 'once'}, ASKED = {asked: true, option: 'no'}, DENIED = {asked: false, option: 'no'};

// —— 一、交给 Claude Code 的规则 ——
const ASK = ['Read(./**)', 'Grep', 'Glob', 'Bash', 'PowerShell'];
const settingsOf = (s, method) => s.sent.find(m => m.method === method)?.params._meta?.claudeCode?.options?.settings;
for (const [what, lists] of [['默认名单', DEFAULT], ['名单为空', {askRead: [], noWrite: [], autoWrite: []}]]) await ok(`交给 Claude 的规则固定（${what}），不能改的位置照名单拒绝`, async () => {
  const s = await open('claude', {lists});
  assert.deepEqual(settingsOf(s, 'session/new'), {permissions: {ask: ASK, deny: lists.noWrite.length ? ['Edit(./.obsidian/**)', 'Write(./.obsidian/**)', 'Edit(./潮线/配置.md)', 'Write(./潮线/配置.md)'] : []}});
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
  ['名字不是读取类、类别是搜索', 'ToolSearch', {query: 'x'}, ASKED],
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

// —— 三、其他代理照旧 ——
for (const id of Object.keys(PRESETS).filter(x => x !== 'claude')) await ok(`${PRESETS[id].name}：不传 Claude 的规则；发来的请求都问；名单用开对话时的`, async () => {
  let now = DEFAULT; const s = await open(id, {currentLists: () => now});
  assert.equal(s.sent.find(m => m.method === 'session/new').params._meta, undefined);
  same(await s.use('Read', {file_path: '想法/a.md'}), ASKED); same(await s.use('Grep', {pattern: 'x', path: '想法'}), ASKED); same(await s.use('Bash', {command: 'ls'}), ASKED);
  now = {...DEFAULT, askRead: ['想法/']}; assert.equal((await s.use('Read', {file_path: '想法/a.md'})).card.policy.folders, undefined);
  assert.deepEqual((await s.use('Read', {file_path: '日记/a.md'})).card.policy.folders, ['日记/']);
});

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0;
