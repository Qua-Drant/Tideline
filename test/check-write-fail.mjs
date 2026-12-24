// 写失败不丢字、不写出两份：“记一笔”的六种类别，今日页的“随手记”，人物的 ## 记录。每一步写入都试三种失败：没写、写到一半、写完才报错；再试磁盘一直坏着、过后才好。
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault} from './mem-vault.mjs';
import {doc} from './mini-dom.mjs';
import {Index, open, others, IDEAS, quiet, shapes, sleep} from './idea-page.mjs';
import {buildModel} from '../src/data/model.ts';
import {createPersist} from '../src/data/persist.ts';
import {bodyOf, splitFm} from '../src/data/frontmatter.ts';

const {createCapture, captureShell} = await import('../src/ui/capture.ts'), {createDoubts} = await import('../src/data/doubts.ts'), {createDoubtBar, noticesShell} = await import('../src/ui/doubt-bar.ts');
const BLANK = '---\n---\n', DAY = `日记/${TODAY}.md`, HOW = ['没写', '写到一半', '写完才报错'], CUTS = [0, .35, .95], texts = v => Object.fromEntries([...v.files].sort(([a], [b]) => a < b ? -1 : 1));
/** 下一次对 match 这一篇做 op 时按 how 失败；cut 是写到一半时留下多少。body 要先建笔记的，how 可以是“建到一半” */
function fault(w, files, op, match, how, cut = .35, message = '磁盘满了'){
  const f = w[op]; let used = false;
  w[op] = async (p, ...a) => { if (used || !match(p)) return f(p, ...a); used = true; const was = files.get(p);
    if (how === '建到一半') files.set(p, '---\n'); else if (how !== '没写') await f(p, ...a);
    if (how === '写到一半') { const now = files.get(p); files.set(p, now.slice(0, Math.min(now.length - 1, Math.floor(now.length * cut)))); }
    assert(how !== '没写' || files.get(p) === was); throw message instanceof Error ? message : new Error(message); };
  return () => used;
}
/** 磁盘一直坏着：什么都写不了，读也读不出来，直到 mend() */
const down = w => { const was = {...w}; for (const k of ['create', 'frontmatter', 'body', 'edit', 'trash', 'rename']) w[k] = async () => { throw new Error('盘掉线了'); }; return () => Object.assign(w, was); };

