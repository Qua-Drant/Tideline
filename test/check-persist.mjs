// 回归配置快照、部分失败后的重试和未知清单关联。全部在内存里，不读写仓库。
import assert from 'node:assert/strict';
import YAML from 'yaml';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault} from './mem-vault.mjs';
import {Index, FOLDERS} from '../src/data/index.ts';
import {buildModel} from '../src/data/model.ts';
import {createPersist} from '../src/data/persist.ts';

// 内存仓库（属性块切分认 LF 与 CRLF，见 mem-vault.mjs）
// 另加两篇“已完成但笔记里没写 completed”的任务与目标（P2-1）
const extra = {[`${FOLDERS.tasks}/没写完成日期.md`]: '---\nstatus: done\nscheduled: 2026-10-01\n---\n', [`${FOLDERS.goals}/没写达成日期.md`]: '---\nplanned: 1\nstatus: done\n---\n'};
const vault = memVault([...Object.entries(sandboxFiles()), ...Object.entries(extra)]), {files, source, writer} = vault;
const index = new Index(source); await index.build();
const d = buildModel(index, {date: TODAY, time: NOW}, null);
const persist = createPersist(writer); persist.reset(d);
// P2-1：快照建好后只是跨过午夜（时钟日期变了），不该给任何条目写上新的完成日期
d.clock.date = '2099-01-01';
assert.equal(await persist.commit(d), 0, '只改时钟日期就写了笔记');
assert.equal(vault.writes.length, 0, JSON.stringify(vault.writes));
assert.equal(source.frontmatter(`${FOLDERS.tasks}/没写完成日期.md`).completed, undefined);
d.clock.date = TODAY;
console.log('✓ 只改时钟日期、不改条目：commit 返回 0，没有写入');
d.lists.push({id: '新清单', title: '新清单', archived: false});
await persist.commit(d);
assert(source.frontmatter(FOLDERS.config).lists.some(l => l.title === '新清单'));
console.log('✓ 配置回调与修改前的快照比较，实际写出新清单');
d.tasks.push({id: 'task-retry', title: '部分失败验证', status: 'open', priority: 'medium', peopleIds: [], listId: '新清单'});
d.lists.push({id: '失败时的清单', title: '失败时的清单', archived: false});
vault.failNext(FOLDERS.tasks + '/');
const originalError = console.error; console.error = () => {};
try { await assert.rejects(persist.commit(d), /写回失败/); } finally { console.error = originalError; }
await persist.commit(d);
const taskPath = `${FOLDERS.tasks}/部分失败验证.md`;
assert.equal(source.frontmatter(taskPath).list, '新清单');
assert.equal([...files.keys()].filter(path => path.includes('部分失败验证')).length, 1);
assert(source.frontmatter(FOLDERS.config).lists.some(l => l.title === '失败时的清单'));
assert.equal(await persist.commit(d), 0);
console.log('✓ 部分写入失败后可重试，已建文件不重复，配置不丢失');
await writer.frontmatter(taskPath, fm => { fm.list = '暂时不在配置中的清单'; });
await index.build(); const reloaded = buildModel(index, {date: TODAY, time: NOW}, d);
assert.equal(reloaded.tasks.find(t => t.id === taskPath).listId, '暂时不在配置中的清单');
console.log('✓ 重载模型保留未知清单名，其他修改不会清空关联');

// P2-10：删除只认显式登记（d.trash）
{
  const {dropTasks, markDeleted, restoreDeleted} = await import('../src/data/trash.ts');
  await index.build(); const m = buildModel(index, {date: TODAY, time: NOW}, null); persist.reset(m);
  const [a, b, c, e] = m.tasks.filter(t => t.id.includes('/')).map(t => t.id);
  // 1. 只是从数组里消失、没登记：不删笔记；之后又出现也不当成新条目
  const lost = m.tasks.find(t => t.id === a); m.tasks = m.tasks.filter(t => t.id !== a); vault.writes.length = 0;
  assert.equal(await persist.commit(m), 0); assert(files.has(a)); assert.equal(vault.writes.length, 0);
  m.tasks.push(lost); assert.equal(await persist.commit(m), 0, '回来的条目被当成新条目写了一遍');
  console.log('✓ 没登记的消失不删笔记，回来后也不重写');
  // 2. 登记过的才删
  dropTasks(m, [b]); assert.equal(await persist.commit(m), 1); assert(!files.has(b)); assert(!m.trash.has(b));
  console.log('✓ dropTasks 登记后 commit 才进回收站，删完出队');
  // 3. 撤销期：登记了但在 hold 里先不删，hold 结束后删；跨一次模型重建（lower.model 的做法）队列仍在
  const hold = new Set([c]); m.tasks = m.tasks.filter(t => t.id !== c); markDeleted(m, [c]);
  assert.equal(await persist.commit(m, {hold}), 0); assert(files.has(c));
  await index.build(); Object.assign(m, buildModel(index, {date: TODAY, time: NOW}, m)); persist.reset(m); m.tasks = m.tasks.filter(t => !hold.has(t.id));
  assert(m.trash.has(c), '模型重建后删除队列丢了');
  hold.delete(c); assert.equal(await persist.commit(m, {hold}), 1); assert(!files.has(c));
  console.log('✓ 撤销期内不删，纸条消失后删；模型重建时沿用队列');
  // 4. 撤销删除：取消登记，放回去，不删
  const back = m.tasks.find(t => t.id === e); hold.add(e); m.tasks = m.tasks.filter(t => t.id !== e); markDeleted(m, [e]);
  await persist.commit(m, {hold}); restoreDeleted(m, [e]); hold.delete(e); m.tasks.push(back);
  assert.equal(await persist.commit(m, {hold}), 0); assert(files.has(e)); assert(!m.trash.has(e));
  console.log('✓ 撤销删除：取消登记，笔记不动');
  // 5. 还没写成笔记就撤销的新条目：登记了也不碰文件，出队
  m.tasks.push({id: 'task-tmp', title: '临时', status: 'open', priority: 'medium', peopleIds: []}); dropTasks(m, ['task-tmp']);
  assert.equal(await persist.commit(m), 0); assert(!m.trash.has('task-tmp'));
  console.log('✓ 没写成笔记的新条目撤销：不碰文件，出队');
}

