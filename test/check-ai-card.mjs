// 确认卡片：要动的文件一个不省略地列出，写明会放行哪些文件夹、要运行什么命令；没点的不算同意，按钮刚出现时点到的也不算。
//   node test/check-ai-card.mjs
// 问什么由名单判断（policy.ts 的 decide）算出，和真的一样。
import assert from 'node:assert/strict';
import {doc} from './mini-dom.mjs';
import {checks, LISTS as lists, tick} from './ai-agent.mjs';
import {createAIController} from '../src/ai/controller.ts';
import {resolveProvider} from '../src/ai/acp.ts';
import {decide} from '../src/ai/policy.ts';
import {HOST} from '../src/host.ts';

const {ok, done} = checks(), ROOT = 'X:\\Vault', frames = [], saved = new Map(); let ask = null, tell = null, sent = 0, click = null, clock = 1e6;
globalThis.MutationObserver = globalThis.ResizeObserver = class { observe(){} disconnect(){} }; performance.now = () => clock;
globalThis.window = {setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout, requestAnimationFrame: f => frames.push(f)};
// 指引页的版面：窗口里先是提醒（有的话），再是装着对话区的那一栏
const el = (at, name, value) => { const x = doc.createElement('div'); x.setAttribute(name, value); at.append(x); return x; }, page = el(doc.body, 'class', 'ai-window'), space = el(page, 'class', 'native-workspace'), area = el(el(space, 'id', 'native-content'), 'class', 'native-thread');
const d = {ai: {thread: [], model: 'Claude Agent · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: true}}};
HOST.aiProviders = () => ({claude: ['Claude Agent', ['默认']]});
const make = () => createAIController({view: {root: doc.body, lower: {data: d}, frame: {feedback(){}}, frames(){}, registerDomEvent(_, type, f){ if (type === 'click') click = f; }},
  plugin: {settings: {ai: {enabled: true, provider: 'claude', effort: 'high', permission: 'confirm', archiveDays: 30, saveFolder: '收件箱/'}}, index: {config: {ai: lists}, source: {files: () => []}}, vaultRoot: () => ROOT, localStore: {load: k => structuredClone(saved.get(k) ?? []), save(k, v){ saved.set(k, structuredClone(v)); }}, aiApiKey: () => '', aiModels: () => null, aiProviderInfo: id => resolveProvider(id), readVaultFile: async () => null},
  provider: {caps: {rewind: false}, create(o){ ask = o.ask; tell = o.onEvent; return {allowed: new Set(), caps: {rewind: false}, send: () => 'u' + ++sent, setModel: async () => {}, setEffort: async () => {}, setMode(){}, models: async () => [], commands: async () => [], mcp: async () => [], interrupt: async () => {}, close(){}}; }}});
let ctl = make(); ctl.send('看看', d);
const draw = () => { ctl.threadInto(area, d); ctl.warn?.(); return area; }, texts = (x, q) => x.querySelectorAll(q).map(y => y.textContent);
// 出一张卡片：title 标题，items 列出的位置，heads / added 各文件的改动，text 命令框，notes 小字，session 有没有“这次对话都允许”
const show = async (tool, input, policy, more = {}) => {
  const answered = ask({tool, input, policy: {decision: 'ask', reason: '', ...policy}, reason: '', ...more}); await tick(5); const c = draw().querySelectorAll('[data-card]').at(-1);
  return {title: texts(c, 'strong')[0], items: texts(c, 'li'), heads: texts(c, '.ai-diff-file'), added: texts(c, '.add'), text: texts(c, '.ai-command').join(''), boxes: texts(c, '.ai-command').length, notes: c.children.filter(x => x.localName === 'small').map(x => x.textContent), session: !!c.querySelector('[data-answer="session"]'), id: c.dataset.card, answered};
};

const LINE = '选“这次对话都允许”会放行：';
for (const [what, tool, input, items, notes, session] of [
  ['搜索整个仓库：列出两个文件夹', 'Grep', {pattern: '方法'}, ['整个仓库'], [LINE + '日记/、人物/'], true],
  ['读一篇日记：写明放行的是整个文件夹', 'Read', {file_path: '日记/2026-10-29.md'}, ['日记/2026-10-29.md'], [LINE + '日记/'], true],
  ['仓库之外：没有可放行的文件夹，也没有这个选项', 'Read', {file_path: 'Y:\\别处\\a.md'}, ['Y:/别处/a.md'], [], false],
]) await ok(what, async () => { const c = await show(tool, input, decide({tool, input, root: ROOT, lists})); assert.deepEqual([c.items, c.notes, c.session], [items, notes, session]); });
const many = Array.from({length: 120}, (_, i) => `想法/${i}.md`), change = (path, oldText, newText) => ({type: 'diff', path, oldText, newText}), bare = many.map(path => ({path, changes: []}));
await ok('改 120 个文件：标题写明几个，文件名和各自的改动都在卡片上；改动只写在补丁文本里的，补丁原文全部给出', async () => {
  const c = await show('Write', {file_path: many[0]}, {kind: 'write'}, {files: many.map((path, i) => ({path, changes: [change(path, i ? '旧' : null, '新' + i)]}))});
  assert.equal(c.title, '改 120 个文件'); assert.deepEqual(c.items, many.map((p, i) => p + (i ? '加 1 行，删 1 行' : '新建，加 1 行，删 1 行'))); assert.deepEqual(c.heads, many); assert.deepEqual(c.added, many.map((_, i) => '+新' + i));
  const input = '*** Begin Patch\n' + many.map(p => `*** Delete File: ${p}`).join('\n') + '\n*** End Patch', p = await show('Write', {input, file_path: many[0]}, {kind: 'write'}, {files: bare}); assert.deepEqual([p.items, p.text, p.notes], [many, input, []]);
});
await ok('有的文件没有改动内容：照样列出，并写明看不到；不画成删光', async () => {
  const c = await show('Write', {file_path: 'a.md'}, {kind: 'write'}, {files: [{path: 'a.md', changes: [change('a.md', '甲', '甲改'), change('a.md', '乙', '乙改')]}, {path: 'b.md', changes: []}]});
  assert.deepEqual([c.items.length, c.items[1], c.added, c.notes], [2, 'b.md', ['+甲改', '+乙改'], ['其中 1 个文件看不到改动内容：代理没有给出可以对照的内容']]);
  const one = await show('Write', {file_path: 'a.md'}, {kind: 'write'}); assert.deepEqual([one.items, one.added, one.notes.length], [['a.md'], [], 1]);
});
await ok('认不出的工具：文件全部列出；参数太长时写明后面还有', async () => { const c = await show('x_tool', {paths: many}, {kind: 'other'}, {files: bare}); assert.deepEqual([c.items, c.session], [many, false]); assert.match(c.text, /…（后面还有）$/); });
await ok('运行命令：写在框里，先后写过几条的每条一框；没有写明的说清楚，不留空框；改文件时还要运行命令的也写出来', async () => {
  const c = await show('Bash', {command: 'ls 想法'}, {kind: 'shell'}); assert.deepEqual([c.text, c.notes, c.items], ['ls 想法', [], []]);
  const none = await show('Bash', {command: ' '}, {kind: 'shell'}, {commands: [], title: '查看列表', files: [{path: '想法/a.md', changes: []}]}); assert.deepEqual([none.boxes, none.items], [0, ['想法/a.md']]); assert.match(none.notes[0], /代理没有写明要运行什么命令，只写了标题：“查看列表”/);
  for (const [kind, head] of [['shell', /先后写了几条不同的命令，实际运行的可能是其中任何一条/], ['write', /还要运行命令，先后写了几条不同的/]]) { const x = await show('Bash', {command: 'ls\nrm -rf 想法', file_path: 'a.md'}, {kind}, {commands: ['ls', 'rm -rf 想法']}); assert.deepEqual([x.boxes, x.text], [2, 'lsrm -rf 想法']); assert.match(x.notes.join(), head); }
  const e = await show('Write', {file_path: 'a.md', content: '新'}, {kind: 'write'}, {commands: []}); assert.equal(e.boxes, 0); assert.match(e.notes.join(), /没有写明是什么命令/);
});
await ok('按钮刚出现、刚被挪动的半秒里，鼠标点到的不算；键盘按的、过了半秒的照常', async () => {
  let top = 0; Object.getPrototypeOf(area).getBoundingClientRect = function(){ const y = this.matches('.ai-card-actions') ? top : 0; return {top: y, bottom: y, left: 0, right: 0, width: 0, height: 0}; };
  const frame = () => { for (const f of frames.splice(0)) f(); }, press = async (c, detail = 1) => { frame(); click({target: area.querySelector(`[data-ai-card="${c.id}"][data-answer="once"]`), detail}); return Promise.race([c.answered, tick(5).then(() => null)]); }, card = () => show('Write', {file_path: 'a.md'}, {kind: 'write'});
  let c = await card(); assert.equal(await press(c), null); clock += 600; assert.equal(await press(c), 'once'); c = await card(); assert.equal(await press(c, 0), 'once');
  c = await card(); frame(); clock += 600; top = 80; tell({type: 'text', text: '后面来的一句，把按钮顶开。'}); assert.equal(await press(c), null); clock += 600; assert.equal(await press(c), 'once');
});
const warnings = () => { assert.equal(draw().querySelectorAll('.ai-unasked').length, 0, '对话区里不放提醒'); return page.querySelectorAll('.ai-unasked'); };
await ok('没切成“改动先问”的模式：对话区上方一直写着是哪一家、会怎样；别的消息顶不掉，切成了才收起；只跟着它那一段对话', () => {
  assert.equal(warnings().length, 0); tell({type: 'mode', asks: false}); const [first] = warnings(); assert.equal(page.firstChild, first); for (const x of [/Claude Agent/, /改笔记或运行命令前，可能不会先问你/]) assert.match(first.textContent, x);
  for (const e of [{type: 'text', text: '回答'}, {type: 'result', ok: false, ms: 1, error: '出错'}]) { tell(e); assert.deepEqual(warnings(), [first]); }
  const was = d.ai.thread; d.ai.thread = []; assert.equal(warnings().length, 0); d.ai.thread = was; assert.equal(warnings().length, 1); tell({type: 'mode', asks: true}); assert.equal(warnings().length, 0);
});
await ok('会话停下：写明原因；还开着的卡片算没有同意，不再有按钮', async () => {
  const c = await show('Write', {file_path: 'b.md'}, {kind: 'write'}), why = '没能让 Claude Agent 用“每次都先问你”的权限模式（default），这次没有把话交给它。'; tell({type: 'error', code: 'MODE', message: why, provider: resolveProvider('claude')}); tell({type: 'closed'});
  assert.equal(await Promise.race([c.answered, tick(50)]), 'deny'); await tick(5); assert.ok(draw().textContent.includes(why)); assert.ok(area.textContent.includes('没有同意：改 b.md')); assert.equal(area.querySelectorAll('[data-answer]').length, 0);
});
await ok('重开以前的对话：旧卡片的编号和新卡片一样，或者大到没法再往后编，点到的都是还没回答的那张；没切成“改动先问”的提醒也还在', async () => {
  for (const id of [1, 1e308]) {
    tell({type: 'mode', asks: false}); ctl.close(); const [key] = saved.keys(), all = saved.get(key), old = all[0].items.filter(x => x.role === 'card'); assert.ok(old.length); for (const x of old) x.id = id; saved.set(key, all);
    ctl = make(); const row = doc.createElement('div'); row.setAttribute('data-ai', 'open'); row.setAttribute('data-id', all[0].id); d.ai.thread = []; click({target: row, detail: 1}); assert.equal(warnings().length, 1); ctl.send('接着聊', d);
    for (const answer of ['deny', 'once']) { const c = await show('Write', {file_path: 'c.md'}, {kind: 'write'}); for (const f of frames.splice(0)) f(); clock += 600; click({target: area.querySelector(`[data-ai-card="${c.id}"][data-answer="${answer}"]`), detail: 1}); assert.equal(await Promise.race([c.answered, tick(50)]), answer); }
  }
});
ctl.close();

done();