// —— 记一笔 ——
async function page(files = []){
  const p = await open({files: new Map([...others.filter(([k]) => /^(目标|潮线)/.test(k)), ...Object.entries(IDEAS), ...files])}), toggle = doc.createElement('button'); toggle.id = 'capture-toggle'; p.root.append(captureShell(), toggle); p.view.ui = {};
  return hands(p, createCapture({view: p.view, plugin: p.view.plugin}));
}
/** 只搭纸条这一块，索引大家共用：情况有上千种时用，比开一整页快得多 */
let shared = null;
async function strip(files = []){
  shared ??= (async () => { const ix = new Index(memVault(others.filter(([k]) => /^(目标|潮线)/.test(k))).source); await ix.build(); return ix; })();
  const v = memVault(files), root = doc.createElement('div'), toggle = doc.createElement('button'), $ = s => root.querySelector(s), all = s => root.querySelectorAll(s), fire = (el, type, x = {}) => { const e = new Event(type, {bubbles: true, cancelable: true}); for (const [k, val] of Object.entries(x)) Object.defineProperty(e, k, {value: val, configurable: true}); return el.dispatchEvent(e); };
  let said = ''; root.id = 'compass-test-root'; toggle.id = 'capture-toggle'; root.append(captureShell(), noticesShell(), toggle); doc.body.replaceChildren(root); doc.activeElement = doc.body; const doubts = createDoubts({load: () => null, save() {}}, v.writer);
  const view = {root, page: 'today', ui: {}, lower: null, plugin: {writer: {...v.writer}, index: await shared, clock: () => ({date: TODAY, time: NOW, seconds: '07'}), doubts}, frames() {}, frame: {feedback(m) { said = m; }}, registerDomEvent(el, type, fn, opts) { el.addEventListener(type, fn, opts); }, register() {}}; createDoubtBar({view, plugin: view.plugin});
  return hands({v, files: v.files, view, root, $, all, fire, click: (el, s) => fire(s ? el.querySelector(s) : $(el), 'click'), key: (el, key) => fire(el, 'keydown', {key}), said: () => said, bar: () => all('[data-doubt-open]').map(b => b.dataset.doubtOpen), async close() { root.remove(); }}, createCapture({view, plugin: view.plugin}));
}
function hands(p, c){
  const $ = p.$, w = p.view.plugin.writer, input = () => $('#capture-input');
  return Object.assign(p, {c, w, input, note: () => $('#capture-note').textContent, type: () => p.all('[data-capture-type]').filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.captureType),
    pick(t) { p.click(`[data-capture-type="${t}"]`); }, write(t, s) { if (!c.open) p.click('#capture-toggle'); this.pick(t); this.put(s); }, put(s) { input().value = s; p.fire(input(), 'input'); }, enter() { p.fire($('#capture-form'), 'submit'); },
    async done() { for (let i = 0; i < 1e4 && input().readOnly; i++) await new Promise(setImmediate); assert(!input().readOnly, '存完了'); }, async save(t, s) { p.write(t, s); p.enter(); await p.done(); }});
}
const OLD = '---\nmood: 好\n---\n早上的一段\n\n## 随手记\n- 08:00 起床\n\n## 成就\n- 跑步\n\n## 别的\n手写的\n';
// 期望的内容是改动以前（main ad96028）写出来的，逐字节比
const [Y, M, D] = TODAY.split('-').map(Number), next = new Date(Date.UTC(Y, M - 1, D + 1)).toISOString().slice(0, 10);
const CASES = [
  ['task', '买票 明天 !高 #出行', '任务/买票.md', `---\nstatus: open\nscheduled: ${next}\ntags:\n  - 出行\npriority: high\n---\n`], ['idea', '忽然想到 #灵感 一件事', '想法/忽然想到 一件事.md', `---\nstage: seed\ncreated: ${TODAY} ${NOW}:07\nuntitled: true\ntags:\n  - 灵感\n---\n忽然想到  一件事\n`], ['project', '搬家', '项目/搬家.md', '---\nstatus: planned\n---\n'],
  ['note', '喝水', DAY, `${BLANK}\n## 随手记\n- ${NOW} 喝水\n`], ['achievement', '写完了', DAY, `${BLANK}\n## 成就\n- 写完了\n`], ['gratitude', '有人帮忙', DAY, `${BLANK}\n## 感恩\n- 有人帮忙\n`],
  ['note', '喝水', DAY, OLD.replace('- 08:00 起床\n', `- 08:00 起床\n- ${NOW} 喝水\n`), OLD], ['achievement', '跑步', DAY, OLD.replace('- 跑步\n', '- 跑步\n- 跑步\n'), OLD], ['gratitude', '有人帮忙', DAY, OLD + '\n## 感恩\n- 有人帮忙\n', OLD],
  ['note', '喝水', DAY, OLD.replace('- 08:00 起床\n', `- 08:00 起床\n- ${NOW} 喝水\n`).replaceAll('\n', '\r\n'), OLD.replaceAll('\n', '\r\n')], ['gratitude', '有人帮忙', DAY, `${BLANK}\n## 感恩\n- 有人帮忙\n`, BLANK],
];
const mine = path => p => p === path;
/** now 是在 was 上面只添不删：was 的每一行都还在，次序也一样 */
const added = (was, now) => { let i = 0; const all = now.split(/\r\n|\r|\n/); const kept = was.replace(/[\r\n]+$/, ''); return !kept || kept.split(/\r\n|\r|\n/).every(l => { i = all.indexOf(l, i) + 1; return i > 0; }); };
async function capture(){
  let n = 0, more = 0;
  for (const [type, text, path, want, old] of CASES) {
    const seed = old === undefined ? [] : [[path, old]], daily = path === DAY, at0 = `${type}${old === undefined ? '' : '（已有日记）'}`;
    { const p = await page(seed), before = texts(p); await p.save(type, text); assert.equal(p.files.get(path), want, at0 + '：正常写出的内容不变'); assert.deepEqual(Object.keys(texts(p)).filter(k => !(k in before)), old === undefined ? [path] : []); assert.deepEqual([p.input().value, p.c.open, p.note()], ['', false, '']); assert.match(p.said(), new RegExp(text.slice(0, 2))); await p.undoing()(); if (daily) { const eol = want.includes('\r') ? '\r\n' : '\n', left = want.split(eol); left.splice(left.lastIndexOf(`- ${type === 'note' ? NOW + ' ' : ''}${text}`), 1); assert.equal(p.files.get(path), left.join(eol), at0 + '：撤销只去掉这一行'); } await p.close(); }
    for (const op of daily ? ['body'] : ['create', 'frontmatter']) for (const how of [...HOW, ...(daily && old === undefined ? ['建到一半'] : [])]) for (const cut of how === '写到一半' ? CUTS : [0]) for (const then of ['马上好了', '一直坏着']) {
      const at = `${at0}，${op} ${how}${how === '写到一半' ? cut : ''}，${then}`, p = await page(seed), before = texts(p), other = Object.keys(before).length; n++;
      // 一直坏着：失败的同时盘就掉线，看不到、也收不走留下的半份
      const hit = fault(p.w, p.files, op, mine(path), how, cut); let mend = null, left; if (then === '一直坏着') { const f = p.w[op]; p.w[op] = async (...a) => { try { return await f(...a); } catch (e) { mend ??= down(p.w); left ??= p.files.get(path); throw e; } }; }
      await p.save(type, text); assert(hit(), at + '：确实失败过');
      if (how === '写完才报错' && op !== 'frontmatter' && then === '马上好了') assert.deepEqual([p.input().value, p.c.open], ['', false], at + '：其实写进去了，算写成');
      else {
        const still = why => { assert.equal(p.input().value, text, at + '：字还在'); assert.deepEqual(p.type(), [type], at + '：类别还在'); assert(p.c.open && !p.$('#capture').hidden, at + '：纸条还开着'); assert.match(p.note(), why, at + '：写明原因'); };
        still(/没有存上：磁盘满了。.*再存一次/); if (then === '马上好了') assert.deepEqual(texts(p), before, at + '：没写成就和原来一样');
        if (mend) { p.enter(); await p.done(); still(/没有存上：盘掉线了/); mend(); }
        p.enter(); await p.done();
      }
      // 盘掉线、当时没看到留下什么的：其实没写、写全了的只有一份；别的原样留着半份，另写一篇（日记接在后面），并说明在哪一篇
      if (then === '一直坏着' && left !== undefined && left !== want && left !== (daily ? old ?? BLANK : undefined)) {
        more++; assert.deepEqual(p.bar(), [path], at); let all = left; if (daily) { const q = await page([[path, left]]); await q.save(type, text); all = q.files.get(path); assert(added(left, all), at + '：只添不删'); await q.close(); } else assert.equal(p.files.get(path.replace('.md', ' 2.md')), want, at + '：另写一篇');
        assert.equal(p.files.get(path), all, at + '：半份不动'); assert.equal(p.files.size, other + (daily ? +(old === undefined) : 2), at);
      } else { assert.deepEqual(p.bar(), [], at); assert.equal(p.files.get(path), want, at + '：再存一次，和一次写成的一样'); assert.equal(p.files.size, other + (old === undefined ? 1 : 0), at + '：只有一份'); }
      assert.deepEqual([p.input().value, p.c.open, p.note()], ['', false, ''], at); await p.close();
    }
  }
  console.log(`✓ 记一笔：六种类别、新旧日记、CRLF，${n} 种失败都不丢字、写明原因；再存一次，${n - more} 种只有一份、内容和一次写成的一样，${more} 种（盘掉线、没看到留下什么）原样留着半份，另写并说明在哪一篇`);
}
async function captureHands(){
  // 写得很慢时连点保存、按回车、换类别、收起再打开、从规划里点“+”：只写一份，字不变
  for (const [type, text, path, want] of CASES.slice(0, 6)) for (const bad of [false, true]) {
    const p = await page(), op = path === DAY ? 'body' : 'create', f = p.w[op]; let calls = 0, go; p.w[op] = async (...a) => { calls++; await new Promise(r => { go = r; }); if (bad && calls === 1) throw new Error('磁盘满了'); return f(...a); };
    p.write(type, text); p.enter(); await sleep(2); assert.equal(p.input().value, text, '写成以前不清空'); assert(p.c.open && p.input().readOnly); for (let i = 0; i < 3; i++) p.click('[data-action="capture-save"]'); p.enter(); p.pick(type === 'idea' ? 'task' : 'idea'); p.click('#capture-toggle'); p.click('#capture-toggle'); p.c.openWith(' 1月1日'); await sleep(2);
    assert.equal(calls, 1, '只写一次'); go(); await p.done(); if (bad) { assert.deepEqual([p.input().value, p.type(), p.c.open], [text, [type], true]); p.enter(); await sleep(2); go(); await p.done(); } assert.equal(calls, bad ? 2 : 1); assert.equal(p.files.get(path), want); assert.deepEqual([p.input().value, p.c.open], ['', false]); await p.close();
  }
  // 没写成以后：收起再打开、从规划里点“+”，字、类别、原因都在；改了字再存，只有改过的那一篇；清空了就当没这回事
  let p = await page(); fault(p.w, p.files, 'frontmatter', mine('任务/买票.md'), '写到一半'); await p.save('task', '买票'); p.key(p.input(), 'Escape'); assert(!p.c.open); p.d.ui.lamp = false; p.click('#capture-toggle'); assert.deepEqual([p.input().value, p.type()], ['买票', ['task']]); assert.match(p.note(), /磁盘满了/); p.c.openWith(' 1月1日'); assert.equal(p.input().value, '买票');
  p.put('买车票'); assert.match(p.note(), /磁盘满了/); p.enter(); await p.done(); assert(!p.files.has('任务/买票.md') && p.files.has('任务/买车票.md')); await p.close();
  p = await page(); fault(p.w, p.files, 'create', mine('项目/搬家.md'), '没写'); await p.save('project', '搬家'); p.put(''); assert.equal(p.note(), ''); p.key(p.input(), 'Escape'); p.click('#capture-toggle'); assert.deepEqual(p.type(), ['idea'], '照常按所在的页选类别'); await p.close();
  // 收不走的半份：改了字再存，磁盘好了就一并收走；那时已经被人接着写了的不动
  for (const touched of [false, true]) { p = await page(); fault(p.w, p.files, 'frontmatter', mine('任务/买票.md'), '写到一半'); const trash = p.w.trash; p.w.trash = async () => { throw new Error('EBUSY'); }; await p.save('task', '买票'); assert(p.files.has('任务/买票.md')); if (touched) p.files.set('任务/买票.md', '我接着写的\n'); p.w.trash = trash; p.put('买车票'); p.enter(); await p.done(); assert.equal(p.files.get('任务/买票.md'), touched ? '我接着写的\n' : undefined); assert(p.files.has('任务/买车票.md')); await p.close(); }
  // 收不走、回收站一直不能用：再存同一句，接着用那一篇，不另写一份
  p = await page(); fault(p.w, p.files, 'frontmatter', mine('任务/买票.md'), '写到一半'); p.w.trash = async () => { throw new Error('EBUSY'); }; await p.save('task', '买票'); p.enter(); await p.done(); assert.equal(p.files.get('任务/买票.md'), '---\nstatus: open\npriority: medium\n---\n'); assert.equal([...p.files.keys()].filter(k => k.startsWith('任务/买票')).length, 1); await p.close();
  // 报同名（只差大小写、刚同步来的）：不是自己写的，不动它；再存换个名字
  p = await page(); fault(p.w, p.files, 'create', mine('任务/买票.md'), '没写', 0, 'File already exists.'); await p.save('task', '买票'); assert.match(p.note(), /同名的笔记已经在那里了/); assert.equal(p.input().value, '买票'); p.enter(); await p.done(); assert(p.files.has('任务/买票 2.md') && !p.files.has('任务/买票.md')); await p.close();
  // 日记写到一半、当场又放不回去，这时别人改过：在别人改过的上面添，不盖掉
  p = await page([[DAY, OLD]]); fault(p.w, p.files, 'body', mine(DAY), '写到一半'); const edit = p.w.edit; let looks = 0; p.w.edit = async (...a) => { if (a[0] === DAY && ++looks === 2) throw new Error('EBUSY'); return edit(...a); }; await p.save('gratitude', '甲'); assert.notEqual(p.files.get(DAY), OLD); p.files.set(DAY, '同步来的\n'); p.enter(); await p.done(); assert.equal(p.files.get(DAY), '同步来的\n\n## 感恩\n- 甲\n'); await p.close();
  console.log('✓ 记一笔：连点只写一份；收起再打开、改了字、清空、同名、别人改过都对');
}

