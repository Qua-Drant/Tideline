// 对话区停在哪里：停在底部时，新来的确认卡片一出现就看得到按钮，整页重画、从别的页回来、窗口变矮之后也一样；往上翻看时不被拉走；按钮刚挪过来时点到的不算。
//   node test/check-ai-scroll.mjs
// 最小的 DOM 替身，外加一套假版面：每种元素一个高度，滚动位置照浏览器的规矩收在范围里，变了就在下一帧报 scroll。
import assert from 'node:assert/strict';
import {createAIController} from '../src/ai/controller.ts';
import {resolveProvider} from '../src/ai/acp.ts';
import {HOST} from '../src/host.ts';

let n = 0, bad = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log('✓ ' + what); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').join('\n  ')}`); } };

const moved = new Set(); // 滚动位置变过、下一帧要报 scroll 的
class El {
  constructor(tag, nodeType = 1){ this.tagName = tag; this.nodeType = nodeType; this.attrs = new Map(); this.childNodes = []; this.parent = null; this.ownerDocument = doc; this.dataset = {}; this.room = 0; this.at = 0; }
  setAttribute(k, v){ this.attrs.set(k, String(v)); if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(.)/g, (_, c) => c.toUpperCase())] = String(v); }
  getAttribute(k){ return this.attrs.get(k) ?? null; }
  get firstChild(){ return this.childNodes[0] ?? null; }
  get lastChild(){ return this.childNodes.at(-1) ?? null; }
  get nextSibling(){ return this.parent?.childNodes[this.parent.childNodes.indexOf(this) + 1] ?? null; }
  get textContent(){ return this.childNodes.map(c => c.nodeType === 3 ? c.data : c.textContent).join(''); }
  appendChild(c){ for (const x of c.nodeType === 11 ? c.childNodes.splice(0) : [c]) { x.parent = this; this.childNodes.push(x); } return c; }
  append(...cs){ cs.forEach(c => this.appendChild(c)); }
  insertBefore(c, ref){ c.remove?.(); c.parent = this; const i = ref ? this.childNodes.indexOf(ref) : -1; if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); return c; }
  remove(){ if (this.parent) this.parent.childNodes = this.parent.childNodes.filter(x => x !== this); this.parent = null; }
  is(name){ return (this.attrs.get('class') || '').split(' ').includes(name); }
  all(test){ return this.childNodes.flatMap(c => c.nodeType === 1 ? [...(test(c) ? [c] : []), ...c.all(test)] : []); }
  querySelectorAll(q){ assert.equal(q, '.ai-card:not(.done)'); return this.all(x => x.is('ai-card') && !x.is('done')); }
  querySelector(q){ assert.equal(q, '.ai-card-actions'); return this.all(x => x.is('ai-card-actions'))[0] ?? null; }
  // —— 假版面 ——
  get tall(){ const text = this.textContent.length; return this.is('ai-user') ? 60 : this.is('ai-busy') ? 60 : this.is('done') ? 20 : this.is('ai-card') ? 100 + text : 20 + text; }
  get clientHeight(){ return this.room; }
  get scrollHeight(){ return this.room && Math.max(this.room, this.childNodes.reduce((h, x) => h + x.tall, 0)); }
  get scrollTop(){ return this.room ? this.at = Math.min(this.at, this.scrollHeight - this.room) : 0; }
  set scrollTop(v){ const was = this.scrollTop; this.at = Math.max(0, v); if (this.scrollTop !== was) moved.add(this); }
  getClientRects(){ return this.room ? [1] : []; }
  getBoundingClientRect(){
    if (this === box) return {top: 0, bottom: this.room};
    if (this.is('ai-card-actions')) { const {bottom} = this.parent.getBoundingClientRect(); return {top: bottom - 40, bottom: bottom - 12}; }
    let top = -this.parent.scrollTop; for (const x of this.parent.childNodes) { if (x === this) break; top += x.tall; } return {top, bottom: top + this.tall};
  }
}
const doc = {createElement: t => new El(t), createElementNS: (_, t) => new El(t), createTextNode: s => ({nodeType: 3, data: s, tall: 0, appendData(x){ this.data += x; }, remove(){}}), createDocumentFragment: () => new El('#frag', 11)};
let frames = [], clock = 1e6; const watched = new Map(), events = {};
performance.now = () => clock;
globalThis.MutationObserver = class { observe(){} disconnect(){} };
globalThis.ResizeObserver = class { constructor(f){ this.f = f; } observe(el){ watched.set(this, {el, room: 0}); } disconnect(){ watched.delete(this); } };
globalThis.window = {setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout, requestAnimationFrame: f => frames.push(f)};
// 浏览器一帧里的先后：先报滚动，再跑动画帧，最后报大小变了
const frame = () => { const m = [...moved]; moved.clear(); for (const target of m) for (const f of events.scroll || []) f({target}); const fs = frames; frames = []; fs.forEach(f => f()); for (const [o, w] of watched) if (w.el === box && w.room !== box.room) { w.room = box.room; o.f(); } clock += 16; };
const settle = async () => { await new Promise(r => setTimeout(r, 2)); for (let i = 0; i < 3; i++) frame(); };

