// 刚记下、还没写成笔记的想法（真实的 150 毫秒自动写回，不手动代劳）：
//   写回失败、很慢、写成了但通知晚到，这几段时间里卡片和星星上的每个入口都要管用；什么时候关掉都不丢字，也不多出一篇。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {doc} from './mini-dom.mjs';
import {open, named, DRAFTS_KEY, quiet, others, sleep, IDEAS, A, B} from './idea-page.mjs';

const T = '新的一句 #生活', P = '想法/新的一句 生活.md', few = () => new Map([...others.filter(([p]) => /^(项目|目标)/.test(p)), ...Object.entries(IDEAS)]);
const until = async (f, what) => { for (let i = 0; i < 400; i++) { if (f()) return; await sleep(5); } assert.fail('等不到：' + what); };
const failed = p => until(() => p.sayings.some(m => /^写回失败/.test(m)), '写回失败'), wrote = p => until(() => named(p, '新的一句').length, '写成笔记');
const write = (p, t) => { const el = p.$('#idea-input'); el.value = t; p.fire(el, 'input'); p.key(el, 'Enter'); }, ideaOf = (p, t = '新的一句') => p.d.ideas.find(i => i.body.includes(t));
const cardWith = (p, t = '新的一句') => p.all('.idea-card').find(c => c.textContent.includes(t)), press = (p, el) => { p.fire(el, 'pointerdown'); p.fire(el, 'mousedown'); }, release = (p, el, at) => { assert(el.isConnected, at + '：按着的那个按钮还在原处'); p.fire(el, 'pointerup'); p.fire(el, 'mouseup'); p.fire(el, 'click'); };
const badges = p => p.all('.idea-draft-badge').map(b => b.textContent), kept = p => [...p.drafts.all().values()], input = (p, id, v) => { const el = p.$(id); el.value = v; p.fire(el, 'input'); };
/** 页面上挂着的编号都是模型里现在的 */
function sameIds(p, at){ const ids = new Set(p.d.ideas.map(i => i.id)); for (const c of p.all('.idea-card')) { assert(ids.has(c.dataset.ideaCard), `${at}：卡片上是旧编号 ${c.dataset.ideaCard}`); for (const el of [c, ...c.querySelectorAll('[data-fk]')]) if (/^(card|idea-|ph\d)/.test(el.dataset.fk) && el.dataset.fk.includes(':')) assert(el.dataset.fk.endsWith(':' + c.dataset.ideaCard), `${at}：${el.dataset.fk}`); } for (const b of p.all('.star-button')) assert(ids.has(b.dataset.star), `${at}：星星上是旧编号 ${b.dataset.star}`); }