// —— 今日页“随手记”下面的输入框：走 view.ts 真的 submit ——
const STUB = 'data:text/javascript,' + ['ItemView', 'Scope', 'Notice', 'SecretComponent', 'PluginSettingTab', 'Setting', 'TFile'].map(n => `export class ${n} {}`).join(';') + ';export const requestUrl = null'; // view.ts 要的几样 Obsidian 接口，这里只用到名字
async function today(files = []){
  const p = await open({files: new Map([...others.filter(([k]) => /^(目标|潮线)/.test(k)), ...files])}), w = p.view.plugin.writer, {view, $} = p, input = () => $('#journal-input'); let waits = Promise.resolve();
  Object.assign(view, {ui: {}, actions: todayActions(w, () => view.plugin.clock())}); p.root.append(h('form', {id: 'journal-form'}, h('input', {id: 'journal-input'}), h('p', {id: 'journal-note'}))); view.saveJournal = createJournalForm(view);
  return Object.assign(p, {w, input, note: () => $('#journal-note').textContent, put(s) { input().value = s; p.fire(input(), 'input'); }, enter() { const go = CompassView.prototype.submit.call(view, {target: $('#journal-form'), preventDefault() {}}); waits = Promise.all([waits, go]); }, done: () => waits, async save(s) { p.put(s); p.enter(); await p.done(); }});
}
let CompassView, createJournalForm, todayActions, h;
async function journal(){
  registerHooks({resolve: (spec, ctx, next) => spec === 'obsidian' ? {url: STUB, shortCircuit: true} : next(spec, ctx)});
  [{CompassView}, {createJournalForm}, {todayActions}, {h}] = await Promise.all([import('../src/view.ts'), import('../src/ui/journal-form.ts'), import('../src/data/write.ts'), import('../src/draw/dom.ts')]); let n = 0, more = 0;
  for (const [, text, path, want, old] of CASES.filter(c => c[0] === 'note')) {
    const seed = old === undefined ? [] : [[path, old]], at0 = old === undefined ? '还没有日记' : old.includes('\r') ? '已有日记（CRLF）' : '已有日记';
    { const p = await today(seed); await p.save(text); assert.equal(p.files.get(path), want, at0 + '：正常写出的内容不变'); assert.deepEqual([p.input().value, p.note(), p.said()], ['', '', '']); await p.close(); }
    for (const how of [...HOW, ...(old === undefined ? ['建到一半'] : [])]) for (const cut of how === '写到一半' ? CUTS : [0]) for (const then of ['马上好了', '一直坏着']) {
      const at = `${at0}，${how}${how === '写到一半' ? cut : ''}，${then}`, p = await today(seed), before = texts(p); n++;
      const hit = fault(p.w, p.files, 'body', mine(path), how, cut); let mend = null, left; if (then === '一直坏着') { const f = p.w.body; p.w.body = async (...a) => { try { return await f(...a); } catch (e) { mend ??= down(p.w); left ??= p.files.get(path); throw e; } }; }
      await p.save(text); assert(hit(), at + '：确实失败过');
      if (how === '写完才报错' && then === '马上好了') assert.deepEqual([p.input().value, p.note()], ['', ''], at + '：其实写进去了，算写成');
      else {
        assert.equal(p.input().value, text, at + '：字还在'); assert.match(p.note(), /没有存上：磁盘满了。.*再存一次/, at); if (then === '马上好了') assert.deepEqual(texts(p), before, at + '：没写成就和原来一样');
        if (mend) { p.enter(); await p.done(); assert.equal(p.input().value, text, at); assert.match(p.note(), /没有存上：盘掉线了/, at); mend(); }
        p.enter(); await p.done();
      }
      if (then === '一直坏着' && left !== undefined && left !== want && left !== (old ?? BLANK)) {
        more++; assert.deepEqual(p.bar(), [path], at); const q = await today([[path, left]]); await q.save(text); const all = q.files.get(path); await q.close(); assert(added(left, all), at + '：只添不删'); assert.equal(p.files.get(path), all, at + '：半份不动，接在后面');
      } else { assert.equal(p.said(), '', at); assert.equal(p.files.get(path), want, at + '：和一次写成的一样，只有一行'); }
      assert.deepEqual([p.input().value, p.note()], ['', ''], at); await p.close();
    }
  }
  // 写得很慢时连按回车：只写一行，写成以前字不清空、不能改；没写成再按，还是一行
  for (const bad of [false, true]) { const p = await today([[DAY, OLD]]), f = p.w.body; let calls = 0, go; p.w.body = async (...a) => { calls++; await new Promise(r => { go = r; }); if (bad && calls === 1) throw new Error('磁盘满了'); return f(...a); };
    p.put('喝水'); p.enter(); await sleep(2); assert.equal(p.input().value, '喝水'); assert(p.input().readOnly); for (let i = 0; i < 3; i++) p.enter(); await sleep(2); assert.equal(calls, 1); go(); await p.done(); if (bad) { assert.deepEqual([p.input().value, p.input().readOnly], ['喝水', false]); p.enter(); await sleep(2); go(); await p.done(); }
    assert.equal(calls, bad ? 2 : 1); assert.equal(p.files.get(DAY).split('喝水').length, 2); assert.equal(p.input().value, ''); await p.close(); }
  // 没写成以后：接着改字，原因还在；清空了，原因也收起；空的不写
  { const p = await today(); fault(p.w, p.files, 'body', mine(DAY), '没写'); await p.save('喝水'); p.put('喝茶'); assert.match(p.note(), /磁盘满了/); p.put(''); assert.equal(p.note(), ''); p.enter(); await p.done(); assert(!p.files.has(DAY)); await p.save('喝茶'); assert.equal(p.files.get(DAY), `${BLANK}\n## 随手记\n- ${NOW} 喝茶\n`); await p.close(); }
  // 其实写全了、盘同时断了：过了午夜再存同一句，还是只有第一次那一行；改了字再存，两行都在，并说明上次那一行在哪一篇
  for (const next of ['喝水', '喝茶']) { const p = await today(), clock = p.view.plugin.clock, mend = drop(p.w, 'body', DAY, (f, ...a) => f(...a)); await p.save('喝水'); assert.equal(p.input().value, '喝水'); mend(); const whole = p.files.get(DAY); p.view.plugin.clock = () => ({...clock(), date: '2031-01-02', time: '00:01'}); if (next !== '喝水') p.put(next); p.enter(); await p.done();
    assert.equal(p.files.get(DAY), whole); assert.equal(p.files.get('日记/2031-01-02.md'), next === '喝水' ? undefined : `${BLANK}\n## 随手记\n- 00:01 喝茶\n`); assert.equal(p.input().value, ''); assert.deepEqual(p.bar(), next === '喝水' ? [] : [DAY]); await p.close(); }
  // 又没写成、没看到留下什么：当场就列到提醒条上，不等写成；弄清楚其实没写进去，就撤下去
  { const p = await today([[DAY, OLD]]), mend = drop(p.w, 'body', DAY, (f, q, fn) => { fn(p.files.get(q)); }); await p.save('喝水'); assert.deepEqual([p.bar(), p.input().value], [[DAY], '喝水']); mend(); p.enter(); await p.done(); assert.deepEqual([p.input().value, p.files.get(DAY).split('喝水').length], ['', 2]); await p.close(); }
  // 写成一次就算说完了：别处直接再记同一句（没有输入事件），照样写进去
  { const p = await today(), mend = drop(p.w, 'body', DAY, (f, ...a) => f(...a)); await assert.rejects(p.view.actions.addJournal('喝水')); mend(); await p.view.actions.addJournal('喝水'); assert.equal(p.files.get(DAY).split('喝水').length, 2); await p.view.actions.addJournal('喝水'); assert.equal(p.files.get(DAY).split('喝水').length, 3); await p.close(); }
  // “同一句不再写一遍”只管框里没动过的那次重试：改过字、清空过、框里被别的代码换掉，和写成以后又记的，都真的写进去，并说明上次那一行在哪一篇
  for (const [how, hand] of Object.entries({'改了字又改回来': p => { p.put('喝水了'); p.put('喝水'); }, '清空了重打': p => { p.put(''); p.put('喝水'); }, '换掉了，没有输入事件': p => { p.input().value = '散步'; }, '没动过，写成以后又记一遍': async p => { p.enter(); await p.done(); assert.equal(p.files.get(DAY).split('喝水').length, 2); assert.deepEqual(p.bar(), []); p.put('喝水'); }})) for (const [when, date, time] of [['马上', TODAY, NOW], ['一小时后', TODAY, '23:10'], ['第二天', '2031-01-02', '00:01']]) {
    const at = `随手记，${how}，${when}`, p = await today(), clock = p.view.plugin.clock, mend = drop(p.w, 'body', DAY, (f, ...a) => f(...a)); await p.save('喝水'); assert.equal(p.input().value, '喝水', at); mend(); const whole = p.files.get(DAY); await hand(p); p.view.plugin.clock = () => ({...clock(), date, time}); const text = p.input().value; p.enter(); await p.done();
    assert.equal(p.input().value, '', at); assert(p.files.get(DAY).startsWith(whole), at); assert(p.files.get(`日记/${date}.md`).endsWith(`- ${time} ${text}\n`), at); assert.equal([...p.files.values()].join('').split(/喝水|散步/).length, 3, at); assert.deepEqual(p.bar(), how.startsWith('没动过') ? [] : [DAY], at); await p.close(); }
  console.log(`✓ 今日页随手记：新旧日记、CRLF，${n} 种失败都不丢字、写明原因；再存一次，${n - more} 种只有一行、内容和一次写成的一样，${more} 种（盘掉线、没看到留下什么）原样留着半份，接在后面并说明在哪一篇；连按回车只写一行`);
}

