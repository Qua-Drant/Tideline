// 新建的任务、项目、人物、目标没写成就关掉：内容存在这台设备上，重开时列出来，点「写入」才写，一条只写一份（data/unwritten.ts、ui/unwritten.ts）。
// 每一步写入都试三种失败（没写、写到一半、写完才报错），失败以后才关、还没到自动写回就关，各试一遍；用的是真实的 lower.ts（150 毫秒自动写回、关页面时再写一次）。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {TODAY} from '../tools/sandbox-spec.mjs';
import {doc} from './mini-dom.mjs';
import {splitFm} from '../src/data/frontmatter.ts';
import {memVault} from './mem-vault.mjs';
import {createDoubts, createUnwritten, UNWRITTEN_KEY, open, others, IDEAS, quiet, shapes, sleep} from './idea-page.mjs';
import YAML from 'yaml';

const {createUnwrittenList} = await import('../src/ui/unwritten.ts'), {h} = await import('../src/draw/dom.ts');
const HOW = ['没写', '写到一半', '写完才报错'], WHEN = ['失败以后才关', '还没到自动写回就关'], few = () => new Map([...others.filter(([p]) => /^(项目|目标)/.test(p)), ...Object.entries(IDEAS)]);
const task = (d, title, x = {}) => { const t = {id: 'task-' + d.serial++, title, status: 'open', priority: 'medium', date: null, projectId: null, listId: null, peopleIds: [], tags: [], comments: [], ...x}; d.tasks.push(t); return t; };
const project = (d, title, x = {}) => { const p = {id: 'p-new-' + d.serial++, title, status: 'planned', goalIds: [], peopleIds: [], ideaIds: [], literatureIds: [], stations: [], description: '', ...x}; d.projects.push(p); return p; };
const person = (d, name, x = {}) => { const p = {id: 'person-' + d.serial++, name, initial: name[0], cadence: 0, history: [], ...x}; d.people.push(p); return p; };
const goal = (d, title, x = {}) => { const g = {id: 'goal-' + d.serial++, title, status: 'active', planned: 0, due: null, ...x}; d.goals.push(g); return g; };
/** 四类各一条，能填的都填上；目标的正文不归插件写，没有正文这一步 */
const NEW = {
  任务: {path: '任务/买票.md', ops: ['create', 'frontmatter', 'body'], add: d => task(d, '买票', {priority: 'high', date: TODAY, time: '15:00', remind: '10m', tags: ['出行'], comments: [{date: TODAY, text: '记得带身份证'}], markdown: '带身份证\n\n- [ ] 查车次'})},
  项目: {path: '项目/搬家.md', ops: ['create', 'frontmatter', 'body'], add: d => project(d, '搬家', {due: '2026-12-31', stations: [{id: 's1', title: '找房子', state: 'open'}, {id: 's2', title: '打包', state: 'open'}], description: '月底前搬完'})},
  人物: {path: '人物/阿青.md', ops: ['create', 'frontmatter', 'body'], add: d => person(d, '阿青', {cadence: 7, history: [{date: TODAY, text: '电话'}, {date: TODAY, text: '电话'}, {date: TODAY, text: '见面'}]})},
  目标: {path: '目标/跑步.md', ops: ['create', 'frontmatter'], add: d => goal(d, '跑步', {planned: 3, due: '2026-12-31'})},
};
const two = path => path.replace(/\.md$/, ' 2.md'), WHERE = path => new RegExp(`「${path}」可能只写了一半`), body = path => [...few().keys()].filter(k => k !== path);
/** 对 path 做 op 时一直按 how 失败；dead 表示出错的同时盘也掉线，之后读写都不行。返回的函数让它好起来，并给出失败了几次 */
function fault(p, path, op, how, dead = false, cut = .6){
  const w = p.view.plugin.writer, was = {...w}; let hits = 0; const real = w[op];
  w[op] = async (x, ...a) => { if (x !== path) return real(x, ...a); hits++; if (how !== '没写') await real(x, ...a); if (how === '写到一半') { const t = p.files.get(x); p.files.set(x, t.slice(0, Math.floor(t.length * cut))); }
    if (dead) for (const k of ['create', 'frontmatter', 'body', 'edit', 'trash', 'rename']) w[k] = async () => { throw new Error('盘掉线了'); }; throw new Error('磁盘满了'); };
  return () => { Object.assign(w, was); return hits; };
}
/** 等自动写回自己跑完一次（写成、没写成都会报一声），不催它。电脑忙时就多等一会儿，10 秒还没来才算错 */
const wrote = p => new Promise((done, fail) => { const {doubts} = p.view.plugin, {report} = doubts, late = setTimeout(() => fail(new Error('自动写回一直没来')), 10000); doubts.report = (...a) => { clearTimeout(late); doubts.report = report; report(...a); setTimeout(done, 0); }; });
const reopen = (p, x = {}) => open({...p.snap(), live: true, ...x}), titles = p => p.unwritten.all().map(([, x]) => x.title), keyOf = (p, title) => p.unwritten.all().find(([, x]) => x.title === title)?.[0], added = p => Object.fromEntries([...p.files].filter(([k]) => !few().has(k)).sort(([a], [b]) => a < b ? -1 : 1));
/** 平常一次写成是什么样 */
async function once(add){ const p = await open({files: few(), live: true}); add(p.d); p.lower.touch(); await p.lower.settle(); await p.close(); assert.equal(p.unwritten.all().length, 0, '写成了就不留'); assert(!p.store.get(UNWRITTEN_KEY), '写成了就从本机存储里删掉'); return added(p); }
/** 新建一批，写失败，关掉，再打开 */
async function broken(add, path, op, how, {when = WHEN[1], dead = false, files = few(), cut} = {}){ const p = await open({files, live: true}), mend = fault(p, path, op, how, dead, cut); add(p.d); p.lower.touch(); if (when === WHEN[0]) await wrote(p); await p.close(); const hits = mend(); assert(hits, `${path} ${op} ${how}：确实失败过`); const q = await reopen(p); await q.unwritten.tidy(); return q; }
/** 点一次「写入」；doubts 是这一次告诉使用者的、可能留着半份的几篇 */
const press = async (store, key) => { const doubts = [], r = await store.land(key, x => { doubts.push(x); }); return r && {...r, doubts}; };
const land = async (p, title) => { const r = await press(p.unwritten, keyOf(p, title)); assert.equal(r?.state, 'written', JSON.stringify(r)); return r; };

