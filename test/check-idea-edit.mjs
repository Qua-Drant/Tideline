// 改想法正文、置顶、新想法的属性、草稿，和列表的局部更新：
//   1. 文末连着的附件收起来再接回，一个字节不变；夹在中间的留在正文里；
//   2. 改正文只动正文：文件名、别的属性、CRLF、首尾空白原样；标签跟着正文加减，只写在属性里的不动；
//   3. 打开以后别处改过、笔记不在了、写到一半出错：都不覆盖、不留半截；
//   4. 置顶写 pinned: true，取消时删掉这个键；没有新属性的想法不多出任何键；
//   5. 新想法写 untitled: true 和带时刻的 created；
//   6. 草稿存在本机存储里，跟着改名走，笔记删了还在；
//   7. 列表只重建变了的卡片，正在改的那张不动。
import assert from 'node:assert/strict';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault} from './mem-vault.mjs';
import {doc} from './mini-dom.mjs';
import {Index} from '../src/data/index.ts';
import {buildModel} from '../src/data/model.ts';
import {createPersist} from '../src/data/persist.ts';
import {bodyOf} from '../src/data/frontmatter.ts';
import {bodyTags, editIdea, joinTail, splitTail, syncTags, undoEdit} from '../src/data/idea-edit.ts';
import {createDoubts} from '../src/data/doubts.ts';
import {createDrafts, DRAFTS_KEY} from '../src/data/idea-drafts.ts';
import {stampOf} from '../src/data/dates.ts';
import {syncList} from '../src/ui/keyed.ts';

const img = n => `![[想法/flomo/附件/${n}.png]]`, P = '想法/a.md';
{
  const cases = [['只有字', '只有字', ''], [`字\n\n${img(1)}\n\n${img(2)}`, '字', `\n\n${img(1)}\n\n${img(2)}`], [`字\n${img(1)}\n再写\n\n![[a b.m4a|录音]]  `, `字\n${img(1)}\n再写`, '\n\n![[a b.m4a|录音]]  '],
    [`${img(1)}\n\n${img(2)}`, '', `${img(1)}\n\n${img(2)}`], [`${img(1)}\n\n字`, `${img(1)}\n\n字`, ''], ['字\n\n![[别的笔记]]', '字\n\n![[别的笔记]]', ''], ['字\n\n![[笔记.md]]', '字\n\n![[笔记.md]]', ''], [`字 ${img(1)}`, `字 ${img(1)}`, ''],
    [`字\n\n${img(1)} ${img(2)}`, '字', `\n\n${img(1)} ${img(2)}`], ['字\n\n![图](https://a.b/c.png)', '字\n\n![图](https://a.b/c.png)', ''], ['', '', '']];
  for (const [body, text, tail] of cases) { const r = splitTail(body); assert.deepEqual(r, {text, tail}, JSON.stringify(body)); assert.equal(r.text + r.tail, body); assert.equal(joinTail(r.text, r.tail), body.trimEnd() === body || tail ? body : body.trim()); }
  assert.equal(joinTail('新写的', img(1)), `新写的\n\n${img(1)}`); assert.equal(joinTail(' \n', `\n\n${img(1)}`), img(1)); assert.equal(joinTail('改\r\n了\n\n', `\n${img(1)}`), `改\n了\n${img(1)}`);
  console.log('✓ 附件：文末连着的收起来、接回时原样；中间的、嵌入的笔记和远程图片留在正文里');
}
{
  assert.deepEqual(bodyTags('#阅读/小说 开头 #方法，后面\n`#代码` 不算\n```\n#也不算\n```\n[[笔记 #标题]] a#b \\#转义 #2023'), ['阅读/小说', '方法', '_2023']);
  const t = (tags, a, b) => syncTags(tags, a, b);
  assert.deepEqual(t(['属性里的', '旧'], '#旧 字', '#新 字'), ['属性里的', '新']); assert.equal(t(['属性里的', '旧'], '#旧 字', '#旧 改了字'), null); assert.equal(t(['属性里的'], '字', '改了'), null);
  assert.equal(t(['旧'], '#旧 #旧 字', '#旧 字'), null, '还有一处就不能去掉'); assert.deepEqual(t(['a-b', '留'], '#a.b 字', '字'), ['留'], '导入时换过写法的标签'); assert.deepEqual(t([], '字', '#阅读/小说 字'), ['阅读/小说']);
  assert.equal(t(['旧'], '字', '#旧 字'), null, '属性里已经有'); assert.deepEqual(t(['#旧', 'B'], '#旧 字', '字'), ['B']);
  console.log('✓ 标签：正文里新写的加上，删掉的去掉，只写在属性里的不动，代码和链接里的不算');
}