// —— 人物的记录 ——
const X = '人物/老朋友.md', XT = '---\ninitial: 老\n---\n手写的一段\n\n## 记录\n- 2026-01-01 旧记录\n  手写的补充\n\n## 其他\n尾巴\n', history = s => ({date: TODAY, text: s}), who = m => m.people.find(p => p.name === '老朋友'), log = (p, s) => { p.history = [...p.history, history(s)]; };
const task = (m, title, people = []) => m.tasks.push({id: 'task-' + m.serial++, title, status: 'open', priority: 'medium', date: null, projectId: null, listId: null, peopleIds: people, tags: [], comments: []});
const SCENES = {
  '新人物带记录': m => { m.people.push({id: 'person-1', name: '新人物', initial: '新', cadence: 7, history: [history('电话'), history('电话'), history('见面')]}); task(m, '跟进', ['person-1']); },
  '新人物没有记录': m => { m.people.push({id: 'person-1', name: '新人物', initial: '新', cadence: 0, history: []}); task(m, '跟进', ['person-1']); },
  '已有人物加记录': m => { log(who(m), '见面：定了时间'); task(m, '跟进', [X]); },
  '已有人物改频率、加记录': m => { who(m).cadence = 14; log(who(m), '见面'); task(m, '跟进'); },
  '已有人物改名、加记录': m => { const p = who(m); p.name = '新名字'; p.initial = '新'; log(p, '见面'); task(m, '跟进', [X]); },
};
async function start(more = []){ const v = memVault([...Object.entries(sandboxFiles()), [X, XT], ...more]), ix = new Index(v.source); await ix.build(); const m = buildModel(ix, {date: TODAY, time: NOW}, null), per = createPersist(v.writer); per.reset(m); return {v, m, per}; }
const ids = m => [m.people.map(p => [p.id, p.name, p.history.length]), m.tasks.map(t => [t.id, t.peopleIds])];
async function people(){
  let n = 0, more = 0;
  for (const [what, change] of Object.entries(SCENES)) {
    const whole = await start(), ops = []; for (const k of ['create', 'frontmatter', 'body', 'rename']) { const f = whole.v.writer[k]; whole.v.writer[k] = (p, ...a) => { ops.push([k, p]); return f(p, ...a); }; } change(whole.m); await whole.per.commit(whole.m); const want = texts(whole.v), wantIds = ids(whole.m);
    for (const [k, [op, path]] of ops.entries()) for (const how of HOW) for (const cut of how === '写到一半' ? CUTS : [0]) for (const then of ['马上好了', '一直坏着', '又添了一条']) {
      if (how === '写到一半' && (op === 'rename' || !path.startsWith('人物/'))) continue; const at = `${what}，第 ${k + 1} 步 ${op} ${path} ${how}${how === '写到一半' ? cut : ''}，${then}`, {v, m, per} = await start(); n++;
      const nth = ops.slice(0, k).filter(o => o[0] === op && o[1] === path).length; let seen = 0; const hit = fault(v.writer, v.files, op, p => p === path && seen++ === nth, how, cut); let mend = null, left, was; if (then === '一直坏着') { const f = v.writer[op]; v.writer[op] = async (...a) => { const old = v.files.get(path); try { return await f(...a); } catch (e) { if (!mend) { mend = down(v.writer); was = old; left = v.files.get(path); } throw e; } }; }
      change(m); await per.commit(m).catch(e => assert.match(e.message, /写回失败/)); assert(hit(), at); if (mend) { for (let i = 0; i < 2; i++) await per.commit(m).catch(() => 0); mend(); }
      const p = m.people.find(x => x.name === (what.startsWith('新人物') ? '新人物' : what.includes('改名') ? '新名字' : '老朋友')); if (then === '又添了一条') log(p, '后来添的'); await per.commit(m); assert.equal(await per.commit(m), 0, at + '：写成以后不再写');
      const got = texts(v); if (then === '又添了一条') { const file = Object.keys(got).find(k => got[k].includes('后来添的')); assert.equal(got[file].split('后来添的').length, 2, at); got[file] = got[file].replace(`- ${TODAY} 后来添的\n`, ''); if (what === '新人物没有记录') got[file] = got[file].replace('## 记录\n', ''); p.history = p.history.slice(0, -1); }
      // 盘掉线、当时没看到留下什么的：其实没写、写全了的和一次写成的一样；别的半份不动，新人物、新任务另写一篇，已有的接着写，并说明在哪一篇
      if (then === '一直坏着' && path.startsWith('人物/') && op !== 'rename' && (how !== '写完才报错' || (op === 'frontmatter' && path !== X2)) && left !== was || (then === '一直坏着' && (path === X2 || path === FOLLOW) && ((op === 'create' && how === '写完才报错') || (op === 'frontmatter' && how === '没写')))) {
        more++; assert.deepEqual(per.doubts(true), [path], at);
        if (path !== X2 && path !== FOLLOW) { const end = p.history.at(-1); assert(added(bodyOf(left), got[path]), at + '：留下的一个字不少'); assert(!end || got[path].includes(`\n- ${end.date} ${end.text}\n`), at + '：记录写上了'); assert.deepEqual({...got, [path]: 0}, {...want, [path]: 0}, at); assert.deepEqual(ids(m), wantIds, at); }
        else { const two = path.replace('.md', ' 2.md'), {[path]: note, ...rest} = want; assert.deepEqual(got, {...rest, ...(path === X2 ? {[FOLLOW]: want[FOLLOW].replace('[[新人物]]', '[[新人物 2]]')} : null), [path]: left, [two]: note}, at); assert.deepEqual(ids(m), JSON.parse(JSON.stringify(wantIds).replaceAll(path, two).replace('"新人物"', path === X2 ? '"新人物 2"' : '"新人物"')), at); }
      } else { assert.deepEqual(per.doubts(), [], at); assert.deepEqual(got, want, at + '：和一次写成的一样'); assert.deepEqual(ids(m), wantIds, at); }
    }
  }
  console.log(`✓ 人物的记录：新人物、已有人物、改名，${n} 种失败，重试以后 ${n - more} 种和一次写成的一样，没有写出两遍、没有半行；${more} 种（盘掉线、没看到留下什么）半份不动，并说明在哪一篇`);
}
async function peopleUndo(){
  // 没写成以后又撤销：记录写进去了的去掉，写了一半的放回原样；新人物撤销了，笔记进回收站
  for (const how of HOW) for (const [op, path] of [['body', X], ['create', '任务/跟进.md']]) { if (how === '写到一半' && op === 'create') continue; const {v, m, per} = await start(); fault(v.writer, v.files, op, mine(path), how); const p = who(m), was = p.history; log(p, '见面'); task(m, '跟进'); await per.commit(m).catch(() => 0); p.history = was; await per.commit(m); assert.equal(v.files.get(X), XT, `${path} ${how}，撤销以后`); }
  { const {v, m, per} = await start(); fault(v.writer, v.files, 'body', mine(X), '写到一半'); const edit = v.writer.edit; let n = 0; v.writer.edit = async (...a) => { if (++n === 2) throw new Error('EBUSY'); return edit(...a); }; const p = who(m), was = p.history; log(p, '见面'); await assert.rejects(per.commit(m)); assert.notEqual(v.files.get(X), XT); p.history = was; await per.commit(m); assert.equal(v.files.get(X), XT, '当场放不回去的，下次放回'); }
  { const {v, m, per} = await start(); m.people.push({id: 'person-1', name: '新人物', initial: '新', cadence: 0, history: [history('电话')]}); task(m, '跟进'); fault(v.writer, v.files, 'create', mine('任务/跟进.md'), '没写'); await assert.rejects(per.commit(m)); const p = m.people.pop(); (m.trash ??= new Set()).add(p.id); await per.commit(m); assert(!v.files.has('人物/新人物.md')); }
  // 没写成以后、重试以前，笔记被人接着写了：他写的留着，记录还是只有一条
  for (const [op, how] of [['create', '没写'], ['frontmatter', '写完才报错']]) { const {v, m, per} = await start(); fault(v.writer, v.files, op, mine('任务/跟进.md'), how); m.people.push({id: 'person-1', name: '新人物', initial: '新', cadence: 0, history: [history('电话')]}); task(m, '跟进'); await assert.rejects(per.commit(m)); v.files.set('人物/新人物.md', v.files.get('人物/新人物.md') + '\n## 我写的\n一段\n'); await per.commit(m); assert.equal(v.files.get('人物/新人物.md'), `---\ninitial: 新\n---\n## 记录\n- ${TODAY} 电话\n\n## 我写的\n一段\n`); }
  console.log('✓ 人物的记录：没写成以后撤销、被人接着写，都对');
}

