// Goals: upsert_goal changes only the lines it was asked to, follows the plugin's status rules, and checks every file before writing any.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {DEFAULT_ASK_READ, DEFAULT_NO_WRITE, expectCode, lineDiff, makeService, readBytes, readVaultFile, setPolicy, snapshotTree, suite, writeVaultFile} from './helpers.mjs';

const {check, done} = suite('test-goals');

const D = '2026-10-29';

await check('新建：planned 取整与范围，id 与 title 二选一，不收正文', async env => {
  const svc = makeService(env);
  const r = await svc.upsertGoal({title: '新目标'});
  assert.equal(r.created, true);
  assert.equal(readVaultFile(env.vaultDir, '目标/新目标.md'), '---\nplanned: 0\n---\n');
  const r2 = await svc.upsertGoal({title: '新目标', planned: 3.456, status: 'paused', resume: '2026-11-09', due: '2026-12-31'});
  assert.equal(r2.path, '目标/新目标 2.md');
  assert.equal(readVaultFile(env.vaultDir, '目标/新目标 2.md'), '---\nplanned: 3.46\nstatus: paused\ndue: 2026-12-31\nresume: 2026-11-09\n---\n');
  const r3 = await svc.upsertGoal({title: '新目标', on_conflict: 'return_existing'});
  assert.equal(r3.changed, false);
  assert.equal(r3.existed, true);
  assert.equal(r3.path, '目标/新目标.md');
  for (const planned of [168.01, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    await expectCode(svc.upsertGoal({id: '新目标', planned}), 'INVALID_ARGUMENTS', `planned ${planned}`);
  }
  await svc.upsertGoal({id: '新目标', planned: 168});
  assert.match(readVaultFile(env.vaultDir, '目标/新目标.md'), /planned: 168\n/);
  await svc.upsertGoal({id: '新目标', planned: 0.005});
  assert.match(readVaultFile(env.vaultDir, '目标/新目标.md'), /planned: 0\.01\n/);
  const before = snapshotTree(env.vaultDir);
  await expectCode(svc.upsertGoal({id: '新目标', title: 'x'}), 'INVALID_ARGUMENTS', 'id and title');
  await expectCode(svc.upsertGoal({}), 'INVALID_ARGUMENTS', 'neither id nor title');
  await expectCode(svc.upsertGoal({id: '新目标', body: '正文'}), 'INVALID_ARGUMENTS', 'body');
  await expectCode(svc.upsertGoal({id: '新目标', markdown: '正文'}), 'INVALID_ARGUMENTS', 'markdown');
  await expectCode(svc.upsertGoal({title: '带正文', body: '正文'}), 'INVALID_ARGUMENTS', 'create with body');
  await expectCode(svc.upsertGoal({id: '新目标', planned: 200}), 'INVALID_ARGUMENTS', 'planned > 168');
  assert.equal(fs.existsSync(path.join(env.vaultDir, '目标', '带正文.md')), false);
  assert.deepEqual(snapshotTree(env.vaultDir), before, 'refused calls must not write');
});

await check('更新：正文和手写的键逐字节不变，只改要改的行', async env => {
  const original = [
    '---',
    '# 目标注释保留',
    'planned: 5 # 行内注释',
    "area: '研究'",
    'owner: "我"',
    'projects: 手写的不应被改',
    '---',
    '目标正文第一段。',
    '',
    '## 我的小节',
    '- 手写条目',
    '',
  ].join('\r\n');
  writeVaultFile(env.vaultDir, '目标/手写目标.md', original);
  const svc = makeService(env);
  const r = await svc.upsertGoal({id: '手写目标', planned: 7.5, due: '2027-01-31'});
  assert.equal(r.changed, true);
  const after = readVaultFile(env.vaultDir, '目标/手写目标.md');
  assert.ok(after.endsWith(original.slice(original.indexOf('---\r\n目标正文') + 5)), 'body changed');
  assert.ok(!after.replace(/\r\n/g, '').includes('\n'), 'CRLF style lost');
  const diff = lineDiff(original.replace(/\r\n/g, '\n'), after.replace(/\r\n/g, '\n'));
  assert.deepEqual(diff.removed, ['planned: 5 # 行内注释']);
  // The changed value is a new YAML node (shared frontmatter writer, same as every other write tool), so a comment
  // on that one line goes with the old value; comments and quotes on every other key stay.
  assert.deepEqual(diff.added.sort(), ['due: 2027-01-31', 'planned: 7.5'].sort());
  assert.equal(readVaultFile(env.vaultDir, '项目/实验设计.md').includes('手写目标'), false);
});

await check('状态规则：进行中、暂停、完成，旧的只写 resume 的笔记，不合法的组合', async env => {
  const svc = makeService(env);
  const rel = '目标/状态目标.md';
  writeVaultFile(env.vaultDir, rel, '---\nplanned: 4\n---\n正文\n');
  await svc.upsertGoal({id: '状态目标', status: 'paused', resume: '2026-11-20'});
  assert.equal(readVaultFile(env.vaultDir, rel), '---\nplanned: 4\nstatus: paused\nresume: 2026-11-20\n---\n正文\n');
  await svc.upsertGoal({id: '状态目标', status: 'done', date: '2026-11-02'});
  assert.equal(readVaultFile(env.vaultDir, rel), '---\nplanned: 4\nstatus: done\ncompleted: 2026-11-02\n---\n正文\n');
  await svc.upsertGoal({id: '状态目标', status: 'done', date: '2026-12-25'});
  assert.match(readVaultFile(env.vaultDir, rel), /completed: 2026-11-02/, 'existing completed must be kept');
  await svc.upsertGoal({id: '状态目标', status: 'active'});
  assert.equal(readVaultFile(env.vaultDir, rel), '---\nplanned: 4\n---\n正文\n');
  await svc.upsertGoal({id: '状态目标', status: 'done', completed: '2026-10-01'});
  assert.match(readVaultFile(env.vaultDir, rel), /completed: 2026-10-01/);
  await svc.upsertGoal({id: '状态目标', status: 'paused'});
  assert.equal(readVaultFile(env.vaultDir, rel), '---\nplanned: 4\nstatus: paused\n---\n正文\n');

  // Old note: resume without status counts as paused; done clears resume and fills completed
  writeVaultFile(env.vaultDir, '目标/旧目标.md', '---\nplanned: 1\nresume: 2026-10-01\n---\n');
  assert.equal((await svc.listGoals({id: '旧目标'})).goals[0].status, 'paused');
  await svc.upsertGoal({id: '旧目标', resume: '2026-12-01'});
  assert.equal(readVaultFile(env.vaultDir, '目标/旧目标.md'), '---\nplanned: 1\nresume: 2026-12-01\n---\n');
  await svc.upsertGoal({id: '旧目标', status: 'done', date: '2026-10-30'});
  assert.equal(readVaultFile(env.vaultDir, '目标/旧目标.md'), '---\nplanned: 1\nstatus: done\ncompleted: 2026-10-30\n---\n');

  const snap = snapshotTree(env.vaultDir);
  await expectCode(svc.upsertGoal({id: '旧目标', resume: '2026-12-01'}), 'INVALID_ARGUMENTS', 'resume on done goal');
  await expectCode(svc.upsertGoal({id: '旧目标', status: 'active', completed: '2026-12-01'}), 'INVALID_ARGUMENTS', 'completed on active');
  await expectCode(svc.upsertGoal({id: '旧目标', completed: null}), 'INVALID_ARGUMENTS', 'done without completed');
  await expectCode(svc.upsertGoal({id: '旧目标', status: 'paused', completed: '2026-12-01'}), 'INVALID_ARGUMENTS', 'completed on paused');
  await expectCode(svc.upsertGoal({id: '旧目标', due: '2026-02-30'}), 'INVALID_ARGUMENTS', 'invalid due');
  assert.deepEqual(snapshotTree(env.vaultDir), snap, 'refused calls must not write');
});

const PROJECT_WITH_LINKS = [
  '---',
  '# 项目注释',
  'status: active',
  'goals:',
  "  - '[[年度研究目标]]' # 单引号与行内注释",
  '  - "[[已删除的目标|别名]]"',
  '  - 纯文本目标',
  'ideas:',
  '  - "[[想法一]]"',
  '---',
  '链接项目说明。',
  '',
].join('\n');

await check('加减项目：只动 goals 列表，没有笔记的链接、纯文本、次序、引号都在', async env => {
  writeVaultFile(env.vaultDir, '项目/链接项目.md', PROJECT_WITH_LINKS);
  writeVaultFile(env.vaultDir, '项目/标量项目.md', "---\nstatus: active\ngoals: '[[年度研究目标]]'\n---\n");
  const svc = makeService(env);
  const r = await svc.upsertGoal({title: '新目标', projects: {add: ['链接项目', '标量项目', '项目/实验设计.md']}});
  assert.deepEqual(r.projects.added.sort(), ['项目/实验设计.md', '项目/标量项目.md', '项目/链接项目.md'].sort());
  const linked = readVaultFile(env.vaultDir, '项目/链接项目.md');
  assert.deepEqual(lineDiff(PROJECT_WITH_LINKS, linked), {removed: [], added: ["  - '[[新目标]]'"]});
  assert.ok(linked.indexOf("'[[新目标]]'") > linked.indexOf('纯文本目标'), 'new link must be appended after existing items');
  assert.equal(readVaultFile(env.vaultDir, '项目/标量项目.md'), "---\nstatus: active\ngoals:\n  - '[[年度研究目标]]'\n  - '[[新目标]]'\n---\n");
  const exp = readVaultFile(env.vaultDir, '项目/实验设计.md');
  assert.ok(exp.includes('  - "[[年度研究目标]]"\r\n  - "[[新目标]]"\r\n'), 'CRLF project: appended with double quotes');
  assert.ok(!readVaultFile(env.vaultDir, '目标/新目标.md').includes('projects'), 'goal note must not get a projects key');
  assert.deepEqual((await svc.listGoals({id: '新目标'})).goals[0].projects.map(p => p.title).sort(), ['实验设计', '标量项目', '链接项目'].sort());

  // Adding again is a no-op; removing only drops that goal's items
  const again = await svc.upsertGoal({id: '新目标', projects: {add: ['链接项目']}});
  assert.equal(again.changed, false);
  assert.deepEqual(again.projects.unchanged, ['项目/链接项目.md']);
  await svc.upsertGoal({id: '新目标', projects: {remove: ['链接项目']}});
  assert.equal(readVaultFile(env.vaultDir, '项目/链接项目.md'), PROJECT_WITH_LINKS);
  // Removing an existing goal that appears with an alias form keeps the others
  await svc.upsertGoal({id: '年度研究目标', projects: {remove: ['链接项目']}});
  assert.deepEqual(lineDiff(PROJECT_WITH_LINKS, readVaultFile(env.vaultDir, '项目/链接项目.md')), {
    removed: ["  - '[[年度研究目标]]' # 单引号与行内注释"],
    added: [],
  });
  // Removing the last item drops the key
  await svc.upsertGoal({id: '新目标', projects: {remove: ['标量项目']}});
  await svc.upsertGoal({id: '年度研究目标', projects: {remove: ['标量项目']}});
  assert.equal(readVaultFile(env.vaultDir, '项目/标量项目.md'), '---\nstatus: active\n---\n');
  await expectCode(svc.upsertGoal({id: '新目标', projects: {add: ['链接项目'], remove: ['链接项目']}}), 'INVALID_ARGUMENTS', 'add+remove');
});

await check('多文件先预检：不可写、不存在、受保护的项目让整次调用作罢，没有半截', async env => {
  writeVaultFile(env.vaultDir, '项目/锁定项目.md', '---\nstatus: active\ngoals:\n  - "[[年度研究目标]]"\n---\n');
  setPolicy(env, {askRead: [...DEFAULT_ASK_READ, '项目/私密项目.md'], noWrite: [...DEFAULT_NO_WRITE, '项目/锁定项目.md']});
  writeVaultFile(env.vaultDir, '项目/私密项目.md', '---\nstatus: active\n---\nPRIVATE_PROJECT_SENTINEL\n');
  const svc = makeService(env);
  const snap = snapshotTree(env.vaultDir);
  await expectCode(svc.upsertGoal({title: '孤儿目标', projects: {add: ['实验设计', '锁定项目']}}), 'POLICY_NO_WRITE_DENIED', 'noWrite project');
  await expectCode(svc.upsertGoal({title: '孤儿目标', projects: {add: ['实验设计', '不存在的项目']}}), 'NOT_FOUND', 'missing project');
  await expectCode(svc.upsertGoal({title: '孤儿目标', projects: {add: ['实验设计', '私密项目']}}), 'POLICY_ASK_READ_DENIED', 'askRead project');
  await expectCode(svc.upsertGoal({id: '年度研究目标', planned: 1, projects: {remove: ['锁定项目']}}), 'POLICY_NO_WRITE_DENIED', 'remove from noWrite project');
  assert.deepEqual(snapshotTree(env.vaultDir), snap, 'vault changed after aborted calls');
  assert.deepEqual(fs.readdirSync(env.undoDir), [], 'undo backups written for aborted calls');

  setPolicy(env, {askRead: DEFAULT_ASK_READ, noWrite: [...DEFAULT_NO_WRITE, '目标/']});
  const snap2 = snapshotTree(env.vaultDir);
  await expectCode(svc.upsertGoal({title: '孤儿目标', projects: {add: ['实验设计']}}), 'POLICY_NO_WRITE_DENIED', 'noWrite goals folder');
  assert.deepEqual(snapshotTree(env.vaultDir), snap2);
  assert.deepEqual(fs.readdirSync(env.undoDir), []);
});

await check('受保护的目标：列表里没有，按 id 读写都拒绝', async env => {
  writeVaultFile(env.vaultDir, '目标/私密目标.md', '---\nplanned: 9\n---\nPRIVATE_GOAL_SENTINEL\n');
  setPolicy(env, {askRead: [...DEFAULT_ASK_READ, '目标/私密目标.md'], noWrite: DEFAULT_NO_WRITE});
  const svc = makeService(env);
  const list = await svc.listGoals({date: D});
  assert.ok(!JSON.stringify(list).includes('私密目标'));
  await expectCode(svc.listGoals({id: '私密目标'}), 'POLICY_ASK_READ_DENIED', 'list_goals id');
  await expectCode(svc.upsertGoal({id: '私密目标', planned: 1}), 'POLICY_ASK_READ_DENIED', 'upsert_goal id');
  await expectCode(svc.upsertGoal({title: '私密目标', on_conflict: 'return_existing'}), 'POLICY_ASK_READ_DENIED', 'return_existing');
  assert.equal(readBytes(env.vaultDir, '目标/私密目标.md').toString('utf8'), '---\nplanned: 9\n---\nPRIVATE_GOAL_SENTINEL\n');
});

await check('旧的暂停目标（只写了 resume）：清掉 resume 仍是暂停', async env => {
  writeVaultFile(env.vaultDir, '目标/旧暂停.md', '---\r\nplanned: 3\r\nresume: 2026-11-15\r\n---\r\n手写正文\r\n');
  const r = await makeService(env).upsertGoal({id: '旧暂停', resume: null});
  assert.equal(r.after.status, 'paused');
  assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停.md'), '---\r\nplanned: 3\r\nstatus: paused\r\n---\r\n手写正文\r\n');
});

await check('不认识的状态：新建、更新都拒绝，一个字也不写', async env => {
  const svc = makeService(env), before = snapshotTree(env.vaultDir);
  for (const status of ['archived', 'Active', '']) for (const which of [{title: '非法状态'}, {id: '年度研究目标'}]) await expectCode(svc.upsertGoal({...which, status}), 'INVALID_ARGUMENTS', JSON.stringify({...which, status}));
  assert.deepEqual(snapshotTree(env.vaultDir), before);
});

done();
