// Batch A: list_goals filters (old output unchanged without them) and upsert_goal
// (five goal keys only, status rules, project goals-list delta edits, multi-file preflight, undo, retry).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearUndo,
  createRichTempVault,
  DEFAULT_ASK_READ,
  DEFAULT_NO_WRITE,
  expectCode,
  lineDiff,
  makeService,
  readBytes,
  readVaultFile,
  restoreFromUndo,
  setPolicy,
  snapshotTree,
  suite,
  writeVaultFile,
} from './batch-a-helpers.mjs';

const {check, done} = suite('test-batch-a-goals');
const D = '2026-10-29';
const cleanups = [];

// Exact list_goals output of the previous version for the shared rich fixture (no new parameters)
const V1_LIST_GOALS = {
  date: D,
  weekStart: '2026-10-26',
  weekEnd: '2026-11-01',
  diary_redacted_by_policy: false,
  count: 1,
  goals: [
    {
      id: '目标/年度研究目标.md',
      title: '年度研究目标',
      status: 'active',
      planned: 10,
      spent: 1.5,
      spent_redacted_by_policy: false,
      due: '2026-12-31',
      resume: null,
      completed: null,
      projects: [{id: '项目/实验设计.md', title: '实验设计', hours: 1.5}],
    },
  ],
};

await check('G1 list_goals: no new parameters → identical to the previous output; id / status filters', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
    writeVaultFile(env.vaultDir, '目标/暂停目标.md', '---\nplanned: 2\nresume: 2026-11-15\n---\n');
    const svc = makeService(env, ['--allow-ask-read-paths', '日记/']);
    const pristine = createRichTempVault('tl-goals-base-');
    cleanups.push(pristine.cleanup);
    const base = makeService(pristine, ['--allow-ask-read-paths', '日记/']);
    const all = await svc.listGoals({date: D});
    assert.equal(all.count, 2);
    const plain = await base.listGoals({date: D});
    assert.deepEqual(plain, V1_LIST_GOALS);
    const byId = await svc.listGoals({date: D, id: '年度研究目标'});
    assert.deepEqual(byId, V1_LIST_GOALS);
    const byPath = await svc.listGoals({date: D, id: '目标/年度研究目标.md'});
    assert.deepEqual(byPath, V1_LIST_GOALS);
    const paused = await svc.listGoals({date: D, status: 'paused'});
    assert.deepEqual(paused.goals.map(g => [g.title, g.status, g.resume]), [['暂停目标', 'paused', '2026-11-15']]);
    assert.equal((await svc.listGoals({date: D, status: 'done'})).count, 0);
    await expectCode(svc.listGoals({id: '不存在的目标'}), 'NOT_FOUND', 'unknown goal id');
  } finally {
    env.cleanup();
  }
});

await check('G2 upsert_goal create: plugin-shaped note, planned rounding/range, id xor title, body/markdown refused', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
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
  } finally {
    env.cleanup();
  }
});

await check('G3 upsert_goal update: body and hand-written keys (area, comments, quotes) byte-for-byte; only target lines change', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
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
  } finally {
    env.cleanup();
  }
});

await check('G4 status rules match the goal paper: active / paused / done, old resume-only notes, invalid combinations', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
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
  } finally {
    env.cleanup();
  }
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

await check('G5 projects add/remove: delta edit of goals lists only (unresolved links, plain text, order, quotes kept)', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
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
  } finally {
    env.cleanup();
  }
});

await check('G6 multi-file preflight: ai.noWrite / missing project / askRead abort everything (no goal file, no project change, no backup)', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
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
  } finally {
    env.cleanup();
  }
});

await check('G7 goal note without trailing EOL after frontmatter (CRLF / BOM / empty FM): no glued body, CRLF kept', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
    writeVaultFile(env.vaultDir, '目标/无尾换行.md', '---\r\nplanned: 2\r\n---');
    writeVaultFile(env.vaultDir, '目标/BOM目标.md', '\uFEFF---\r\nplanned: 2\r\narea: 研究\r\n---\r\n正文保持\r\n');
    writeVaultFile(env.vaultDir, '目标/空属性.md', '---\n---');
    const svc = makeService(env);
    await svc.upsertGoal({id: '无尾换行', planned: 3});
    assert.equal(readVaultFile(env.vaultDir, '目标/无尾换行.md'), '---\r\nplanned: 3\r\n---\r\n');
    await svc.upsertGoal({id: 'BOM目标', status: 'paused'});
    const bom = readVaultFile(env.vaultDir, '目标/BOM目标.md');
    assert.equal(bom, '---\r\nplanned: 2\r\narea: 研究\r\nstatus: paused\r\n---\r\n正文保持\r\n');
    await svc.upsertGoal({id: '空属性', planned: 1});
    assert.equal(readVaultFile(env.vaultDir, '目标/空属性.md'), '---\nplanned: 1\n---\n');
  } finally {
    env.cleanup();
  }
});