// —— 1. 每一种失败都找得回来，点一次「写入」就和平常一次写成的逐字节相同，只有一份 ——
const all = async (kinds, dead) => { let n = 0, listed = 0, doubts = 0;
  const run = async (kind, how, op, when) => { const {path, add} = NEW[kind], want = await once(add), at = [kind, op, how, when, dead ? '盘也掉线' : ''].join('｜'), q = await broken(add, path, op, how, {when, dead}), name = path.split('/')[1].slice(0, -3), left = q.files.get(path); n++;
    if (titles(q).length) { listed++; assert.deepEqual(titles(q), [name], at); const before = new Map(q.files); await sleep(5); assert.deepEqual(q.files, before, at + '：不点就不写'); const r = await land(q, name);
      // 盘掉线、没看到留下什么，又不是正好写全的：半份不动，另写一篇，说明在哪
      if (dead && left !== undefined) { doubts++; assert.deepEqual(r.doubts, [path], at); assert.deepEqual(added(q), {[path]: left, [two(path)]: want[path]}, at + '：半份不动，另写一篇'); }
      else { assert.deepEqual(r.doubts, [], at); assert.deepEqual(added(q), want, at + '：和一次写成的一样'); } }
    else assert.deepEqual(added(q), want, at + '：没有列出来的，是已经写全了');
    assert.deepEqual([titles(q), q.store.get(UNWRITTEN_KEY) ?? null], [[], null], at + '：写成了才删'); await q.close();
    const z = await reopen(q); assert.equal(z.unwritten.all().length, 0, at); await z.close(); };
  const jobs = kinds.flatMap(kind => HOW.flatMap(how => NEW[kind].ops.flatMap(op => WHEN.map(when => [kind, how, op, when])))); for (const j of jobs) await run(...j); return {n, listed, doubts}; };
const PARTS = {};
for (const kind of Object.keys(NEW)) PARTS['找回' + kind] = async () => { const a = await all([kind], false), b = await all([kind], true); console.log(`✓ ${kind}：${a.n} 种失败都找得回来（列出 ${a.listed} 种，${a.n - a.listed} 种其实写全了），写入以后和一次写成的逐字节相同；盘也掉线的 ${b.n} 种同样，其中 ${b.doubts} 种半份不动，另写一篇并说明在哪`); };

