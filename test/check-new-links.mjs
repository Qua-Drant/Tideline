// 刚新建、刚改名的条目，改动通知还没到就被别的条目关联：笔记里的链接写的是实际的文件名，不是标题。标题里有 #、冒号、斜杠、太长、和已有的笔记同名，都要对得上。
// 查遍会写链接的每一处：任务的项目、父任务、人物，项目的目标、人物、想法、文献，文献与书籍的项目，想法的来源，保存的视图。
// node test/check-new-links.mjs
import assert from 'node:assert/strict';
import YAML from 'yaml';
import {createPersist} from '../src/data/persist.ts';
import {createUnwritten} from '../src/data/unwritten.ts';
import {Index, FOLDERS} from '../src/data/index.ts';
import {buildModel} from '../src/data/model.ts';
import {memVault} from './mem-vault.mjs';

let passed = 0, failed = 0;
const check = async (name, fn) => { try { await fn(); passed++; console.log('✓ ' + name); } catch (e) { failed++; console.error('✗ ' + name + '\n  ' + (e.message || e)); } };
const clock = {date: '2026-10-29', time: '10:00'}, base = p => p.split('/').pop().replace(/\.md$/, '');
const start = async (more = []) => { const v = memVault([[FOLDERS.config, '---\nlists: []\n---\n'], [`${FOLDERS.literature}/smith2021.md`, '---\ntitle: "一篇: 文献"\ncitekey: smith2021\n---\n'], [`${FOLDERS.books}/一本书.md`, '---\nstage: want\n---\n'], ...more]);
  const ix = new Index(v.source); await ix.build(); const d = buildModel(ix, clock, null), p = createPersist(v.writer); p.reset(d); return {v, ix, d, p}; };
/** 改动通知都到了：按笔记重新读一遍 */
const fresh = async s => { await s.ix.rebuild(); return buildModel(s.ix, clock, null); };

let n = 0;
const make = {
  goals: title => ({id: 'goal-' + n++, title, planned: 0, status: 'active', projectIds: []}), people: name => ({id: 'person-' + n++, name, initial: name.slice(0, 1), cadence: 0, history: []}),
  projects: title => ({id: 'p-new-' + n++, title, status: 'planned', goalIds: [], peopleIds: [], ideaIds: [], literatureIds: [], stations: [], description: ''}),
  tasks: title => ({id: 'task-' + n++, title, status: 'open', priority: 'medium', projectId: null, listId: null, peopleIds: []}),
  ideas: title => ({id: 'new-' + n++, title, body: title, stage: 'seed', review: false, tag: '', tags: [], created: '2026-10-29 10:00:00', untitled: true, projectIds: []}),
};
// 谁的哪个键，指向哪一类；set 建立关联，get 读回来的编号
const list = ids => ({set: (x, t) => { x[ids] = [...x[ids], t.id]; }, get: x => x[ids], drop: x => { x[ids] = []; }}), one = id => ({set: (x, t) => { x[id] = t.id; }, get: x => [x[id]].filter(Boolean), drop: x => { x[id] = null; }});
const LINKS = [
  ['任务的项目', 'tasks', 'project', 'projects', one('projectId')], ['任务的父任务', 'tasks', 'parent', 'tasks', one('parentId')], ['任务的人物', 'tasks', 'people', 'people', list('peopleIds')],
  ['项目的目标', 'projects', 'goals', 'goals', list('goalIds')], ['项目的人物', 'projects', 'people', 'people', list('peopleIds')], ['项目的想法', 'projects', 'ideas', 'ideas', list('ideaIds')],
  ['文献的项目', 'literature', 'projects', 'projects', list('projectIds')], ['书籍的项目', 'books', 'projects', 'projects', list('projectIds')],
];
const TITLES = [['普通的标题', '普通的标题'], ['带 #标签 的', '带 标签 的'], ['甲/乙: 丙?', '甲 乙 丙'], ['太长' + '长'.repeat(100), '太长' + '长'.repeat(78)], ['已经有了', '已经有了 2']];
const taken = kind => [[`${FOLDERS[kind]}/已经有了.md`, '---\n---\n']];
const named = async (s, kind, title) => { const t = make[kind](title); s.d[kind].push(t); return t; };
/** 要写链接的那一条：文献与书籍只有已有的，其余新建一条 */
const holder = (s, kind) => { if (!make[kind]) return s.d[kind][0]; const x = make[kind]('写链接的'); s.d[kind].push(x); return x; };
const raw = (s, x, key) => [s.v.source.frontmatter(x.id)[key] ?? []].flat();
/** 笔记里写的是文件名；重新读一遍，关联还在；没有别的要写 */
async function right(s, x, kind, key, get, path){
  assert.equal(await s.p.commit(s.d), 0, '写完以后没有别的要写');
  assert.deepEqual(raw(s, x, key), [`[[${base(path)}]]`]); assert(s.v.files.has(path));
  assert.deepEqual(get((await fresh(s))[kind].find(y => y.id === x.id)), [path], '重新读一遍，关联还在');
}