// —— 只动自己亲眼看到的那半份：当时没读出来的、现在读不出来的、后来变过的都不碰，换个名字另写，并说明哪里可能留着半份 ——
const X2 = '人物/新人物.md', BUY = '任务/买票.md', FOLLOW = '任务/跟进.md', WHERE = path => new RegExp(`「${path}」可能只写了一半`);
/** 对 path 做 op 时先跑 leave（留下点什么），同时盘就掉线；返回的函数让盘好起来 */
function drop(w, op, path, leave){ const f = w[op]; let mend = null; w[op] = async (p, ...a) => { if (mend || p !== path) return f(p, ...a); await leave(f, p, ...a); mend = down(w); throw new Error('盘掉线了'); }; return () => { assert(mend, '确实掉过线'); mend(); w[op] = f; }; }
/** 写全了，同时盘掉线、没看到；盘上其实是 left。返回的函数让盘好起来 */
const lands = (w, files, op, path, left) => drop(w, op, path, async (f, q, ...a) => { await f(q, ...a); if (left !== undefined) files.set(q, left); });
const newPerson = (m, name = '新人物') => { m.people.push({id: 'person-1', name, initial: '新', cadence: 7, history: [history('电话')]}); }, PERSON = `---\ninitial: 新\ncadence: 7\n---\n## 记录\n- ${TODAY} 电话\n`;
async function careful(){
  const trashed = w => { const f = w.trash, out = []; w.trash = async p => { out.push(p); return f(p); }; return out; };
  // 写属性时盘掉线，没看到留下了什么；后来使用者自己把那一篇填好了：再存别的，不碰它（任务、项目只有属性没有正文，想法改过属性）
  for (const [type, text, path, his] of [['task', '买票', BUY, '---\nstatus: open\npriority: high\nnote: 我填的\n---\n'], ['project', '搬家', '项目/搬家.md', '---\nstatus: active\n---\n'], ['idea', '忽然想到', '想法/忽然想到.md', '---\nstage: mature\ntags:\n  - 我加的\n---\n忽然想到\n'], ['idea', '忽然想到', '想法/忽然想到.md', '---\nstage: seed\n---\n']]) {
    const p = await page(), gone = trashed(p.w), mend = drop(p.w, 'frontmatter', path, (f, q) => { p.files.set(q, '---\nst'); }); await p.save(type, text); assert.match(p.note(), WHERE(path)); mend(); p.files.set(path, his);
    p.put('别的一件事'); p.enter(); await p.done(); assert.equal(p.files.get(path), his, `${path}：使用者填好的不动`); assert.deepEqual(gone, []); assert.deepEqual(p.bar(), [path]); assert.equal(p.input().value, ''); p.click('[data-doubt-known]'); await p.save(type, '第三件'); assert.deepEqual(p.bar(), [], '点过「知道了」就不再说'); await p.close(); }
  // 当时看到了、收不走，后来使用者写了东西，再看时又读不出来：不移走
  for (const his of ['---\nstatus: open\n---\n我写的\n', null]) { const p = await page(), trash = p.w.trash, edit = p.w.edit; fault(p.w, p.files, 'frontmatter', mine(BUY), '写到一半'); p.w.trash = async () => { throw new Error('EBUSY'); }; await p.save('task', '买票'); const was = p.files.get(BUY); if (his) p.files.set(BUY, his); p.w.trash = trash; const gone = trashed(p.w);
    p.w.edit = async (q, fn) => { if (q === BUY) throw new Error('读不出来'); return edit(q, fn); }; p.enter(); await p.done(); assert.equal(p.files.get(BUY), his ?? was, '读不出来就不碰'); assert.deepEqual(gone, []); assert.equal(p.files.get('任务/买票 2.md'), '---\nstatus: open\npriority: medium\n---\n', '另写一篇'); assert.deepEqual(p.bar(), [BUY]);
    p.w.edit = edit; await p.save('task', '别的'); assert.equal(p.files.get(BUY), his ?? undefined, '又读得出来了：还是那半份才收走'); await p.close(); }
  // 已有人物写属性时盘掉线、其实没写进去，后来使用者删掉最后一行记录：不写回去
  for (const his of [XT.replace('- 2026-01-01 旧记录\n  手写的补充\n', ''), XT.replace('\n## 其他\n尾巴\n', '')]) { const {v, m, per} = await start(), mend = drop(v.writer, 'frontmatter', X, () => {}); who(m).cadence = 14; await assert.rejects(per.commit(m)); mend(); v.files.set(X, his); await per.commit(m); assert.equal(v.files.get(X), his.replace('initial: 老\n', 'initial: 老\ncadence: 14\n')); }
  // 新人物的属性其实写全了，盘又断了一下：恢复后头一次重试就成，还是那一篇，记录只有一条；重试以前又添了一条、改了频率也对
  for (const then of ['', '添一条', '改频率', '撤掉']) { const {v, m, per} = await start(), mend = drop(v.writer, 'frontmatter', X2, (f, ...a) => f(...a)); newPerson(m); await assert.rejects(per.commit(m)); mend(); const p = m.people.at(-1); if (then === '添一条') log(p, '见面'); if (then === '改频率') p.cadence = 0; if (then === '撤掉') { m.people.pop(); (m.trash ??= new Set()).add(p.id); }
    await per.commit(m); assert.equal(v.files.get(X2), {'': PERSON, 添一条: PERSON + `- ${TODAY} 见面\n`, 改频率: PERSON.replace('cadence: 7\n', ''), 撤掉: undefined}[then], then); assert.equal([...v.files.keys()].filter(k => k.startsWith('人物/新人物')).length, then === '撤掉' ? 0 : 1); assert.equal(await per.commit(m), 0); }
  // 记录其实写进去了，盘同时断了：恢复后不再写一遍；重试以前又添了一条、撤掉了也对
  for (const then of ['', '添一条', '撤掉']) { const {v, m, per} = await start(), mend = drop(v.writer, 'body', X, (f, ...a) => f(...a)), p = who(m), was = p.history; log(p, '见面'); await assert.rejects(per.commit(m)); mend(); if (then === '添一条') log(p, '后来添的'); if (then === '撤掉') p.history = was; await per.commit(m); const one = XT.replace('  手写的补充\n', `  手写的补充\n- ${TODAY} 见面\n`); assert.equal(v.files.get(X), {'': one, 添一条: one.replace('见面\n', `见面\n- ${TODAY} 后来添的\n`), 撤掉: XT}[then], then); }
  // 新人物建好了空笔记、属性没写成，不新建了：不留空笔记。那一篇已经有别的内容、读不出来的都留着
  for (const [his, want] of [[null, undefined], ['我写的\n', '我写的\n']]) { const {v, m, per} = await start(), trash = v.writer.trash; fault(v.writer, v.files, 'frontmatter', mine(X2), '没写'); if (his) v.writer.trash = async () => { throw new Error('EBUSY'); }; newPerson(m); await assert.rejects(per.commit(m)); if (his) v.files.set(X2, his); v.writer.trash = trash; m.people.pop(); await per.commit(m); assert.equal(v.files.get(X2), want); }
  { const {v, m, per} = await start(), trash = v.writer.trash; fault(v.writer, v.files, 'frontmatter', mine(X2), '没写'); newPerson(m); await assert.rejects(per.commit(m)); m.people.pop(); v.writer.trash = async () => { throw new Error('EBUSY'); }; await assert.rejects(per.commit(m), /写回失败：人物\/新人物\.md/, '收不走要说'); v.writer.trash = trash; await per.commit(m); assert(!v.files.has(X2)); }
  // 新人物只写了一半、没看到：那半份不碰，记录和属性都写进另一篇，任务里的链接指向它，并说明哪里可能留着半份；盘一直不好时编号退回去，好了还认得
  for (const again of [0, 2]) for (const [left, clean] of [['---\nini', false], [null, true]]) { const {v, m, per} = await start(), mend = drop(v.writer, 'frontmatter', X2, (f, p, ...a) => left === null ? f(p, ...a) : void v.files.set(p, left)); newPerson(m); task(m, '跟进', ['person-1']); await assert.rejects(per.commit(m)); assert.deepEqual(per.doubts(), [X2]); for (let i = 0; i < again; i++) await assert.rejects(per.commit(m)); mend(); await per.commit(m);
    const at = clean ? X2 : '人物/新人物 2.md'; assert.equal(v.files.get(at), PERSON); assert.equal(v.files.get(X2), clean ? PERSON : left); assert.deepEqual([m.people.at(-1).id, m.tasks.at(-1).peopleIds], [at, [at]]); assert.deepEqual(per.doubts(true), clean ? [] : [X2]); assert.deepEqual(per.doubts(), []); assert.equal(await per.commit(m), 0); }
  // 日记上次写了一半、放不回去，又被人改过，再写又写到一半：放回去的是别人改过的样子，不是更早的
  { const p = await page([[DAY, OLD]]), body = p.w.body, edit = p.w.edit; fault(p.w, p.files, 'body', mine(DAY), '写到一半'); let looks = 0; p.w.edit = async (...a) => { if (a[0] === DAY && ++looks > 1) throw new Error('EBUSY'); return edit(...a); }; await p.save('gratitude', '甲'); p.files.set(DAY, '同步来的\n'); let first = true; p.w.edit = async (...a) => { if (a[0] === DAY && first) { first = false; throw new Error('EBUSY'); } return edit(...a); }; p.w.body = body; fault(p.w, p.files, 'body', mine(DAY), '写到一半', .7); p.enter(); await p.done(); assert.equal(p.files.get(DAY), '同步来的\n'); await p.close(); }
  // 刚要新建，同名的一篇（带属性块或纯文本无属性块）正好同步进来（即使 create 静默返回）：不写它，也不移走；再存换个名字（G1 A3b）
  for (const his of ['---\nstatus: done\n---\n同步来的\n', '用户刚从手机同步进来的纯文本笔记\n绝不能被覆盖！\n']) for (const how of ['写得成', '写不成']) { const p = await page(), create = p.w.create, gone = trashed(p.w); p.w.create = async (q, t) => { if (q === BUY) p.files.set(q, his); return create(q, t); }; if (how === '写不成') fault(p.w, p.files, 'frontmatter', mine(BUY), '没写'); await p.save('task', '买票'); assert.equal(p.files.get(BUY), his, '用户笔记逐字保留'); assert.deepEqual(gone, []); assert.equal(p.input().value, '买票'); p.enter(); await p.done(); assert.equal(p.files.get(BUY), his, '重试后用户笔记仍逐字保留'); assert(p.files.has('任务/买票 2.md')); await p.close(); }
  // 已经算好了要写什么、还没写进去就断了：和没写一样，不说可能只写了一半
  { const p = await page([[DAY, OLD]]), mend = drop(p.w, 'body', DAY, (f, q, fn) => { fn(OLD); }); await p.save('gratitude', '甲'); mend(); p.enter(); await p.done(); assert.equal(p.files.get(DAY), OLD + '\n## 感恩\n- 甲\n'); assert.deepEqual(p.bar(), []); await p.close(); }
  { const {v, m, per} = await start(), mend = drop(v.writer, 'frontmatter', X, (f, q, fn) => { fn({initial: '老'}); }); who(m).cadence = 14; await assert.rejects(per.commit(m)); mend(); await per.commit(m); assert.deepEqual(per.doubts(), []); assert.equal(v.files.get(X), XT.replace('initial: 老\n', 'initial: 老\ncadence: 14\n')); }
  // 新人物的空笔记留着等重试，这时使用者在里面写了东西：不往里写，另写一篇
  { const {v, m, per} = await start(); fault(v.writer, v.files, 'frontmatter', mine(X2), '没写'); newPerson(m); await assert.rejects(per.commit(m)); v.files.set(X2, '我写的\n'); await per.commit(m); assert.equal(v.files.get(X2), '我写的\n'); assert.equal(v.files.get('人物/新人物 2.md'), PERSON); }
  // 放不回去、但还能接着写：从动笔前的样子写起，不留半行
  { const p = await page([[DAY, OLD]]), edit = p.w.edit; fault(p.w, p.files, 'body', mine(DAY), '写到一半'); p.w.edit = (q, fn) => edit(q, s => { fn(s); throw new Error('EBUSY'); }); await p.save('gratitude', '甲'); assert.notEqual(p.files.get(DAY), OLD); p.enter(); await p.done(); assert.equal(p.files.get(DAY), OLD + '\n## 感恩\n- 甲\n'); await p.close(); }
  // 新日记写了一半、一直收不走，改了字再存又没写成：那半份还认得，不说可能只写了一半；最后只有改过的那一句
  { const p = await page(), trash = p.w.trash, body = p.w.body; fault(p.w, p.files, 'body', mine(DAY), '写到一半', .97); p.w.trash = async () => { throw new Error('EBUSY'); }; await p.save('gratitude', '甲'); assert(p.files.has(DAY)); p.w.body = async (q, fn) => { fn(p.files.get(q)); throw new Error('磁盘满了'); }; p.put('乙'); p.enter(); await p.done(); assert.doesNotMatch(p.note(), /一半/); p.w.body = body; p.w.trash = trash; p.enter(); await p.done(); assert.equal(p.files.get(DAY), `${BLANK}\n## 感恩\n- 乙\n`); await p.close(); }
  // 放回去的时候又写坏了（磁盘还是满的）：记得新留下的样子，磁盘好了照样放得回去；连新留下的也没看到，就不碰
  for (const seen of [true, false]) { const p = await page([[DAY, OLD]]), edit = p.w.edit; fault(p.w, p.files, 'body', mine(DAY), '写到一半'); let bad = true, blind = false; p.w.edit = async (q, fn) => { if (blind) throw new Error('读不出来'); if (!bad || q !== DAY) return edit(q, fn); fn(p.files.get(q)); p.files.set(q, '---\nmo'); bad = false; blind = !seen; throw new Error('磁盘满了'); };
    await p.save('gratitude', '甲'); assert.equal(p.files.get(DAY), '---\nmo'); blind = false; p.enter(); await p.done(); assert.equal(p.files.get(DAY), seen ? OLD + '\n## 感恩\n- 甲\n' : '---\nmo\n\n## 感恩\n- 甲\n'); assert.deepEqual(p.bar(), seen ? [] : [DAY]); await p.close(); }
  // 其实写全了、盘同时断了：框里没动过，过了午夜再按回车，还是只有第一次那一份；改了字再存，两条都在，并说明上次那条在哪一篇。
  // 带时刻的任务，拼出来的全文和写入接口的写法不同（时刻加不加引号），证明不了写全，另写一篇并说明：宁可多一份
  for (const [type, text, op, path] of [['note', '喝水', 'body', DAY], ['idea', '忽然想到 #灵感', 'frontmatter', '想法/忽然想到.md'], ['task', '约看房 明天下午3点 !高 #搬家 @阿青 每周三 #出行', 'frontmatter', '任务/约看房.md']]) for (const next of [text, '别的一句']) {
    const p = await page([['人物/阿青.md', BLANK], ['项目/搬家.md', BLANK]]), clock = p.view.plugin.clock; if (type === 'task') await p.view.plugin.index.build(); const mend = drop(p.w, op, path, (f, ...a) => f(...a)); await p.save(type, text); mend(); const whole = p.files.get(path), size = p.files.size;
    p.view.plugin.clock = () => ({...clock(), date: '2031-01-02', time: '00:01', now: new Date(2031, 0, 2, 0, 1, 9)}); if (next !== text) p.put(next); p.enter(); await p.done(); const once = next === text && type !== 'task'; assert.equal(p.files.get(path), whole, '第一次写的不动'); assert.equal(p.files.size, size + +!once); assert.equal(p.input().value, ''); assert.deepEqual(p.bar(), once ? [] : [path]); if (next === text && type === 'task') for (const part of ['time: 15:00', '[[搬家]]', '[[阿青]]', '- 出行']) assert(whole.includes(part), part); await p.close(); }
  // 复审的反例 R2-F1、F2：清空最后一个属性时写成了 0 字节、只剩正文、原样但少了最后的换行；项目笔记多一个属性又没有结尾的换行。都不算写成
  for (const [path, was, left, want] of [['人物/林.md', '---\ncadence: 7\n---\n', '', BLANK], ['人物/林.md', '---\ncadence: 7\n---\n重要背景\n', '重要背景\n', BLANK + '重要背景\n'], ['人物/林.md', '---\ninitial: 小\ncadence: 7\n---\n', '---\ninitial: 小\ncadence: 7\n---', '---\ninitial: 小\n---\n']]) { const {v, m, per} = await start([[path, was]]), mend = lands(v.writer, v.files, 'frontmatter', path, left); m.people.find(p => p.id === path).cadence = 0; await assert.rejects(per.commit(m)); mend(); assert.equal(await per.commit(m), 1); assert.equal(v.files.get(path), want); assert.deepEqual(per.doubts(true), [path]); }
  { const left = '---\nstatus: planned\ndue: 2026-12-31\n---', p = await page(), mend = lands(p.w, p.files, 'frontmatter', '项目/搬家.md', left); await p.save('project', '搬家'); mend(); p.enter(); await p.done(); assert.equal(p.files.get('项目/搬家.md'), left); assert.equal(p.files.get('项目/搬家 2.md'), '---\nstatus: planned\n---\n'); assert.deepEqual(p.bar(), ['项目/搬家.md']); await p.close(); }
  // 已有人物的属性其实写进去了、没看到，这时又改回原样或者再改：最后是使用者要的那个
  for (const [to, line] of [[0, ''], [21, 'cadence: 21\n']]) { const {v, m, per} = await start(), mend = lands(v.writer, v.files, 'frontmatter', X); who(m).cadence = 14; await assert.rejects(per.commit(m)); mend(); who(m).cadence = to; await per.commit(m); assert.equal(v.files.get(X), XT.replace('initial: 老\n', 'initial: 老\n' + line)); assert.deepEqual(per.doubts(true), [X]); assert.equal(await per.commit(m), 0); }
  // 同上，改回原样的同时又改了名：说不准的记录跟着新名字走，不管那一刻读不读得出来；最后是使用者要的那个，说明的也是新名字
  for (const blind of [false, true]) { const {v, m, per} = await start(), mend = lands(v.writer, v.files, 'frontmatter', X), to = '人物/老林改.md', edit = v.writer.edit; who(m).cadence = 14; await assert.rejects(per.commit(m)); mend(); who(m).cadence = 0; who(m).name = '老林改'; if (blind) v.writer.edit = async () => { throw new Error('读不出来'); }; await per.commit(m); v.writer.edit = edit; assert(!v.files.has(X)); assert.equal(v.files.get(to), XT, '读不出来时也照模型再写一遍'); assert.deepEqual(per.doubts(true), [to]); assert.equal(await per.commit(m), 0); assert.equal(v.files.get(to), XT); }
  // 新任务也一样：属性写好了、正文没写成，又改了优先级，写进去了没看到，再改回来
  for (const blind of [false, true]) { const {v, m, per} = await start(), edit = v.writer.edit; task(m, '买票', []); const t = m.tasks.at(-1); t.markdown = '带身份证'; const body = v.writer.body; v.writer.body = async () => { throw new Error('磁盘满了'); }; await assert.rejects(per.commit(m)); const mend = lands(v.writer, v.files, 'frontmatter', BUY); t.priority = 'low'; await assert.rejects(per.commit(m)); mend(); v.writer.body = body; assert.match(v.files.get(BUY), /low/); t.priority = 'medium'; if (blind) v.writer.edit = async () => { throw new Error('读不出来'); };
    await per.commit(m); v.writer.edit = edit; const want = '---\nstatus: open\npriority: medium\n---\n带身份证\n'; assert.equal(v.files.get(t.id), want); assert.equal(t.id, blind ? BUY : '任务/买票 2.md'); assert.deepEqual(per.doubts(true), blind ? [] : [BUY]); assert.equal(await per.commit(m), 0); assert.equal(v.files.get(t.id), want); }
  // 上次没看到的日记，这次一开始还是看不了、写的时候又写得进：两条都在，照样说明在哪一篇；连着两次都没看到也一样
  for (const twice of [false, true]) { const p = await page([[DAY, OLD]]), edit = p.w.edit, body = p.w.body; let bad = true; p.w.edit = async (...a) => { if (bad) throw new Error('读不出来'); return edit(...a); }; p.w.body = async (...a) => { await body(...a); if (bad) throw new Error('磁盘满了'); }; await p.save('gratitude', '甲'); p.put('乙'); if (twice) { p.enter(); await p.done(); bad = false; } else p.w.body = body; p.enter(); await p.done();
    assert.equal(p.files.get(DAY), OLD + '\n## 感恩\n- 甲\n- 乙\n'); assert.deepEqual(p.bar(), [DAY]); assert.equal(p.input().value, ''); await p.close(); }
  // 上次其实没写进去，这次一开始看不了、写的时候才看到：和动笔前一样，不用提示
  { const p = await page([[DAY, OLD]]), {edit, body} = p.w; p.w.edit = async () => { throw new Error('读不出来'); }; p.w.body = async (q, fn) => { fn(p.files.get(q)); throw new Error('磁盘满了'); }; await p.save('gratitude', '甲'); assert.equal(p.files.get(DAY), OLD); p.w.body = body; p.enter(); await p.done(); assert.equal(p.files.get(DAY), OLD + '\n## 感恩\n- 甲\n'); assert.deepEqual(p.bar(), []); p.w.edit = edit; await p.close(); }
  // 新人物的属性一直写不成：回收站里不会攒下一堆空笔记
  { const {v, m, per} = await start(), f = v.writer.frontmatter, gone = trashed(v.writer); v.writer.frontmatter = async (p, ...a) => { if (p === X2) throw new Error('磁盘满了'); return f(p, ...a); }; newPerson(m); for (let i = 0; i < 5; i++) await assert.rejects(per.commit(m)); assert.deepEqual(gone, []); v.writer.frontmatter = f; await per.commit(m); assert.equal(v.files.get(X2), PERSON); }
  console.log('✓ 说不准的笔记：没看到的、读不出来的、改过的都不移走也不盖掉，另写一篇并说明哪里可能留着半份；其实写全了的不再写一遍');
}