// —— 2. 一条只写一份 ——
PARTS.只写一份 = async () => {
  const {任务: {path, add}, 项目, 人物} = NEW, want = (await once(add))[path];
  // 关掉以后，别处来了一篇同名的：不碰它，另存一个名字
  { const p = await open({files: few(), live: true}), mend = fault(p, path, 'create', '没写'); add(p.d); p.lower.touch(); await p.close(); mend(); p.files.set(path, '别的地方来的\n'); const q = await reopen(p), key = keyOf(q, '买票'), plan = await q.unwritten.plan(key); assert.deepEqual([plan.path, plan.clash, plan.doubt], [two(path), true, path]); const r = await land(q, '买票'); assert.deepEqual([q.files.get(path), q.files.get(two(path)), r.paths], ['别的地方来的\n', want, [two(path)]]); await q.close(); }
  // 新建时就已经有同名的：平常的写法就是换个名字，找回来的也写成那一篇
  { const q = await broken(add, two(path), 'frontmatter', '写到一半', {files: few().set(path, '原来就有的\n')}); await land(q, '买票'); assert.deepEqual([q.files.get(path), q.files.get(two(path))], ['原来就有的\n', want]); await q.close(); }
  // 上次留下的半份：逐字还是那样的接着用；使用者改过的、现在读不出来的不碰，另写一篇并说明在哪
  for (const cut of [0, .1, .6, .99]) for (const his of ['没动过', '改过', '读不出来', '删掉了']) { const p = await open({files: few(), live: true}), mend = fault(p, path, 'body', '写到一半', false, cut); add(p.d); p.lower.touch(); await wrote(p); const w = p.view.plugin.writer, edit = w.edit, trash = w.trash; w.edit = async (x, fn) => { let cur; await edit(x, s => { cur = s; throw new Error('只读'); }).catch(() => {}); if (cur !== undefined) fn(cur); throw new Error('放不回去'); }; w.trash = async () => { throw new Error('放不回去'); }; await p.close(); mend(); w.edit = edit; w.trash = trash;
    const half = p.files.get(path); assert(half !== undefined && half !== want, '确实留着半份'); if (his === '改过') p.files.set(path, half + '我写的\n'); if (his === '删掉了') p.files.delete(path); const q = await reopen(p), look = q.view.plugin.writer.edit; if (his === '读不出来') q.view.plugin.writer.edit = async (x, ...a) => { if (x === path) throw new Error('读不出来'); return look(x, ...a); };
    const r = await land(q, '买票'), clean = his === '没动过' || his === '删掉了'; assert.deepEqual(added(q), clean ? {[path]: want} : {[path]: his === '改过' ? half + '我写的\n' : half, [two(path)]: want}, `${cut} ${his}`); assert.deepEqual(r.doubts, clean ? [] : [path]); await q.close(); }
  // 上次其实写全了（写完才报错，盘同时断了，没看到）：不再列出来，也不再写
  for (const {path: at, add: some, ops} of [NEW.任务, 项目, 人物, NEW.目标]) { const q = await broken(some, at, ops.at(-1), '写完才报错', {dead: true}); assert.deepEqual([titles(q), Object.keys(added(q))], [[], [at]]); await q.close(); }
  // 列出来以后才发现写全了：点「写入」不写第二份
  { const q = await broken(add, path, 'create', '没写'); q.files.set(path, want); const key = keyOf(q, '买票'); q.v.writes.length = 0; const r = await press(q.unwritten, key); assert.deepEqual([r.paths, added(q)], [[path], {[path]: want}]); assert(!q.v.writes.some(x => x[0] !== 'edit')); await q.close(); }
  // 连点、写得很慢、两个潮线页各点一次：只写一份；正在写时另一页也看得出来
  { const p = await broken(add, path, 'create', '没写'), b = await open({beside: p, live: true}), key = keyOf(p, '买票'), w = p.view.plugin.writer, create = w.create; let go, calls = 0; w.create = async (...a) => { calls++; await new Promise(r => { go = r; }); return create(...a); };
    const runs = [p, p, b].map(x => press(x.unwritten, key)); await sleep(2); assert(b.unwritten.busy(key)); go(); assert.deepEqual((await Promise.all(runs)).map(r => r?.state ?? null), ['written', null, null]); assert.equal(await press(b.unwritten, key), null); assert.deepEqual([calls, added(p)], [1, {[path]: want}]); await b.close(); await p.close(); }
  // 两个潮线页开着：一页手里还没写成的，另一页不列、不写；那一页关了才列出来
  { const p = await open({files: few(), live: true}), b = await open({beside: p, live: true}), mend = fault(p, path, 'create', '没写'); add(p.d); p.lower.touch(); await wrote(p); assert.equal(b.unwritten.all().length, 0); const [key] = Object.keys(p.store.get(UNWRITTEN_KEY)); assert.equal(await press(b.unwritten, key), null); let told = 0; const off = b.unwritten.onChange(() => { told++; }); await p.close(); mend(); assert(told); assert.deepEqual(titles(b), ['买票']); off(); await land(b, '买票'); assert.deepEqual(added(b), {[path]: want}); await b.close(); }
  // 再写一次又失败：还留着，说明原因；接着点，写成了还是一份
  for (const op of ['create', 'frontmatter', 'body']) for (const how of HOW) for (const dead of [false, true]) { const q = await broken(add, path, 'create', '没写'), mend = fault(q, path, op, how, dead), r = await press(q.unwritten, keyOf(q, '买票')); if (r.state === 'failed') { assert.match(r.why, /磁盘满了/); assert.deepEqual(titles(q), ['买票']); } const left = q.files.get(path); mend(); const z = await reopen(q); await z.unwritten.tidy(); if (titles(z).length) await land(z, '买票'); const got = added(z); assert.equal(Object.values(got).filter(x => x === want).length, 1, `${op} ${how} ${dead}`); assert.deepEqual(got, dead && left !== undefined && left !== want ? {[path]: left, [two(path)]: want} : {[path]: want}, `${op} ${how} ${dead}`); await z.close(); await q.close(); }
  // 点了「写入」、写到某一步时断电：重开以后，写全了的不再列；没写全的另写一篇，说明在哪
  for (const op of ['create', 'frontmatter', 'body']) { const q = await broken(add, path, 'create', '没写'), w = q.view.plugin.writer, f = w[op]; let off; const dark = new Promise(r => { off = r; }); w[op] = async (...a) => { await f(...a); off(); return new Promise(() => {}); }; void press(q.unwritten, keyOf(q, '买票')); await dark; const left = q.files.get(path), z = await reopen(q); await z.unwritten.tidy();
    if (left === want) assert.deepEqual([titles(z), added(z)], [[], {[path]: want}]); else { const r = await land(z, '买票'); assert.deepEqual([r.doubts, added(z)], [[path], {[path]: left, [two(path)]: want}], op); } await z.close(); }
  // 正要写时，同名的笔记正好同步进来：不碰它，接着换名字写成；没写成、那里又是别人的内容时，下次也不碰
  for (const how of ['建的时候报同名', '建好以后被换掉', '写正文时被换掉']) { const his = '---\nstatus: done\n---\n别处来的\n', q = await broken(add, path, 'create', '没写'), w = q.view.plugin.writer, {create} = w; let hits = 0;
    if (how === '建的时候报同名') w.create = async (x, ...a) => { if (x === path && !hits++) { q.files.set(path, his); throw new Error('File already exists.'); } return create(x, ...a); }; else { const op = how === '写正文时被换掉' ? 'body' : 'frontmatter', real = w[op]; w[op] = async (x, ...a) => { if (x === path && !hits++) { await real(x, ...a); q.files.set(path, his); throw new Error('磁盘满了'); } return real(x, ...a); }; }
    const r = await press(q.unwritten, keyOf(q, '买票')); assert.equal(r.state, how === '建的时候报同名' ? 'written' : 'failed'); assert.equal(q.files.get(path), his); if (r.state === 'failed') await land(q, '买票'); assert.equal(hits, 1); assert.deepEqual(added(q), {[path]: his, [two(path)]: want}, how); await q.close(); }
  // 平常写着的时候，没写成的同时那里换成了别人的内容：不当成自己的半份，重开以后点「写入」也不碰它
  for (const op of ['frontmatter', 'body']) for (const when of WHEN) { const his = '---\nstatus: done\n---\n别处来的\n', p = await open({files: few(), live: true}), w = p.view.plugin.writer, was = {...w}; w[op] = async (x, ...a) => { await was[op](x, ...a); if (x !== path) return; p.files.set(path, his); for (const k of ['create', 'frontmatter', 'body']) w[k] = async () => { throw new Error('盘掉线了'); }; throw new Error('磁盘满了'); };
    add(p.d); p.lower.touch(); if (when === WHEN[0]) await wrote(p); await p.close(); const q = await reopen(p), r = await land(q, '买票'); assert.deepEqual([r.doubts, added(q)], [[path], {[path]: his, [two(path)]: want}], `${op} ${when}`); await q.close(); }
  { const his = '---\nstatus: done\n---\n别处来的\n', p = await open({files: few(), live: true}), w = p.view.plugin.writer, f = w.body; w.body = async () => { throw new Error('磁盘满了'); }; add(p.d); p.lower.touch(); await wrote(p); assert(p.files.has(path)); w.body = async (x, ...a) => { await f(x, ...a); p.files.set(x, his); throw new Error('磁盘满了'); }; p.lower.touch(); await p.close(); w.body = f; const q = await reopen(p), r = await land(q, '买票'); assert.deepEqual([r.doubts, added(q)], [[path], {[path]: his, [two(path)]: want}], '第二次没写成时才被换掉'); await q.close(); }
  // 平常写到某一步时断电：重开以后，写全了的不再列；没写全的不动它，另写一篇，说明在哪
  for (const op of ['create', 'frontmatter', 'body']) { const p = await open({files: few(), live: true}), w = p.view.plugin.writer, f = w[op]; let off; const dark = new Promise(r => { off = r; }); w[op] = async (...a) => { await f(...a); off(); return new Promise(() => {}); }; add(p.d); p.lower.touch(); await dark; const left = p.files.get(path), q = await reopen(p); await q.unwritten.tidy();
    if (left === want) assert.deepEqual([titles(q), added(q)], [[], {[path]: want}]); else { const r = await land(q, '买票'); assert.deepEqual([r.doubts, added(q)], [[path], {[path]: left, [two(path)]: want}], op); } await q.close(); }
  // 上次那篇说不准，这次另写又断在半路（出错，或者断电）：两处都告诉使用者，第三次写成整篇的一份
  for (const dark of [false, true]) { const q = await broken(add, path, 'frontmatter', '写到一半', {dead: true}), one = q.files.get(path), said = [], w = q.view.plugin.writer, f = w.frontmatter; let off; const cut = new Promise(r => { off = r; }); if (dark) w.frontmatter = async (...a) => { await f(...a); q.files.set(a[0], '---\nsta'); off(); return new Promise(() => {}); }; const mend = dark ? () => {} : fault(q, two(path), 'frontmatter', '写到一半', true), run = q.unwritten.land(keyOf(q, '买票'), x => { said.push(x); });
    if (dark) await cut; else assert.equal((await run).state, 'failed'); assert.deepEqual(said, [path]); mend(); const half = q.files.get(two(path)), z = await reopen(q), s = await land(z, '买票'); assert.deepEqual([s.doubts, added(z)], [[two(path)], {[path]: one, [two(path)]: half, '任务/买票 3.md': want}]); await z.close(); if (!dark) await q.close(); }
  // G1：复用自己留下的空白半份（---\n---\n）时，1）严格 create 抛 EEXIST 也能经 edit 复用、不残留空笔记；2）若半路同步落入无 frontmatter 的纯文本笔记，绝不覆写、换名另写（A3a）
  { const q = await broken(add, path, 'frontmatter', '没写'), create = q.view.plugin.writer.create; assert.equal(q.files.get(path), '---\n---\n');
    q.view.plugin.writer.create = async (x, t) => { if (q.files.has(x)) throw new Error('File already exists.'); return create(x, t); };
    const r = await land(q, '买票'); assert.deepEqual([r.paths, r.doubts, added(q)], [[path], [], {[path]: want}], '严格 create 复用 BLANK 半份不误判同名'); await q.close(); }
  { const hisPlain = '用户刚从手机同步进来的纯文本笔记\n绝不能被覆盖！\n', q = await broken(add, path, 'frontmatter', '没写'), edit = q.view.plugin.writer.edit, create = q.view.plugin.writer.create; let swapped = false;
    q.view.plugin.writer.edit = async (x, fn) => { if (x === path && !swapped && q.files.get(x) === '---\n---\n') { const r = await edit(x, fn); return r; } return edit(x, fn); };
    // look() 读完后、复用动笔前，纯文本笔记同步落入同一路径；无论走 edit 还是静默 create 都绝不能覆写
    let looks = 0; q.view.plugin.writer.edit = async (x, fn) => { if (x === path && looks++ === 1 && !swapped) { swapped = true; q.files.set(x, hisPlain); } return edit(x, fn); };
    q.view.plugin.writer.create = async (x, t) => { if (x === path && !swapped) { swapped = true; q.files.set(x, hisPlain); } return create(x, t); };
    const r = await land(q, '买票'); assert(swapped); assert.equal(q.files.get(path), hisPlain, '纯文本同步笔记逐字保留'); assert.deepEqual([r.paths, added(q)], [[two(path)], {[path]: hisPlain, [two(path)]: want}], 'A3a 换名另写'); await q.close(); }
  // 换了仓库：本机存储按仓库分开，别的仓库里看不到；回来还在
  { const q = await broken(add, path, 'create', '没写'), other = await open({files: few(), live: true}); assert.equal(other.unwritten.all().length, 0); assert.deepEqual(titles(q), ['买票']); await other.close(); await q.close(); }
  console.log('✓ 一条只写一份：同名的笔记、留下的半份（没动过、改过、读不出来、删掉了）、其实写全了、连点、两个潮线页、又没写成、换了仓库');
};