for (const [what, from, key, to, {set, get, drop}] of LINKS) {
  await check(`${what}：和它同时新建`, async () => { for (const [title, file] of TITLES) {
    const s = await start(taken(to)), x = holder(s, from), t = await named(s, to, title); set(x, t); await s.p.commit(s.d);
    assert.equal(t.id, `${FOLDERS[to]}/${file}.md`); await right(s, x, from, key, get, t.id);
  } });
  await check(`${what}：它写成了、通知还没到时关联，再取消`, async () => { for (const [title] of TITLES) {
    const s = await start(taken(to)), t = await named(s, to, title); await s.p.commit(s.d); const x = holder(s, from); set(x, t); await s.p.commit(s.d); await right(s, x, from, key, get, t.id);
    drop(x); await s.p.commit(s.d); assert.deepEqual(raw(s, x, key), [], '取消得掉');
  } });
  if (to === 'ideas') continue; // 新记的想法没有标题，改正文不改文件名
  await check(`${what}：它改名，链接跟着换成新的文件名；新名字被占着、没改成时不动`, async () => { for (const [title, file] of TITLES) {
    const old = `${FOLDERS[to]}/原来的名字.md`, s = await start([[old, '---\n---\n'], ...taken(to)]), t = s.d[to].find(y => y.id === old), x = holder(s, from); set(x, t); await s.p.commit(s.d); await fresh(s);
    assert.deepEqual(raw(s, x, key), ['[[原来的名字]]']); t[to === 'people' ? 'name' : 'title'] = title; await s.p.commit(s.d);
    assert.equal(t.id, title === '已经有了' ? old : `${FOLDERS[to]}/${file}.md`); await right(s, x, from, key, get, t.id);
  } });
}

for (const [what, from, key, to, {set, get}] of LINKS.filter(([, , , , {drop}]) => { const x = {}; drop(x); return Array.isArray(Object.values(x)[0]); })) await check(`${what}：原来那篇和新建的同名那篇都关联，各写各的，去掉一条不碰另一条`, async () => { for (const late of [false, true]) {
  const s = await start(taken(to)), x = holder(s, from), was = s.d[to].find(y => base(y.id) === '已经有了'); set(x, was); if (late) await s.p.commit(s.d); const t = await named(s, to, '已经有了'); if (late) await s.p.commit(s.d); set(x, t); await s.p.commit(s.d);
  assert.equal(await s.p.commit(s.d), 0); assert.deepEqual(raw(s, x, key), ['[[已经有了]]', '[[已经有了 2]]']); assert.deepEqual(get((await fresh(s))[from].find(y => y.id === x.id)), [was.id, t.id]);
  const ids = Object.keys(x).find(k => x[k] === get(x)); x[ids] = [t.id]; await s.p.commit(s.d); assert.deepEqual(raw(s, x, key), ['[[已经有了 2]]']); x[ids] = [t.id, was.id]; await s.p.commit(s.d); x[ids] = [was.id]; await s.p.commit(s.d); assert.deepEqual(raw(s, x, key), ['[[已经有了]]']);
} });

await check('项目的文献：和项目同时新建、项目写成以后；文献的文件名和标题不同', async () => { for (const late of [false, true]) {
  const s = await start(taken('projects')), x = make.projects('已经有了'), lit = s.d.literature[0]; assert.notEqual(lit.title, base(lit.id)); s.d.projects.push(x); if (late) await s.p.commit(s.d);
  x.literatureIds = [lit.id]; lit.projectIds = [x.id]; await s.p.commit(s.d); assert.equal(await s.p.commit(s.d), 0);
  assert.deepEqual(raw(s, x, 'literature'), ['[[smith2021]]']); assert.deepEqual(raw(s, lit, 'projects'), ['[[已经有了 2]]']); assert.deepEqual(lit.projectIds, [x.id], '编号跟着换');
  const d = await fresh(s); assert.deepEqual(d.projects.find(y => y.id === x.id).literatureIds, [lit.id]); assert.deepEqual(d.literature[0].projectIds, [x.id]);
} });