// —— 过后读到的，只有和要写的逐字节相同才算写成：每一种写入都在每个字节上截断一遍，再试少了、多了、换了样子的 ——
/** 一批情况全跑完再报：哪几种没通过、一共几种 */
function tally(){ const bad = []; let n = 0; return {async run(at, f) { n++; await f(at).catch(e => { bad.push(`${at}：${e.message.split('\n')[0]}`); }); }, done() { assert(!bad.length, `${n} 种里 ${bad.length} 种没通过：\n${bad.slice(0, 40).join('\n')}`); return n; }}; }
async function whole(){
  const all = tally();
  for (const [type, text, path, want, old] of CASES) {
    const seed = old === undefined ? [] : [[path, old]], op = path === DAY ? 'body' : 'frontmatter', from = path === DAY ? old ?? BLANK : undefined, before = [...seed];
    for (const left of shapes(want)) await all.run(`${type}${old === undefined ? '' : '（已有日记）'}，盘上是 ${JSON.stringify(left)}`, async at => { const p = await strip(before), size = p.files.size + +(old === undefined), mend = lands(p.w, p.files, op, path, left); await p.save(type, text); assert.equal(p.input().value, text, at); mend(); const writes = p.v.writes.length; p.enter(); await p.done(); assert.equal(p.input().value, '', at);
      if (left === want) { assert.equal(p.files.get(path), want, at); assert(!p.v.writes.slice(writes).some(x => x[0] !== 'edit'), at + '：写全了的不再写'); }
      else if (left === from) assert.equal(p.files.get(path), want, at); else if (op === 'body') { assert(added(left, p.files.get(path)) && p.files.get(path).replaceAll('\r\n', '\n').startsWith(left.replaceAll('\r\n', '\n').trimEnd().slice(0, 9)), at + '：只添不删'); assert(p.files.get(path).split(/\r?\n/).filter(l => l.endsWith(text)).length >= 1, at + '：这一行写上了'); assert(p.v.writes.slice(writes).some(x => x[0] === 'body'), at + '：又写了一次'); }
      else { assert.equal(p.files.get(path), left, at + '：不碰'); assert.equal(p.files.get(path.replace('.md', ' 2.md')), want, at + '：另写一篇'); }
      assert.deepEqual(p.bar(), left === want || left === from ? [] : [path], at); assert.equal(p.files.size, size + +(op !== 'body' && left !== want), at); await p.close(); });
  }
  // 人物：新人物的属性、记录；已有人物改属性、加记录、清空最后一个属性。已有笔记的属性证明不了写全没有，一律再写一次，并说明在哪一篇
  const ONE = '人物/林.md', PEOPLE = [['新人物的属性', X2, undefined, 'frontmatter', m => newPerson(m)], ['新人物的记录', X2, undefined, 'body', m => newPerson(m)], ['改频率', X, XT, 'frontmatter', m => { who(m).cadence = 14; }], ['改频率（CRLF）', X, XT.replaceAll('\n', '\r\n'), 'frontmatter', m => { who(m).cadence = 14; }], ['加记录', X, XT, 'body', m => log(who(m), '见面')], ['加记录（CRLF）', X, XT.replaceAll('\n', '\r\n'), 'body', m => log(who(m), '见面')],
    ...['', '重要背景\n\n## 记录\n- 2026-01-01 电话\n'].map(b => ['清空最后一个属性', ONE, '---\ncadence: 7\n---\n' + b, 'frontmatter', m => { m.people.find(p => p.name === '林').cadence = 0; }]), ['清空一个属性，还剩一个', ONE, '---\ninitial: 小\ncadence: 7\n---\n', 'frontmatter', m => { m.people.find(p => p.name === '林').cadence = 0; }]];
  for (const [what, path, old, op, change] of PEOPLE) {
    const seed = old === undefined ? [] : [[path, old]], fresh = path === X2, full = await start(seed); let from = old; if (fresh) { const f = full.v.writer.body; full.v.writer.body = (q, ...a) => { from = full.v.files.get(q); return f(q, ...a); }; } change(full.m); await full.per.commit(full.m); const want = full.v.files.get(path), half = op === 'frontmatter' && fresh ? from : want; if (op === 'frontmatter' && fresh) from = undefined;
    for (const left of shapes(half)) await all.run(`${what}，盘上是 ${JSON.stringify(left)}`, async at => { const {v, m, per} = await start(seed), size = v.files.size, mend = lands(v.writer, v.files, op, path, left); change(m); await assert.rejects(per.commit(m), /写回失败/); mend(); const writes = v.writes.length; await per.commit(m); const now = v.files.get(path), again = v.writes.slice(writes).some(x => x[0] === op && x[1] === path), doubts = per.doubts(true), proof = left === half && (fresh || op === 'body');
      if (proof || left === from) { assert.equal(now, want, at); assert.deepEqual(doubts, [], at); assert.equal(again, !proof, at); }
      else { assert.deepEqual(doubts, [path], at); if (fresh) { assert.equal(now, left, at + '：不碰'); assert.equal(v.files.get('人物/新人物 2.md'), want, at + '：另写一篇'); } else { assert(again, at + '：又写了一次'); if (left === half) assert.equal(now, want, at); } }
      assert.equal(v.files.size, size + (fresh ? 1 + +(!proof && left !== from) : 0), at); assert.equal(await per.commit(m), 0, at); });
  }
  console.log(`✓ 过后读到的：六种记一笔、新日记和旧日记、新人物、已有人物改属性、加记录、清空属性，在每个字节上截断，再试少一行、多一个属性、只剩正文、换行不同，共 ${all.done()} 种，只有逐字节相同才算写成`);
}

