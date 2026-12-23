// 读取的确认卡片：能选“这次对话都允许”时，写明会放行哪些文件夹；路径本身就是那个文件夹时不重复。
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
  all(test){ return this.childNodes.flatMap(c => c.nodeType === 1 ? [...(test(c) ? [c] : []), ...c.all(test)] : []); }
}
const doc = {createElement: t => new El(t), createElementNS: (_, t) => new El(t), createTextNode: s => ({nodeType: 3, data: s, appendData(x){ this.data += x; }, remove(){}}), createDocumentFragment: () => new El('#frag', 11)};
globalThis.MutationObserver = class { observe(){} disconnect(){} };
globalThis.window = {setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout, requestAnimationFrame: () => 0};

const lists = {askRead: ['日记/', '人物/'], noWrite: [], autoWrite: []}, ROOT = 'X:\\Vault';
let ask = null;
const d = {ai: {thread: [], model: 'Claude Agent · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: true}}};
const view = {root: {ownerDocument: doc, querySelector: () => null}, lower: {data: d}, frame: {feedback(){}}, frames(){}, registerDomEvent(){}};
const plugin = {settings: {ai: {enabled: true, provider: 'claude', effort: 'high', permission: 'confirm', archiveDays: 30, saveFolder: '收件箱/'}}, index: {config: {ai: lists}, source: {files: () => []}}, vaultRoot: () => ROOT,
  localStore: {load: () => [], save(){}}, aiApiKey: () => '', aiModels: () => null, aiProviderInfo: id => resolveProvider(id), readVaultFile: async () => null};
const provider = {caps: {rewind: false}, create(o){ ask = o.ask; return {allowed: new Set(), caps: {rewind: false}, send: () => 'u1', setModel: async () => {}, setEffort: async () => {}, setMode(){}, models: async () => [], commands: async () => [], mcp: async () => [], interrupt: async () => {}, close(){}}; }};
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
ctl.close();

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0;