await check('G8 --undo-dir restores every changed file byte-for-byte (goal + projects; last item removed then undone)', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
    writeVaultFile(env.vaultDir, '项目/链接项目.md', PROJECT_WITH_LINKS);
    writeVaultFile(env.vaultDir, '项目/单目标项目.md', '---\r\nstatus: active\r\ngoals:\r\n  - "[[年度研究目标]]"\r\n---\r\n说明\r\n');
    const svc = makeService(env);
    const pristine = snapshotTree(env.vaultDir);

    // Update: goal + two projects changed in one call
    const r = await svc.upsertGoal({id: '年度研究目标', planned: 12, projects: {add: ['链接项目'], remove: ['单目标项目']}});
    assert.deepEqual(r.affectedPaths.sort(), ['目标/年度研究目标.md', '项目/单目标项目.md'].sort());
    assert.equal(readVaultFile(env.vaultDir, '项目/单目标项目.md'), '---\r\nstatus: active\r\n---\r\n说明\r\n', 'last item removed → key dropped');
    assert.deepEqual(r.undoSnapshots.map(s => s.originalPath).sort(), r.affectedPaths.sort());
    restoreFromUndo(env);
    assert.deepEqual(snapshotTree(env.vaultDir), pristine, 'undo did not restore every file');
    clearUndo(env);

    // Create: new goal (no snapshot, removed on undo) + changed projects (restored from snapshots)
    const c = await svc.upsertGoal({title: '撤销目标', planned: 2, projects: {add: ['链接项目', '实验设计']}});
    assert.equal(c.created, true);
    const restored = restoreFromUndo(env, ['目标/撤销目标.md']);
    assert.deepEqual(restored.sort(), ['项目/实验设计.md', '项目/链接项目.md'].sort());
    assert.deepEqual(snapshotTree(env.vaultDir), pristine, 'undo after create did not restore every file');
  } finally {
    env.cleanup();
  }
});

await check('G9 write fails half way (project write I/O error) → retry by id converges, no duplicate goal, undo restores all', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
    writeVaultFile(env.vaultDir, '项目/链接项目.md', PROJECT_WITH_LINKS);
    const pristine = snapshotTree(env.vaultDir);
    let failOnce = true;
    const hooks = {
      retryDelaysMs: [],
      writeFileSync: (abs, data) => {
        if (failOnce && abs.endsWith(`${path.sep}链接项目.md`)) {
          failOnce = false;
          const e = new Error('simulated disk failure');
          e.code = 'ENOSPC';
          throw e;
        }
        fs.writeFileSync(abs, data);
      },
    };
    const svc = makeService(env, [], hooks);
    await expectCode(svc.upsertGoal({title: '半写目标', projects: {add: ['实验设计', '链接项目']}}), 'IO_ERROR', 'half-way failure');
    // Goal note (first in order) was written; the failing project kept its bytes
    assert.ok(fs.existsSync(path.join(env.vaultDir, '目标', '半写目标.md')));
    assert.equal(readVaultFile(env.vaultDir, '项目/链接项目.md'), PROJECT_WITH_LINKS);
    const retry = await svc.upsertGoal({id: '半写目标', projects: {add: ['实验设计', '链接项目']}});
    assert.equal(retry.changed, true);
    assert.equal(fs.readdirSync(path.join(env.vaultDir, '目标')).filter(f => f.startsWith('半写目标')).length, 1, 'duplicate goal note');
    for (const p of ['项目/实验设计.md', '项目/链接项目.md']) {
      assert.equal(readVaultFile(env.vaultDir, p).split('[[半写目标]]').length - 1, 1, `${p} must link the goal exactly once`);
    }
    restoreFromUndo(env, ['目标/半写目标.md']);
    assert.deepEqual(snapshotTree(env.vaultDir), pristine);
  } finally {
    env.cleanup();
  }
});

await check('G10 askRead-protected goal: list_goals id and upsert_goal id refused; listing never includes it', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
    writeVaultFile(env.vaultDir, '目标/私密目标.md', '---\nplanned: 9\n---\nPRIVATE_GOAL_SENTINEL\n');
    setPolicy(env, {askRead: [...DEFAULT_ASK_READ, '目标/私密目标.md'], noWrite: DEFAULT_NO_WRITE});
    const svc = makeService(env);
    const list = await svc.listGoals({date: D});
    assert.ok(!JSON.stringify(list).includes('私密目标'));
    await expectCode(svc.listGoals({id: '私密目标'}), 'POLICY_ASK_READ_DENIED', 'list_goals id');
    await expectCode(svc.upsertGoal({id: '私密目标', planned: 1}), 'POLICY_ASK_READ_DENIED', 'upsert_goal id');
    await expectCode(svc.upsertGoal({title: '私密目标', on_conflict: 'return_existing'}), 'POLICY_ASK_READ_DENIED', 'return_existing');
    assert.equal(readBytes(env.vaultDir, '目标/私密目标.md').toString('utf8'), '---\nplanned: 9\n---\nPRIVATE_GOAL_SENTINEL\n');
  } finally {
    env.cleanup();
  }
});