const FM = 'stage: growing\ntags: [属性里的, 旧]\ncreated: "2026-01-02 03:04:05"\nuntitled: true\n别的属性: {a: [1, 2]}\n', open = (body, fm = FM) => memVault([[P, `---\n${fm}---\n${body}`]]);
{
  // 标签没变：属性块一个字节不动
  for (const eol of ['\n', '\r\n']) {
    const text = `---\n${FM}---\n\n\n第一段 #旧\n\n第二段\n\n${img(1)}\n\n\n`.replace(/\n/g, eol), v = memVault([[P, text]]), before = bodyOf(text).trim(), {text: shown, tail} = splitTail(before);
    const r = await editIdea(v.writer, P, before, joinTail(shown.replace('第二段', '改过\n换行'), tail));
    assert.deepEqual([r.state, r.tags], ['saved', null]); assert.equal(v.files.get(P), text.replace('第二段', `改过${eol}换行`)); assert.equal(r.body, bodyOf(v.files.get(P)).trim()); assert.equal(v.files.size, 1);
  }
  let v = open('#旧 字\n'), r = await editIdea(v.writer, P, '#旧 字', '#新 字'); assert.deepEqual(r.tags, ['属性里的', '新']); assert(v.files.get(P).endsWith('---\n#新 字\n'));
  assert.deepEqual(v.source.frontmatter(P), {stage: 'growing', tags: ['属性里的', '新'], created: '2026-01-02 03:04:05', untitled: true, 别的属性: {a: [1, 2]}});
  v = open('#旧 字\n', 'tags: 旧\n'); r = await editIdea(v.writer, P, '#旧 字', '字'); assert.deepEqual(r.tags, []); assert(!('tags' in v.source.frontmatter(P)), '标签删光了就删掉这个键');
  v = memVault([[P, '没有属性块']]); await editIdea(v.writer, P, '没有属性块', '改了'); assert.equal(v.files.get(P), '改了', '原来末尾没有换行就不添'); v = memVault([[P, '---\nstage: seed\n---']]); await editIdea(v.writer, P, '', '从空的写起'); assert.equal(v.files.get(P), '---\nstage: seed\n---\n从空的写起\n');
  // 换行跟正文走；正文里一个换行也没有时才看属性块
  for (const [fm, body, after, want] of [['---\r\nstage: seed\r\n---\r\n', '单行', '一\n二', '一\r\n二'], ['---\r\nstage: seed\r\n---\r\n', '', '一\n二', '一\r\n二\r\n'], ['---\r\nstage: seed\r\n---\r\n', '甲\n乙\n', '一\n二', '一\n二\n'], ['---\r\nstage: seed\r\n---\r\n', '甲\n', '一\n二', '一\n二\n'], ['---\nstage: seed\n---\n', '甲\r\n乙\r\n', '一\n二', '一\r\n二\r\n'], ['---\nstage: seed\n---\n', '单行', '一\n二', '一\n二']]) {
    const p = '想法/换行.md', v = memVault([[p, fm + body]]), r = await editIdea(v.writer, p, body.replace(/\r\n/g, '\n').trim(), after); assert.equal(r.state, 'saved'); assert.equal(v.files.get(p), fm + want, JSON.stringify([fm, body])); await undoEdit(v.writer, p, r.undo); assert.equal(v.files.get(p), fm + body);
  }
  console.log('✓ 改正文：LF 和 CRLF 都只动改了的那几个字，文件名、别的属性、首尾空白和附件原样');
}
{
  let v = open('别处改过\n'), was = v.files.get(P), r = await editIdea(v.writer, P, '原来的', '我改的'); assert.deepEqual(r, {state: 'changed', theirs: '别处改过'}); assert.equal(v.files.get(P), was); assert.equal(v.writes.length, 0, '有冲突时不能碰文件');
  r = await editIdea(v.writer, P, '别处改过', '我改的'); assert.equal(r.state, 'saved');
  v = open('字\n'); v.files.delete(P); r = await editIdea(v.writer, P, '字', '改'); assert.equal(r.state, 'missing'); assert.equal(v.files.size, 0, '笔记删了就不能又建出来');
  v = open('#旧 字\n'); was = v.files.get(P); v.failNext(P); r = await editIdea(v.writer, P, '#旧 字', '#新 字'); assert.equal(r.state, 'failed'); assert.equal(v.files.get(P), was, '标签没写成时正文要退回去');
  r = await editIdea(v.writer, P, '#旧 字', '#新 字'); assert.equal(r.state, 'saved'); assert.deepEqual(v.source.frontmatter(P).tags, ['属性里的', '新']);
  // 连退回也失败：用同样的内容再存一次，能把标签补上
  v = open('#旧 字\n'); v.failNext(P); const {edit} = v.writer; let calls = 0; v.writer.edit = (...a) => { if (++calls === 2) throw new Error('磁盘满了'); return edit(...a); }; r = await editIdea(v.writer, P, '#旧 字', '#新 字'); assert.equal(r.state, 'failed');
  r = await editIdea(v.writer, P, '#旧 字', '#新 字'); assert.equal(r.state, 'saved'); assert.deepEqual(v.source.frontmatter(P).tags, ['属性里的', '新']); assert(v.files.get(P).endsWith('---\n#新 字\n'));
  v = open('字\n'); was = v.files.get(P); v.writer.edit = async () => { throw new Error('磁盘满了'); }; r = await editIdea(v.writer, P, '字', '改'); assert.equal(r.state, 'failed'); assert.equal(v.files.get(P), was);
  // 撤销：整篇逐字节还原，包括被 Obsidian 重写过的属性块；又改过就不动
  for (const [body, to, fm] of [['#旧 字\r\n\r\n', '#新 字', FM.replace('tags: [', 'tags:   [')], ['#旧\n', '字', 'tags: 旧\n后面的: 1\n'], ['字', '改', FM]]) { v = open(body, fm); was = v.files.get(P); r = await editIdea(v.writer, P, bodyOf(was).trim(), to); assert.notEqual(v.files.get(P), was); const u = await undoEdit(v.writer, P, r.undo); assert.equal(u.state, 'saved'); assert.equal(v.files.get(P), was); assert.equal(u.body, bodyOf(was).trim()); }
  v = open('字\n'); r = await editIdea(v.writer, P, '字', '改'); v.files.set(P, v.files.get(P) + '又加一句\n'); was = v.files.get(P); assert.equal((await undoEdit(v.writer, P, r.undo)).state, 'changed'); assert.equal(v.files.get(P), was); v.files.delete(P); assert.equal((await undoEdit(v.writer, P, r.undo)).state, 'missing');
  console.log('✓ 别处改过、笔记不在了、写入出错：说得清是哪一种，不覆盖，不留半截，能再存一次；撤销时整篇还原');
}

