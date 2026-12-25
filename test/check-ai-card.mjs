// 确认卡片。读取：能选“这次对话都允许”时，写明会放行哪些文件夹；路径本身就是那个文件夹时不重复。一次动几个文件时：全部列出，一个不省略。
//   node test/check-ai-card.mjs
// 用最小的 DOM 替身画对话区；问什么由名单判断（policy.ts 的 decide）算出，和真的一样。
import assert from 'node:assert/strict';
import {createAIController} from '../src/ai/controller.ts';
import {resolveProvider} from '../src/ai/acp.ts';
import {decide} from '../src/ai/policy.ts';
import {HOST} from '../src/host.ts';

let n = 0, bad = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log('✓ ' + what); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').join('\n  ')}`); } };

class El {
  constructor(tag, nodeType = 1){ this.tagName = tag; this.nodeType = nodeType; this.attrs = new Map(); this.childNodes = []; this.parent = null; this.ownerDocument = doc; }
  setAttribute(k, v){ this.attrs.set(k, String(v)); }
  getAttribute(k){ return this.attrs.get(k) ?? null; }
  get lastChild(){ return this.childNodes.at(-1) ?? null; }
  get textContent(){ return this.childNodes.map(c => c.nodeType === 3 ? c.data : c.textContent).join(''); }
  appendChild(c){ for (const x of c.nodeType === 11 ? c.childNodes.splice(0) : [c]) { x.parent = this; this.childNodes.push(x); } return c; }
  append(...cs){ cs.forEach(c => this.appendChild(c)); }
  insertBefore(c, ref){ c.parent = this; const i = ref ? this.childNodes.indexOf(ref) : -1; if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); return c; }
  remove(){ if (this.parent) this.parent.childNodes = this.parent.childNodes.filter(x => x !== this); }
  getClientRects(){ return []; }
  get classList(){ return {toggle: (k, on) => { const c = new Set((this.attrs.get('class') || '').split(' ').filter(Boolean)); on ? c.add(k) : c.delete(k); this.attrs.set('class', [...c].join(' ')); }}; }
  all(test){ return this.childNodes.flatMap(c => c.nodeType === 1 ? [...(test(c) ? [c] : []), ...c.all(test)] : []); }
}
const doc = {createElement: t => new El(t), createElementNS: (_, t) => new El(t), createTextNode: s => ({nodeType: 3, data: s, appendData(x){ this.data += x; }, remove(){}}), createDocumentFragment: () => new El('#frag', 11)};
globalThis.MutationObserver = globalThis.ResizeObserver = class { observe(){} disconnect(){} };
globalThis.window = {setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout, requestAnimationFrame: () => 0};