/** 重开以后看到的那一篇，只有完整的才算上次写成了：在每个字节上截断，再试少一行、多一个属性、只剩正文、换行不同；属性换一种排版还是算 */
PARTS.写全了没有 = async () => { let n = 0;
  for (const {path, add} of Object.values(NEW)) { const q = await broken(add, path, 'create', '没写'), [[key, entry]] = q.unwritten.all(), want = (await once(add))[path], {fm, body: text} = splitFm(want), value = YAML.parse(fm.replace(/^---\n|---\n$/g, '')); await q.close();
    const flow = `---\n${Object.entries(value).reverse().map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`).join('')}---\n${text}`, start = left => { const v = memVault([[path, left]]), kept = new Map([[UNWRITTEN_KEY, {[key]: {...entry, path, left: undefined}}]]); return {v, u: createUnwritten({load: k => structuredClone(kept.get(k)), save: (k, x) => { kept.set(k, x); }}, v.writer, YAML.parse)}; };
    for (const left of [...shapes(want), flow]) { const at = `${path}，盘上是 ${JSON.stringify(left)}`, full = left === want || left === flow, a = start(left), b = start(left); n++;
      await a.u.tidy(); assert.equal(a.u.all().length, full ? 0 : 1, at); assert.deepEqual([...a.v.files], [[path, left]], at);
      const r = await press(b.u, key); assert.deepEqual(r, {state: 'written', paths: [full ? path : two(path)], doubts: full ? [] : [path]}, at); assert.deepEqual(Object.fromEntries(b.v.files), full ? {[path]: left} : {[path]: left, [two(path)]: want}, at); } }
  console.log(`✓ 上次写全了没有：四类各在每个字节上截断，再试少一行、多一个属性、只剩正文、换行不同，共 ${n} 种，只有完整的才不再列出来；属性换了排版照样认得`);
};

// —— 3. 链接 ——
const LINKED = d => { const g = goal(d, '安家'), a = person(d, '阿青', {cadence: 7}), p = project(d, '搬家', {goalIds: [g.id], peopleIds: [a.id]}), t = task(d, '约看房', {projectId: p.id, peopleIds: [a.id]}); task(d, '带卷尺', {parentId: t.id, projectId: p.id}); };
/** 五条全都没写成 */
async function none(files = few()){ const p = await open({files, live: true}), w = p.view.plugin.writer, create = w.create; w.create = async () => { throw new Error('磁盘满了'); }; LINKED(p.d); p.lower.touch(); await wrote(p); await p.close(); w.create = create; const q = await reopen(p); assert.deepEqual(titles(q).sort(), ['安家', '带卷尺', '搬家', '约看房', '阿青'].sort()); return q; }
PARTS.链接 = async () => {
  const want = await once(LINKED);
  // 从最后一条点起：它用到的先写好；从头点起、随便挑着点也一样。最后都和一次写成的相同
  for (const order of [['带卷尺'], ['约看房', '带卷尺'], ['安家', '阿青', '搬家', '约看房', '带卷尺'], ['阿青', '带卷尺'], ['搬家', '约看房', '带卷尺']]) { const q = await none(); for (const t of order) { const key = keyOf(q, t), plan = await q.unwritten.plan(key), r = await land(q, t); assert.equal(r.paths.length, plan.needs.length + 1); } assert.deepEqual(titles(q), []); assert.deepEqual(added(q), want, order.join('、')); await q.close(); }
  // 两条同时点、都用到同一个项目，写得又慢：项目只写一份；正在写子任务时依赖项目 busy 为真，再点项目返回 null 不重复提示（S2 A5）
  { const q = await none(), w = q.view.plugin.writer, create = w.create; let release; w.create = async (...a) => { if (!release) await new Promise(r => { release = r; }); return create(...a); };
    const projKey = keyOf(q, '搬家'), taskKey = keyOf(q, '约看房'), subKey = keyOf(q, '带卷尺');
    const pTask = press(q.unwritten, taskKey); await sleep(2); assert(q.unwritten.busy(taskKey) && q.unwritten.busy(projKey), '依赖项也标为正在写');
    const pProj = press(q.unwritten, projKey), pSub = press(q.unwritten, subKey), pDis = q.unwritten.discard(projKey);
    release(); const [rTask, rProj, rSub, rDis] = await Promise.all([pTask, pProj, pSub, pDis]);
    assert.deepEqual([rTask?.state, rProj, rSub?.state, rDis], ['written', null, 'written', []]); assert.deepEqual(titles(q), []); assert.deepEqual(added(q), want); await q.close(); }
  // 用到的那条已经有同名的笔记，换了名字：链接指向新名字；没写的那条也跟着
  { const q = await none(few().set('项目/安家 旧.md', '---\n---\n')); q.files.set('人物/阿青.md', '别人的\n'); await land(q, '带卷尺'); assert.equal(q.files.get('人物/阿青.md'), '别人的\n'); assert.equal(q.files.get('人物/阿青 2.md'), want['人物/阿青.md']); assert.equal(q.files.get('任务/约看房.md'), want['任务/约看房.md'].replace('[[阿青]]', '[[阿青 2]]')); assert.equal(q.files.get('项目/搬家.md'), want['项目/搬家.md'].replace('[[阿青]]', '[[阿青 2]]')); await q.close(); }
  // 用到的那条丢弃了：不留指向空处的链接，别的照旧
  { const q = await none(); await q.unwritten.discard(keyOf(q, '阿青')); await land(q, '带卷尺'); assert.deepEqual(added(q), Object.fromEntries(Object.entries(want).filter(([k]) => k !== '人物/阿青.md').map(([k, x]) => [k, x.replace('people:\n  - "[[阿青]]"\n', '')]))); await q.close(); }
  // 写成以后改了名（笔记、文件夹都算）：还没写的那几条指向新名字
  { const q = await none(); await land(q, '搬家'); q.files.set('项目/搬新家.md', q.files.get('项目/搬家.md')); q.files.delete('项目/搬家.md'); q.unwritten.move('项目/搬家.md', '项目/搬新家.md'); await land(q, '约看房'); assert.match(q.files.get('任务/约看房.md'), /project: "\[\[搬新家\]\]"/); await q.close(); }
  // 用到的那条又没写成：这一条先不写，说明先差哪一条
  { const q = await none(), mend = fault(q, '项目/搬家.md', 'frontmatter', '没写'), r = await press(q.unwritten, keyOf(q, '约看房')); assert.equal(r.state, 'failed'); assert.match(r.why, /要先写「搬家」：磁盘满了/); assert(!q.files.has('任务/约看房.md')); mend(); await land(q, '带卷尺'); assert.deepEqual(added(q), want); await q.close(); }
  // 项目写成了，任务没写成：链接指向写成的那一篇
  { const q = await broken(LINKED, '任务/约看房.md', 'create', '没写'); await land(q, '约看房'); for (const t of titles(q)) await land(q, t); assert.deepEqual(added(q), want); await q.close(); }
  console.log('✓ 链接：指向同样没写成的项目、人物、目标、上级任务，先写用到的那几条；换了名字、丢弃了、改了名、又没写成，都对');
};

// —— 4. 平常用着的时候 ——
PARTS.平常 = async () => {
  const {任务: {path, add}} = NEW, want = (await once(add))[path], drafts = p => Object.values(p.store.get(UNWRITTEN_KEY) ?? {});
  // 点完马上就存下（不等 150 毫秒），这时断电也找得回来；存的不在笔记里
  { const p = await open({files: few(), live: true}); add(p.d); p.lower.touch(); await sleep(8); assert.deepEqual(drafts(p).map(x => x.title), ['买票']); assert.deepEqual(added(p), {}); const q = await reopen(p); await land(q, '买票'); assert.deepEqual(added(q), {[path]: want}); await q.close(); await p.close(); assert.deepEqual(drafts(p), []); }
  // 前一次还在写、写得很慢，又新建一条马上关掉：后一条也先存下了
  { const p = await open({files: few(), live: true}), w = p.view.plugin.writer, began = new Promise(r => { w.create = () => { r(); return new Promise(() => {}); }; }); add(p.d); p.lower.touch(); await began; goal(p.d, '跑步'); p.lower.touch(); void p.lower.close(); assert.deepEqual(drafts(p).map(x => x.title), ['买票', '跑步']); }
  // 没写成以后接着改：存的跟着更新；磁盘好了，下次操作写成一份，存的就删掉
  { const p = await open({files: few(), live: true}), mend = fault(p, path, 'frontmatter', '写到一半'); add(p.d); p.lower.touch(); await wrote(p); assert.match(p.said(), /写回失败/); p.d.tasks.at(-1).priority = 'low'; p.lower.touch(); await sleep(8); assert.equal(drafts(p)[0].fm.priority, 'low'); mend(); await p.lower.settle(); p.lower.touch(); await wrote(p); assert.deepEqual([drafts(p), p.files.get(path)], [[], want.replace('priority: high', 'priority: low')]); await p.close(); }
  // 使用者自己撤掉的，不再列出来，也不留半份
  { const p = await open({files: few(), live: true}), mend = fault(p, path, 'frontmatter', '写到一半'); add(p.d); p.lower.touch(); await wrote(p); mend(); const t = p.d.tasks.pop(); (p.d.trash ??= new Set()).add(t.id); p.lower.touch(); await wrote(p); assert.deepEqual([drafts(p), added(p)], [[], {}]); await p.close(); }
  // 改了标题再写：没写成时留下的那半份收走，只有新标题的一篇
  { const p = await open({files: few(), live: true}), mend = fault(p, path, 'frontmatter', '写到一半'); add(p.d); p.lower.touch(); await wrote(p); mend(); p.d.tasks.at(-1).title = '买车票'; p.lower.touch(); await sleep(8); const q = await reopen(p); await land(q, '买车票'); assert.deepEqual(added(q), {'任务/买车票.md': want}); await q.close(); await p.close(); assert.deepEqual(added(p), {'任务/买车票.md': want}); }
  // 本机也存不下：照样写笔记；没写成时说明先别关；磁盘好了下次照常写成；若磁盘仍坏但释放空间后关掉，也能找回（G2 A1a）
  { const p = await open({files: few(), live: true}); p.fullStore(true); const mend = fault(p, path, 'create', '没写'); add(p.d); p.lower.touch(); await wrote(p); assert.match(p.said(), /写回失败.*这台设备上也存不下，先别关掉潮线/); mend(); p.lower.touch(); await wrote(p); assert.deepEqual(added(p), {[path]: want}); await p.close(); }
  { const p = await open({files: few(), live: true}); p.fullStore(true); const mend = fault(p, path, 'create', '没写'); add(p.d); p.lower.touch(); await wrote(p); assert.match(p.said(), /写回失败.*这台设备上也存不下，先别关掉潮线/);
    p.fullStore(false); await p.close(); mend(); const q = await reopen(p); assert.deepEqual(titles(q), ['买票'], 'A1a 释放空间后关页面仍找得回'); await land(q, '买票'); assert.deepEqual(added(q), {[path]: want}); await q.close(); }
  // 按字节配额：同批大条目存不下、后一个小条目存下，仍保留「存不下」告警，不被小条目覆写（G2 A1b）
  { const store = new Map(), p = await open({files: few(), store, live: true});
    const quota = {load: k => structuredClone(store.get(k) ?? null), save: (k, v) => { const s = JSON.stringify(v); if (s && s.length > 1500) throw new Error('QuotaExceededError'); store.set(k, JSON.parse(s)); }};
    p.view.plugin.unwritten = createUnwritten(quota, p.view.plugin.writer, YAML.parse); p.breaks('create');
    task(p.d, '超大任务', {markdown: '甲'.repeat(2000)}); project(p.d, '小项目', {description: '短'}); p.lower.touch(); await wrote(p);
    assert.match(p.said(), /这台设备上也存不下，先别关掉潮线/, 'A1b 小条目成功不覆写大条目存不下告警');
    // 撤掉大条目后，只剩已存下的小项目，告警解除
    const big = p.d.tasks.pop(); (p.d.trash ??= new Set()).add(big.id); p.lower.touch(); await wrote(p); assert.doesNotMatch(p.said(), /存不下/); await p.close(); }
  // 存坏了的（含 body 内部字段损坏）静默过滤，绝不连累同表健康条目，也不抛错（G3 A2）
  { const store = new Map([[UNWRITTEN_KEY, {a: {kind: 'tasks'}, b: 1, c: {kind: 'ideas', title: 'x', at: '', fm: {}, body: {}}}]]); const p = await open({files: few(), store, live: true}); assert.equal(p.unwritten.all().length, 0); await p.close(); const bad = createUnwritten({load() { throw new Error('读不出来'); }, save() { throw new Error('满了'); }}, p.view.plugin.writer, YAML.parse); assert.deepEqual(bad.all(), []); }
  for (const bodyBad of [{log: {'记录': 'corrupted'}}, {log: {'记录': [123]}}, {all: 12345}, {lead: {bad: true}}, {sections: 'not-obj'}, {sections: {'笔记': 123}}]) {
    const store = new Map([[UNWRITTEN_KEY, {'bad-1': {kind: 'people', title: '坏条', at: `${TODAY} 10:00`, fm: {initial: '坏'}, body: bodyBad, path: '人物/坏条.md'}, 'good-1': {kind: 'tasks', title: '正常任务', at: `${TODAY} 10:01`, fm: {status: 'open', priority: 'medium'}, body: {all: '正文'}}}]]);
    const p = await open({files: few().set('人物/坏条.md', '---\ninitial: 坏\n---\n'), store, live: true}), u = await page(p);
    assert.deepEqual(titles(p), ['正常任务'], 'A2 损坏条被过滤，健康条正常列出：' + JSON.stringify(bodyBad)); assert(u.$('#unwritten'));
    u.act('正常任务', 'show'); u.act('正常任务', 'land'); await u.done(0); assert(p.files.has('任务/正常任务.md')); await p.close(); }
  // S4：YAML 解析器返回 Date 时，sorted() 不把不同日期都折叠成 {}
  { const v = memVault([['目标/跑步.md', '---\nplanned: 3\ndue: 2026-12-31\n---\n']]), kept = new Map([[UNWRITTEN_KEY, {'g-1': {kind: 'goals', title: '跑步', at: `${TODAY} 10:00`, fm: {planned: 3, due: {}}, body: {}, path: '目标/跑步.md'}}]]);
    const u = createUnwritten({load: k => structuredClone(kept.get(k)), save: (k, x) => { kept.set(k, x); }}, v.writer, () => ({planned: 3, due: new Date('2026-12-31T00:00:00.000Z')}));
    await u.tidy(); assert.equal(u.all().length, 1, 'Date 不误判等于 {}'); }
  // 笔记改了名：上次留下的半份还认得
  { const q = await broken(add, path, 'body', '没写'), at = [...q.unwritten.all()][0][1].path; assert.equal(at, path); q.files.set('任务/买票啊.md', q.files.get(path)); q.files.delete(path); q.unwritten.move(path, '任务/买票啊.md'); await land(q, '买票'); assert.equal(Object.values(added(q)).filter(x => x === want).length, 1); await q.close(); }
  console.log('✓ 平常用着：点完马上存下，不写进笔记；接着改、撤掉、改标题、磁盘好了、本机存不下、存坏了、改了名，都对');
};

// —— 5. 没写成以后接着用，没有关掉：重试以后只有整篇的一份，没看到的半份不动，另写一篇。改过标题的按新标题存，其实已经写全了的给那一篇改名 ——
for (const [kind, {path: at, ops, add: some}] of Object.entries(NEW)) PARTS['重试' + kind] = async () => {
  const key = kind === '人物' ? 'name' : 'title', list = {任务: 'tasks', 项目: 'projects', 人物: 'people', 目标: 'goals'}[kind], name = at.split('/')[1].slice(0, -3), to = at.replace(/[^/]+$/, '改过.md'); let n = 0, kept = 0;
  const odd = kind === '任务' || kind === '项目'; // 带时刻的任务、有里程碑的项目：属性的写法和潮线算出来的不同，写全了也证明不了
  for (const retitle of [false, true]) { const want = retitle ? to : at, text = (await once(d => { const x = some(d); if (retitle) x[key] = '改过'; }))[want];
    for (const op of ops) for (const how of HOW) for (const cut of how === '写到一半' ? [0, .1, .6, .99] : [0]) for (const dead of [false, true]) { const what = [kind, op, how, cut, dead, retitle].join('｜'), p = await open({files: few(), live: true}), mend = fault(p, at, op, how, dead, cut), go = async () => { p.lower.touch(); await p.lower.settle().catch(() => undefined); }; some(p.d); await go(); const left = p.files.get(at); mend(); n++;
      if (retitle) { const x = p.d[list].find(y => y[key] === name); assert(x, what); x[key] = '改过'; } await go(); await go(); const half = dead && left !== undefined && (op === 'create' || (op === 'frontmatter' && (how !== '写完才报错' || odd)) || (op === 'body' && how === '写到一半')); kept += +half;
      assert.deepEqual(added(p), half ? {[at]: left, [retitle ? to : two(at)]: text} : {[want]: text}, what); assert.deepEqual(p.bar(), half ? [at] : [], what); assert.deepEqual(p.store.get(UNWRITTEN_KEY) ?? null, null, what); await p.close(); } }
  console.log(`✓ ${kind}没写成、接着用（改了标题、没改标题）：${n} 种失败，重试以后都有整篇的一份，内容和一次写成的逐字节相同；其中 ${kept} 种没看到的半份不动，列在提醒条上`);
};

// —— 6. 提示和清单 ——
async function page(p){
  if (!p.$('#unwritten-toggle')) p.root.append(h('button', {id: 'unwritten-toggle', hidden: true})); p.view.plugin.clock ??= () => ({date: TODAY}); const list = createUnwrittenList({view: p.view, plugin: p.view.plugin}); await list.start();
  const $ = p.$, row = title => p.all('[data-unwritten]').find(li => li.querySelector('b').textContent === title), act = (title, a) => p.click(row(title), `[data-unwritten-act="${a}"]`); return {list, $, row, act, toggle: () => $('#unwritten-toggle'), has: (title, a) => !!row(title)?.querySelector(`[data-unwritten-act="${a}"]`), text: title => row(title)?.textContent ?? '', async done(n) { for (let i = 0; i < 200 && p.unwritten.all().length !== n; i++) await sleep(2); await sleep(5); }};
}
PARTS.清单 = async () => {
  // 没有没写成的：不提示
  { const p = await open({files: few(), live: true}), u = await page(p); assert(u.toggle().hidden && !u.$('#unwritten')); await p.close(); }
  const q = await none(), before = new Map(q.files), u = await page(q); assert.equal(u.toggle().textContent, '上次有 5 条没写成'); assert(!u.toggle().hidden && u.$('#unwritten')); assert.equal(q.all('[data-unwritten]').length, 5); assert.notEqual(doc.activeElement, u.$('#unwritten'), '不抢光标'); for (const t of ['安家', '阿青', '搬家', '约看房', '带卷尺']) assert(u.has(t, 'land') && u.has(t, 'ask') && u.has(t, 'show'), t);
  // 内容看得到；用到的几条说清楚；收起、再展开都在；不点就不写
  assert.match(u.text('约看房'), /会先写入它用到的.*项目「搬家」/); u.act('约看房', 'show'); assert.match(u.row('约看房').querySelector('.unwritten-content').textContent, /项目搬家.*人物阿青/); u.act('约看房', 'show'); assert(!u.row('约看房').querySelector('.unwritten-content')); u.toggle(); q.click('#unwritten-toggle'); assert(!u.$('#unwritten')); q.click('#unwritten-toggle'); assert.equal(q.all('[data-unwritten]').length, 5); assert.deepEqual(q.files, before);
  // 丢弃先问一次：不丢就还在；确定了才没有，笔记不动
  u.act('带卷尺', 'ask'); assert(!u.has('带卷尺', 'land') && u.has('带卷尺', 'discard') && u.has('带卷尺', 'keep')); assert.match(u.text('带卷尺'), /找不回来/); assert.equal(q.unwritten.all().length, 5); u.act('带卷尺', 'keep'); assert(u.has('带卷尺', 'land')); u.act('带卷尺', 'ask'); u.act('带卷尺', 'discard'); await u.done(4); assert(!u.row('带卷尺')); assert.equal(u.toggle().textContent, '上次有 4 条没写成'); assert.deepEqual(q.files, before);
  // 连点「写入」：只写一份；写的时候按不动；写成了说一声，用到的一并写好
  for (let i = 0; i < 3; i++) u.act('约看房', 'land'); assert.equal(u.row('约看房').querySelector('[data-unwritten-act="land"]').getAttribute('aria-disabled'), 'true'); u.act('约看房', 'ask'); assert(!u.has('约看房', 'discard'), '正在写的丢弃不了'); await u.done(0); assert.match(q.said(), /已写入 · 任务「约看房」，连同它用到的 3 条/); assert.deepEqual(Object.keys(added(q)), ['人物/阿青.md', '任务/约看房.md', '目标/安家.md', '项目/搬家.md'].sort((a, b) => a < b ? -1 : 1)); assert(u.toggle().hidden && !u.$('#unwritten'), '都处理完就收起'); await q.close();
  // 又没写成：写明原因，还在清单里，再点一次就好；可能留着半份的说清楚
  const {path, add} = NEW.任务, r = await broken(add, path, 'frontmatter', '写到一半', {dead: true}), v = await page(r); assert.match(v.text('买票'), WHERE(path)); assert.match(v.text('买票'), /会存成「买票 2」/); let mend = fault(r, two(path), 'create', '没写'); v.act('买票', 'land'); await sleep(20); assert.match(v.text('买票'), /没写成：磁盘满了。内容还在/); mend(); v.act('买票', 'land'); await v.done(0); assert.deepEqual(r.bar(), [path]); await r.close();
  { const z = await broken(add, path, 'body', '没写'), l = await page(z); assert.deepEqual(z.bar(), []); z.files.set(path, '别的\n'); l.act('买票', 'land'); await l.done(0); assert.deepEqual([z.bar(), z.files.get(path)], [[path], '别的\n'], '列出来以后才变得说不准的，也列到提醒条上'); await z.close(); }
  // 丢弃时，上次留下的半份逐字还是那样才收走；使用者改过的、没看到过的留着
  for (const [his, dead] of [['', false], ['我写的\n', false], ['', true]]) { const p = await open({files: few(), live: true}), w = p.view.plugin.writer, trash = w.trash, edit = w.edit, stop = fault(p, path, 'frontmatter', '写到一半', dead); add(p.d); p.lower.touch(); if (!dead) { await wrote(p); w.trash = async () => { throw new Error('EBUSY'); }; w.edit = async (x, fn) => { let cur; await edit(x, s => { cur = s; throw new Error('只读'); }).catch(() => {}); if (cur !== undefined) fn(cur); throw new Error('EBUSY'); }; } await p.close(); stop(); w.trash = trash; w.edit = edit; const half = p.files.get(path); assert(half !== undefined); p.files.set(path, half + his); const z = await reopen(p), l = await page(z); l.act('买票', 'ask'); l.act('买票', 'discard'); await l.done(0); const gone = !his && !dead; assert.equal(z.files.get(path), gone ? undefined : half + his, `${his} ${dead}`); assert.deepEqual(z.bar(), gone ? [] : [path]); await z.close(); }
  // Esc 先取消“确定丢弃”，再收起清单；空标题写入提示回退「未命名」（S3）
  { const z = await none(), l = await page(z); l.act('搬家', 'ask'); z.key(l.row('搬家').querySelector('button'), 'Escape'); assert(l.has('搬家', 'land')); z.key(l.row('搬家').querySelector('button'), 'Escape'); assert(!l.$('#unwritten')); assert.equal(z.unwritten.all().length, 5); await z.close(); }
  { const p = await open({files: few(), live: true}), mend = fault(p, '任务/未命名.md', 'create', '没写'); task(p.d, '', {markdown: '内容'}); p.lower.touch(); await wrote(p); await p.close(); mend();
    const q = await reopen(p), l = await page(q); l.act('未命名', 'land'); await l.done(0); assert.match(q.said(), /已写入 · 任务「未命名」/); await q.close(); }
  console.log('✓ 提示和清单：看内容、写入、丢弃前问一次、连点、又没写成、可能留着半份的说明、键盘，都对；不点就不写');
};

// —— 7. 提醒条：可能只写了一半的，不自己消失，点「知道了」才收起 ——
PARTS.提醒条 = async () => {
  const {任务: {path, add}, 目标} = NEW, known = p => p.click('[data-doubt-known]'), half = async (p, some, at) => { const mend = fault(p, at, 'frontmatter', '写到一半', true); some(p.d); p.lower.touch(); await p.lower.settle(); return mend; };
  const p = await open({files: few(), live: true}); assert(p.$('#doubt-bar').hidden && !p.bar().length); let mend = await half(p, add, path);
  // 当场就列出来，底下的提示不提这件事；别的提示、重画、换页都顶不掉
  assert(!p.$('#doubt-bar').hidden); assert.deepEqual(p.bar(), [path]); assert.match(p.$('#doubt-bar').textContent, /这一篇可能只写了一半，请打开看一眼.*任务\/买票/); assert(!p.sayings.some(x => x.includes('一半'))); p.view.frame.feedback('别的事'); p.view.render(); await sleep(20); assert.deepEqual(p.bar(), [path]);
  // 点「打开」打开的是那一篇，还列着；又有一篇时接在后面，不重复，也不顶掉前一篇
  p.click('[data-doubt-open]'); assert.deepEqual([p.opened, p.bar()], [[path], [path]]); mend(); mend = await half(p, 目标.add, 目标.path); assert.deepEqual(p.bar(), [path, 目标.path]); assert.match(p.$('#doubt-bar').textContent, /这 2 篇可能/); mend(); await p.lower.settle(); assert.deepEqual(p.bar(), [path, 目标.path]);
  // 两个潮线页看到的一样；笔记改了名、文件夹改了名，跟着走
  const b = await open({beside: p, live: true}); assert.deepEqual(b.bar(), p.bar()); p.view.plugin.doubts.move(path, '任务/票.md'); assert.deepEqual([p.bar(), b.bar()], [['任务/票.md', 目标.path], ['任务/票.md', 目标.path]]); p.view.plugin.doubts.move('任务', '事情'); assert.deepEqual(p.bar(), ['事情/票.md', 目标.path]); p.view.plugin.doubts.move('事情/票.md', path); await b.close(); await p.close();
  // 关掉再打开还在；已经删掉的那篇不再列；点了「知道了」就收起，再打开也没有
  const q = await reopen(p); assert.deepEqual(q.bar(), [path, 目标.path]); q.files.delete(目标.path); q.view.plugin.doubts.tidy(); assert.deepEqual(q.bar(), [path]); known(q); assert(q.$('#doubt-bar').hidden && !q.bar().length); await q.close(); const z = await reopen(q); assert.deepEqual(z.bar(), []); await z.close();
  // 弄清楚了的自己撤下去：盘好了以后读到其实没写进去，或者其实写全了
  for (const how of ['没写', '写完才报错']) { const r = await open({files: few(), live: true}), ok = fault(r, 目标.path, 'frontmatter', how, true); 目标.add(r.d); r.lower.touch(); await r.lower.settle(); assert.deepEqual(r.bar(), [目标.path]); ok(); await r.lower.settle(); assert.deepEqual(r.bar(), how === '没写' ? [目标.path] : [], how); await r.close(); }
  // 几处写入各报各的：两处先后报出同一篇并先后清空时自动撤下（S1 A6），别处已说定的不撤，已删笔记 tidy(path) 立即撤下（S4）；本机存不下时这次打开期间照样列着
  { const d = createDoubts({load() { throw new Error('读不出来'); }, save() { throw new Error('满了'); }}, {}), [x, y] = [{}, {}]; d.report(x, ['甲', '乙']); d.report(y, ['乙', '丙']); assert.deepEqual(d.all(), ['甲', '乙', '丙']); d.report(x, []); assert.deepEqual(d.all(), ['乙', '丙']); d.report(y, ['丙'], true); assert.deepEqual(d.all(), ['丙'], 'A6 两源均清后自动撤下乙'); d.report(x, ['丙']); d.report(x, []); assert.deepEqual(d.all(), ['丙'], '别处已经说定的不撤');
    d.known(); d.report(x, ['日记/2026-12-24.md'], false); d.report(y, ['日记/2026-12-24.md'], false); d.report(x, [], true); assert.deepEqual(d.all(), ['日记/2026-12-24.md']); d.report(y, [], true); assert.deepEqual(d.all(), [], 'A6 两处均清空后提醒条归空');
    d.report(x, ['任务/删掉的.md'], true); d.tidy('任务/删掉的.md'); assert.deepEqual(d.all(), [], 'S4 外部删除立即撤下');
    d.known(); d.report(x, ['文件夹/戊']); d.move('文件夹', '新的'); d.report(x, []); assert.deepEqual(d.all(), [], '改了名以后弄清楚了，照样撤下去');
    d.known(); d.report(x, ['丁']); d.known(); d.report(x, ['丁']); assert.deepEqual(d.all(), [], '同一次没说完的，看过了不再列'); d.report(x, ['丁'], true); assert.deepEqual(d.all(), []); d.report(x, ['丁'], true); assert.deepEqual(d.all(), ['丁'], '下一次又说不准，再列'); }
  console.log('✓ 提醒条：当场列出、不自己消失、不被别的提示顶掉；能点开、接着列、跟着改名、关掉再打开还在；弄清楚了自己撤下去，点「知道了」才收起');
};

// 都在等真实的 150 毫秒：每组一个进程，照样全跑
const only = process.argv[2];
if (only) await quiet(PARTS[only]);
else { const bad = [], left = Object.keys(PARTS), one = name => new Promise(done => { let out = ''; const c = spawn(process.execPath, [fileURLToPath(import.meta.url), name]); for (const s of [c.stdout, c.stderr]) s.on('data', x => { out += x; }); c.on('close', code => { if (code || !out.startsWith('✓')) bad.push(name); console.log(out.trimEnd()); done(); }); });
  await Promise.all(Array.from({length: 8}, async () => { while (left.length) await one(left.shift()); })); assert.deepEqual(bad, [], '没通过的'); }