const load = async files => { const v = memVault(files), index = new Index(v.source); await index.build(); const persist = createPersist(v.writer), d = buildModel(index, {date: TODAY, time: NOW}, null); persist.reset(d); return {...v, index, persist, d}; };
{
  const base = Object.entries(sandboxFiles()), v = await load([...base, [P, `---\n${FM}---\n#旧 字\n`]]), all = new Map(v.files), i = v.d.ideas.find(x => x.id === P);
  for (const x of v.d.ideas.filter(x => x.id !== P)) assert(!('pinned' in x) && !('untitled' in x));
  assert.equal(await v.persist.commit(v.d), 0); assert.deepEqual([...v.files], [...all], '什么都没改就写了笔记');
  i.pinned = true; assert.equal(await v.persist.commit(v.d), 1); assert.equal(v.source.frontmatter(P).pinned, true); const again = await load([...v.files]); assert.equal(again.d.ideas.find(x => x.id === P).pinned, true);
  delete i.pinned; await v.persist.commit(v.d); assert(!('pinned' in v.source.frontmatter(P)), '取消置顶要删掉键，不写 false');
  for (const [k, t] of all) if (k !== P) assert.equal(v.files.get(k), t, k);
  for (const s of ['false', '"true"', '1', '']) assert(!('pinned' in (await load([[P, `---\npinned: ${s}\n---\n字`]])).d.ideas[0]), s);
  // 改正文以后模型和快照一致：下一次写回什么也不做，也不会把标签写回去
  const edit = async (a, b) => { const r = await editIdea(v.writer, P, a, b); assert.equal(r.state, 'saved'); v.persist.adopt(v.d, P, r); };
  await edit('#旧 字', '#新 字'); assert.deepEqual([i.body, i.tags, i.tag], ['#新 字', ['属性里的', '新'], '属性里的']); assert.equal(v.persist.pending(v.d), false); const now = v.files.get(P); assert.equal(await v.persist.commit(v.d), 0); assert.equal(v.files.get(P), now);
  // 别的改动正等着写：各写各的
  i.stage = 'ready'; await edit('#新 字', '再改'); assert.equal(v.persist.pending(v.d), true); await v.persist.commit(v.d); assert.equal(v.source.frontmatter(P).stage, 'ready'); assert.deepEqual(v.source.frontmatter(P).tags, ['属性里的']); assert(v.files.get(P).endsWith('---\n再改\n')); assert(v.files.has(P));
  console.log('✓ 置顶：写 pinned: true，取消时删键；改完正文，模型、快照和笔记一致，别的笔记一个字节不动');

  assert.equal(stampOf({date: '2026-01-02', time: '03:04', seconds: '05'}), '2026-01-02 03:04:05'); assert.equal(stampOf({date: '2026-01-02', time: '03:04'}), '2026-01-02 03:04');
  v.d.ideas.unshift({id: 'new-1', title: '第一句', body: '第一句\n第二句', stage: 'seed', review: false, tag: '', tags: [], created: '2026-01-02 03:04:05', untitled: true, projectIds: []}); await v.persist.commit(v.d);
  assert.deepEqual(v.source.frontmatter('想法/第一句.md'), {stage: 'seed', created: '2026-01-02 03:04:05', untitled: true}); const back = (await load([...v.files])).d.ideas.find(x => x.id === '想法/第一句.md'); assert.deepEqual([back.untitled, back.created], [true, '2026-01-02 03:04:05']);
  console.log('✓ 新想法：文件名仍取第一行，写 untitled: true 和到秒的 created，读回来一样');
}
{
  const disk = new Map(), store = {load: k => structuredClone(disk.get(k) ?? null), save: (k, v) => v === null ? disk.delete(k) : disk.set(k, structuredClone(v))}, x = {before: '原', text: '改', tail: '', at: 1};
  createDrafts(store).set(P, x); const d = createDrafts(store); assert.deepEqual(d.get(P), x, '关掉再打开要还在'); d.move(P, '想法/b.md'); assert.equal(d.get(P), null); assert.deepEqual(d.get('想法/b.md'), x);
  d.move('想法', '灵感'); assert.deepEqual([...d.all().keys()], ['灵感/b.md']); d.move('灵', '别'); assert(d.get('灵感/b.md')); d.drop('灵感/b.md'); assert.equal(disk.size, 0, '没有草稿时不留空的一项');
  disk.set(DRAFTS_KEY, {坏的: {text: 1}, 空: null, 好的: x}); assert.deepEqual([...d.all().keys()], ['好的']); disk.set(DRAFTS_KEY, '坏了'); assert.equal(d.all().size, 0);
  assert.equal(createDrafts({load: () => null, save() { throw new Error('满了'); }}).set(P, x), false, '存不下要说出来');
  console.log('✓ 草稿：重开还在，跟着笔记和文件夹改名，坏数据跳过，存不下会告诉界面');
}
{
  const box = doc.createElement('div'), item = (key, sig = '') => ({key, sig, node: () => { const n = doc.createElement('p'); n.textContent = key + sig; return n; }}), text = () => box.childNodes.map(n => n.textContent).join(' ');
  box.append(doc.createElement('b')); assert.equal(syncList(box, ['a', 'b', 'c', 'd'].map(k => item(k))), 4); assert.equal(text(), 'a b c d'); const [a, b, c, d] = box.childNodes;
  assert.equal(syncList(box, [item('a'), item('b', '2'), item('c'), item('d')]), 1); assert.equal(text(), 'a b2 c d'); assert(box.childNodes[0] === a && box.childNodes[2] === c && box.childNodes[1] !== b);
  assert.equal(syncList(box, [item('d'), item('new'), item('a')]), 1); assert.equal(text(), 'd new a'); assert(box.childNodes[0] === d && box.childNodes[2] === a);
  // 正在改的那张：内容变了也不重建，次序变了也不把它拿下来
  let taken = 0; const {insertBefore, append} = box; box.insertBefore = (n, at) => { if (n === d) taken++; return insertBefore.call(box, n, at); }; box.append = (...n) => { if (n.includes(d)) taken++; return append.apply(box, n); };
  assert.equal(syncList(box, [item('new'), item('a'), item('d', '变了')], new Set(['d'])), 0); assert.equal(text(), 'new a d'); assert.equal(syncList(box, [item('d', '又变了'), item('a', '3'), item('new')], new Set(['d'])), 1); assert.equal(text(), 'd a3 new'); assert(box.childNodes[0] === d); assert.equal(taken, 0, '正在打字的卡片被拿下来重插了');
  console.log('✓ 列表：只重建变了的卡片，正在改的那张既不重建也不挪动');
}