// —— 每个入口：prep 先做的几步，el 要按的那个，ok 按了以后应有的样子，note 最后写进笔记的 ——
const rebuilt = async p => { await wrote(p); const was = p.d.ideas; await p.tell(P); await until(() => p.d.ideas !== was && p.view.plugin.index.ideas.has(P) && ideaOf(p)?.title === '新的一句 生活', '页面按笔记重建'); };
const expand = p => { if (!cardWith(p).classList.contains('expanded')) p.click(cardWith(p), '[data-action="idea-open"]'); }, tool = a => p => cardWith(p).querySelector(`[data-action="${a}"]`), fm = f => p => f(p.v.source.frontmatter(named(p, '新的一句')[0]));
const pinned = {el: tool('idea-pin'), ok: p => assert.equal(ideaOf(p).pinned, true), note: fm(x => assert.equal(x.pinned, true))}, opened = p => { assert.equal(p.d.ui.idea, ideaOf(p).id); assert(cardWith(p).classList.contains('expanded')); };
const ENTRIES = {
  修改: {el: tool('idea-edit'), edit: true},
  置顶: pinned,
  展开: {el: tool('idea-open'), ok: opened},
  转成任务: {prep: expand, el: p => cardWith(p).querySelector('[data-convert="task"]'), ok: p => { assert.equal(ideaOf(p).stage, 'adopted'); assert.equal(p.d.tasks.filter(t => t.title.includes('新的一句')).length, 1); }, note: p => { fm(x => assert.equal(x.stage, 'adopted'))(p); assert.equal([...p.files.keys()].filter(k => /^任务\/.*新的一句/.test(k)).length, 1); }},
  转成项目: {prep: expand, el: p => cardWith(p).querySelector('[data-convert="project"]'), ok: p => { const proj = p.d.projects.find(x => x.title.includes('新的一句')); assert(proj, '找得到转成的项目'); assert.deepEqual(proj.ideaIds, [ideaOf(p).id]); assert.deepEqual(ideaOf(p).projectIds, [proj.id]); }, note: p => { fm(x => assert.equal(x.stage, 'adopted'))(p); const projs = [...p.files.keys()].filter(k => /^项目\/.*新的一句/.test(k)); assert.equal(projs.length, 1); assert.deepEqual(p.v.source.frontmatter(projs[0]).ideas, ['[[新的一句 生活]]']); }},
  阶段: {prep: p => { expand(p); p.click(cardWith(p), '[data-action="idea-stage"]'); }, el: p => cardWith(p).querySelector('[data-stage="growing"]'), ok: p => assert.equal(ideaOf(p).stage, 'growing'), note: fm(x => assert.equal(x.stage, 'growing'))},
  来源: {prep: p => { expand(p); p.click(cardWith(p), '[data-action="idea-link"]'); }, el: p => cardWith(p).querySelector('[data-idea-source-val="论文修改"]'), ok: p => assert.equal(ideaOf(p).source, '论文修改'), note: fm(x => assert.match(String(x.source), /论文修改/))},
  星星: {el: p => p.all('.star-button').find(b => b.getAttribute('title').includes('新的一句')), ok: p => { opened(p); assert(doc.activeElement === cardWith(p), '焦点落在卡片上'); }},
  标签筛出来: {prep: p => p.click(p.all('[data-tree]').find(b => b.dataset.ideaTagFilter === '生活')), ...pinned},
  搜索出来: {prep: p => input(p, '#idea-query', '新的一句'), ...pinned},
  键盘展开: {el: cardWith, key: 'Enter', ok: opened},
  键盘置顶: {...pinned, el: cardWith, key: 'p'},
  键盘修改: {el: cardWith, key: 'e', edit: true},
};
// —— 每种时间差：写回和按下、松开谁先谁后 ——
const slow = p => { let done, begun = false; p.breaks('create', path => path.startsWith('想法/') && new Promise(r => { begun = true; done = r; })); return {begun: () => until(() => begun, '开始写'), end: bad => done(bad)}; };
const TIMES = {
  失败以后才按: async (p, x) => { p.breaks('create'); write(p, T); const was = cardWith(p); await failed(p); assert(was === cardWith(p), '失败后不重画'); sameIds(p, '失败以后'); x.prep(); x.down(); x.up(); return 'fail'; },
  按下以后失败再松开: async (p, x) => { p.breaks('create'); write(p, T); x.prep(); x.down(); await failed(p); x.up(); return 'fail'; },
  松开以后才失败: async (p, x) => { p.breaks('create'); write(p, T); x.prep(); x.down(); x.up(); await failed(p); return 'fail'; },
  写得很慢时按_后来写成: async (p, x) => { const w = slow(p); write(p, T); await w.begun(); sameIds(p, '正在写'); x.prep(); x.down(); x.up(); await sleep(20); p.mends(); w.end(false); await wrote(p); return 'ok'; },
  写得很慢时按_后来失败: async (p, x) => { const w = slow(p); write(p, T); await w.begun(); x.prep(); x.down(); x.up(); await sleep(20); p.breaks('create'); w.end(true); await failed(p); return 'fail'; },
  写成后通知还没到时按: async (p, x) => { p.lags(k => k.startsWith('想法/')); write(p, T); await wrote(p); await sleep(10); sameIds(p, '写成了、通知没到'); x.prep(); x.down(); x.up(); await sleep(20); await p.arrive(); return 'ok'; },
  写成后通知晚到时按: async (p, x) => { p.lags(k => k.startsWith('想法/')); write(p, T); await wrote(p); await sleep(10); sameIds(p, '写成了、通知晚到'); x.prep(); x.down(); x.up(); await sleep(250); const was = p.d.ideas; await p.arrive(); await until(() => p.d.ideas !== was || !p.view.plugin.index.ideas.has(P), '通知晚到后重建'); return 'ok'; },
  写成后别的通知先到时按: async (p, x) => { p.lags(k => k.startsWith('想法/')); write(p, T); await wrote(p); await sleep(10); await p.tell('项目/论文修改.md'); await sleep(10); assert(cardWith(p), '索引里还没有它，也不能从列表里消失'); sameIds(p, '写成了、别的通知先到'); x.prep(); x.down(); x.up(); await sleep(20); await p.arrive(); return 'ok'; },
  按下以后写成并重画再松开: async (p, x) => { write(p, T); x.prep(); x.down(); await wrote(p); await sleep(30); sameIds(p, '写成并重画'); x.up(); return 'ok'; },
};
const PARTS = Object.fromEntries(Object.entries(TIMES).map(([when, run]) => [when, async () => { for (const [what, e] of Object.entries(ENTRIES)) {
  const p = await open({files: few(), live: true}), at = `${when}，${what}`; let el;
  const how = await run(p, {prep: () => { e.prep?.(p); }, down: () => { el = e.el(p); assert(el, at + '：找得到要按的'); if (e.key) el.focus(); else press(p, el); }, up: () => { if (e.key) { assert(el.isConnected && doc.activeElement === el, at + '：焦点还在卡片上'); p.key(el, e.key); } else release(p, el, at); }}).catch(err => { err.message = at + '：' + err.message; throw err; });
  try {
    if (e.edit) { // 修改：没写成就接着改草稿，写成了就改那篇笔记
      await until(() => p.text(), '编辑框'); assert.equal(p.text().value, T); assert.equal(kept(p).length, how === 'fail' ? 1 : 0); assert.equal(p.d.ideas.filter(i => i.body.includes('新的一句')).length, how === 'fail' ? 0 : 1); if (how === 'fail') assert.match(p.says(), /没有存上：磁盘满了.*还没有写成笔记/);
      assert.deepEqual(badges(p), []); p.mends(); p.type(T + '，改好了'); p.fire(p.$('.idea-editor'), 'submit'); await until(() => !p.text(), '存上'); assert.match(p.files.get(named(p, '新的一句')[0]), /新的一句 #生活，改好了\n$/);
    } else {
      await until(() => ideaOf(p), '还在列表里'); e.ok(p); sameIds(p, at); assert.deepEqual(badges(p), [], '在列表里的不另算一条没存的'); if (how === 'fail') { assert.equal(named(p, '新的一句').length, 0); assert.equal(kept(p).length, 1); }
      p.mends(); p.fire(p.$('#idea-status'), 'click'); await rebuilt(p); e.note?.(p); e.ok(p); // 等真实自动写回完成、页面按笔记重建后再断言
    }
    assert.deepEqual(named(p, '新的一句').length, 1, '只有一篇'); assert.deepEqual([...p.v.source.frontmatter(named(p, '新的一句')[0]).tags], ['生活']); assert.equal(p.v.source.frontmatter(named(p, '新的一句')[0]).created, `${TODAY} ${NOW}:07`); assert.equal(p.drafts.all().size, 0, '草稿放下了'); p.view.render(); assert.deepEqual(badges(p), []); sameIds(p, at + '，最后');
  } catch (err) { err.message = at + '：' + err.message; throw err; }
  await p.close();
} console.log(`✓ ${when.replace('_', '，')}：${Object.keys(ENTRIES).length} 个入口都管用，最后只有一篇、没有剩下的草稿`); }]));

PARTS.通知晚到转项目 = async () => {
  // 新想法马上转成项目（写前就转、写后马上转），想法的通知真实晚到 20ms 与 250ms：项目笔记写文件名，重建后关联不断
  const projOf = p => [...p.files.keys()].filter(k => /^项目\/.*新的一句/.test(k));
  for (const afterWrite of [false, true]) for (const lagMs of [20, 250]) {
    const p = await open({files: few(), live: true}), at = `${afterWrite ? '写后' : '写前'}转项目，通知晚到 ${lagMs}ms`;
    p.lags(k => k.startsWith('想法/')); write(p, T);
    if (afterWrite) {
      await wrote(p); assert.equal(p.view.plugin.index.ideas.has(P), false, at + '：想法落盘后通知到达前索引未入库');
      await sleep(10); expand(p); p.click(cardWith(p), '[data-convert="project"]');
      await sleep(lagMs); if (lagMs >= 250) await until(() => projOf(p).length, at + '：项目笔记已落盘');
    } else {
      expand(p); p.click(cardWith(p), '[data-convert="project"]');
      await wrote(p); await until(() => projOf(p).length, at + '：想法与项目均已落盘');
      assert.equal(p.view.plugin.index.ideas.has(P), false, at + '：落盘后通知被拦截，索引尚未入库');
      await sleep(lagMs);
    }
    assert.equal(p.view.plugin.index.ideas.has(P), false, at + '：通知晚到期间索引仍未入库');
    await p.arrive(); await rebuilt(p);
    const projs = projOf(p);
    assert.equal(projs.length, 1, at + '：只建一篇项目笔记');
    assert.deepEqual(p.v.source.frontmatter(projs[0]).ideas, ['[[新的一句 生活]]'], at + '：项目笔记里按文件名写链接');
    const proj = p.d.projects.find(x => x.id === projs[0]);
    assert(proj, at + '：重建后找得到项目'); assert.deepEqual(proj.ideaIds, [P], at + '：重建后项目的关联还在');
    assert.deepEqual(ideaOf(p).projectIds, [projs[0]], at + '：重建后想法的反链还在');
    await p.close();
  }
  console.log('✓ 新想法马上转项目，通知晚到 20ms / 250ms：重建后关联不断');
};

PARTS.别处正在打字 = async () => {
  // 正在别处打字时，新记的一条写失败、随后写成：编辑框和记录框里的字、光标、焦点、滚动都不动
  const p = await open({files: few(), live: true}); p.breaks('create'); write(p, T); const ta = p.edit(B), feed = p.$('#idea-list'); p.type('乙正写到一半'); ta.selectionStart = 2; ta.selectionEnd = 3; feed.scrollTop = 37; const n = p.renders;
  await failed(p); assert(p.text() === ta && ta.isConnected && doc.activeElement === ta); assert.deepEqual([ta.value, ta.selectionStart, ta.selectionEnd, feed.scrollTop], ['乙正写到一半', 2, 3, 37]); assert.equal(p.renders, n, '失败时不重画'); assert.equal(p.drafts.get(B).text, '乙正写到一半');
  const el = p.$('#idea-input'); el.value = '下一条正在'; p.fire(el, 'input'); el.focus(); el.selectionStart = el.selectionEnd = 3; p.fire(el, 'compositionstart'); p.lower.touch(); await sleep(250); assert.deepEqual([el.value, el.selectionStart, doc.activeElement === el], ['下一条正在', 3, true]); p.mends(); p.lower.touch(); await wrote(p); await sleep(30); assert.deepEqual([el.value, el.selectionStart, doc.activeElement === el, ta.value], ['下一条正在', 3, true, '乙正写到一半']); assert(p.text() === ta && ta.isConnected);
  assert.equal(p.order()[1], P, '在列表里的位置不变'); await p.close(); console.log('✓ 新记的一条写失败、写成：正在改的那条、正在打的下一条都不受影响');
};

// —— 什么时候关掉都不丢 ——
/** 用留下的东西重开：应当有 texts 这几条没存的，逐条存上，最后每条只有一篇 */
async function reopen(left, texts, at, check = () => {}){
  const q = await open({...left, live: true}); assert.deepEqual(kept(q).map(x => x.text).sort(), [...texts].sort(), at); assert.deepEqual(badges(q), texts.length ? [`${texts.length} 条没存的修改`] : [], at); check(q);
  for (let n = texts.length; n; n--) { q.click('#idea-status .idea-draft-badge'); const t = q.text().value; assert(texts.includes(t), at); assert.match(q.says(), /还没有写成笔记/); q.act('retry'); await until(() => !q.text(), at + '：存上'); }
  await sleep(200); for (const t of texts) { const hits = [...q.files].filter(([k, v]) => k.startsWith('想法/') && v.endsWith('\n' + t + '\n')); assert.equal(hits.length, 1, `${at}：“${t}”只有一篇`); assert.equal(q.v.source.frontmatter(hits[0][0]).created, `${TODAY} ${NOW}:07`); assert(q.v.source.frontmatter(hits[0][0]).tags.includes('方法')); } assert.equal(q.drafts.all().size, 0, at); q.view.render(); assert.deepEqual(badges(q), []); await q.close(); return q;
}
const start = async (...a) => { const p = await open({files: few(), live: true}); p.tick('07'); p.d.ui.draftTags = ['方法']; for (const f of a) f(p); return p; };
PARTS.什么时候关掉都不丢 = async () => {
  let p = await start(p => p.breaks('create')); write(p, T); const at0 = p.snap(); await failed(p); const after = p.snap(); await p.close(); const shut = p.snap();
  await reopen(at0, [T], '刚按下回车就断电'); await reopen(after, [T], '写失败以后断电'); await reopen(shut, [T], '写失败以后什么都不点，关掉页面');
  p = await start(p => p.breaks('create')); write(p, T); await p.close(); await reopen(p.snap(), [T], '还没到自动写回就关掉，关的时候也没写成'); p = await start(); write(p, T); await p.close(); assert.equal(named(p, '新的一句').length, 1); await reopen(p.snap(), [], '还没到自动写回就关掉，关的时候写成了');
  // 写到一半时：断电；关掉页面，随后写成或没写成
  for (const bad of [true, false]) { p = await start(); const w = slow(p); write(p, T); await w.begun(); const mid = p.snap(), closing = p.close(); await sleep(10); w.end(bad); await closing; await reopen(mid, [T], '正在写时断电'); await reopen(p.snap(), bad ? [T] : [], '正在写时关掉页面，' + (bad ? '没写成' : '写成了')); }
  // 写成了，草稿还没来得及删就断电
  p = await start(); const w = slow(p); write(p, T); await w.begun(); const {store} = p.snap(); w.end(false); await wrote(p); await sleep(20); const files = new Map(p.files); await p.close(); const both = () => ({files: new Map(files), store: structuredClone(store)});
  assert.equal(Object.keys(both().store.get(DRAFTS_KEY)).length, 1, '存储里确实还留着一份'); let q = await open({...both(), live: true}); assert.deepEqual(badges(q), []); assert.equal(q.drafts.all().size, 0); assert(cardWith(q)); assert.equal(named(q, '新的一句').length, 1); await q.close();
  // 同上，重开时索引还没读到那一篇：再存一次也不多出一篇；添了字的存进那一篇
  for (const more of ['', '，又添了几个字']) { const x = both(); x.files.delete(P); q = await open(x); assert.deepEqual(badges(q), ['1 条没存的修改']); q.files.set(P, files.get(P)); q.click('#idea-status .idea-draft-badge'); if (more) q.type(T + more); q.act('retry'); await until(() => !q.text(), '存上'); await sleep(200); assert.deepEqual(named(q, '新的一句'), [P]); assert(q.files.get(P).endsWith(`\n${T}${more}\n`)); assert.equal(q.drafts.all().size, 0); await q.close(); }
  // 同上，编辑框开着时索引才读到：没添字就关上，添了字就接着改那一篇，光标不动
  for (const more of ['', '，又添了几个字']) { const x = both(); x.files.delete(P); q = await open(x); q.files.set(P, files.get(P)); q.click('#idea-status .idea-draft-badge'); const ta = q.text(); if (more) q.type(T + more); await q.tell(P); q.view.render(); if (!more) assert(!q.text()); else { assert(q.text() === ta && ta.isConnected); assert.equal(q.says(), ''); assert.deepEqual([...q.drafts.all().keys()], [P]); await q.save(); assert(q.files.get(P).endsWith(more + '\n')); } assert.equal(q.drafts.all().size, 0); assert.deepEqual(named(q, '新的一句'), [P]); await q.close(); }
  // 那个位置上是别人的、或者只写了一半的：不当作写成了
  for (const other of [files.get(P).replace(T, '别的字'), files.get(P).slice(0, -5), '']) { const x = both(); x.files.set(P, other); await reopen(x, [T], '那里不是完整的一篇'); assert.equal(x.files.get(P), other, '原来那篇不动'); }
  console.log('✓ 从记下到写成，断电、关页面都能找回字、标签和时间；写成了的不再提示，也不多出一篇');
};

PARTS.自动重试与同名 = async () => {
  // 失败后自动重试成功；同名换个名字；草稿一直最多一份，一次也没有“没存的修改”闪过
  let p = await start(p => p.breaks('create')); const seen = new Set(), look = () => { for (const b of badges(p)) seen.add(b); assert(p.drafts.all().size <= 1); }, timer = setInterval(look, 3); write(p, T); assert.equal(kept(p).length, 1); await failed(p); assert.equal(kept(p)[0].to.path, P); p.mends(); p.lower.touch(); await wrote(p); await sleep(30); look(); assert.equal(p.drafts.all().size, 0); assert(cardWith(p)); clearInterval(timer); assert.deepEqual([...seen], []); await p.close();
  for (const error of [Object.assign(new Error('写不进去'), {code: 'EEXIST'}), new Error('文件已存在')]) { p = await start(p => p.breaks('create', path => { if (path === P) throw error; })); write(p, T); await failed(p); sameIds(p, '同名'); p.lower.touch(); await wrote(p); assert.deepEqual(named(p, '新的一句'), ['想法/新的一句 生活 2.md']); assert(p.card('想法/新的一句 生活 2.md'), '换了名字，卡片也跟着换'); sameIds(p, '换了名字'); assert.equal(p.drafts.all().size, 0); await p.close(); }
  // 连着两条同样开头的，一条成一条败；两条一模一样的，也各是各的
  for (const [a, b] of [[T, T + '\n第二行'], [T, T]]) for (const second of [true, false]) { p = await start(p => p.breaks('create', path => / 2\.md$/.test(path) === second)); write(p, a); p.d.ui.draftTags = ['方法']; write(p, b); assert.equal(kept(p).length, 2); await failed(p); sameIds(p, '一成一败'); assert.equal(named(p, '新的一句').length, 1); assert.deepEqual(kept(p).map(x => x.text), [second ? a : b]); assert.deepEqual(badges(p), []); const left = p.snap(); await p.close(); const q = await open({...left, live: true}); assert.equal(q.drafts.all().size, 1); q.click('#idea-status .idea-draft-badge'); q.act('retry'); await until(() => !q.text(), '存上'); await sleep(200); assert.equal(named(q, '新的一句').length, 2, '各一篇'); assert.equal(q.drafts.all().size, 0); await q.close(); }
  console.log('✓ 失败后自动重试、同名换名字、连着两条一成一败：各只有一篇，草稿最多一份，没有闪过“没存的修改”');
};

PARTS.两个页面与存不下 = async () => {
  // 两个潮线页面：这一页正在写、没写成的，另一页不算它没存；这一页关掉以后轮到另一页
  let p = await start(p => p.breaks('create')); write(p, T); let q = await open({beside: p, live: true}); assert.deepEqual(badges(q), []); await failed(p); q.view.render(); assert.deepEqual(badges(q), []); p.view.render(); assert.equal(q.order().length, 4, '前一页的重画不会画到这一页上'); assert(!q.all('.star-button').some(b => b.getAttribute('title').includes('新的一句')), '星空也不会'); await p.close(); assert.deepEqual(badges(q), ['1 条没存的修改']); p.mends(); q.click('#idea-status .idea-draft-badge'); assert.equal(q.text().value, T); q.act('retry'); await until(() => !q.text(), '存上'); await sleep(200); assert.equal(named(q, '新的一句').length, 1); assert.equal(q.drafts.all().size, 0); await q.close();
  // 前一页正开着这份草稿的编辑框：另一页不显示，关掉以后才轮到
  p = await start(p => p.breaks('create')); write(p, T); await failed(p); p.click(cardWith(p), '[data-action="idea-edit"]'); await until(() => p.text(), '编辑框'); q = await open({beside: p, live: true}); assert.deepEqual(badges(q), []); const key = [...q.drafts.all().keys()][0]; assert.equal(q.drafts.claim(key, {}), false); await p.close(); assert.deepEqual(badges(q), ['1 条没存的修改']); await q.close();
  // 前一页后来自己写成了：两页都没有剩下的
  p = await start(); const w = slow(p); write(p, T); await w.begun(); q = await open({beside: p, live: true}); assert.deepEqual(badges(q), []); w.end(false); await wrote(p); await sleep(30); q.view.render(); assert(cardWith(q)); assert.deepEqual(badges(q), []); assert.equal(q.drafts.all().size, 0); await p.close(); await sleep(20); assert.equal(named(q, '新的一句').length, 1); await q.close();
  // 草稿存不下：当场说明；没写成时字还在，编辑框里也说明
  p = await start(p => { p.breaks('create'); p.fullStore(true); }); write(p, T); assert.match(p.said(), /存不下草稿.*先别关/); await failed(p); assert.deepEqual(badges(p), []); p.click(cardWith(p), '[data-action="idea-edit"]'); await until(() => p.text(), '编辑框'); assert.equal(p.text().value, T); assert.match(p.says(), /存不下草稿/); p.mends(); p.fullStore(false); p.act('retry'); await until(() => !p.text(), '存上'); assert.equal(named(p, '新的一句').length, 1); assert.equal(p.drafts.all().size, 0); await p.close();
  p = await start(p => p.fullStore(true)); write(p, T); await wrote(p); await sleep(20); assert.deepEqual(badges(p), []); await p.close(); console.log('✓ 两个潮线页面、草稿存不下：不重复，说明白');
};

PARTS.闪烁撤销大图 = async () => {
  // 置顶以后换了编号，闪一下、撤销照样认得
  let p = await start(p => p.breaks('create')); write(p, T); assert(cardWith(p).classList.contains('is-flash')); await failed(p); await sleep(1500); assert.equal(p.d.ui.ideaFlash, null, '闪完就停'); await p.close();
  p = await start(p => p.breaks('create')); write(p, T); p.click(cardWith(p), '[data-action="idea-pin"]'); const back = p.undoing(); await failed(p); back(); assert(!ideaOf(p).pinned, '撤销认得换过编号的'); await p.close();
  // 带图片的一条：正看着大图时换编号，左右翻和关上都照常
  p = await start(p => p.breaks('create')); write(p, '新的一句\n![[附件/一.png]]\n![[附件/二.png]]'); p.click(cardWith(p), '[data-photo]'); await failed(p); p.act('photo-next'); assert.match(p.$('#idea-photo').textContent, /2 \/ 2/); p.act('photo-close'); assert(cardWith(p).contains(doc.activeElement), '焦点回到那张图片'); p.click(cardWith(p), '[data-photo]'); assert(!p.$('#idea-photo').hidden); await p.close();
  console.log('✓ 闪烁、撤销、大图：换编号以后照常');
};

// —— 别的页面不变：任务、项目、人物、目标的写回、提示、重画次数。下面这些数是改动以前的样子 ——
PARTS.别的页面不变 = async () => {
  const p = await open({files: new Map([...others, ...Object.entries(IDEAS)]), live: true}), {d} = p, seen = []; let n = 0;
  const step = async (change, bad) => { n = p.renders; p.v.writes.length = 0; p.sayings.length = 0; p.mends(); if (bad) p.breaks('frontmatter', path => path === bad); change(); p.lower.touch(); await sleep(300); seen.push([p.v.writes.map(w => w[0] + ' ' + w[1]).sort(), [...p.sayings], p.renders - n]); }, add = (kind, id, x) => d[kind].push({...structuredClone(d[kind][0]), id, ...x});
  await step(() => { add('people', 'new-92', {name: '新人物', history: []}); add('goals', 'new-93', {title: '新目标'}); add('projects', 'new-94', {title: '新项目', goalIds: ['new-93'], peopleIds: ['new-92'], ideaIds: [], literatureIds: [], stations: []}); add('tasks', 'new-91', {title: '新任务', peopleIds: ['new-92'], projectId: 'new-94', parentId: null, listId: null}); }, '人物/新人物.md');
  const task = d.tasks.find(t => t.title === '新任务'); assert.deepEqual([task.projectId, task.peopleIds], ['项目/新项目.md', ['人物/新人物.md']]); await step(() => {}); await step(() => { d.tasks.find(t => t.title === '新任务').title = '改了名的任务'; }); await step(() => {});
  assert.deepEqual(seen, BEFORE); assert.equal(p.drafts.all().size, 0); await p.close(); console.log('✓ 任务、项目、人物、目标：写回、重试、提示、重画次数照旧');
};
const BEFORE = [[['body 任务/新任务.md', 'body 项目/新项目.md', 'create 人物/新人物.md', 'create 任务/新任务.md', 'create 目标/新目标.md', 'create 项目/新项目.md', 'frontmatter 任务/新任务.md', 'frontmatter 潮线/配置.md', 'frontmatter 目标/新目标.md', 'frontmatter 项目/新项目.md'], ['写回失败：人物/新人物.md，下次操作时重试'], 10], [['body 人物/新人物.md', 'body 任务/新任务.md', 'body 项目/新项目.md', 'create 人物/新人物.md', 'create 任务/新任务.md', 'create 目标/新目标.md', 'create 项目/新项目.md', 'frontmatter 人物/新人物.md', 'frontmatter 任务/新任务.md', 'frontmatter 潮线/配置.md', 'frontmatter 目标/新目标.md', 'frontmatter 项目/新项目.md'], [], 13], [['rename 任务/新任务.md'], [], 0], [[], [], 0]];

// 都在等真实的 150 毫秒，一组一组排着跑太久：分给四个进程，每组照样全跑
const only = process.argv[2];
if (only) await quiet(PARTS[only]);
else { const left = Object.keys(PARTS), bad = [], one = name => new Promise(done => { let out = ''; const c = spawn(process.execPath, [fileURLToPath(import.meta.url), name]); for (const s of [c.stdout, c.stderr]) s.on('data', x => { out += x; }); c.on('close', code => { if (code || !out.startsWith('✓')) bad.push(name); console.log(out.trimEnd()); done(); }); });
  await Promise.all(Array.from({length: 4}, async () => { while (left.length) await one(left.shift()); })); assert.deepEqual(bad, [], '没通过的'); }
