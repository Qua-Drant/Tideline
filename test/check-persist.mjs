// 回归配置快照、部分失败后的重试和未知清单关联。全部在内存里，不读写仓库。
import assert from 'node:assert/strict';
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