// 1.1.0（#18）：项目↔文献双文件半失败幂等重试、Zotero [[citekey]] 不改文件名与双向全清、项目↔想法单向写不改 source、里程碑不写假 date
{
  const zoteroPath = `${FOLDERS.literature}/zhang2024sar.md`;
  const zoteroRaw = [
    '---',
    'citekey: zhang2024sar',
    'title: Dual-Polarimetric SAR and Optical Subpixel Coastline Registration',
    'itemType: journalArticle',
    'year: 2024',
    'authors: Zhang, L.; Chen, H.',
    '---',
    '## Annotations',
    '- 相位一致性约束显著降低了潮间带高浊度水体的误检率。',
    '',
  ].join('\n');
  const normalLitPath = `${FOLDERS.literature}/跨模态特征对齐中的相位一致性约束.md`;
  const normalLitRaw = '---\nstage: to-deep\nyear: 2025\n---\n第一段结论保持不变。\n';
  const ideaWithSourcePath = `${FOLDERS.ideas}/自适应潮位残差注意力.md`;
  const ideaWithSourceRaw = '---\nstage: growing\nsource: "[[完成方法与实验初稿]]"\ncreated: 2026-10-28\n---\n想法正文原样保留。\n';
  const projPath = `${FOLDERS.projects}/SAR-光学海岸线多尺度提取.md`;
  const projRaw = [
    '---',
    'status: active',
    'milestones:',
    '  - title: 统一潮位校正基准',
    '    state: done',
    '---',
    '海岸线提取项目说明。',
    '',
  ].join('\n');

  const v2 = memVault([
    ...Object.entries(sandboxFiles()),
    [zoteroPath, zoteroRaw],
    [normalLitPath, normalLitRaw],
    [ideaWithSourcePath, ideaWithSourceRaw],
    [projPath, projRaw],
  ]);
  const ix2 = new Index(v2.source);
  await ix2.build();
  const m2 = buildModel(ix2, {date: TODAY, time: NOW}, null);
  const p2 = createPersist(v2.writer);
  p2.reset(m2);

  const proj = m2.projects.find(p => p.id === projPath);
  const litNormal = m2.literature.find(l => l.id === normalLitPath);
  const litZotero = m2.literature.find(l => l.id === zoteroPath);
  const idea = m2.ideas.find(i => i.id === ideaWithSourcePath);
  assert(proj && litNormal && litZotero && idea);
  assert.equal(litZotero.source, 'zotero');

  // 1. 项目↔文献双向关联：第 1 个文件（项目）写入成功、第 2 个文件（文献）抛错 → 快照回退 → 幂等重试后双文件一致
  proj.literatureIds.push(litNormal.id);
  litNormal.projectIds.push(proj.id);
  v2.failNext(FOLDERS.literature + '/');
  const origErr = console.error; console.error = () => {};
  try {
    await assert.rejects(() => p2.commit(m2), /写回失败/);
  } finally {
    console.error = origErr;
  }
  assert.deepEqual(v2.source.frontmatter(projPath).literature, [`[[${litNormal.title}]]`], '第 1 个文件（项目）已写入');
  assert.equal(v2.source.frontmatter(normalLitPath).projects, undefined, '第 2 个文件（文献）因注入故障尚未写入');

  // 幂等重试：不重做内存操作，直接再次 commit 应补齐第 2 个文件且两边完全一致
  await p2.commit(m2);
  assert.deepEqual(v2.source.frontmatter(projPath).literature, [`[[${litNormal.title}]]`]);
  assert.deepEqual(v2.source.frontmatter(normalLitPath).projects, [`[[${proj.title}]]`]);
  assert.equal(await p2.commit(m2), 0, '重试成功后快照已对齐，再次 commit 应为 0 写入');
  console.log('✓ 项目↔文献双向关联：双文件半失败回退快照，幂等重试后两边恢复一致');

  // 2. 项目↔文献取消关联半失败重试：两边均彻底清除
  proj.literatureIds = proj.literatureIds.filter(id => id !== litNormal.id);
  litNormal.projectIds = litNormal.projectIds.filter(id => id !== proj.id);
  v2.failNext(FOLDERS.literature + '/');
  console.error = () => {};
  try {
    await assert.rejects(() => p2.commit(m2), /写回失败/);
  } finally {
    console.error = origErr;
  }
  await p2.commit(m2);
  assert.equal(v2.source.frontmatter(projPath).literature, undefined, '取消关联重试后项目 literature 已清空');
  assert.equal(v2.source.frontmatter(normalLitPath).projects, undefined, '取消关联重试后文献 projects 已清空');
  console.log('✓ 项目↔文献双向取消关联：半失败重试后项目与文献两边均无残留幽灵关联');

  // 3. Zotero 文献边界：固定写 [[citekey]]、绝不重命名文件、取消关联时两边全清
  proj.literatureIds.push(litZotero.id);
  litZotero.projectIds.push(proj.id);
  litZotero.title = '被页面临时改动的显示标题（不应触发 Zotero 文件重命名）';
  await p2.commit(m2);
  assert(v2.files.has(zoteroPath), 'Zotero 文献文件名绝不能被重命名');
  assert.equal([...v2.files.keys()].some(k => k.includes('被页面临时改动')), false);
  assert.deepEqual(v2.source.frontmatter(projPath).literature, ['[[zhang2024sar]]'], '项目 literature 必须固定写 [[citekey]]');
  assert.deepEqual(v2.source.frontmatter(zoteroPath).projects, [`[[${proj.title}]]`], 'Zotero 文献 projects 同步写入关联项目');
  assert.equal(v2.source.frontmatter(zoteroPath).citekey, 'zhang2024sar', 'Zotero 原有属性不丢失');
  assert(v2.files.get(zoteroPath).includes('相位一致性约束显著降低了潮间带高浊度水体的误检率'), 'Zotero 标注正文零损');

  proj.literatureIds = proj.literatureIds.filter(id => id !== zoteroPath);
  litZotero.projectIds = litZotero.projectIds.filter(id => id !== proj.id);
  await p2.commit(m2);
  assert.equal(v2.source.frontmatter(projPath).literature, undefined, 'Zotero 文献解绑后项目 literature 清空');
  assert.equal(v2.source.frontmatter(zoteroPath).projects, undefined, 'Zotero 文献解绑后文献 projects 清空');
  console.log('✓ Zotero 文献边界：固定写 [[citekey]]、不重命名文件、取消关联两边全清');

  // 4. 项目↔想法单向写：只写项目 ideas，绝不触碰想法笔记与 想法.source
  v2.writes.length = 0;
  proj.ideaIds.push(idea.id);
  idea.projectIds = [proj.id];
  await p2.commit(m2);
  assert.deepEqual(v2.source.frontmatter(projPath).ideas, [`[[${idea.title}]]`]);
  assert.equal(v2.writes.some(([, target]) => target === ideaWithSourcePath), false, '项目关联想法绝不能写入想法笔记');
  assert.equal(v2.files.get(ideaWithSourcePath), ideaWithSourceRaw, '想法笔记（含 source）必须逐字节不变');

  v2.writes.length = 0;
  proj.ideaIds = [];
  idea.projectIds = [];
  await p2.commit(m2);
  assert.equal(v2.source.frontmatter(projPath).ideas, undefined);
  assert.equal(v2.writes.some(([, target]) => target === ideaWithSourcePath), false);
  assert.equal(v2.source.frontmatter(ideaWithSourcePath).source, '[[完成方法与实验初稿]]');
  console.log('✓ 项目↔想法单向写：仅写项目 ideas，想法笔记与 source 零改动');

  // 5. 项目里程碑增改删：只写 [{title, state}]，不写出内存假日期 date
  proj.stations.push({id: 'sn-1', title: '补充冬夏双季消融表', state: 'in_progress', date: '2026-11-20'});
  proj.stations[0].title = '统一潮位校正与投影基准';
  await p2.commit(m2);
  const savedMilestones = v2.source.frontmatter(projPath).milestones;
  assert.deepEqual(savedMilestones, [
    {title: '统一潮位校正与投影基准', state: 'done'},
    {title: '补充冬夏双季消融表', state: 'in_progress'},
  ]);
  assert.equal(savedMilestones.some(ms => 'date' in ms), false, '落盘 milestones 绝不能包含内存插值 date');
  console.log('✓ 项目里程碑写回：准确落盘 [{title, state}] 且不写出假 date');
}