await check('G11 old paused goal (resume only, no status): clearing resume keeps it paused; other patches keep the state', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
    const OLD = '---\nplanned: 3\nresume: 2026-11-15\n---\n手写正文\n';
    const statusOf = async id => (await makeService(env).listGoals({date: D, id})).goals[0].status;

    // Review counterexample: resume: null without status must write status: paused, never fall back to active
    writeVaultFile(env.vaultDir, '目标/旧暂停目标.md', OLD);
    const svc = makeService(env);
    assert.equal(await statusOf('旧暂停目标'), 'paused');
    const r = await svc.upsertGoal({id: '旧暂停目标', resume: null});
    assert.equal(r.changed, true);
    assert.equal(r.after.status, 'paused');
    assert.equal(r.after.resume, null);
    assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停目标.md'), '---\nplanned: 3\nstatus: paused\n---\n手写正文\n');
    assert.equal(await statusOf('旧暂停目标'), 'paused');

    // Variant: only planned changes → resume stays, still paused, only the planned line changes
    writeVaultFile(env.vaultDir, '目标/旧暂停二.md', OLD);
    await svc.upsertGoal({id: '旧暂停二', planned: 4});
    const t2 = readVaultFile(env.vaultDir, '目标/旧暂停二.md');
    assert.deepEqual(lineDiff(OLD, t2), {removed: ['planned: 3'], added: ['planned: 4']});
    assert.equal(await statusOf('旧暂停二'), 'paused');

    // Variant: a CRLF old note keeps CRLF and its body bytes
    const OLD_CRLF = OLD.replace(/\n/g, '\r\n');
    writeVaultFile(env.vaultDir, '目标/旧暂停三.md', OLD_CRLF);
    await svc.upsertGoal({id: '旧暂停三', resume: null});
    assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停三.md'), '---\r\nplanned: 3\r\nstatus: paused\r\n---\r\n手写正文\r\n');

    // Variant: explicit status active clears status, resume and completed as before
    writeVaultFile(env.vaultDir, '目标/旧暂停四.md', OLD);
    await svc.upsertGoal({id: '旧暂停四', status: 'active'});
    assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停四.md'), '---\nplanned: 3\n---\n手写正文\n');
    assert.equal(await statusOf('旧暂停四'), 'active');

    // Variant: explicit status paused + resume null on the old note gives the same result as the counterexample
    writeVaultFile(env.vaultDir, '目标/旧暂停五.md', OLD);
    await svc.upsertGoal({id: '旧暂停五', status: 'paused', resume: null});
    assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停五.md'), '---\nplanned: 3\nstatus: paused\n---\n手写正文\n');

    // Non-target: an active goal is never given a status key by planned-only or resume-free patches
    writeVaultFile(env.vaultDir, '目标/普通目标.md', '---\nplanned: 1\n---\n正文\n');
    await svc.upsertGoal({id: '普通目标', planned: 2});
    assert.equal(readVaultFile(env.vaultDir, '目标/普通目标.md'), '---\nplanned: 2\n---\n正文\n');
    await expectCode(svc.upsertGoal({id: '普通目标', resume: '2026-12-01'}), 'INVALID_ARGUMENTS', 'resume on an active goal');

    // Undo restores every changed goal note byte-for-byte
    restoreFromUndo(env);
    assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停目标.md'), OLD);
    assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停二.md'), OLD);
    assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停三.md'), OLD_CRLF);
    assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停四.md'), OLD);
    assert.equal(readVaultFile(env.vaultDir, '目标/旧暂停五.md'), OLD);
    assert.equal(readVaultFile(env.vaultDir, '目标/普通目标.md'), '---\nplanned: 1\n---\n正文\n');
  } finally {
    env.cleanup();
  }
});

await check('G12 service-layer enum guard: an invalid status is refused before any file is written', async () => {
  const env = createRichTempVault('tl-goals-');
  try {
    const svc = makeService(env);
    const before = snapshotTree(env.vaultDir);
    for (const status of ['archived', 'Active', '', 'planned']) {
      await expectCode(svc.upsertGoal({title: '非法状态', status}), 'INVALID_ARGUMENTS', `create with status ${JSON.stringify(status)}`);
      await expectCode(svc.upsertGoal({id: '年度研究目标', status}), 'INVALID_ARGUMENTS', `update with status ${JSON.stringify(status)}`);
    }
    await expectCode(svc.listGoals({date: D, status: 'archived'}), 'INVALID_ARGUMENTS', 'list_goals status filter');
    assert.deepEqual(snapshotTree(env.vaultDir), before);
  } finally {
    env.cleanup();
  }
});

for (const c of cleanups) c();
done();