// —— “同一句不再写一遍”只管框里没动过的那次重试 ——
async function again(){
  const lines = (p, text) => [...p.files.values()].join('\n').split(/\r?\n/).filter(l => l.endsWith(text)).length, copies = (p, path, text) => path === DAY ? lines(p, text) : [...p.files].filter(([k]) => k.startsWith(path.slice(0, -3))).length;
  const HANDS = {
    '接着按回车': null, '盘还没好，多按了几次': null,
    '改了字又改回来': (p, t, s) => { p.put(s + '了'); p.put(s); }, '清空了重打': (p, t, s) => { p.put(''); p.put(s); }, '换了类别又换回来': (p, t) => { p.pick(t === 'idea' ? 'task' : 'idea'); p.pick(t); },
    '收起纸条再打开': p => { p.key(p.input(), 'Escape'); p.click('#capture-toggle'); }, '点羽毛笔收起再打开': p => { p.click('#capture-toggle'); p.click('#capture-toggle'); },
    '中间存成了别的': async (p, t, s) => { await p.save(t === 'project' ? 'idea' : 'project', '别的'); p.write(t, s); },
    '中间存别的又没存上，关掉': async (p, t, s) => { fault(p.w, p.files, t === 'project' ? 'frontmatter' : 'create', q => /别的/.test(q), '没写'); await p.save(t === 'project' ? 'task' : 'project', '别的'); assert.match(p.note(), /磁盘满了/); p.put(''); p.key(p.input(), 'Escape'); p.write(t, s); },
    '清空、关掉，再记': (p, t, s) => { p.put(''); p.key(p.input(), 'Escape'); p.write(t, s); },
  };
  const all = tally();
  for (const [type, text, path] of CASES.slice(0, 6)) for (const [how, hand] of Object.entries(HANDS)) for (const [when, date, time] of [['马上', TODAY, NOW], ['一小时后', TODAY, '23:10'], ['第二天', '2031-01-02', '00:01']]) {
    await all.run(`${type}，${how}，${when}`, async at => { const p = await strip(), clock = p.view.plugin.clock, mend = lands(p.w, p.files, path === DAY ? 'body' : 'frontmatter', path);
    await p.save(type, text); assert.equal(p.input().value, text, at); if (how === '盘还没好，多按了几次') for (let i = 0; i < 2; i++) { p.enter(); await p.done(); } mend(); const first = p.files.get(path);
    if (hand) await hand(p, type, text); p.view.plugin.clock = () => ({...clock(), date, time}); p.enter(); await p.done(); assert.equal(p.input().value, '', at);
    assert.equal(copies(p, path, text), hand ? 2 : 1, at + (hand ? '：新写的一条要真的写进去' : '：同一次重试只有一份')); assert(path === DAY ? p.files.get(path).startsWith(first.trimEnd()) : p.files.get(path) === first, at + '：第一次写的还在');
    if (hand && path === DAY && type === 'note') assert(p.files.get(`日记/${date}.md`).includes(`- ${time} ${text}\n`), at + '：记的是新的时刻');
    assert.deepEqual(p.bar(), hand ? [path] : [], at + (hand ? '：说明上次那条在哪一篇' : '：弄清楚了就撤下来')); await p.close(); });
  }
  const n = all.done();
  // 没写成时就列在提醒条上，清空、关掉以后还在
  for (const hand of [p => p.put(''), p => p.key(p.input(), 'Escape'), p => p.click('#capture-toggle')]) { const p = await page(); lands(p.w, p.files, 'body', DAY, BLANK + '\n## 随'); await p.save('note', '喝水'); assert.match(p.note(), WHERE(DAY)); assert.deepEqual(p.bar(), [DAY]); hand(p); assert.equal(p.note() && p.input().value, p.input().value); assert.deepEqual(p.bar(), [DAY]); assert.equal(p.said(), ''); await p.close(); }
  // 框里的字被别的代码换掉、没有输入事件；写成以后从别处又填进同一句：都照样写
  { const p = await strip(), mend = lands(p.w, p.files, 'frontmatter', BUY); await p.save('task', '买票'); mend(); p.input().value = '寄信'; p.enter(); await p.done(); assert.equal(p.files.get('任务/寄信.md'), '---\nstatus: open\npriority: medium\n---\n', '换掉的那一句写进去了'); assert.deepEqual(p.bar(), [BUY]); await p.close(); }
  { const p = await strip(), mend = lands(p.w, p.files, 'frontmatter', BUY); await p.save('task', '买票'); mend(); p.enter(); await p.done(); assert.equal(copies(p, BUY), 1); p.c.openWith('买票'); p.enter(); await p.done(); assert.equal(copies(p, BUY), 2, '写成以后又填同一句，再写一篇'); await p.close(); }
  // 正在写的时候收起纸条：没写成会再打开，字没动过，还是同一次重试
  { const p = await strip(), mend = lands(p.w, p.files, 'frontmatter', BUY); p.write('task', '买票'); p.enter(); p.click('#capture-toggle'); await p.done(); assert(p.c.open); assert.equal(p.input().value, '买票'); mend(); p.enter(); await p.done(); assert.equal(copies(p, BUY), 1, '只有一份'); await p.close(); }
  // 连着两次都写全了、都没看到：第三次不再写，说明多出来的一篇在哪里
  { const p = await strip(), {edit, frontmatter} = p.w; p.w.edit = async () => { throw new Error('读不出来'); }; p.w.frontmatter = async (...a) => { await frontmatter(...a); throw new Error('磁盘满了'); }; await p.save('task', '买票'); p.enter(); await p.done(); Object.assign(p.w, {edit, frontmatter}); p.enter(); await p.done(); assert.equal(p.input().value, ''); assert.equal(copies(p, BUY), 2); assert.deepEqual(p.bar(), ['任务/买票 2.md']); await p.close(); }
  // 人物：没写成的那次其实写全了；撤掉以后过一阵又记同一句、又建同名的人，都真的写进去
  { const {v, m, per} = await start(), mend = lands(v.writer, v.files, 'body', X), p = who(m), was = p.history; log(p, '见面'); await assert.rejects(per.commit(m)); mend(); p.history = was; await per.commit(m); assert.equal(v.files.get(X), XT); log(p, '见面'); await per.commit(m); assert.equal(v.files.get(X).split('见面').length, 2); log(p, '见面'); await per.commit(m); assert.equal(v.files.get(X).split('见面').length, 3); }
  { const {v, m, per} = await start(), mend = lands(v.writer, v.files, 'body', X), p = who(m); log(p, '见面'); await assert.rejects(per.commit(m)); mend(); log(p, '见面'); await per.commit(m); assert.equal(v.files.get(X).split('见面').length, 3, '重试以前又记了同一句：两条都在'); }
  for (const op of ['frontmatter', 'body']) { const {v, m, per} = await start(), mend = lands(v.writer, v.files, op, X2); newPerson(m); await assert.rejects(per.commit(m)); mend(); const old = m.people.pop(); (m.trash ??= new Set()).add(old.id); newPerson(m); m.people.at(-1).id = 'person-2'; await per.commit(m); const left = [...v.files].filter(([k]) => k.startsWith('人物/新人物')); assert(left.some(([k, t]) => k === m.people.at(-1).id && t === PERSON), `撤掉又新建同名的：${op} ${JSON.stringify(left)}`); assert.equal(await per.commit(m), 0); }
  console.log(`✓ 同一句：六种记一笔，${Object.keys(HANDS).length} 种做法，马上、一小时后、第二天，共 ${n} 种；框里没动过的重试只有一份，别的都真的写进去，并说明上次那条在哪一篇；人物的记录也对`);
}