// 新条目没建成时“下次操作时重试”：在任务、项目、人物、目标、想法互相关联的一批新条目里，让每一处写入轮流失败一次，重试后的路径、关联和内容都和一次写成的一样
{
  const added = m => { const add = (k, x) => m[k].push(x);
    add('projects', {id: 'new-p', title: '新项目', status: 'active', goalIds: ['new-g'], peopleIds: ['new-h'], ideaIds: ['new-i'], literatureIds: [], stations: [], description: '项目说明'}); add('goals', {...m.goals[0], id: 'new-g', title: '新目标'}); add('people', {...m.people[0], id: 'new-h', name: '新人物', history: []});
    m.ideas.unshift({id: 'new-i', title: '新想法', body: '想法 #甲\n第二行', stage: 'seed', review: false, tag: '甲', tags: ['甲'], created: `${TODAY} ${NOW}:07`, untitled: true, projectIds: []});
    add('tasks', {id: 'new-t', title: '新任务', status: 'open', priority: 'high', projectId: 'new-p', peopleIds: ['new-h'], listId: null, description: '任务说明', markdown: '任务说明'}); add('tasks', {id: 'new-u', title: '新任务', status: 'open', priority: 'medium', projectId: 'new-p', parentId: 'new-t', peopleIds: [], listId: null}); m.ui.taskDetail = 'new-t'; };
  const start = async () => { const v = memVault(Object.entries(sandboxFiles())), ix = new Index(v.source); await ix.build(); const m = buildModel(ix, {date: TODAY, time: NOW}, null), per = createPersist(v.writer); per.reset(m); return {v, m, per}; };
  const refs = m => [m.tasks, m.projects, m.goals, m.people, m.ideas].map(l => l.map(x => [x.id, x.projectId, x.parentId, x.peopleIds, x.goalIds, x.ideaIds])).concat([[m.ui.taskDetail]]), notes = v => Object.fromEntries([...v.files].map(([p]) => [p, [v.source.frontmatter(p), v.files.get(p).replace(/^---\n[\s\S]*?---\n/, '')]]));
  const whole = await start(); added(whole.m); await whole.per.commit(whole.m); const want = notes(whole.v), wantRefs = refs(whole.m), steps = whole.v.writes.length; assert(steps >= 8); for (const p of ['项目/新项目.md', '目标/新目标.md', '人物/新人物.md', '想法/新想法.md', '任务/新任务.md', '任务/新任务 2.md']) assert(want[p], p); assert.equal(whole.m.tasks.at(-1).projectId, '项目/新项目.md'); assert.equal(want['任务/新任务.md'][0].project, '[[新项目]]');
  console.error = () => {};
  try { for (let at = 0; at < steps; at++) for (const late of [false, true]) { // late：写进去了才报错
    const {v, m, per} = await start(); let n = 0, fine = false; for (const k of ['create', 'frontmatter', 'body']) { const f = v.writer[k]; v.writer[k] = async (...a) => { const hit = n++ === at; if (hit) fine = late && k !== 'frontmatter' && !a[0].startsWith('想法/'); if (hit && !late) throw new Error('断了'); await f(...a); if (hit) throw new Error('断了'); }; }
    added(m); const error = await per.commit(m).then(() => null, e => e); if (fine) assert.equal(error, null, '笔记已经和要写的一样，算写成'); else assert.match(String(error), /写回失败/); assert.deepEqual(refs(m), wantRefs, `第 ${at} 处失败时，id 和关联照样换成路径`); await per.commit(m); assert.deepEqual(notes(v), want, `第 ${at} 处失败${late ? '（写完才报错）' : ''}，重试后`); assert.deepEqual(refs(m), wantRefs); assert.equal(await per.commit(m), 0, '写成以后不再写');
  } } finally { console.error = originalError; }
  console.log(`✓ 互相关联的新条目，${steps} 处写入轮流失败：重试后路径、关联、内容都和一次写成的一样`);
}