await check('想法的来源：项目、目标刚新建时写文件名；普通文字照旧', async () => { for (const kind of ['projects', 'goals']) for (const late of [false, true]) for (const [title, file] of TITLES.slice(0, 4)) {
  const s = await start(), t = await named(s, kind, title); if (late) await s.p.commit(s.d); const i = await named(s, 'ideas', '有来源的'); i.source = title; await s.p.commit(s.d); assert.equal(await s.p.commit(s.d), 0);
  assert.equal(base(t.id), file); assert.deepEqual(raw(s, i, 'source'), [`[[${file}]]`]); assert.equal((await fresh(s)).ideas.find(y => y.id === i.id).source, file);
  i.source = '一次谈话'; await s.p.commit(s.d); assert.deepEqual(raw(s, i, 'source'), ['[[一次谈话]]']);
} });

await check('保存的视图：按刚新建的项目、人物筛选，写文件名', async () => { for (const [kind, key] of [['projects', 'project'], ['people', 'person']]) for (const late of [false, true]) for (const [title, file] of TITLES) {
  const s = await start(taken(kind)), t = await named(s, kind, title); if (late) await s.p.commit(s.d); s.d.savedViews.push({id: 'v9', title: '一个视图', filter: {kind: key, id: t.id}}); await s.p.commit(s.d); assert.equal(await s.p.commit(s.d), 0);
  assert.deepEqual(s.v.source.frontmatter(FOLDERS.config).views, [{title: '一个视图', filter: {kind: key, [key]: `[[${file}]]`}}]); assert.equal((await fresh(s)).savedViews[0].filter.id, t.id);
} });

await check('写失败了再试：链接照样是文件名', async () => { for (const [title] of TITLES) {
  const s = await start(taken('goals')), x = make.projects('写链接的'), g = await named(s, 'goals', title); x.goalIds = [g.id]; s.d.projects.push(x); s.v.failNext(FOLDERS.projects + '/');
  const say = console.error; console.error = () => {}; try { await assert.rejects(s.p.commit(s.d), /写回失败/); } finally { console.error = say; } await s.p.commit(s.d); await right(s, x, 'projects', 'goals', y => y.goalIds, g.id);
} });

await check('同一次写回里把已有链接换成新建的同名条目：单值与列表都改写成带编号的新文件名', async () => {
  const s = await start([
    [`${FOLDERS.projects}/已经有了.md`, '---\nstatus: active\n---\n'],
    [`${FOLDERS.tasks}/甲.md`, '---\nstatus: open\nproject: "[[已经有了]]"\n---\n'],
    [`${FOLDERS.ideas}/已经有了.md`, '---\nstage: seed\n---\n'],
    [`${FOLDERS.projects}/项.md`, '---\nstatus: active\nideas:\n  - "[[已经有了]]"\n---\n'],
  ]);
  const p2 = await named(s, 'projects', '已经有了'), t = s.d.tasks.find(x => x.id === `${FOLDERS.tasks}/甲.md`);
  const i2 = await named(s, 'ideas', '已经有了'), proj = s.d.projects.find(x => x.id === `${FOLDERS.projects}/项.md`);
  t.projectId = p2.id; proj.ideaIds = [i2.id];
  await s.p.commit(s.d);
  assert.equal(p2.id, `${FOLDERS.projects}/已经有了 2.md`); assert.equal(i2.id, `${FOLDERS.ideas}/已经有了 2.md`);
  await right(s, t, 'tasks', 'project', y => [y.projectId].filter(Boolean), p2.id);
  await right(s, proj, 'projects', 'ideas', y => y.ideaIds, i2.id);
});