// —— 真的经过 lower.ts 的写回队伍：索引的回声、排队中的别的改动、写回失败 ——
{
  const {HOST} = await import('../src/host.ts'), {createLower} = await import('../src/pages/lower.ts'), {thoughtShell} = await import('../src/pages/thought.ts');
  const v = memVault([...Object.entries(sandboxFiles()), [P, `---\n${FM}---\n#旧 字\n`], ['想法/b.md', '---\nstage: seed\n---\n另一条\n']]), subs = [], tell = (p, c = 'change') => Promise.all(subs.map(f => f(p, c)));
  const writer = {...v.writer}; for (const k of ['create', 'frontmatter', 'body', 'edit']) writer[k] = async (p, ...a) => { const r = await v.writer[k](p, ...a); await tell(p); return r; };
  const index = new Index({...v.source, onChange(cb) { subs.push(cb); return () => {}; }}); await index.build();
  const root = doc.createElement('div'); root.id = 'compass-test-root'; root.classList.add('compass-root'); doc.body.replaceChildren(root);
  const sheet = doc.createElement('main'), sky = doc.createElement('div'), feedback = doc.createElement('div'); sheet.id = 'sheet'; sky.id = 'sky'; feedback.id = 'feedback'; sheet.append(sky, thoughtShell()); root.append(sheet, feedback); HOST.attach(root);
  const said = [], view = {root, page: 'tasks', perf: {writes: 0}, plugin: {index, writer, clock: () => ({date: TODAY, time: NOW})}, registerDomEvent() {}, frame: {feedback(m) { said.push(m); }}, drawScenery() {}, frames() {}, go() {}, render() { lower.model(); }}, lower = createLower(view);
  const d = lower.model(), idea = id => d.ideas.find(i => i.id === id), fm = p => v.source.frontmatter(p);
  // 别的改动还没写、索引又刚变过：两样都要落到笔记里
  idea(P).stage = 'ready'; idea('想法/b.md').review = true; lower.touch(); await tell('想法/b.md');
  assert.equal((await lower.editIdea(P, '#旧 字', '#新 字')).state, 'saved'); await lower.settle();
  assert.deepEqual([fm(P).stage, fm(P).tags, fm('想法/b.md').review], ['ready', ['属性里的', '新'], true]); assert.deepEqual([idea(P).body, idea(P).stage, idea(P).tags], ['#新 字', 'ready', ['属性里的', '新']]);
  // 改正文的同时，别的地方又动了模型：等这次写完再写，谁也不丢
  const job = lower.editIdea(P, '#新 字', '第三版'); idea('想法/b.md').stage = 'growing'; lower.touch(); assert.equal((await job).state, 'saved'); await lower.settle(); assert.equal(fm('想法/b.md').stage, 'growing'); assert.equal(idea(P).body, '第三版');
  // 两次保存紧挨着：第二次按旧正文来，认出冲突，不盖掉第一次
  const [one, two] = await Promise.all([lower.editIdea(P, '第三版', '甲写的'), lower.editIdea(P, '第三版', '乙写的')]); assert.deepEqual([one.state, two.state, two.theirs], ['saved', 'changed', '甲写的']); assert(v.files.get(P).endsWith('---\n甲写的\n'));
  // 外面改过
  v.files.set(P, v.files.get(P).replace('甲写的', '同步来的')); await tell(P); const was = v.files.get(P); assert.equal((await lower.editIdea(P, '甲写的', '我的')).state, 'changed'); await lower.settle(); assert.equal(v.files.get(P), was); assert.equal(idea(P).body, '同步来的');
  // 前面排着的写回失败：照常提示，改正文不受影响，下次补上失败的那处
  idea('想法/b.md').stage = 'parked'; lower.touch(); v.failNext('想法/b.md'); assert.equal((await lower.editIdea(P, '同步来的', '我的')).state, 'saved'); assert.match(said.at(-1), /写回失败/); await lower.settle(); assert.equal(fm('想法/b.md').stage, 'parked'); assert.equal(idea(P).body, '我的');
  // 保存以后撤销，模型跟着回来；索引还没收到通知时，别的笔记引起的重建也不会带回旧正文
  const r = await lower.editIdea(P, '我的', '#新的 我的'); assert.deepEqual(idea(P).tags, ['属性里的', '新的']); assert.equal((await lower.undoEdit(P, r.undo)).state, 'saved'); assert.deepEqual([idea(P).body, idea(P).tags], ['我的', ['属性里的']]); await lower.settle(); assert.deepEqual(fm(P).tags, ['属性里的']);
  { const real = subs.splice(0); await lower.editIdea(P, '我的', '慢通知'); subs.push(...real); await tell('想法/b.md'); lower.model(); assert.equal(idea(P).body, '慢通知'); await tell(P); await lower.editIdea(P, '慢通知', '我的'); }
  assert.equal(v.files.has('想法/我的.md'), false); console.log('✓ 写回队伍：和别的改动、索引的回声、写回失败碰到一起，两边都不丢');

  // 没有标题的想法，在别处也用第一句话称呼；记一笔写的属性
  const {createMapSearch, mapShell, searchShell} = await import('../src/ui/map-search.ts'), {createCapture, captureShell} = await import('../src/ui/capture.ts'), {createProjectPlus} = await import('../src/ui/project-plus.ts'), {h} = await import('../src/draw/dom.ts');
  const U = '想法/flomo/2026/2026-01-02 030405 今天.md'; v.files.set(U, '---\nuntitled: true\ncreated: "2026-01-02 03:04:05"\n---\n今天晴得很好。后面还有\n'); await tell(U); lower.model();
  const toggle = doc.createElement('button'); toggle.id = 'capture-toggle'; root.append(mapShell(), searchShell(), captureShell(), toggle); Object.assign(view, {lower, registerDocEvent() {}, ui: {}, registerDomEvent(el, type, fn, opts) { el.addEventListener(type, fn, opts); }}); const plugin = {...view.plugin, doubts: createDoubts({load: () => null, save() {}}, writer), clock: () => ({date: TODAY, time: NOW, seconds: '07'})};
  createMapSearch({view, plugin}).showSearch(); const search = q => { const el = root.querySelector('#global-query'); el.value = q; el.dispatchEvent(new Event('input', {bubbles: true})); return root.querySelectorAll('.search-result').map(b => b.textContent); };
  assert.deepEqual(search('晴得'), ['今天晴得很好']); assert.deepEqual(search('030405'), [], '搜索里露出了文件名');
  createProjectPlus(view); const p = d.projects[0]; p.ideaIds = [U]; const chips = h('div', null, HOST.projectIdeaChips(p, d, (act, id, label, aria) => h('button', {'aria-label': aria}, label))); assert.match(chips.textContent, /“今天晴得很好”/); assert(!chips.textContent.includes('030405'));
  await createCapture({view, plugin}).save('idea', '忽然想到 #灵感 一件事'); const made = [...v.files.keys()].find(k => k.startsWith('想法/忽然想到')); assert.equal(made, '想法/忽然想到 一件事.md'); assert.deepEqual(fm(made), {stage: 'seed', created: `${TODAY} ${NOW}:07`, untitled: true, tags: ['灵感']});
  console.log('✓ 搜索、项目里的想法用第一句话称呼；“记一笔”记的想法没有标题、带时刻');
  await lower.close(); HOST.detach();
}
