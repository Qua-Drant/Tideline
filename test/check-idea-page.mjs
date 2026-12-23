// 想法页整页（真实的视图模块 + 内存仓库 + DOM 替身，不开浏览器）：
//   次序与筛选、卡片里改正文的整条路（保存、撤销、编辑中外部改动、保存失败、笔记被删或改名、草稿恢复）、记录框、别处跳过来。
import assert from 'node:assert/strict';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault} from './mem-vault.mjs';
import {doc} from './mini-dom.mjs';

const {HOST} = await import('../src/host.ts'), {Index} = await import('../src/data/index.ts'), {createLower} = await import('../src/pages/lower.ts'), {thoughtShell} = await import('../src/pages/thought.ts');
const {aiShell} = await import('../src/pages/ai.ts'), {createDrafts, DRAFTS_KEY} = await import('../src/data/idea-drafts.ts');
const note = (fm, body) => `---\n${fm}\n---\n${body}\n`, A = '想法/flomo/2026/2026-10-20 080000 甲.md', B = '想法/flomo/2026/2026-10-19 080000 乙.md', C = '想法/丙.md', SOUND = '想法/flomo/附件/0123456789abcdef0123.m4a';
const IDEAS = {
  [A]: note('untitled: true\ncreated: "2026-10-20 08:00:00"\ntags: [方法/实验]', '甲的开头。\n\n第二段 [[丙]]\n\n#方法/实验\n\n![[想法/flomo/附件/a.png]]\n![[' + SOUND + ']]'),
  [B]: note('untitled: true\ncreated: "2026-10-19 08:00:00"\ntags: [方法, 生活]', '乙的开头。'),
  [C]: note('stage: growing\nreview: true\ncreated: 2026-10-18\ntags: [生活]', '丙的正文，提到甲。'),
  '想法/老的.md': note('untitled: true\npinned: true\ncreated: "2020-01-01 10:00:00"', '五年前的一句。'),
};
const others = Object.entries(sandboxFiles()).filter(([p]) => !p.startsWith('想法/')), sleep = ms => new Promise(r => setTimeout(r, ms));

// 风景的底色要画布：替身只收下调用，不画
const pen = new Proxy({}, {get: (_, k) => k === 'createImageData' ? (w, h) => ({data: new Uint8ClampedArray(w * h * 4), width: w, height: h}) : () => pen, set: () => true});
globalThis.createEl = name => Object.assign(doc.createElement(name), {getContext: () => pen, toDataURL: () => 'data:,'});

globalThis.MutationObserver ??= class { observe() {} disconnect() {} };

// Obsidian 的按键表：登记了具体按键的，不管返回什么都到此为止；按键和修饰键都是 null 的，返回 undefined 才接着问下一个、再问上一层。返回 false 时 Obsidian 拦下这次按键
class Scope {
  keys = []; constructor(parent) { this.parent = parent; }
  register(mods, key, func) { const k = {modifiers: mods?.map(m => m === 'Mod' ? 'Ctrl' : m).sort().join(',') ?? null, key, func}; this.keys.push(k); return k; }
  unregister(k) { this.keys = this.keys.filter(x => x !== k); }
  handleKey(e, c) { for (const k of this.keys) { if ((k.modifiers !== null && k.modifiers !== c.modifiers) || (k.key && k.key.toLowerCase() !== c.key.toLowerCase())) continue; const r = k.func(e, c); if (r !== undefined || k.key !== null || k.modifiers !== null) return r; } return this.parent?.handleKey(e, c); }
}