const ROOM = 400; let box = null, ask = null, tell = null, sent = 0; const saved = new Map();
const d = {ai: {thread: [], model: 'Claude Agent · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: false}}};
/** 整页重画：换上一个新的对话区，从顶上开始（指引页的 render 就是这样） */
const redraw = () => { const el = new El('div'); ctl.threadInto(el, d); el.room = box ? box.room : ROOM; box = el; };
const view = {root: {ownerDocument: doc, querySelector: q => q === '#native-content .native-thread' ? box : null}, lower: {data: d, ai: {render: () => redraw()}}, frame: {feedback(){}}, frames(){}, registerDomEvent(_, type, f){ (events[type] ??= []).push(f); }};
const plugin = {settings: {ai: {enabled: true, provider: 'claude', effort: 'high', permission: 'confirm', archiveDays: 30, saveFolder: '收件箱/'}}, index: {config: {ai: {askRead: [], noWrite: [], autoWrite: []}}, source: {files: () => []}}, vaultRoot: () => 'X:\\Vault',
  localStore: {load: k => structuredClone(saved.get(k) ?? []), save(k, v){ saved.set(k, structuredClone(v)); }}, aiApiKey: () => '', aiModels: () => null, aiProviderInfo: id => resolveProvider(id), readVaultFile: async () => null};
const provider = {caps: {rewind: false}, create(o){ ask = o.ask; tell = o.onEvent; return {allowed: new Set(), send: () => 'u' + (++sent), setModel: async () => {}, setEffort: async () => {}, setMode(){}, models: async () => [], commands: async () => [], mcp: async () => [], interrupt: async () => {}, close(){}}; }};
HOST.aiProviders = () => ({claude: ['Claude Agent', ['默认']]});
const ctl = createAIController({view, plugin, provider});

const send = async text => { ctl.send(text, d); redraw(); await settle(); }; // 指引页的 send：交给这里，随即重画整页
const say = async text => { tell({type: 'text', text}); await settle(); };
const card = async (size = 100, input = {a: 'x'.repeat(size)}) => { let got = null; void ask({tool: 'x_tool', input, policy: {decision: 'ask', kind: 'other', reason: ''}, reason: ''}).then(a => { got = a; }); await settle(); return {input, answer: () => got}; };
const buttons = () => box.querySelectorAll('.ai-card:not(.done)').at(-1).all(x => x.attrs.has('data-answer'));
const seen = () => { const r = box.querySelectorAll('.ai-card:not(.done)').at(-1).querySelector('.ai-card-actions').getBoundingClientRect(); return r.top >= 0 && r.bottom <= box.room; };
const atEnd = () => box.scrollHeight - box.room - box.scrollTop <= 1;
const wheel = async by => { box.scrollTop += by; await settle(); };
const click = async (b, detail = 1) => { const target = {closest: q => q.includes('[data-ai-card]') ? b : null}; for (const f of events.click) f({target, detail}); await settle(); };
const later = ms => { clock += ms; };
const answer = async a => { later(600); await click(buttons().find(x => x.dataset.answer === a)); };
const long = async () => { d.ai.thread = []; box = null; await send('说一段'); for (let i = 0; i < 4; i++) await say('很长的一段话。'.repeat(40)); assert.ok(box.scrollHeight > ROOM * 2); };

await ok('长对话里发一句：停在最新的这句，不回到最上面', async () => { await long(); await send('再问一句'); assert.ok(box.scrollTop > 0); assert.ok(atEnd()); });
await ok('停在底部，出现卡片：看得到按钮；随后整页重画，还是看得到', async () => {
  for (const size of [50, 300, 560]) { await long(); await card(size); assert.ok(seen(), `${size}：刚出现`); redraw(); await settle(); assert.ok(seen(), `${size}：重画以后`); await answer('deny'); assert.ok(atEnd(), `${size}：答完以后`); }
});
await ok('新对话的第一张卡片也一样', async () => { d.ai.thread = []; box = null; await send('跑个命令'); redraw(); await card(500); redraw(); await settle(); assert.ok(seen()); await answer('deny'); });
await ok('卡片内容后来变多：按钮还在眼前', async () => {
  await long(); const c = await card(40); for (const size of [200, 500]) { c.input.a = 'y'.repeat(size); tell({type: 'tool-input', id: '没有这个', name: 'x_tool', input: {}}); await settle(); assert.ok(seen(), String(size)); } await answer('deny');
});
await ok('在别的页时来了卡片：回到这一页就看得到按钮', async () => { await long(); box.room = 0; await card(300); box.room = ROOM; await settle(); assert.ok(seen()); await answer('deny'); });
await ok('对话区变矮（窗口缩小、下面多出一行提示）：按钮还在眼前', async () => { await long(); await card(100); box.room = ROOM - 120; await settle(); assert.ok(seen()); box.room = ROOM; await settle(); await answer('deny'); });
await ok('往上翻看时：来卡片、来回答、整页重画，都留在原处', async () => {
  await long(); await wheel(-500); const at = box.scrollTop; await card(300); assert.equal(box.scrollTop, at); redraw(); await settle(); assert.equal(box.scrollTop, at); await say('又一段'); assert.equal(box.scrollTop, at); await wheel(5000); await answer('deny');
});
await ok('只往上翻了一点点，也算在翻看', async () => { await long(); await wheel(-12); const at = box.scrollTop; await say('又一段'); assert.equal(box.scrollTop, at); });
await ok('翻回底部附近：接着跟', async () => { await long(); await wheel(-500); await wheel(480); await say('又一段'); assert.ok(atEnd()); });
await ok('等你回答时后面又来了很多内容：卡片不被顶出去；自己往下翻也不被拉回来；答完接着跟', async () => {
  await long(); await card(100); for (let i = 0; i < 4; i++) await say('别的任务的回答。'.repeat(40)); assert.ok(seen()); assert.ok(!atEnd());
  await wheel(200); const at = box.scrollTop; await say('还有。'.repeat(40)); assert.equal(box.scrollTop, at); await wheel(9999); await say('还有。'); assert.ok(box.scrollTop > at); await answer('deny'); await send('继续'); assert.ok(atEnd());
});
await ok('按钮刚出现、刚被挪动的半秒里，鼠标点到的不算；键盘按的、过了半秒的照常', async () => {
  await long(); let c = await card(100); await click(buttons()[0]); assert.equal(c.answer(), null); later(600); await click(buttons()[0]); assert.equal(c.answer(), 'once');
  c = await card(100); await click(buttons()[0], 0); assert.equal(c.answer(), 'once');
  c = await card(100); later(600); await say('后面来的一句，把按钮顶上去。'); await click(buttons()[0]); assert.equal(c.answer(), null); later(600); await click(buttons()[0]); assert.equal(c.answer(), 'once');
});
await ok('整页重画后按钮还在原位、自己滚动过：马上点也算', async () => {
  await long(); let c = await card(100); later(600); redraw(); await settle(); await click(buttons()[0]); assert.equal(c.answer(), 'once');
  c = await card(100); later(600); await wheel(-30); tell({type: 'tool-done', id: '没有这个'}); await settle(); await click(buttons()[0]); assert.equal(c.answer(), 'once');
});
await ok('开了新对话又撤销：旧对话还在刚才看的地方', async () => {
  await long(); await wheel(-500); const at = box.scrollTop, old = d.ai.thread; d.ai.thread = []; redraw(); await settle(); d.ai.thread = old; redraw(); await settle(); assert.equal(box.scrollTop, at);
});
await ok('打开以前的长对话：照旧从头看起', async () => {
  await long(); await new Promise(r => setTimeout(r, 450)); const id = saved.get([...saved.keys()][0])[0].id; assert.ok(id);
  const b = {dataset: {ai: 'open', id}}; for (const f of events.click) f({target: {closest: q => q.includes('[data-ai-card]') ? b : null}, detail: 1}); await settle(); assert.ok(box.scrollHeight > ROOM * 2); assert.equal(box.scrollTop, 0);
});

ctl.close();
console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0;