await check('已有的笔记：不相干的改动不碰链接，手写的别名、路径写法留着；增删后撤销整文件逐字节复原', async () => {
  const projPath = `${FOLDERS.projects}/项.md`;
  const origProj = '---\nstatus: active\ncustom: 原样保留\ngoals:\n  - "[[没有笔记]]"\n  - "[[甲|别名]]"\n  - "[[目标/乙]]"\n  - 纯文本备注\n---\n正文原样保留。\n';
  const s = await start([[`${FOLDERS.goals}/甲.md`, '---\n---\n'], [`${FOLDERS.goals}/乙.md`, '---\n---\n'], [projPath, origProj]]), x = s.d.projects[0];
  x.due = '2026-12-01'; await s.p.commit(s.d); assert.deepEqual(raw(s, x, 'goals'), ['[[没有笔记]]', '[[甲|别名]]', '[[目标/乙]]', '纯文本备注']);
  x.due = undefined; await s.p.commit(s.d);
  const baseText = s.v.files.get(projPath);
  const gNew = await named(s, 'goals', '甲/乙: 丙?'); x.goalIds = [...x.goalIds, gNew.id]; await s.p.commit(s.d);
  assert.deepEqual(raw(s, x, 'goals'), ['[[没有笔记]]', '[[甲|别名]]', '[[目标/乙]]', '纯文本备注', '[[甲 乙 丙]]']);
  assert.equal(s.v.source.frontmatter(projPath).custom, '原样保留');
  x.goalIds = x.goalIds.filter(id => id !== gNew.id); await s.p.commit(s.d);
  assert.equal(s.v.files.get(projPath), baseText, '移除新建目标后项目笔记整文件逐字节复原');
  x.goalIds = [`${FOLDERS.goals}/乙.md`]; await s.p.commit(s.d);
  assert.deepEqual(raw(s, x, 'goals'), ['[[没有笔记]]', '[[目标/乙]]', '纯文本备注']);
  x.goalIds = [`${FOLDERS.goals}/甲.md`, `${FOLDERS.goals}/乙.md`]; await s.p.commit(s.d);
  assert.equal(s.v.files.get(projPath), baseText, '撤销移除带别名目标后整文件逐字节复原');
  x.goalIds = []; await s.p.commit(s.d);
  assert.deepEqual(raw(s, x, 'goals'), ['[[没有笔记]]', '纯文本备注']);
  x.goalIds = [`${FOLDERS.goals}/甲.md`, `${FOLDERS.goals}/乙.md`]; await s.p.commit(s.d);
  assert.deepEqual(raw(s, x, 'goals'), ['[[没有笔记]]', '纯文本备注', '[[甲|别名]]', '[[目标/乙]]'], '全部清空后撤销仍保留别名与路径原写法');
});

await check('想法的来源：未改动想法的纯文本来源，不因新建同名含特殊字符项目而被改写', async () => {
  const ideaPath = `${FOLDERS.ideas}/已有想法.md`, orig = '---\nstage: seed\nsource: "甲:乙"\n---\n想法正文。\n';
  const s = await start([[ideaPath, orig]]);
  await named(s, 'projects', '甲:乙');
  await s.p.commit(s.d);
  assert.equal(s.v.files.get(ideaPath), orig, '未改动想法逐字节不变');
  assert.equal(s.v.writes.some(([, p]) => p === ideaPath), false, '不应写回未改动想法');
  // 只改这条想法的别的属性，也不得改动原纯文本来源
  s.d.ideas.find(i => i.id === ideaPath).stage = 'growing';
  await s.p.commit(s.d);
  assert.equal(s.v.source.frontmatter(ideaPath).source, '甲:乙');
});

await check('想法的来源：项目改名被已存在笔记挡下时，未改动想法的链接与别名写法不被篡改', async () => {
  const i1 = `${FOLDERS.ideas}/想法一.md`, r1 = '---\nstage: seed\nsource: "[[乙]]"\n---\n一。\n';
  const i2 = `${FOLDERS.ideas}/想法二.md`, r2 = '---\nstage: seed\nsource: "[[项目/乙|乙的别名]]"\n---\n二。\n';
  const s = await start([[`${FOLDERS.projects}/甲.md`, '---\nstatus: active\n---\n'], [`${FOLDERS.projects}/乙.md`, '---\nstatus: active\n---\n'], [i1, r1], [i2, r2]]);
  s.d.projects.find(p => p.id === `${FOLDERS.projects}/甲.md`).title = '乙';
  s.v.writes.length = 0;
  await s.p.commit(s.d);
  assert.deepEqual(s.v.writes, [], '改名被阻时不触发任何写回');
  assert.equal(s.v.files.get(i1), r1, '想法一逐字节不变');
  assert.equal(s.v.files.get(i2), r2, '想法二（含路径与别名）逐字节不变');
  // 新建想法选来源「乙」时也应优先命中活跃精确文件名 [[乙]]，而非改名失败的甲
  const i3 = await named(s, 'ideas', '新选乙'); i3.source = '乙';
  await s.p.commit(s.d);
  assert.deepEqual(raw(s, i3, 'source'), ['[[乙]]']);
});