// 打开一个潮线页。files、store 传进来就接着用（相当于关掉再开）
async function open({files = new Map([...others, ...Object.entries(IDEAS)]), store = new Map(), mac = false} = {}){
  const v = memVault(files), subs = [], asked = [], sayings = [], app = new Scope(), hotkeys = [], broken = new Map(), tell = (p, kind = 'change') => Promise.all(subs.map(f => f(p, kind))), writer = {...v.writer, exists: p => p === SOUND || v.writer.exists(p), open: p => { opened.push(p); }}, opened = []; let fail = false, full = false;
  for (const k of ['create', 'frontmatter', 'body', 'edit', 'trash']) writer[k] = async (p, ...a) => { const f = broken.get(k); if (f && await f(p, ...a)) throw new Error('磁盘满了'); if (fail && k === 'edit') { fail = false; throw new Error('文件正被别的程序占用'); } const r = await v.writer[k](p, ...a); await tell(p); return r; };
  const index = new Index({...v.source, onChange(cb) { subs.push(cb); return () => {}; }}); await index.build();
  const root = doc.createElement('div'); root.id = 'compass-test-root'; root.classList.add('compass-root'); doc.body.replaceChildren(root); doc.activeElement = doc.body;
  const sheet = doc.createElement('main'), sky = doc.createElement('div'), feedback = doc.createElement('div'), help = doc.createElement('div'); sheet.id = 'sheet'; sky.id = 'sky'; feedback.id = 'feedback'; help.id = 'help'; sheet.append(sky, thoughtShell(), aiShell(), help); root.append(sheet, feedback); HOST.attach(root);
  const drafts = createDrafts({load: k => structuredClone(store.get(k) ?? null), save: (k, x) => { if (full) throw new Error('满了'); store.set(k, structuredClone(x)); }}), media = (p, id) => (asked.push(p), find(p, id)), find = p => p.endsWith('.png') || p === SOUND ? {path: p, src: 'app://' + p} : [...v.files.keys()].filter(k => k === p || k.endsWith(`/${p}.md`)).map(k => ({path: k, src: ''}))[0] ?? null;
  app.register(null, null, (e, c) => { hotkeys.push([c.modifiers, c.key].join('+')); return false; }); let now = NOW, seconds = '07', undo = null, said = ''; const cleanups = [], view = {root, scope: new Scope(app), page: 'thought', perf: {writes: 0}, plugin: {mac, index, writer, media, drafts, settings: {ai: {enabled: false, providers: {}}}, local: {ai: {enabled: false}, device: {motion: 'off'}}, localStore: {load: () => null, save() {}}, clock: () => ({date: TODAY, time: now, seconds})}, registerDomEvent(el, type, fn, opts) { el.addEventListener(type, fn, opts); }, registerDocEvent() {}, register(f) { cleanups.push(f); },
    frame: {feedback(m, u) { said = m; sayings.push(m); undo = u ?? null; }}, drawScenery() {}, frames() {}, go() {}, render() { lower.render('thought', false, 1280, 800); }}, lower = createLower(view); view.lower = lower;
  const d = lower.model(); d.ui.lamp = false; d.ui.page = 'thought'; view.render();
  const $ = s => root.querySelector(s), all = s => root.querySelectorAll(s), card = id => all('.idea-card').find(c => c.dataset.ideaCard === id), fire = (el, type, x = {}) => { assert(el, '没有要点的东西：' + type); const e = new Event(type, {bubbles: true, cancelable: true}); for (const [k, val] of Object.entries(x)) Object.defineProperty(e, k, {value: val, configurable: true}); return el.dispatchEvent(e); };
  return {d, v, asked, sayings, hotkeys, files: v.files, store, view, lower, tell, root, $, all, card, fire, opened, drafts, order: () => all('.idea-card').map(c => c.dataset.ideaCard), text: () => $('.idea-editor textarea'), says: () => $('.idea-editor-note')?.textContent ?? '', said: () => said,
    click: (el, s) => fire(s ? (typeof el === 'string' ? card(el) : el).querySelector(s) : typeof el === 'string' ? $(el) : el, 'click'), act: a => fire($(`[data-action="idea-${a}"]`), 'click'), key: (el, key, x) => fire(el, 'keydown', {key, ...x}),
    edit(id) { fire(card(id).querySelector('[data-action="idea-edit"]'), 'click'); return $('.idea-editor textarea'); }, type(s) { const t = $('.idea-editor textarea'); t.value = s; fire(t, 'input'); }, async save() { fire($('.idea-editor'), 'submit'); await sleep(5); await lower.settle(); }, async undo() { assert(undo, '应能撤销'); await undo(); await sleep(5); await lower.settle(); },
    async outside(p, f) { await lower.settle(); v.files.set(p, f(v.files.get(p))); await tell(p); view.render(); }, failSave() { fail = true; }, /** 让某一种写入失败：f 返回 true 就抛错 */ breaks(k, f = () => true) { broken.set(k, f); }, mends() { broken.clear(); }, tick(s) { seconds = s; },
    /** 像 Obsidian 那样按键：先问按键表，没拦下才到页面 */ press(key, x = {}) { const el = doc.activeElement, mods = [x.ctrlKey && 'Ctrl', x.metaKey && 'Meta', x.altKey && 'Alt', x.shiftKey && 'Shift'].filter(Boolean).sort().join(','); let stopped = false; const e = {key, target: el, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, repeat: false, ...x, preventDefault() {}, stopPropagation() {}}; if ((view.scope ?? app).handleKey(e, {modifiers: mods, key}) === false) stopped = true; else fire(el, 'keydown', {key, ...x}); return stopped; }, fullStore(x) { full = x; }, async close() { await lower.close(); for (const f of cleanups) f(); HOST.detach(); }};
}