// —— 想法页的两处小修 ——
async function ideas(){
  // R3-S1：只有附件的一条没写成，打几个字又删空，草稿还在
  const PIC = '![[想法/flomo/附件/a.png]]', p = await open({live: true}); p.breaks('create'); const el = p.$('#idea-input'); el.value = PIC; p.fire(el, 'input'); p.key(el, 'Enter'); await p.lower.settle(); const c = p.all('.idea-card').find(x => p.d.ideas.find(i => i.id === x.dataset.ideaCard)?.body === PIC); p.click(c, '[data-action="idea-edit"]'); for (let i = 0; i < 200 && !p.text(); i++) await sleep(5);
  p.type('字'); p.type(''); assert.deepEqual([...p.drafts.all().values()].map(x => x.tail), [PIC], '附件还在草稿里'); await p.close(); const q = await open({...p.snap(), live: true}); assert.equal(q.all('.idea-draft-badge')[0]?.textContent, '1 条没存的修改'); await q.close();
  // R3-S2：两个潮线页开着，闪一下只在自己这一页里停
  const a = await open(); a.d.ui.ideaFlash = '想法/丙.md'; a.view.render(); assert(a.card('想法/丙.md').classList.contains('is-flash')); const b = await open({beside: a}); b.card('想法/丙.md').classList.add('is-flash'); await sleep(1700); assert(!a.card('想法/丙.md').classList.contains('is-flash'), '自己这一页停了'); assert(b.card('想法/丙.md').classList.contains('is-flash'), '别的页不动'); await a.close(); await b.close();
  console.log('✓ 想法页：只剩附件的草稿不误删；闪烁只管自己这一页');
}

// 一组一组排着跑太久：每组一个进程，照样全跑
const PARTS = {capture, captureHands, journal, people, peopleUndo, careful, whole, again, ideas}, only = process.argv[2];
if (only) await quiet(PARTS[only]);
else { const bad = []; await Promise.all(Object.keys(PARTS).map(name => new Promise(done => { let out = ''; const c = spawn(process.execPath, [fileURLToPath(import.meta.url), name]); for (const s of [c.stdout, c.stderr]) s.on('data', x => { out += x; }); c.on('close', code => { if (code || !out.startsWith('✓')) bad.push(name); console.log(out.trimEnd()); done(); }); }))); assert.deepEqual(bad, [], '没通过的'); }