const lists = {askRead: ['日记/', '人物/'], noWrite: [], autoWrite: []}, ROOT = 'X:\\Vault';
let ask = null, tell = null, sent = 0; const saved = new Map();
const d = {ai: {thread: [], model: 'Claude Agent · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: true}}};
// 指引页的版面：窗口里先是提醒（有的话），再是装着对话区的那一栏
const page = new El('div'), space = new El('div'), area = new El('div'), parts = {'.ai-window': page, '#native-content .native-thread': area}; page.append(space); space.append(area); page.querySelector = q => { assert.equal(q, '.native-workspace'); return space; };
const view = {root: {ownerDocument: doc, querySelector: q => parts[q] ?? null}, lower: {data: d}, frame: {feedback(){}}, frames(){}, registerDomEvent(){}};
const plugin = {settings: {ai: {enabled: true, provider: 'claude', effort: 'high', permission: 'confirm', archiveDays: 30, saveFolder: '收件箱/'}}, index: {config: {ai: lists}, source: {files: () => []}}, vaultRoot: () => ROOT,
  localStore: {load: k => structuredClone(saved.get(k) ?? []), save(k, v){ saved.set(k, structuredClone(v)); }}, aiApiKey: () => '', aiModels: () => null, aiProviderInfo: id => resolveProvider(id), readVaultFile: async () => null};
const provider = {caps: {rewind: false}, create(o){ ask = o.ask; tell = o.onEvent; return {allowed: new Set(), caps: {rewind: false}, send: () => 'u' + (++sent), setModel: async () => {}, setEffort: async () => {}, setMode(){}, models: async () => [], commands: async () => [], mcp: async () => [], interrupt: async () => {}, close(){}}; }};
HOST.aiProviders = () => ({claude: ['Claude Agent', ['默认']]});
const ctl = createAIController({view, plugin, provider});
ctl.send('看看', d);
const card = async (tool, input) => {
  const policy = decide({tool, input, root: ROOT, lists}); void ask({tool, input, policy, reason: policy.reason}); await new Promise(r => setTimeout(r, 5));
  const el = new El('div'); ctl.threadInto(el, d); const c = el.all(x => x.attrs.has('data-card')).at(-1);
  return {paths: c.all(x => x.tagName === 'li').map(x => x.textContent), notes: c.childNodes.filter(x => x.tagName === 'small').map(x => x.textContent), session: c.all(x => x.attrs.get('data-answer') === 'session').length > 0};
};

const LINE = '选“这次对话都允许”会放行：';
for (const [what, tool, input, want] of [
  ['搜索整个仓库：列出两个文件夹', 'Grep', {pattern: '方法'}, {paths: ['整个仓库'], notes: [LINE + '日记/、人物/'], session: true}],
  ['在整个仓库里找文件：同样列出', 'Glob', {pattern: '**/*.md'}, {paths: ['整个仓库'], notes: [LINE + '日记/、人物/'], session: true}],
  ['读一篇日记：写明放行的是整个文件夹', 'Read', {file_path: '日记/2026-10-29.md'}, {paths: ['日记/2026-10-29.md'], notes: [LINE + '日记/'], session: true}],
  ['路径就是那个文件夹：不重复', 'LS', {path: '日记'}, {paths: ['日记'], notes: [], session: true}],
  ['仓库之外：没有可放行的文件夹，不出这一行，也没有这个选项', 'Read', {file_path: 'Y:\\别处\\a.md'}, {paths: ['Y:/别处/a.md'], notes: [], session: false}],
]) await ok(what, async () => assert.deepEqual(await card(tool, input), want));

// —— 一次动几个文件 ——
const show = async (tool, input, policy, more = {}) => {
  const answered = ask({tool, input, policy: {decision: 'ask', reason: '', ...policy}, reason: '', ...more}); await new Promise(r => setTimeout(r, 5));
  const draw = () => { const el = new El('div'); ctl.threadInto(el, d); return el; }, c = draw().all(x => x.attrs.has('data-card')).at(-1), cls = k => c.all(x => (x.attrs.get('class') || '').split(' ').includes(k)).map(x => x.textContent);
  return {title: c.all(x => x.tagName === 'strong')[0].textContent, items: c.all(x => x.tagName === 'li').map(x => x.textContent), heads: cls('ai-diff-file'), added: cls('add'), text: cls('ai-command').join(''), boxes: cls('ai-command').length, notes: c.childNodes.filter(x => x.tagName === 'small').map(x => x.textContent), session: c.all(x => x.attrs.get('data-answer') === 'session').length > 0, id: c.attrs.get('data-card'), draw, answered};
};
const many = Array.from({length: 120}, (_, i) => `想法/${i}.md`), change = (path, oldText, newText) => ({type: 'diff', path, oldText, newText});
await ok('改 120 个文件：标题写明几个，文件名和各自的改动都在卡片上', async () => {
  const c = await show('Write', {file_path: many[0]}, {kind: 'write'}, {files: many.map((path, i) => ({path, changes: [change(path, i ? '旧' : null, '新' + i)]}))});
  assert.equal(c.title, '改 120 个文件'); assert.deepEqual(c.items, many.map((p, i) => p + (i ? '加 1 行，删 1 行' : '新建，加 1 行，删 1 行'))); assert.deepEqual(c.heads, many); assert.deepEqual(c.added, many.map((_, i) => '+新' + i));
});
await ok('有的文件没有改动内容：照样列出，并写明', async () => {
  const c = await show('Write', {file_path: 'a.md'}, {kind: 'write'}, {files: [{path: 'a.md', changes: [change('a.md', '旧', '新')]}, {path: 'b.md', changes: []}]});
  assert.deepEqual(c.items, ['a.md加 1 行，删 1 行', 'b.md']); assert.deepEqual(c.notes, ['其中 1 个文件看不到改动内容：代理没有给出可以对照的内容']);
});
await ok('改动只写在补丁文本里：列出文件，补丁原文全部给出', async () => {
  const input = '*** Begin Patch\n' + many.map(p => `*** Delete File: ${p}`).join('\n') + '\n*** End Patch', c = await show('Write', {input, file_path: many[0]}, {kind: 'write'}, {files: many.map(path => ({path, changes: []}))});
  assert.deepEqual(c.items, many); assert.equal(c.text, input); assert.deepEqual(c.notes, []);
});
await ok('一个文件改几段：每一段都在', async () => {
  const c = await show('Write', {file_path: 'a.md'}, {kind: 'write'}, {files: [{path: 'a.md', changes: [change('a.md', '甲', '甲改'), change('a.md', '乙', '乙改')]}]}); assert.equal(c.title, '改 a.md'); assert.deepEqual(c.added, ['+甲改', '+乙改']);
});
await ok('没有改动内容的单个文件：不画成删光，写明看不到', async () => { const c = await show('Write', {file_path: 'a.md'}, {kind: 'write'}); assert.deepEqual([c.title, c.items, c.added], ['改 a.md', ['a.md'], []]); assert.equal(c.notes.length, 1); });
await ok('读 120 个文件：全部列出，写明会放行的文件夹', async () => {
  const c = await show('Read', {file_path: many[0]}, {kind: 'read', paths: many, folders: ['日记/']}, {files: many.map(path => ({path, changes: []}))}); assert.equal(c.title, '要读 120 处位置'); assert.deepEqual(c.items, many); assert.deepEqual([c.notes, c.session], [[LINE + '日记/'], true]);
});
await ok('认不出的工具：文件全部列出；参数太长时写明后面还有', async () => {
  const c = await show('x_tool', {paths: many}, {kind: 'other'}, {files: many.map(path => ({path, changes: []}))}); assert.deepEqual(c.items, many); assert.match(c.text, /…（后面还有）$/); assert.equal(c.session, false);
  const s = await show('x_tool', {a: 1}, {kind: 'other'}); assert.deepEqual([s.items, s.text], [[], '{\n "a": 1\n}']);
});
await ok('运行命令：命令写在框里；没有写明的写一句话，不留空框；同一次请求提到的位置也列出', async () => {
  const c = await show('Bash', {command: 'ls 想法'}, {kind: 'shell'}); assert.deepEqual([c.text, c.notes, c.items], ['ls 想法', [], []]);
  for (const command of ['', '  ', undefined]) { const e = await show('Read', {file_path: 'a.md', command}, {kind: 'shell'}, {commands: command ? [command] : [], files: [{path: '想法/a.md', changes: []}]}); assert.deepEqual([e.text, e.items], ['', ['想法/a.md']]); assert.match(e.notes[0], /没有写明要运行什么命令/); assert.equal(e.boxes, 0); }
});
await ok('改文件的卡片，同一次请求还说要运行命令：命令也写出来', async () => {
  const c = await show('Write', {file_path: 'a.md', content: '新'}, {kind: 'write'}, {commands: ['del 想法']}); assert.equal(c.text, 'del 想法'); assert.match(c.notes.join(), /还要运行命令/);
  const e = await show('Write', {file_path: 'a.md', content: '新'}, {kind: 'write'}, {commands: []}); assert.equal(e.boxes, 0); assert.match(e.notes.join(), /没有写明是什么命令/);
});
await ok('先后写过几条不同的命令：每条一框，全部列出，并写明；运行命令的卡片和改文件的卡片都是', async () => {
  for (const [kind, head] of [['shell', /先后写了几条不同的命令，实际运行的可能是其中任何一条/], ['write', /还要运行命令，先后写了几条不同的/], ['read', /还要运行命令，先后写了几条不同的/]]) {
    const c = await show('Bash', {command: 'ls 想法\nrm -rf 想法', file_path: 'a.md'}, {kind}, {commands: ['ls 想法', 'rm -rf 想法'], title: '看看'}); assert.deepEqual([c.boxes, c.text], [2, 'ls 想法rm -rf 想法'], kind); assert.match(c.notes.join(), head); assert.doesNotMatch(c.notes.join(), /看看/); }
});
await ok('一条命令也没有写明：写明没有命令，标题只当标题写出来，不放进命令框', async () => {
  const c = await show('Bash', {command: ''}, {kind: 'shell'}, {commands: [], title: '查看列表'}); assert.equal(c.boxes, 0); assert.match(c.notes[0], /代理没有写明要运行什么命令，只写了标题：“查看列表”/);
});
// —— 没能让这一家用“改动先问”的模式 ——
const isWarn = x => x.attrs.get('class') === 'ai-unasked', drawAll = () => { ctl.threadInto(area, d); ctl.warn?.(); }, warnings = () => { drawAll(); assert.equal(area.all(isWarn).length, 0, '对话区里不放提醒'); return page.childNodes.filter(isWarn); };
await ok('没切成“改动先问”：对话区上方一直写着是哪一家、会怎样、怎么办，不放进对话区里；别的消息和报错顶不掉，也不换节点；切成了才收起', async () => {
  assert.equal(warnings().length, 0); tell({type: 'mode', asks: false}); const [first] = warnings(); assert.ok(first); assert.deepEqual(page.childNodes, [first, space]); assert.equal(first.attrs.get('role'), 'alert'); assert.equal(page.attrs.get('class'), 'warned');
  for (const x of [/Claude Agent/, /改笔记或运行命令前，可能不会先问你/, /更新/, /换一家/]) assert.match(first.textContent, x);
  for (const e of [{type: 'delta', text: '回答'}, {type: 'text', text: '回答'}, {type: 'result', ok: true, ms: 1, error: ''}, {type: 'result', ok: false, ms: 1, error: '出错'}]) { tell(e); assert.deepEqual(warnings(), [first]); } ctl.send('再看看', d); assert.deepEqual(warnings(), [first]);
  tell({type: 'mode', asks: true}); assert.equal(warnings().length, 0); assert.equal(page.attrs.get('class'), ''); tell({type: 'mode', asks: false}); assert.equal(warnings().length, 1);
});
await ok('提醒只跟着它那一段对话：开了新对话就收起，回来又有', () => { const was = d.ai.thread; assert.equal(warnings().length, 1); d.ai.thread = []; assert.equal(warnings().length, 0); d.ai.thread = was; assert.equal(warnings().length, 1); });
await ok('提醒跟着这段对话存在本机，重新打开还在', async () => { await new Promise(r => setTimeout(r, 450)); const [c] = [...saved.values()][0]; assert.equal(c.unasked, 'Claude Agent'); tell({type: 'mode', asks: true}); await new Promise(r => setTimeout(r, 450)); assert.equal([...saved.values()][0][0].unasked, null); });
await ok('连发两句：都结束了才不忙；停下的只是写明的那一句', () => {
  tell({type: 'result', ok: true, ms: 1, error: ''}); assert.equal(ctl.busy, false); ctl.send('一', d); const one = 'u' + sent; ctl.send('二', d); const two = 'u' + sent;
  tell({type: 'result', ok: true, ms: 1, error: '已停下', uuid: one}); assert.equal(ctl.busy, true); tell({type: 'result', ok: true, ms: 1, error: '', uuid: two}); assert.equal(ctl.busy, false);
});
// —— 会话自己停下 ——
await ok('会话停下：写明原因；还开着的卡片算没有同意，不再有按钮', async () => {
  const c = await show('Write', {file_path: 'b.md'}, {kind: 'write'}), why = '没能让 Claude Agent 用“每次都先问你”的权限模式（default），这次没有把话交给它。原因：401 找不到';
  tell({type: 'error', code: 'MODE', message: why, provider: resolveProvider('claude')}); tell({type: 'closed'});
  assert.equal(await Promise.race([c.answered, new Promise(r => setTimeout(() => r('还等着'), 50))]), 'deny'); await new Promise(r => setTimeout(r, 5));
  const el = c.draw(); assert.ok(el.textContent.includes(why), el.textContent.slice(-300)); assert.ok(el.textContent.includes('没有同意：改 b.md')); assert.ok(!el.textContent.includes('没能启动') && !el.textContent.includes('还没有登录'));
  assert.equal(el.all(x => x.attrs.get('data-card') === c.id && x.all(y => y.attrs.has('data-answer')).length).length, 0);
});
await ok('关掉以后：提醒也收起', () => { tell({type: 'mode', asks: false}); assert.equal(warnings().length, 1); ctl.close(); assert.deepEqual(page.childNodes, [space]); });

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0;
