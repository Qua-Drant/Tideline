// 对话区停在哪里：停在底部时，新来的确认卡片一出现就看得到按钮，整页重画、从别的页回来、改窗口大小、搬进弹出窗口之后也一样；往上翻看时不被拉走；按钮刚挪过来时点到的不算。
//   node test/check-ai-scroll.mjs
// 最小的 DOM 替身，外加一套假版面：每种元素一个高度，越窄越高；滚动位置照浏览器的规矩收在范围里，变了就在下一帧报 scroll。
import assert from 'node:assert/strict';
import {createAIController} from '../src/ai/controller.ts';
import {resolveProvider} from '../src/ai/acp.ts';
import {HOST} from '../src/host.ts';

let n = 0, bad = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log('✓ ' + what); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').join('\n  ')}`); } };

const moved = new Set(); // 滚动位置变过、下一帧要报 scroll 的
class El {
  constructor(tag, nodeType = 1){ this.tagName = tag; this.nodeType = nodeType; this.attrs = new Map(); this.childNodes = []; this.parent = null; this.ownerDocument = doc; this.dataset = {}; this.room = 0; this.wide = 1; this.at = 0; }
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
  get classList(){ return {toggle(){}}; }
  is(name){ return (this.attrs.get('class') || '').split(' ').includes(name); }
  all(test){ return this.childNodes.flatMap(c => c.nodeType === 1 ? [...(test(c) ? [c] : []), ...c.all(test)] : []); }
  querySelectorAll(q){ assert.equal(q, '.ai-card:not(.done)'); return this.all(x => x.is('ai-card') && !x.is('done')); }
  querySelector(q){ assert.equal(q, '.ai-card-actions'); return this.all(x => x.is('ai-card-actions'))[0] ?? null; }
  // —— 假版面：wide 是对话区的宽度，窄一半，字就多占一倍高 ——
  get tall(){ const text = this.textContent.length / (this.parent?.wide ?? 1); return this.is('ai-user') ? 60 : this.is('ai-busy') ? 60 : this.is('done') ? 20 : this.is('ai-card') ? 100 + text : 20 + text; }
  get clientHeight(){ return this.room; }
  get clientWidth(){ return this.wide * 400; }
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
// 两个窗口，各有各的文档、动画帧和 ResizeObserver；观察器只报自己窗口里的元素（和浏览器一样）
const watched = new Map(), events = {}; let clock = 1e6;
const makeWindow = () => { const w = {frames: [], requestAnimationFrame: f => w.frames.push(f), ResizeObserver: class { constructor(f){ this.f = f; } observe(el){ watched.set(this, {w, el, was: ''}); } disconnect(){ watched.delete(this); } }};
  w.document = {defaultView: w, createElement: t => new El(t), createElementNS: (_, t) => new El(t), createTextNode: s => ({nodeType: 3, data: s, tall: 0, appendData(x){ this.data += x; }, remove(){}}), createDocumentFragment: () => new El('#frag', 11)}; return w; };
const main = makeWindow(), popout = makeWindow(); let doc = main.document;
performance.now = () => clock;
globalThis.MutationObserver = class { observe(){} disconnect(){} };
globalThis.ResizeObserver = main.ResizeObserver;
globalThis.window = Object.assign(main, {setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout});
// 浏览器一帧里的先后：先报滚动，再跑动画帧，最后报大小变了
const frame = () => { const m = [...moved]; moved.clear(); for (const target of m) for (const f of events.scroll || []) f({target}); for (const w of [main, popout]) { const fs = w.frames; w.frames = []; fs.forEach(f => f()); }
  for (const [o, x] of watched) { const now = box.wide + '|' + box.room; if (x.el === box && x.w.document === box.ownerDocument && x.was !== now) { x.was = now; o.f(); } } clock += 16; };
const settle = async () => { await new Promise(r => setTimeout(r, 2)); for (let i = 0; i < 3; i++) frame(); };

const ROOM = 400; let box = null, ask = null, tell = null, sent = 0; const saved = new Map();
const d = {ai: {thread: [], model: 'Claude Agent · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: false}}};
// 指引页的窗口：提醒（有的话）在装着对话区的那一栏前面
const page = new El('div'), space = new El('div'), warnings = () => page.childNodes.filter(x => x.is('ai-unasked')); page.append(space); page.querySelector = q => { assert.equal(q, '.native-workspace'); return space; };
/** 整页重画：换上一个新的对话区，从顶上开始（指引页的 render 就是这样） */
const redraw = () => { const el = new El('div'); ctl.threadInto(el, d); el.room = box ? box.room : ROOM; el.wide = box ? box.wide : 1; box = el; ctl.warn?.(); };
let migrated = null, paints = 0, updates = 0;
const view = {register(){}, more: {update(){ paints++; updates++; box.dataset.r33More = 'true'; }, paint(){ paints++; }}, root: {get ownerDocument(){ return doc; }, onWindowMigrated(f){ migrated = f; return () => {}; }, querySelector: q => q === '#native-content .native-thread' ? box : q === '.ai-window' ? page : null}, lower: {data: d, ai: {render: () => redraw()}}, frame: {feedback(){}}, frames(){}, registerDomEvent(_, type, f){ (events[type] ??= []).push(f); }};
const plugin = {settings: {ai: {enabled: true, provider: 'claude', effort: 'high', permission: 'confirm', archiveDays: 30, saveFolder: '收件箱/'}}, index: {config: {ai: {askRead: [], noWrite: [], autoWrite: []}}, source: {files: () => []}}, vaultRoot: () => 'X:\\Vault',
  localStore: {load: k => structuredClone(saved.get(k) ?? []), save(k, v){ saved.set(k, structuredClone(v)); }}, aiApiKey: () => '', aiModels: () => null, aiProviderInfo: id => resolveProvider(id), readVaultFile: async () => null};
const provider = {caps: {rewind: false}, create(o){ ask = o.ask; tell = o.onEvent; return {allowed: new Set(), send: () => 'u' + (++sent), setModel: async () => {}, setEffort: async () => {}, setMode(){}, models: async () => [], commands: async () => [], mcp: async () => [], interrupt: async () => {}, close(){}}; }};
HOST.aiProviders = () => ({claude: ['Claude Agent', ['默认']], codex: ['Codex', ['默认']]});
let ctl = createAIController({view, plugin, provider});

const send = async text => { ctl.send(text, d); redraw(); await settle(); }; // 指引页的 send：交给这里，随即重画整页
const say = async text => { tell({type: 'text', text}); await settle(); };
/** 眼前最上面是哪一段、读到这一段的几分之几 */
const reading = () => { const i = box.childNodes.findIndex(x => x.getBoundingClientRect().bottom > 0), x = box.childNodes[i]; return {i, at: -x.getBoundingClientRect().top / x.tall}; };
/** 改对话区的大小。浏览器会让眼前最上面那一行留在原处：上面的字多占了多少高，就往下挪多少，并在观察器之前先报滚动 */
const resize = async (room, wide = box.wide) => { const el = box, was = el.scrollTop, {i, at} = reading(); el.room = room; el.wide = wide; if (was > 0) { const x = el.childNodes[i]; el.scrollTop += x.getBoundingClientRect().top + at * x.tall; } await settle(); };
/** 视图搬到另一个窗口：节点换了文档，滚动位置回到顶上 */
const move = async to => { doc = to.document; const all = [box, ...box.all(() => true), page, ...page.all(() => true)]; for (const x of all) x.ownerDocument = doc; box.at = 0; migrated?.(); await settle(); };
const card = async (size = 100, input = {a: 'x'.repeat(size)}) => { let got = null; void ask({tool: 'x_tool', input, policy: {decision: 'ask', kind: 'other', reason: ''}, reason: ''}).then(a => { got = a; }); await settle(); return {input, answer: () => got}; };
const buttons = (i = -1) => box.querySelectorAll('.ai-card:not(.done)').at(i).all(x => x.attrs.has('data-answer'));
const seen = () => { const r = box.querySelectorAll('.ai-card:not(.done)').at(-1).querySelector('.ai-card-actions').getBoundingClientRect(); return r.top >= 0 && r.bottom <= box.room; };
const atEnd = () => box.scrollHeight - box.room - box.scrollTop <= 1;
const wheel = async by => { box.scrollTop += by; await settle(); };
const click = async (b, detail = 1) => { const target = {closest: q => q.includes('[data-ai-card]') ? b : null}; for (const f of events.click) f({target, detail}); await settle(); };
const later = ms => { clock += ms; };
const answer = async a => { later(600); await click(buttons().find(x => x.dataset.answer === a)); };
const long = async () => { d.ai.thread = []; box = null; doc = main.document; main.frames = []; popout.frames = []; moved.clear(); await send('说一段'); for (let i = 0; i < 4; i++) await say('很长的一段话。'.repeat(40)); assert.ok(box.scrollHeight > ROOM * 2); };

await ok('长对话里发一句：停在最新的这句，不回到最上面', async () => { await long(); await send('再问一句'); assert.ok(box.scrollTop > 0); assert.ok(atEnd()); });
await ok('停在底部，出现卡片：看得到按钮；随后整页重画，还是看得到', async () => {
  for (const size of [50, 300, 560]) { await long(); await card(size); assert.ok(seen(), `${size}：刚出现`); redraw(); await settle(); assert.ok(seen(), `${size}：重画以后`); await answer('deny'); assert.ok(atEnd(), `${size}：答完以后`); }
});
await ok('新对话的第一张卡片也一样', async () => { d.ai.thread = []; box = null; await send('跑个命令'); redraw(); await card(500); redraw(); await settle(); assert.ok(seen()); await answer('deny'); });
await ok('卡片内容后来变多：按钮还在眼前', async () => {
  await long(); const c = await card(40); for (const size of [200, 500]) { c.input.a = 'y'.repeat(size); tell({type: 'tool-input', id: '没有这个', name: 'x_tool', input: {}}); await settle(); assert.ok(seen(), String(size)); } await answer('deny');
});
await ok('在别的页时来了卡片：回到这一页就看得到按钮', async () => { await long(); box.room = 0; await card(300); box.room = ROOM; await settle(); assert.ok(seen()); await answer('deny'); });
await ok('对话区变矮（窗口缩小、下面多出一行提示）：按钮还在眼前', async () => { await long(); await card(100); await resize(ROOM - 120); assert.ok(seen()); await resize(ROOM); await answer('deny'); });
await ok('窗口同时变窄变矮，一次改到位或一点点拖：按钮都在眼前，之后接着跟', async () => {
  await long(); await card(100); await resize(ROOM - 200, .5); assert.ok(seen(), '一次改到位'); await resize(ROOM, 1); assert.ok(seen(), '放大回来');
  for (let i = 1; i <= 8; i++) await resize(ROOM - i * 25, 1 - i * .06); assert.ok(seen(), '一点点拖'); await answer('deny'); await say('接着说。'.repeat(40)); assert.ok(atEnd()); await resize(ROOM, 1);
});
await ok('往上翻看时改窗口大小：眼前还是那一段，来了卡片也不被拉走', async () => {
  await long(); await wheel(-700); const was = reading(), same = () => { const now = reading(); return now.i === was.i && Math.abs(now.at - was.at) < .01; }; await resize(ROOM - 200, .5); assert.ok(same()); const top = box.scrollTop; await card(100); assert.equal(box.scrollTop, top); await resize(ROOM, 1); assert.ok(same()); await wheel(9999); await answer('deny');
});
await ok('搬进弹出窗口、改它的大小、再搬回来：按钮都在眼前', async () => {
  await long(); await card(100); for (const w of [popout, main]) { await move(w); assert.ok(seen(), '刚搬过去'); await resize(ROOM - 180); assert.ok(seen(), '变矮'); await resize(ROOM); assert.ok(seen(), '变高'); assert.equal(watched.size, 1); } await answer('deny'); assert.ok(atEnd());
});
await ok('翻看时搬窗口：还停在刚才的地方；旧窗口里排着的那次重画，到新窗口里照样做', async () => {
  await long(); await wheel(-700); const at = box.scrollTop; await move(popout); assert.equal(box.scrollTop, at); await wheel(9999);
  tell({type: 'text', text: '关掉弹出窗口前的最后一句。'}); popout.frames = []; await move(main); assert.match(box.textContent, /最后一句/); await say('又一句。'); assert.match(box.textContent, /又一句/); assert.ok(atEnd());
});
await ok('往上翻看时：来卡片、来回答、整页重画，都留在原处', async () => {
  await long(); await wheel(-500); const at = box.scrollTop; await card(300); assert.equal(box.scrollTop, at); redraw(); await settle(); assert.equal(box.scrollTop, at); await say('又一段'); assert.equal(box.scrollTop, at); await wheel(5000); await answer('deny');
});
await ok('只往上翻了一点点，也算在翻看', async () => { await long(); await wheel(-12); const at = box.scrollTop; await say('又一段'); assert.equal(box.scrollTop, at); });
await ok('翻回底部附近：接着跟', async () => { await long(); await wheel(-500); await wheel(480); await say('又一段'); assert.ok(atEnd()); });
await ok('等你回答时后面又来了很多内容：卡片不被顶出去；自己往下翻也不被拉回来；答完接着跟', async () => {
  await long(); await card(100); for (let i = 0; i < 4; i++) await say('别的任务的回答。'.repeat(40)); assert.ok(seen()); assert.ok(!atEnd());
  await wheel(200); const at = box.scrollTop; await say('还有。'.repeat(40)); assert.equal(box.scrollTop, at); await wheel(9999); await say('还有。'); assert.ok(box.scrollTop > at); await answer('deny'); await send('继续'); assert.ok(atEnd());
});
await ok('先答了下面那张：回到上面还没答的，看得到按钮；自己往上翻过的不动', async () => {
  for (const n of [2, 3]) { await long(); const all = []; for (let i = 0; i < n; i++) { all.push(await card(100)); await say('中间隔着的话。'.repeat(80)); } for (let i = n - 1; i >= 0; i--) { assert.ok(seen(), `${n} 张里的第 ${i + 1} 张`); await answer('deny'); assert.equal(all[i].answer(), 'deny'); } assert.ok(atEnd()); }
  for (const up of [-300, -30]) {
    await long(); const a = await card(100); await say('中间隔着的话。'.repeat(80)); const b = await card(100); await wheel(up); const at = box.scrollTop; later(600); await click(buttons()[1]); assert.equal(b.answer(), 'deny'); assert.equal(a.answer(), null);
    if (up < -100) assert.equal(box.scrollTop, at); else { assert.ok(atEnd()); await say('再一句。'); assert.ok(atEnd()); } await answer('deny'); // 只翻了一点的，内容变短后自然收在底部，但不被拽上去
  }
});
await ok('先答了上面那张，下面的卡片还在眼前', async () => { await long(); await card(900); await card(100); await say('后面的话。'.repeat(120)); later(600); assert.ok(seen()); await click(buttons(0)[1]); assert.ok(seen()); await answer('deny'); });
await ok('往下滚过了等着的卡片：再来内容不拉回去；又来一张、答掉之后，还是要看得到剩下的那张', async () => {
  await long(); await card(100); await say('后面的话。'.repeat(120)); await wheel(9999); assert.ok(atEnd()); await say('再一段。'.repeat(20)); assert.ok(atEnd()); await card(100); assert.ok(seen()); await answer('deny'); assert.ok(seen()); await answer('deny');
});
await ok('等你确认时换一家再问：旧卡片收起，不停在它那里；新的回答看得到，新的卡片也看得到', async () => {
  for (const past of [false, true]) {
    await long(); const c = await card(300); if (past) { await say('后面的话。'.repeat(120)); await wheel(9999); } d.ai.model = 'Codex · 默认'; await send('换一家再问'); assert.ok(atEnd()); await say('新的一家的回答。'.repeat(80)); assert.ok(atEnd()); assert.equal(c.answer(), 'deny'); assert.equal(box.querySelectorAll('.ai-card:not(.done)').length, 0);
    await card(300); await say('后面的话。'.repeat(120)); assert.ok(seen()); await answer('deny'); assert.ok(atEnd()); d.ai.model = 'Claude Agent · 默认';
  }
});
await ok('没挪动过的卡片，不因为下面又来一张就点不动', async () => {
  await long(); const a = await card(80); await wheel(-60); later(1000); const b = await card(80); await click(buttons(0)[0]); assert.equal(a.answer(), 'once'); await click(buttons()[0]); assert.equal(b.answer(), null); later(600); await click(buttons()[0]); assert.equal(b.answer(), 'once');
});
await ok('卡片收起、位置没变：“卡片上面还有”也会重算', async () => { await long(); await card(560); await say('后面的话。'.repeat(120)); await wheel(-30); const was = paints; later(600); await click(buttons()[1]); assert.ok(paints > was); });
await ok('对话区矮得只放得下一张短卡片：从标题到按钮都露全；比对话区高的卡片，按钮下面不多留空', async () => {
  const rect = () => box.querySelectorAll('.ai-card:not(.done)').at(-1).getBoundingClientRect();
  await long(); await card(20); const high = rect().bottom - rect().top; for (const more of [2, 20, 60]) { await resize(high + more); assert.ok(rect().top >= 0 && rect().bottom <= box.room, `多出 ${more}：刚变矮`); await say('后面的话。'.repeat(80)); assert.ok(rect().top >= 0 && rect().bottom <= box.room, `多出 ${more}：后面还在写`); }
  await resize(ROOM); await answer('deny'); await resize(high); await card(600); await say('后面的话。'.repeat(80)); assert.ok(seen()); assert.ok(box.room - rect().bottom <= box.room / 5 + 1); await resize(ROOM); await answer('deny');
});
await ok('对话区的大小变了：“上面 / 下面还有”的小三角重新认一遍', async () => { await long(); for (const room of [ROOM - 100, ROOM]) { const was = updates; await resize(room); assert.ok(updates > was); } });
await ok('“可能不会先问你”的提醒：一直在对话区外面；来了、走了、整页重画、搬窗口，卡片的按钮都在眼前，翻看的也还在原处', async () => {
  const kept = x => { assert.deepEqual(page.childNodes, [x, space]); assert.equal(box.all(e => e.is('ai-unasked')).length, 0); };
  await long(); await card(100); tell({type: 'mode', asks: false}); await settle(); const [x] = warnings(); assert.ok(x); await resize(ROOM - 60); kept(x); assert.ok(seen()); redraw(); await settle(); kept(x); assert.ok(seen());
  for (const w of [popout, main]) { await move(w); kept(x); assert.ok(seen()); } tell({type: 'mode', asks: true}); await settle(); await resize(ROOM); assert.deepEqual(page.childNodes, [space]); assert.ok(seen()); await answer('deny'); assert.ok(atEnd());
  await wheel(-500); const at = box.scrollTop; for (const asks of [false, true]) { tell({type: 'mode', asks}); await settle(); assert.equal(warnings().length, asks ? 0 : 1); assert.equal(box.scrollTop, at); await resize(asks ? ROOM : ROOM - 60); assert.equal(box.scrollTop, at); redraw(); await settle(); assert.equal(box.scrollTop, at); }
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

await ok('重开视图再打开旧对话：新卡片的按钮点得动，鼠标键盘都行；再开一次也一样', async () => {
  await long(); for (let i = 0; i < 3; i++) { await card(60); await answer('once'); } ctl.close(); assert.equal(watched.size, 0);
  for (let round = 0; round < 2; round++) {
    for (const k of Object.keys(events)) delete events[k]; box = null; ctl = createAIController({view, plugin, provider}); const id = saved.get([...saved.keys()][0])[0].id, b = {dataset: {ai: 'open', id}}; d.ai.thread = []; for (const f of events.click) f({target: {closest: q => q.includes('[data-ai-card]') ? b : null}, detail: 1}); await settle();
    await send('接着聊'); for (const how of [1, 0]) { const c = await card(60); later(600); await click(buttons()[1], how); assert.equal(c.answer(), 'deny'); } ctl.close();
  }
});
await ok('存下来的编号大到没法再往后编、新旧卡片同号：点的是还没回答的那张', async () => {
  for (const k of Object.keys(events)) delete events[k]; box = null; const key = [...saved.keys()][0], all = saved.get(key); for (const x of all[0].items) if (x.role === 'card') x.id = 1e308; saved.set(key, all);
  ctl = createAIController({view, plugin, provider}); const b = {dataset: {ai: 'open', id: all[0].id}}; d.ai.thread = []; for (const f of events.click) f({target: {closest: q => q.includes('[data-ai-card]') ? b : null}, detail: 1}); await settle(); await send('接着聊'); const c = await card(60); await answer('once'); assert.equal(c.answer(), 'once');
});
await ok('关掉以后：不再盯着对话区，也不再多存一次', async () => { const key = [...saved.keys()][0]; await send('最后一句'); tell({type: 'result', ok: true, ms: 1}); ctl.close(); saved.set(key, []); await new Promise(r => setTimeout(r, 450)); assert.equal(saved.get(key).length, 0); assert.equal(watched.size, 0); });

ctl.close();
console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ ${n} 项全部通过`); process.exitCode = bad ? 1 : 0;