// 新想法一次写成一篇；没写成的认得出来，半份的接着写或收走，别人的不碰
{
  const start = async () => { const v = memVault(Object.entries(sandboxFiles())), ix = new Index(v.source); await ix.build(); const m = buildModel(ix, {date: TODAY, time: NOW}, null), per = createPersist(v.writer); per.reset(m); return {v, m, per, mine: () => [...v.files.keys()].filter(k => k.startsWith('想法/买菜')).sort()}; };
  const idea = (body, x = {}) => ({id: 'new-' + body.length, title: '买菜', body, stage: 'seed', review: false, tag: '', tags: [], created: `${TODAY} ${NOW}:07`, untitled: true, projectIds: [], ...x}), P = '想法/买菜.md', P2 = '想法/买菜 2.md';
  /** 下一次新建写到一半断掉：磁盘上留下 half(全文)；返回 null 就什么也不留 */
  const cut = (v, half, message = '断了') => { const f = v.writer.create; v.writer.create = async (p, text) => { v.writer.create = f; const h = half(text); if (h !== null) v.files.set(p, h); throw message instanceof Error ? message : new Error(message); }; };
  console.error = () => {};
  try {
    { const {v, m, per} = await start(); m.ideas.unshift(idea('买菜\n鸡蛋', {tag: 'yes', tags: ['yes', '生活/厨房', '2026', 'a: b'], source: '某个项目'})); await per.commit(m); assert.deepEqual(v.source.frontmatter(P), {stage: 'seed', tags: ['yes', '生活/厨房', '2026', 'a: b'], source: '[[某个项目]]', created: `${TODAY} ${NOW}:07`, untitled: true}); assert.match(v.files.get(P), /^---\nstage: seed\ntags:\n  - "yes"\n  - 生活\/厨房\n[\s\S]*\ncreated: \d{4}-\d\d-\d\d \d\d:\d\d:07\nuntitled: true\n---\n买菜\n鸡蛋\n$/); assert.equal(per.unmade(P), null); }
    for (const [half, note] of [[() => null, '什么也没留下'], [() => '', '空文件'], [t => t.slice(0, 30), '半份'], [t => t, '全写了才报错']]) {
      { const {v, m, per, mine} = await start(); m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, half); await assert.rejects(per.commit(m), /写回失败：想法\/买菜\.md/); assert.equal(per.unmade(P).why, '断了', note); await per.commit(m); assert.deepEqual(mine(), [P], note); assert.match(v.files.get(P), /untitled: true\n---\n买菜\n鸡蛋\n$/, note + '：重试后补全'); assert.equal(per.unmade(P), null); assert.equal(await per.commit(m), 0); }
      { const {v, m, per, mine} = await start(), trashed = []; v.writer.trash = async p => { trashed.push(p); v.files.delete(p); }; m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, half); await assert.rejects(per.commit(m)); m.ideas.shift(); const left = mine().length; await per.commit(m); assert.deepEqual(mine(), [], note + '：不再写的，半份收走'); assert.equal(trashed.length, left); }
    }
    // 断掉以后，那个位置上来了别人写的笔记：不覆盖、不删
    for (const keep of [true, false]) { const {v, m, per, mine} = await start(), other = '---\nuntitled: true\n---\n别人写的\n'; m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, () => null); await assert.rejects(per.commit(m)); v.files.set(P, other); if (!keep) { m.ideas.shift(); await per.commit(m); assert.deepEqual(mine(), [P]); } else { await per.commit(m); assert.deepEqual(mine(), [P2, P]); assert.equal(m.ideas[0].id, P2); } assert.equal(v.files.get(P), other); }
    // 写失败时什么也没看到、或者报同名：之后出现在那里的都不算自己的，空的、半份模样的也一样。想法不再写了：不收走；重试：不往里填，换个名字
    for (const [message, why] of [['ENOSPC', '磁盘错误'], ['File already exists.', '同名已存在']]) for (const [half, what] of [[() => '', '空笔记'], [t => t.slice(0, 30), '半份模样的'], [t => t, '一模一样的']]) for (const again of [false, true]) for (const between of [false, true]) {
      const {v, m, per, mine} = await start(), at = `${why}，${what}，${again ? '重试' : '不再写'}${between ? '，中间又写回过一次' : ''}`, trashed = []; v.writer.trash = async p => { trashed.push(p); v.files.delete(p); }; let text = ''; m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, t => { text = t; return null; }, message); await assert.rejects(per.commit(m)); const [i] = m.ideas; m.ideas.shift(); if (between) await per.commit(m);
      v.files.set(P, half(text)); if (again) m.ideas.unshift(between ? idea('买菜\n鸡蛋') : i); m.tasks[0].title += '。'; await per.commit(m); assert.deepEqual(trashed, [], at + '：不进回收站'); assert.equal(v.files.get(P), half(text), at + '：原样'); assert.deepEqual(mine(), again ? [P2, P] : [P], at); if (again) assert.match(v.files.get(P2), /\n买菜\n鸡蛋\n$/);
    }
    // 报同名的那次，即使马上就看得到那篇笔记，也不是自己建的
    for (const again of [false, true]) { const {v, m, per, mine} = await start(); m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, () => '', 'File already exists.'); await assert.rejects(per.commit(m)); assert.match(per.unmade(P).why, /同名/); if (!again) m.ideas.shift(); m.tasks[0].title += '。'; await per.commit(m); assert.equal(v.files.get(P), ''); assert.deepEqual(mine(), again ? [P2, P] : [P]); }
    // 同名还有别的说法：系统的错误码、中文提示
    for (const error of [Object.assign(new Error('写不进去'), {code: 'EEXIST'}), 'EEXIST: 写不进去', '目标文件已存在']) for (const again of [false, true]) { const {v, m, per, mine} = await start(); m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, () => '', error); await assert.rejects(per.commit(m)); assert.match(per.unmade(P).why, /同名/, String(error)); if (!again) m.ideas.shift(); await per.commit(m); assert.equal(v.files.get(P), '', '别人的空笔记不动'); assert.deepEqual(mine(), again ? [P2, P] : [P]); }
    // 自己留下的半份，后来被人改过或接着写了：不收走，也不覆盖
    for (const again of [false, true]) { const {v, m, per, mine} = await start(); m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, t => t.slice(0, 30)); await assert.rejects(per.commit(m)); v.files.set(P, v.files.get(P).slice(0, 20)); const now = v.files.get(P); if (!again) { m.ideas.shift(); await per.commit(m); assert.deepEqual(mine(), [P]); } else { await assert.rejects(per.commit(m)); assert.match(per.unmade(P).why, /同名/); await per.commit(m); assert.deepEqual(mine(), [P2, P]); } assert.equal(v.files.get(P), now); }
    // 断掉后马上看得到、但内容不是要写的那一截：也不算自己的
    for (const again of [false, true]) { const {v, m, per, mine} = await start(); m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, () => '别人写的\n'); await assert.rejects(per.commit(m)); if (!again) m.ideas.shift(); await per.commit(m); assert.equal(v.files.get(P), '别人写的\n'); assert.deepEqual(mine(), again ? [P2, P] : [P]); }
    // 半份这次没收走（移到回收站失败）：记录留着，下次再收
    { const {v, m, per, mine} = await start(), trash = v.writer.trash; m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, t => t.slice(0, 30)); await assert.rejects(per.commit(m)); m.ideas.shift(); v.writer.trash = async () => { throw new Error('EBUSY'); }; await assert.rejects(per.commit(m)); assert.deepEqual(mine(), [P]); v.writer.trash = trash; await per.commit(m); assert.deepEqual(mine(), []); }
    // 用完就清：不再写、也没有要收的，记录不留；还在等着重试的留着
    for (const half of [() => null, t => t.slice(0, 30)]) { const {v, m, per} = await start(); m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, half); await assert.rejects(per.commit(m)); assert(per.unmade(P)); m.ideas.shift(); await per.commit(m); assert.equal(per.unmade(P), null); }
    // 磁盘上有只差大小写的同名笔记（索引里查不到）：下一次换个名字
    { const {v, m, per, mine} = await start(); m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, () => null, 'File already exists.'); await assert.rejects(per.commit(m)); await per.commit(m); assert.deepEqual(mine(), [P2]); }
    // 前一条没写成，又记了一条同样开头的：各是各的
    { const {v, m, per, mine} = await start(); m.ideas.unshift(idea('买菜\n鸡蛋')); cut(v, () => ''); await assert.rejects(per.commit(m)); m.ideas.unshift(idea('买菜\n牛奶和面')); await per.commit(m); assert.deepEqual(mine(), [P2, P]); assert.match(v.files.get(P), /鸡蛋/); assert.match(v.files.get(P2), /牛奶/); }
  } finally { console.error = originalError; }
  console.log('✓ 新想法一次写成；写到一半断掉的接着写或收走，同名的、别人写的不碰');
}