{
  const p = await open(), old = '想法/老的.md';
  assert.deepEqual(p.order(), [old, A, B, C], '置顶在前，其余从新到旧；待回顾的不再排最前'); assert.equal(p.all('.idea-card.expanded').length, 0, '第一条不自动展开'); assert(p.card(old).classList.contains('is-pin'));
  assert(!p.card(A).querySelector('.idea-card-title')); assert.equal(p.card(C).querySelector('.idea-card-title').textContent, '丙'); assert.equal(p.card(A).querySelector('.idea-text').textContent, '甲的开头。第二段 丙', '只有标签的行不重复显示');
  assert.equal(p.card(A).querySelectorAll('.idea-photos img').length, 1); const links = p.card(A).querySelectorAll('[data-note-link]'); p.click(links[0]); assert.deepEqual(p.opened, [C]);
  assert.equal(links[1].textContent, '录音', '录音是附件链接，内容指纹不当名字显示'); p.click(links[1]); assert.deepEqual(p.opened, [C, SOUND], '点了交给 Obsidian 打开'); assert.equal(p.$('audio'), null, '页面里没有播放器');
  // 标签（含子标签）、日期、搜索叠加，再逐个去掉
  const pick = t => p.click(p.all('[data-tree]').find(b => b.dataset.ideaTagFilter === t)), find = s => { const q = p.$('#idea-query'); q.value = s; p.fire(q, 'input'); }, count = () => p.$('.idea-count').textContent;
  pick('方法'); assert.deepEqual(p.order(), [A, B]); assert.equal(count(), '2 条'); find('乙'); assert.deepEqual(p.order(), [B]); assert.equal(p.$('#idea-list mark').textContent, '乙'); p.click('[data-heat-date="2026-10-20"]'); assert.deepEqual(p.order(), []); assert.match(p.$('.idea-none').textContent, /没有想法写到“乙”.*标签“方法”、2026-10-20 这一天.*有 1 条/);
  assert.equal(p.all('.idea-chip').length, 3); p.click('[data-clear="date"]'); assert.deepEqual(p.order(), [B]); p.click('[data-clear="tag"]'); p.click('[data-clear="query"]'); assert.equal(p.order().length, 4); assert.equal(count(), '共 4 条');
  find('方法'); assert.deepEqual(p.order(), [], '卡片上看不见的标签行不算命中'); find('');
  // 置顶写进笔记，撤销后去掉
  p.click(B, '[data-action="idea-pin"]'); await p.lower.settle(); assert.deepEqual(p.order().slice(0, 2), [B, old]); assert.match(p.files.get(B), /pinned: true/); await p.undo(); assert(!/pinned/.test(p.files.get(B))); assert.equal(p.v.source.frontmatter(B).created, '2026-10-19 08:00:00'); assert.deepEqual(p.order(), [old, A, B, C]);
  // 别处跳过来：挡住它的条件去掉，露出来并展开
  find('甲'); p.d.ui.ideaReveal = B; p.view.render(); assert.equal(p.$('#idea-query').value, ''); assert(p.card(B).classList.contains('expanded')); await p.close();
  console.log('✓ 次序、筛选叠加、没有结果、置顶与撤销、附件与笔记链接、从别处跳过来');
}
{
  const p = await open(), before = p.files.get(A), ta = p.edit(A); assert.equal(ta.value, '甲的开头。\n\n第二段 [[丙]]\n\n#方法/实验', '文末的附件收起来，不进编辑框');
  p.type('改过的开头。 #新标签'); assert.equal(p.drafts.get(A).text, '改过的开头。 #新标签', '每打一个字都有草稿');
  // 别的笔记变了、整页重画：还是同一个输入框
  await p.outside(B, s => s.replace('乙的开头', '乙变了')); assert(p.text() === ta && ta.value.startsWith('改过的')); assert.match(p.card(B).textContent, /乙变了/);
  p.key(ta, 'Enter'); assert(p.text(), '回车只换行'); p.press('Enter', {ctrlKey: true}); await sleep(5); await p.lower.settle(); assert(!p.text()); assert.equal(p.drafts.get(A), null);
  assert.match(p.files.get(A), /---\n改过的开头。 #新标签\n\n!\[\[想法\/flomo\/附件\/a\.png\]\]\n!\[\[.*m4a\]\]\n$/); assert.deepEqual(p.v.source.frontmatter(A).tags, ['新标签']); assert(doc.activeElement === p.card(A), '焦点回到卡片');
  await p.undo(); assert.equal(p.files.get(A), before, '撤销后整篇逐字节还原'); assert.match(p.card(A).textContent, /甲的开头/);
  // 取消能找回；什么都没改就直接关上，不写笔记
  p.edit(A); p.type('不要的'); p.key(p.text(), 'Escape'); assert.equal(p.text(), null); assert.equal(p.drafts.get(A), null); await p.undo(); assert.equal(p.text().value, '不要的'); p.act('cancel'); const n = p.v.writes.length; p.edit(A); await p.save(); assert.equal(p.text(), null); assert.equal(p.v.writes.length, n);
  p.edit(B); p.type(''); await p.save(); assert.match(p.says(), /正文是空的/); assert.match(p.files.get(B), /乙变了/); await p.close(); console.log('✓ 改正文：别处的重画不动输入框，保存、撤销、取消、找回');
}
{
  // 编辑中外部改动
  const p = await open(), other = s => s.replace('乙的开头。', '手机上改的。'); p.edit(B); await p.outside(B, other); assert.equal(p.text().value, '手机上改的。', '还没动笔：直接换成新的'); assert.equal(p.says(), '');
  p.type('我写的'); await p.outside(B, s => s.replace('手机上改的。', '又改了一次。')); assert.match(p.says(), /刚在别处改过.*又改了一次。/); const theirs = p.files.get(B); p.press('Enter', {ctrlKey: true}); await sleep(5); assert.equal(p.files.get(B), theirs, '没选之前不能写'); assert.equal(p.drafts.get(B).text, '我写的');
  p.act('theirs'); assert.equal(p.text(), null); assert.equal(p.files.get(B), theirs); await p.undo(); assert.equal(p.text().value, '我写的'); assert.equal(p.says(), '', '选过一次就不再问'); await p.save(); assert.match(p.files.get(B), /\n我写的\n$/);
  // 索引还没收到通知，保存时才发现
  p.edit(B); p.type('第二稿'); p.files.set(B, p.files.get(B).replace('我写的', '悄悄改的')); await p.save(); assert.match(p.files.get(B), /悄悄改的/); assert.match(p.says(), /悄悄改的/); p.act('mine'); await sleep(5); await p.lower.settle(); assert.match(p.files.get(B), /\n第二稿\n$/); assert.equal(p.text(), null);
  // 两份都留：原来那条是别处的，我写的另成一条
  p.edit(B); p.type('第三稿'); await p.outside(B, s => s.replace('第二稿', '别处第三稿')); const size = p.files.size; p.act('both'); await sleep(5); await p.lower.settle(); await sleep(5); assert.match(p.files.get(B), /别处第三稿/); assert.equal(p.files.size, size + 1); assert.match(p.files.get('想法/第三稿.md'), /untitled: true[\s\S]*\n第三稿\n$/); assert.deepEqual(p.v.source.frontmatter('想法/第三稿.md').tags, ['方法', '生活']); assert.equal(p.drafts.all().size, 0);
  await p.close(); console.log('✓ 编辑中外部改动：没动笔就跟着换，动过笔就停下来选，三种选法都不丢字');
}
{
  // 保存失败
  const p = await open(), was = p.files.get(B); p.edit(B); p.type('要保住的'); p.failSave(); await p.save(); assert.match(p.says(), /没有存上：文件正被别的程序占用/); assert.equal(p.text().value, '要保住的'); assert.equal(p.files.get(B), was); assert.equal(p.drafts.get(B).text, '要保住的'); p.act('retry'); await sleep(5); await p.lower.settle(); assert.match(p.files.get(B), /要保住的/); assert.equal(p.text(), null);
  // 存不下草稿：说出来，字还在，换去改别的再回来也在
  p.fullStore(true); p.edit(B); p.type('没处放的'); assert.match(p.says(), /存不下草稿/); p.edit(A); assert(p.card(B).querySelector('.idea-draft-badge')); p.edit(B); assert.equal(p.text().value, '没处放的'); p.fullStore(false); await p.save(); assert.match(p.files.get(B), /没处放的/); await p.close();
  console.log('✓ 保存失败、存不下草稿：说明白，字还在，能再存一次');
}
{
  // 草稿恢复：关掉再开
  let p = await open(); p.edit(A); p.type('写到一半'); p.edit(B); p.type('也写到一半'); const kept = {files: p.files, store: p.store}; await p.close();
  p = await open(kept); assert.equal(p.text(), null); assert.deepEqual(p.all('.idea-draft-badge').map(b => b.textContent), ['有没存的修改', '有没存的修改']); assert.equal(p.edit(A).value, '写到一半'); await p.save(); assert.match(p.files.get(A), /---\n写到一半\n\n!\[\[/); assert.deepEqual([...p.drafts.all().keys()], [B]);
  // 被筛掉时，上面写明还有几条没存，点一下回来接着改
  const q = p.$('#idea-query'); q.value = '写到一半'; p.fire(q, 'input'); assert.equal(p.$('#idea-status .idea-draft-badge').textContent, '1 条没存的修改'); p.click('#idea-status .idea-draft-badge'); assert.equal(p.text().value, '也写到一半');
  // 正在改时笔记改名：跟过去
  const B2 = '想法/换了地方/乙.md'; await p.lower.settle(); p.files.set(B2, p.files.get(B)); p.files.delete(B); p.drafts.move(B, B2); await p.tell(B, 'delete'); p.view.render(); assert.equal(p.text().value, '也写到一半'); assert.equal(p.says(), ''); await p.tell(B2); p.view.render(); assert.equal(p.text().value, '也写到一半'); p.type('改名以后存的'); await p.save(); assert.match(p.files.get(B2), /改名以后存的/); assert(!p.files.has(B));
  // 正在改时笔记被删：字留着，可以另存成一条
  p.edit(A); p.type('原来那篇没了'); await p.lower.settle(); p.files.delete(A); await p.tell(A, 'delete'); p.view.render(); assert.match(p.says(), /笔记已经不在了/); assert.equal(p.text().value, '原来那篇没了'); const lost = {files: p.files, store: p.store}; await p.close();
  p = await open(lost); assert.equal(p.$('#idea-status .idea-draft-badge').textContent, '1 条没存的修改'); p.click('#idea-status .idea-draft-badge'); assert.match(p.says(), /笔记已经不在了/);
  p.act('toss'); assert.equal(p.text(), null); assert.equal(p.drafts.all().size, 0); await p.undo(); assert.equal(p.text().value, '原来那篇没了', '丢掉以后能撤回'); assert.equal(p.drafts.all().size, 1); p.view.render(); assert.match(p.says(), /笔记已经不在了/); p.act('save-new'); await sleep(5); await p.lower.settle(); assert.match(p.files.get('想法/原来那篇没了.md'), /原来那篇没了/); assert.equal(p.store.get(DRAFTS_KEY), null); assert.equal(p.text(), null); await p.close();
  console.log('✓ 草稿恢复：关掉再开、被筛掉、笔记改名、笔记被删，字都在');
}
{
  // 记录框：回车提交，组字时的回车不算；正文里的 #标签 生效；不展开、不留标题
  const p = await open(), el = p.$('#idea-input'); el.value = '新记一条 #生活/厨房'; p.fire(el, 'input'); p.key(el, 'Enter', {isComposing: true}); assert.equal(el.value, '新记一条 #生活/厨房'); p.click(p.all('[data-tree]').find(b => b.dataset.ideaTagFilter === '方法')); p.key(el, 'Enter'); assert.equal(el.value, ''); assert.equal(p.d.ui.ideaTag, null, '会挡住它的条件去掉'); await p.lower.settle(); await sleep(5);
  const path = [...p.files.keys()].find(k => k.startsWith('想法/新记一条')); assert.deepEqual(p.v.source.frontmatter(path), {stage: 'seed', created: `${TODAY} ${NOW}:07`, tags: ['生活/厨房'], untitled: true}); p.view.render(); assert(p.card(path)); assert.equal(p.all('.idea-card.expanded').length, 0);
  // 刚记下还没有笔记时就去改：等笔记写好再开编辑框
  el.value = '马上要改'; p.key(el, 'Enter'); p.fire(p.all('.idea-card').find(c => c.textContent.includes('马上要改')).querySelector('[data-action="idea-edit"]'), 'click'); await sleep(20); assert.equal(p.text()?.value, '马上要改'); p.type('改好了'); await p.save(); assert.match(p.files.get('想法/马上要改.md'), /改好了/);
  // 键盘：上下换卡片，P 置顶，E 修改
  const first = p.all('.idea-card')[1]; first.focus(); p.key(first, 'ArrowDown'); assert(doc.activeElement === p.all('.idea-card')[2]); p.key(doc.activeElement, 'e'); assert(p.text()); p.key(p.text(), 'Escape'); await p.close();
  console.log('✓ 记录框、刚记下就改、键盘');
}
{
  // 星空：待回顾的一律亮、带圆圈；点一下跳到那条、去掉标记并写进笔记。星星因此消失时，焦点落在那张卡片上
  const OLD = '想法/很早的.md', p = await open({files: new Map([...others, ...Object.entries(IDEAS), [OLD, note('stage: seed\nreview: true\ncreated: 2026-01-05', '年初的一句。')]])}), star = id => p.all('.star-button').find(b => b.dataset.star === id);
  assert(star(OLD), '30 天以前、还在萌芽的待回顾想法也亮'); assert.equal(star(OLD).getAttribute('aria-label'), '回顾：很早的'); const rings = b => b.querySelectorAll('svg path').length; assert(rings(star(OLD)) > rings(star(B)), '带圆圈'); assert.match(p.$('#sky-note').textContent, /近 30 天记下的、待回顾的，和发展中、已成形的想法，最多 48 颗/);
  star(OLD).focus(); p.click(star(OLD)); assert(p.card(OLD).classList.contains('expanded')); assert.equal(star(OLD), undefined, '去掉标记后不再符合条件'); assert(doc.activeElement === p.card(OLD), '焦点落在那张卡片上');
  await p.lower.settle(); assert(!p.v.source.frontmatter(OLD).review); assert.match(p.files.get(OLD), /年初的一句。/); p.view.render(); assert.equal(star(OLD), undefined); assert(doc.activeElement === p.card(OLD), '写完重画，焦点还在'); await p.close();
  console.log('✓ 星空：待回顾的一律亮，点一下跳过去并去掉标记，焦点不丢');
}
// —— 新建笔记失败：没建成就留着字和编辑框、说实话、列表里不留没有笔记的想法；再存一次只有一份 ——
const named = (p, t) => [...p.files].filter(([k, v]) => k.startsWith('想法/') && (k.includes(t) || v.includes(t))).map(([k]) => k), quiet = async f => { const e = console.error; console.error = () => {}; try { return await f(); } finally { console.error = e; } };
const HALF = {
  建不出来: p => p.breaks('create'),
  建了空文件就断了: p => p.breaks('create', path => { p.files.set(path, ''); return true; }),
  写到一半断了: p => p.breaks('create', (path, text) => { p.files.set(path, text.slice(0, 20)); return true; }),
  属性没写进去: p => p.breaks('frontmatter', path => path.startsWith('想法/')),
  正文没写进去: p => p.breaks('body', path => path.startsWith('想法/')),
};
const lost = {
  另存成一条: async (p, text) => { p.edit(A); p.type(text); await p.lower.settle(); p.files.delete(A); await p.tell(A, 'delete'); p.view.render(); assert.match(p.says(), /笔记已经不在了/); return 'save-new'; },
  两份都留: async (p, text) => { p.edit(B); p.type(text); await p.outside(B, s => s.replace('乙的开头', '别处改的')); assert.match(p.says(), /刚在别处改过/); return 'both'; },
};
await quiet(async () => {
  for (const [how, setup] of Object.entries(lost)) for (const [why, breaks] of Object.entries(HALF)) {
    const p = await open(), text = '不能丢的字', at = `${how}，${why}`, action = await setup(p, text), whole = p.drafts.get(p.$('.is-editing').dataset.ideaCard); breaks(p); p.sayings.length = 0; p.act(action); await sleep(20);
    if (p.text()) { // 没建成
      assert.equal(p.text().value, text, at); assert.deepEqual({...p.drafts.get(p.$('.is-editing').dataset.ideaCard), at: 0}, {...whole, at: 0}, at + '：草稿原样'); assert.match(p.says(), /没有存上：磁盘满了/, at); assert(!p.sayings.some(m => /另存成|都留下/.test(m)), at + '：不能说成功：' + p.sayings); assert.match(p.said(), /没有存上/); assert(!p.d.ideas.some(i => i.body.includes(text)), at + '：列表里不留没有笔记的想法');
      await sleep(250); assert.equal(p.text()?.value, text, at + '：之后的写回也不动它'); p.mends(); p.act(action); await sleep(20); await p.lower.settle(); await sleep(250);
    } else assert(p.sayings.some(m => /另存成|都留下/.test(m)));
    assert(!p.text(), at); assert.equal(p.drafts.all().size, 0, at); assert.equal(named(p, text).length, 1, `${at}：只有一份 ${named(p, text)}`); assert.match(p.files.get(named(p, text)[0]), new RegExp(`untitled: true[\\s\\S]*\\n${text}\\n`), at); assert.equal([...p.files].filter(([k, v]) => k.startsWith('想法/') && !/created/.test(v)).length, 0, at + '：没有空笔记'); await p.close();
  }
});
console.log('✓ 另存成一条、两份都留：笔记没建成（五种断法）时字、草稿、编辑框都在，再存一次只有一份');
await quiet(async () => {
  // 同一次写回里别的笔记失败、这一条其实建好了：算建成，也说明另一篇没写成；再有写回时不重写它
  const p = await open(), action = await lost.两份都留(p, '建好了的'), other = [...p.files.keys()].find(k => k.startsWith('任务/')), task = p.d.tasks.find(t => t.id === other); p.breaks('frontmatter', path => path === other); task.priority = 'high'; p.act(action); await sleep(20);
  assert(!p.text()); assert.equal(p.drafts.all().size, 0); assert.match(p.said(), /两份都留下了.*写回失败：任务\//); const path = '想法/建好了的.md', first = p.files.get(path) + '\n后来在别处补的\n'; p.files.set(path, first); p.mends(); await p.lower.settle(); await sleep(20); assert.equal(p.files.get(path), first, '不再写第二遍'); assert.match(p.files.get(other), /priority: high/, '失败的那篇照常重试'); assert.deepEqual(named(p, '建好了的'), [path]); await p.close();
  // 点的时候，更早的一次写回正写到一半、随后失败：这一条照样写
  const q = await open(), act = await lost.两份都留(q, '赶上别的在写'), t = q.d.tasks.find(t => t.id === other); let release; q.breaks('frontmatter', path => path === other && !release && new Promise(r => { release = () => r(true); })); t.priority = 'low'; const early = q.lower.settle(); await sleep(5); assert(release, '前一次写回还没完'); q.act(act); release(); await early; await sleep(30); assert(!q.text()); assert.equal(named(q, '赶上别的在写').length, 1); assert.match(q.files.get(other), /priority: low/); await q.close();
  console.log('✓ 别的笔记失败、这一条建好了：不算没建成，不重复');
});
await quiet(async () => {
  // 刚记下就点修改，笔记没建成：不能对着没有笔记的卡片打字
  const p = await open(), el = p.$('#idea-input'), write = t => { el.value = t; p.fire(el, 'input'); p.key(el, 'Enter'); return p.all('.idea-card').find(c => c.textContent.includes(t)); }; p.breaks('create'); p.d.ui.draftTags = ['方法'];
  p.click(write('刚记下的一句 #生活'), '[data-action="idea-edit"]'); await sleep(20); assert.equal(p.text()?.value, '刚记下的一句 #生活'); assert.match(p.says(), /没有存上：磁盘满了.*还没有写成笔记/); assert(!p.d.ideas.some(i => i.body.includes('刚记下的')), '列表里没有它'); assert.equal(p.drafts.all().size, 1);
  p.type('刚记下的一句 #生活，又添了几个字'); p.act('retry'); await sleep(20); assert(p.text(), '再失败也还在'); assert.match(p.says(), /没有存上/);
  // 换一条同样开头的，两份草稿各是各的；关掉再开也还在
  p.click(write('刚记下的一句 #生活'), '[data-action="idea-edit"]'); await sleep(20); assert.equal(p.drafts.all().size, 2); p.act('toss'); assert.equal(p.drafts.all().size, 1); const kept = {files: p.files, store: p.store}; p.mends(); await p.close(); assert.equal(named(kept, '刚记下').length, 0);
  const q = await open(kept); assert.equal(q.$('#idea-status .idea-draft-badge').textContent, '1 条没存的修改'); q.click('#idea-status .idea-draft-badge'); assert.equal(q.text().value, '刚记下的一句 #生活，又添了几个字'); assert.match(q.says(), /还没有写成笔记/); q.view.render(); assert.match(q.says(), /还没有写成笔记/); q.tick('55'); q.press('Enter', {ctrlKey: true}); await sleep(20); await q.lower.settle(); await sleep(20);
  assert(!q.text()); assert.equal(q.drafts.all().size, 0); const [path, ...more] = named(q, '刚记下的'); assert.equal(more.length, 0); assert.deepEqual(q.v.source.frontmatter(path), {stage: 'seed', tags: ['方法', '生活'], created: `${TODAY} ${NOW}:07`, untitled: true}, '标签和记下的时间都在'); assert(q.card(path)); await q.close();
  console.log('✓ 刚记下就改、笔记没建成：字进草稿，重开还在，存上以后只有一份');
});
{
  // Ctrl + 回车：Obsidian 的按键表先收到。焦点在编辑框里才保存并拦下，别处照样交给 Obsidian 的快捷键
  const p = await open(), ctrl = {ctrlKey: true}, saves = () => p.v.writes.filter(w => w[0] === 'edit' && w[1] === B).length; p.edit(B); p.type('按键存的'); assert.equal(p.press('Enter', {...ctrl, isComposing: true}), true); await sleep(5); assert.equal(saves(), 0, '组字时不存'); p.hotkeys.length = 0;
  assert.equal(p.press('Enter', ctrl), true); assert.equal(p.press('Enter', ctrl), true); await sleep(5); await p.lower.settle(); assert.equal(saves(), 1, '一次按键只存一遍'); assert.match(p.files.get(B), /按键存的/); assert.deepEqual(p.hotkeys, [], '拦下了，Obsidian 的快捷键收不到');
  doc.activeElement = p.$('#idea-query'); p.press('Enter', ctrl); assert.deepEqual(p.hotkeys, ['Ctrl+Enter'], '焦点在别处：交给 Obsidian'); p.edit(B); p.press('p', ctrl); p.press('Enter', {ctrlKey: true, shiftKey: true}); p.press('Enter', {altKey: true}); assert.deepEqual(p.hotkeys, ['Ctrl+Enter', 'Ctrl+p', 'Ctrl,Shift+Enter', 'Alt+Enter'], '别的按键不碰');
  p.$('[data-action="idea-cancel"]').focus(); p.press('Enter', ctrl); assert.equal(p.hotkeys.length, 5, '焦点在按钮上不算'); const scope = p.view.scope; assert.equal(scope.keys.length, 1); await p.close(); assert.equal(scope.keys.length, 0, '视图关掉时跟着清掉');
  const m = await open({mac: true}); m.edit(B); m.type('苹果上存的'); m.press('Enter', ctrl); await sleep(5); assert(m.text(), 'macOS 上 Ctrl + 回车不算'); m.press('Enter', {metaKey: true}); await sleep(5); await m.lower.settle(); assert.match(m.files.get(B), /苹果上存的/); await m.close();
  console.log('✓ Ctrl + 回车：只在编辑框里拦下，存一遍，组字时不触发，关视图时清掉');
}
{
  // 点星星去掉“待回顾”可以撤销
  const p = await open(), star = () => p.all('.star-button').find(b => b.dataset.star === C), was = p.v.source.frontmatter(C), rings = () => star().querySelectorAll('svg path').length, lit = rings(); p.click(star()); await p.lower.settle(); assert(!p.v.source.frontmatter(C).review); assert.match(p.said(), /待回顾/); p.view.render(); assert(!star() || rings() < lit);
  await p.undo(); p.view.render(); assert.deepEqual(p.v.source.frontmatter(C), was, '笔记里的属性恢复'); assert.equal(p.d.ideas.find(i => i.id === C).review, true); assert.equal(rings(), lit, '星星重新带圆圈'); await p.close(); console.log('✓ 去掉“待回顾”可以撤销');
}
{
  // 正文里的附件路径：不合格的一律不去仓库里找
  const bad = ['../../秘密.png', 'Z:/外面/图.png', '.obsidian/图.png', 'file:///Z:/图.png', '附件/a.png:流', '/etc/图.png'], N = '想法/路径.md', p = await open({files: new Map([...others, [N, note('created: "2026-10-20 08:00:00"', bad.map(x => `![[${x}]]`).join('\n') + '\n![[附件/好的.png|别名]]\n中间一句')]])});
  p.view.render(); p.edit(N); p.view.render(); assert.deepEqual([...new Set(p.asked)], ['附件/好的.png']); await p.close(); console.log('✓ 仓库外的、隐藏的、带冒号的附件路径不去找');
}
{
  // 创建时间用此刻的钟，不用上次重画时的
  const p = await open(), el = p.$('#idea-input'); p.tick('42'); el.value = '隔了一会儿'; p.key(el, 'Enter'); await p.lower.settle(); assert.equal(p.v.source.frontmatter('想法/隔了一会儿.md').created, `${TODAY} ${NOW}:42`); await p.close(); console.log('✓ 创建时间到秒，用此刻的钟');
}