await check('想法的来源：已归档项目与新建同名活跃项目并存时，新设来源指向活跃项目文件名', async () => {
  const s = await start([[`${FOLDERS.projects}/已经有了.md`, '---\nstatus: archived\n---\n'], [`${FOLDERS.ideas}/旧想法.md`, '---\nstage: seed\nsource: "[[已经有了]]"\n---\n']]);
  const oldRaw = s.v.files.get(`${FOLDERS.ideas}/旧想法.md`);
  const pNew = await named(s, 'projects', '已经有了'); await s.p.commit(s.d);
  assert.equal(pNew.id, `${FOLDERS.projects}/已经有了 2.md`);
  assert.equal(s.v.files.get(`${FOLDERS.ideas}/旧想法.md`), oldRaw, '原有指向归档项目的想法不动');
  const i = await named(s, 'ideas', '选活跃同名'); i.source = '已经有了';
  await s.p.commit(s.d);
  assert.deepEqual(raw(s, i, 'source'), ['[[已经有了 2]]']);
  assert.equal((await fresh(s)).ideas.find(y => y.id === i.id).source, '已经有了 2');
});

await check('文献与书籍改名及带元信息新建：同步搬迁 libraryMeta，保留 favorite/progress/keywords 与 ## 笔记', async () => {
  const bookOld = `${FOLDERS.books}/旧书名.md`, bookNew = `${FOLDERS.books}/新书名.md`;
  const bookRaw = '---\nstage: reading\nfavorite: true\nprogress: 65\nkeywords:\n  - 方法\n  - 测绘\n---\n书本结论。\n\n## 笔记\n我的读书摘录与思考。\n';
  const litOld = `${FOLDERS.literature}/旧论文.md`, litNew = `${FOLDERS.literature}/新论文.md`;
  const litRaw = '---\nstage: to-deep\nfavorite: true\nprogress: 40\nkeywords:\n  - 遥感\n---\n论文结论。\n\n## 笔记\n关键公式推导与批注。\n';
  const s = await start([[bookOld, bookRaw], [litOld, litRaw]]);
  s.d.books.find(b => b.id === bookOld).title = '新书名';
  s.d.literature.find(l => l.id === litOld).title = '新论文';
  s.d.books.push({id: 'book-new-1', title: '带笔记的新书', stage: 'reading', conclusion: '新书结论。', projectIds: []});
  s.d.libraryMeta['book|book-new-1'] = {authors: '', year: null, type: '', added: '', keywords: ['精读'], fav: true, progress: 25, started: '', note: '新书首条笔记。', abstract: '', points: [], marks: []};
  await s.p.commit(s.d);
  assert.equal(await s.p.commit(s.d), 0);
  assert.equal(s.v.files.get(bookNew), bookRaw, '书籍改名后元信息与 ## 笔记完整保留');
  assert.equal(s.v.files.get(litNew), litRaw, '非 Zotero 文献改名后元信息与 ## 笔记完整保留');
  const createdBook = `${FOLDERS.books}/带笔记的新书.md`;
  assert.deepEqual(s.v.source.frontmatter(createdBook), {stage: 'reading', favorite: true, progress: 25, keywords: ['精读']});
  assert.match(s.v.files.get(createdBook), /## 笔记\n新书首条笔记。\n$/);
});

await check('无 exists 写入器时，标题仅改清理字符但文件名不变不触发自改名', async () => {
  const projPath = `${FOLDERS.projects}/甲 乙.md`, s = await start([[projPath, '---\nstatus: active\n---\n']]);
  const renames = [];
  const noExistsWriter = {create: s.v.writer.create, frontmatter: s.v.writer.frontmatter, body: s.v.writer.body, trash: s.v.writer.trash, rename: async (a, b) => { renames.push([a, b]); await s.v.writer.rename(a, b); }};
  const p = createPersist(noExistsWriter); p.reset(s.d);
  s.d.projects.find(x => x.id === projPath).title = '甲/乙';
  await p.commit(s.d);
  assert.deepEqual(renames, [], '目标路径与原路径相同时不得调用 rename');
});

await check('交汇处：新建失败暂存后重开点「写入」，含特殊字符与同名冲突的关联均按实际文件名写对', async () => {
  const CASES = [['甲/乙: 丙?', '甲 乙 丙'], ['/甲', '甲'], ['甲#', '甲'], ['甲|', '甲'], ['带 #标签 的', '带 标签 的'], ['太长' + '长'.repeat(100), '太长' + '长'.repeat(78)], ['已经有了', '已经有了 2']];
  for (const preCommit of [false, true]) for (const [title, file] of CASES) {
    const v = memVault([[FOLDERS.config, '---\nlists: []\n---\n'], [`${FOLDERS.goals}/已经有了.md`, '---\n---\n'], [`${FOLDERS.people}/已经有了.md`, '---\n---\n'], [`${FOLDERS.projects}/已经有了.md`, '---\n---\n'], [`${FOLDERS.tasks}/已经有了.md`, '---\n---\n']]);
    const ix = new Index(v.source); await ix.build(); const d = buildModel(ix, clock, null);
    const bag = new Map(), store = {load: k => structuredClone(bag.get(k) ?? null), save: (k, x) => { if (x === null) bag.delete(k); else bag.set(k, structuredClone(x)); }};
    const u = createUnwritten(store, v.writer, YAML.parse), owner = {};
    const p = createPersist(v.writer, {entries: {put: (k, x) => u.put(k, x, owner), drop: (k, path) => u.drop(k, path)}}); p.reset(d);
    const g = make.goals(title), pe = make.people(title), pr = make.projects(title), pa = make.tasks(title), ch = make.tasks('子任务');
    pr.goalIds = [g.id]; pr.peopleIds = [pe.id]; pa.projectId = pr.id; pa.peopleIds = [pe.id]; ch.projectId = pr.id; ch.parentId = pa.id;
    d.goals.push(g); d.people.push(pe); d.projects.push(pr); d.tasks.push(pa, ch);
    if (preCommit) { p.stash(d); } else {
      const realCreate = v.writer.create; v.writer.create = async () => { throw new Error('磁盘满了'); };
      const say = console.error; console.error = () => {}; try { await assert.rejects(p.commit(d), /写回失败/); } finally { console.error = say; v.writer.create = realCreate; }
    }
    u.free(owner);
    const u2 = createUnwritten(store, v.writer, YAML.parse);
    const chKey = u2.all().find(([, x]) => x.title === '子任务')[0];
    const r = await u2.land(chKey, () => {}); assert.equal(r?.state, 'written', `${preCommit ? '写前断电' : '写失败'} ${title}`);
    const gPath = `${FOLDERS.goals}/${file}.md`, pePath = `${FOLDERS.people}/${file}.md`, prPath = `${FOLDERS.projects}/${file}.md`, paPath = `${FOLDERS.tasks}/${file}.md`, chPath = `${FOLDERS.tasks}/子任务.md`;
    assert.deepEqual(v.source.frontmatter(prPath).goals, [`[[${file}]]`]); assert.deepEqual(v.source.frontmatter(prPath).people, [`[[${file}]]`]);
    assert.equal(v.source.frontmatter(paPath).project, `[[${file}]]`); assert.deepEqual(v.source.frontmatter(paPath).people, [`[[${file}]]`]);
    assert.equal(v.source.frontmatter(chPath).project, `[[${file}]]`); assert.equal(v.source.frontmatter(chPath).parent, `[[${file}]]`);
    await ix.rebuild(); const d2 = buildModel(ix, clock, null);
    assert.deepEqual(d2.projects.find(x => x.id === prPath).goalIds, [gPath]); assert.deepEqual(d2.projects.find(x => x.id === prPath).peopleIds, [pePath]);
    assert.equal(d2.tasks.find(x => x.id === paPath).projectId, prPath); assert.deepEqual(d2.tasks.find(x => x.id === paPath).peopleIds, [pePath]);
    assert.equal(d2.tasks.find(x => x.id === chPath).projectId, prPath); assert.equal(d2.tasks.find(x => x.id === chPath).parentId, paPath);
  }
});

if (failed) { console.error(`\n✗ ${failed} 项失败，${passed} 项通过`); process.exitCode = 1; } else console.log(`\n✓ 新建和改名的条目，链接写的是文件名：${passed} 项全部通过`);