// 已有的笔记改名没改成：编号退回原来的，下次再改，不在新名字下另建一篇；正文、手写的属性和别处指向它的链接都还在
{
  const BODY = '第一段 [[没有这一篇]]\r\n\r\n## 手写的一节\r\n- [[某处|别名]]\r\n', text = fm => `---\n${YAML.stringify(fm)}---\n`.replace(/\n/g, '\r\n') + BODY;
  // 每类一篇，另有一篇指着它；edit 是和改名一起改的属性：[改模型, 笔记里的键, 新值]
  const KINDS = {
    tasks: [{mine: '手写的', status: 'open', priority: 'medium'}, ['任务/指着它.md', {status: 'open', priority: 'medium', parent: '[[旧名]]'}], [x => { x.priority = 'high'; }, 'priority', 'high']],
    projects: [{mine: '手写的', status: 'active'}, ['任务/指着它.md', {status: 'open', priority: 'medium', project: '[[旧名]]'}], [x => { x.due = '2026-12-31'; }, 'due', '2026-12-31']],
    goals: [{mine: '手写的', planned: 3}, ['项目/指着它.md', {status: 'active', goals: ['[[没有这个目标]]', '[[旧名]]']}], [x => { x.planned = 5; }, 'planned', 5]],
    people: [{mine: '手写的', initial: '旧'}, ['任务/指着它.md', {status: 'open', priority: 'medium', people: ['没有链接的人', '[[旧名]]']}], [x => { x.cadence = 7; }, 'cadence', 7]],
    ideas: [{mine: '手写的', stage: 'seed', created: '2026-10-28'}, ['项目/指着它.md', {status: 'active', ideas: ['[[旧名]]']}], [x => { x.stage = 'growing'; }, 'stage', 'growing']],
    literature: [{mine: '手写的', stage: 'to-deep'}, ['项目/指着它.md', {status: 'active', literature: ['[[旧名]]']}], [x => { x.stage = 'done'; }, 'stage', 'done']],
  };
  console.error = () => {};
  try { for (const [kind, [fm, [ref, refFm], [edit, key, value]]] of Object.entries(KINDS)) {
    const OLD = `${FOLDERS[kind]}/旧名.md`, NEW = `${FOLDERS[kind]}/新名.md`, was = text(fm), refWas = text(refFm), nameKey = kind === 'people' ? 'name' : 'title', view = {title: '指着它的', filter: {kind: 'project', project: '[[旧名]]'}};
    const start = async () => {
      const v = memVault([...Object.entries(sandboxFiles()), [OLD, was], [ref, refWas]]), moves = []; await v.writer.frontmatter(FOLDERS.config, c => { c.views = [view]; }); const config = v.files.get(FOLDERS.config);
      const make = v.writer.create; v.writer.create = async (p, s) => { if (v.files.has(p)) throw new Error('File already exists.'); await make(p, s); }; // 和 Obsidian 一样：已经有了就报错
      const ix = new Index(v.source); await ix.build(); const m = buildModel(ix, {date: TODAY, time: NOW}, null), per = createPersist(v.writer, {moved: (a, b) => moves.push([a, b])}); per.reset(m); v.writes.length = 0;
      const x = m[kind].find(y => y.id === OLD); m.ui.picked = OLD; assert(x, kind);
      return {v, m, per, x, moves, call: name => { x[nameKey] = name; }, mine: () => [...v.files.keys()].filter(p => /\/[旧新]名( \d+)?\.md$/.test(p)), points: () => JSON.stringify(v.source.frontmatter(ref)).match(/\[\[[旧新]名\]\]/g), views: () => v.source.frontmatter(FOLDERS.config).views, config,
        /** 下一次改名报错；moved：其实改成了才报 */ jam(moved = false) { const f = v.writer.rename; v.writer.rename = async (a, b) => { v.writer.rename = f; if (moved) await f(a, b); throw new Error('EBUSY'); }; }};
    };
    const done = async (w, path, note) => { assert.deepEqual(w.mine(), [path], note); assert.equal(w.x.id, path, note); assert.equal(w.m.ui.picked, path, note); assert.deepEqual(w.points(), [`[[${path === OLD ? '旧' : '新'}名]]`], note + '：别处的链接'); assert(w.v.files.get(path).endsWith(BODY), note + '：正文'); assert.equal(await w.per.commit(w.m), 0, note + '：之后没有要写的'); };
    { // 没改成：退回原来的编号，再保存就改过去；名字改回来，每一篇都和原来逐字节相同
      const w = await start(); w.call('新名'); w.jam(); await assert.rejects(w.per.commit(w.m), /写回失败/); assert.deepEqual(w.mine(), [OLD], kind); assert.equal(w.x.id, OLD, kind + '：编号退回原来的'); assert.equal(w.m.ui.picked, OLD); assert.equal(w.v.files.get(OLD), was); assert(w.per.pending(w.m), kind + '：改名还记着，不按旧笔记重建');
      await w.per.commit(w.m); assert.equal(w.v.files.get(NEW), was); await done(w, NEW, kind + '：再保存'); if (kind === 'ideas') assert.deepEqual(w.moves, [[OLD, NEW], [NEW, OLD], [OLD, NEW]], '页面跟着换编号');
      w.call('旧名'); await w.per.commit(w.m); await done(w, OLD, kind + '：名字改回来'); assert.equal(w.v.files.get(OLD), was); assert.equal(w.v.files.get(ref), refWas); assert.equal(w.v.files.get(FOLDERS.config), w.config);
    }
    { // 没改成，就把名字改回来：什么都没变过，指着它的也写回来
      const w = await start(); w.call('新名'); w.jam(); await assert.rejects(w.per.commit(w.m)); w.call('旧名'); await w.per.commit(w.m); await done(w, OLD, kind + '：没改成，改回来'); assert.equal(w.v.files.get(OLD), was); assert.equal(w.v.files.get(ref), refWas); assert.equal(w.v.files.get(FOLDERS.config), w.config);
    }
    { // 一起改的属性写进原来那篇
      const w = await start(); w.call('新名'); edit(w.x); w.jam(); await assert.rejects(w.per.commit(w.m)); assert.deepEqual(w.mine(), [OLD], kind); assert.deepEqual(w.v.source.frontmatter(OLD), {...fm, [key]: value}); await w.per.commit(w.m); await done(w, NEW, kind + '：连属性一起改'); assert.deepEqual(w.v.source.frontmatter(NEW), {...fm, [key]: value});
    }
    { // 其实改成了才报错：算改成了
      const w = await start(); w.call('新名'); edit(w.x); w.jam(true); await w.per.commit(w.m); await done(w, NEW, kind + '：改成了才报错'); assert.deepEqual(w.v.source.frontmatter(NEW), {...fm, [key]: value});
    }
    { // 改成了，接着写属性时断了：下次只补属性，不当成新的一篇
      const w = await start(); w.call('新名'); edit(w.x); w.v.failNext(NEW); await assert.rejects(w.per.commit(w.m)); assert.deepEqual(w.mine(), [NEW]); w.v.writes.length = 0; await w.per.commit(w.m); assert.deepEqual(w.v.writes.filter(([what]) => what !== 'edit'), [['frontmatter', NEW]], kind + '：只补没写成的'); await done(w, NEW, kind + '：属性没写成'); assert.deepEqual(w.v.source.frontmatter(NEW), {...fm, [key]: value});
    }
    { // 改成了，接着写属性时断了，又都改回来：每一篇都和原来逐字节相同
      const w = await start(), kept = structuredClone(w.x); w.call('新名'); edit(w.x); w.v.failNext(NEW); await assert.rejects(w.per.commit(w.m)); w.call('旧名'); w.x[key] = kept[key]; await w.per.commit(w.m); await done(w, OLD, kind + '：都改回来'); assert.equal(w.v.files.get(OLD), was); assert.equal(w.v.files.get(ref), refWas); assert.equal(w.v.files.get(FOLDERS.config), w.config);
    }
  } } finally { console.error = originalError; }
  console.log('✓ 已有的笔记改名没改成：退回原来的编号，再保存只有一篇，正文、属性和指向它的链接都对；其实改成了的不再改一遍');
}

// 同一批里有改名的：写成的每一处都要记下，改了回去才写得回来。每次写完，磁盘上的和页面上的都一致
{
  const [IDEA, NEW, BARE, A, B, Q] = ['想法/来源想法.md', '想法/来源想法新名.md', '想法/没有来源.md', '项目/甲项目.md', '项目/乙项目.md', `${FOLDERS.quarters}/${TODAY.slice(0, 4)}-Q${Math.ceil(Number(TODAY.slice(5, 7)) / 3)}.md`], BOOK = '书籍/一本书.md', TASK = '任务/另一件.md';
  const text = (fm, body) => `---\n${YAML.stringify(fm)}---\n${body}`, model = async v => { const ix = new Index(v.source); await ix.build(); return buildModel(ix, {date: TODAY, time: NOW}, null); };
  const start = async () => {
    const v = memVault([...Object.entries(sandboxFiles()), [IDEA, text({stage: 'seed', created: '2026-10-28', source: '[[甲项目]]'}, '想法的正文\n')], [BARE, text({stage: 'seed', created: '2026-10-28'}, '另一条\n')], [A, text({status: 'active'}, '甲的说明\n')], [B, text({status: 'active'}, '')],
      [BOOK, text({stage: 'reading'}, '书的结论\n\n## 笔记\n书的笔记\n')], [TASK, text({status: 'open', priority: 'medium'}, '任务的正文\n')], [Q, text({wheel: {health: 6}, harvest: [{title: '一件', done: false}]}, '原来的小结\n')]]);
    const m = await model(v), per = createPersist(v.writer), was = new Map(v.files), of = (kind, id) => { const x = m[kind].find(y => y.id === id); assert(x, id); return x; }; per.reset(m);
    const look = d => ({ideas: d.ideas.map(x => [x.id, x.title, x.source || null, x.body, x.stage]).sort(), projects: d.projects.map(x => [x.id, x.title, x.description, x.due || null]).sort(), tasks: d.tasks.map(x => [x.id, x.title, x.priority, x.markdown ?? x.description ?? '']).sort(), books: d.books.map(x => [x.id, x.conclusion, d.libraryMeta['book|' + x.id]?.note || '']).sort(), wheel: d.review.wheel.map(w => w.value), text: d.review.quarterText, harvest: d.review.quarter.harvest});
    return {v, m, per, was, idea: of('ideas', IDEA), bare: of('ideas', BARE), a: of('projects', A), book: of('books', BOOK), task: of('tasks', TASK),
      /** 往这里写第 nth 次时报错 */ jam(what, path, nth = 1) { const f = v.writer[what]; v.writer[what] = async (p, ...x) => { if (path && p !== path || --nth) return f(p, ...x); v.writer[what] = f; throw new Error('EBUSY'); }; },
      async same(note) { assert.deepEqual(look(await model(v)), look(m), note); assert.equal(await per.commit(m), 0, note + '：之后没有要写的'); }};
  };
  const note = (w, x) => (w.m.libraryMeta['book|' + BOOK] ??= {}).note = x, health = (w, x) => { w.m.review.wheel.find(y => y.id === 'health').value = x; };
  // 每项：[改, 改回来, 哪一步没写成（没有的就是都写成了）]
  const EDITS = {
    想法的来源: [w => { w.idea.source = '乙项目'; }, w => { w.idea.source = '甲项目'; }],
    '想法的来源（原来没有）': [w => { w.bare.source = '乙项目'; }, w => { w.bare.source = undefined; }],
    '想法的来源（清空）': [w => { w.idea.source = undefined; }, w => { w.idea.source = '甲项目'; }],
    想法的正文: [w => { w.idea.body = '改了'; }, w => { w.idea.body = '想法的正文'; }],
    任务的属性和正文: [w => { w.task.priority = 'high'; w.task.markdown = '改了'; }, w => { w.task.priority = 'medium'; w.task.markdown = '任务的正文'; }],
    季度的小结: [w => { w.m.review.quarterText = '改了的小结'; }, w => { w.m.review.quarterText = '原来的小结'; }],
    季度的属性: [w => { health(w, 9); w.m.review.quarter.harvest[0][1] = true; }, w => { health(w, 6); w.m.review.quarter.harvest[0][1] = false; }],
    '季度的属性写成，小结没成': [w => { health(w, 9); w.m.review.quarterText = '改了的小结'; }, w => { health(w, 6); w.m.review.quarterText = '原来的小结'; }, ['body', Q]],
    '书的结论写成，笔记没成': [w => { w.book.conclusion = '改了的结论'; note(w, '改了的笔记'); }, w => { w.book.conclusion = '书的结论'; note(w, '书的笔记'); }, ['body', BOOK, 2]],
  };
  console.error = () => {};
  try {
    for (const [what, [edit, back, broken]] of Object.entries(EDITS)) for (const renamed of [false, true]) { // 改名没成，或者改名成了、别处没成；随后都改回来
      const w = await start(), name = `${what}（改名${renamed ? '成了' : '没成'}）`; w.a.title = '甲项目新名'; edit(w); if (!renamed) w.jam('rename'); if (broken) w.jam(...broken); else if (renamed) { w.m.lists.push({id: '新清单', title: '新清单', archived: false}); w.v.failNext(FOLDERS.config); }
      await assert.rejects(w.per.commit(w.m), /写回失败/, name); w.a.title = '甲项目'; back(w); if (renamed && !broken) w.m.lists.pop(); await w.per.commit(w.m); assert.deepEqual(w.v.files, w.was, name); await w.same(name);
    }
    { // 想法自己改名、来源都写成了，正文没成；来源改回来再保存
      const w = await start(); w.idea.title = '来源想法新名'; w.idea.source = '乙项目'; w.idea.body = '改了'; w.jam('body', NEW); await assert.rejects(w.per.commit(w.m), /写回失败/); assert.equal(w.v.source.frontmatter(NEW).source, '[[乙项目]]');
      w.idea.source = '甲项目'; await w.per.commit(w.m); assert.equal(w.v.source.frontmatter(NEW).source, '[[甲项目]]'); await w.same('想法改名，来源改回来');
    }
  } finally { console.error = originalError; }
  console.log('✓ 同一批里有改名的：想法的来源、正文、属性、季度写成一处记一处，改回来都写得回去，磁盘和页面一致');
}
