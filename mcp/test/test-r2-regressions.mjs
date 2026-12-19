// R2-C1 adversarial regression suite:
// Verifies no-trailing-newline frontmatter notes (CRLF, LF, UTF-8 BOM+CRLF, empty FM ---\n--- / ---\r\n---)
// across diary append_note, task markdown update, project description update, recurring complete_task,
// frontmatter-only edits (including zeroing last effort key), and pre-write deterministic FM integrity guard.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {parseCliArgs} from '../src/config.ts';
import {VaultManager} from '../src/fs-vault.ts';
import {TidelineService} from '../src/service.ts';
import {createRichTempVault, readVaultFile, sha256File, writeVaultFile} from './helpers.mjs';

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (e) {
    failed++;
    console.error(`✗ ${name}\n  ${e.message}`);
  }
}

async function expectErrorCode(fn, expectedCode) {
  let caught = null;
  try {
    await fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, `Expected error ${expectedCode}, but call succeeded`);
  assert.equal(caught.code, expectedCode, `Expected ${expectedCode}, got ${caught.code}: ${caught.message}`);
  return caught;
}

// 1. Diary no-trailing-EOL FM: D9b (CRLF), D9c (UTF-8 BOM + CRLF), empty FM (LF & CRLF)
await check('R2-C1/1: 日记无尾换行 FM（D9b CRLF / D9c BOM+CRLF / 空 FM LF & CRLF）仅 append_note 不粘连且保留全部属性', async () => {
  const env = createRichTempVault('tideline-r2-diary-');
  try {
    // D9b: CRLF no trailing newline
    writeVaultFile(env.vaultDir, '日记/2026-10-30.md', "---\r\neffort:\r\n  实验设计: 1\r\nmood: '平静'\r\n---");
    // D9c: UTF-8 BOM + CRLF no trailing newline
    writeVaultFile(env.vaultDir, '日记/2026-10-31.md', "\uFEFF---\r\neffort:\r\n  实验设计: 2\r\nmood: '专注'\r\n---");
    // Empty FM LF no trailing newline
    writeVaultFile(env.vaultDir, '日记/2026-11-01.md', '---\n---');
    // Empty FM CRLF no trailing newline
    writeVaultFile(env.vaultDir, '日记/2026-11-02.md', '---\r\n---');

    const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/']);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    // D9b
    const r30 = await svc.updateTodayCheckin({
      date: '2026-10-30',
      append_note: {section: '随手记', text: '无尾换行FM测试', time: '10:00'},
    });
    assert.equal(r30.changed, true);
    const d30 = readVaultFile(env.vaultDir, '日记/2026-10-30.md');
    assert.ok(!d30.includes('---## '), `D9b glued delimiter: ${JSON.stringify(d30)}`);
    assert.ok(d30.includes("mood: '平静'\r\n---\r\n## 随手记\r\n- 10:00 无尾换行FM测试\r\n"), `D9b unexpected layout: ${JSON.stringify(d30)}`);
    assert.ok(!/(?<!\r)\n/.test(d30), 'D9b mixed LF into CRLF');
    const t30 = await svc.getToday({date: '2026-10-30'});
    assert.equal(t30.diary.effort['实验设计'], 1, 'D9b effort lost');
    assert.deepEqual(t30.diary.journal.map(j => j.text), ['无尾换行FM测试']);

    // D9c
    const r31 = await svc.updateTodayCheckin({
      date: '2026-10-31',
      append_note: {section: '随手记', text: 'BOM无尾换行测试', time: '11:00'},
    });
    assert.equal(r31.changed, true);
    const d31 = readVaultFile(env.vaultDir, '日记/2026-10-31.md');
    assert.equal(d31.charCodeAt(0) === 0xfeff, false, 'D9c BOM not stripped');
    assert.ok(!d31.includes('---## '), `D9c glued delimiter: ${JSON.stringify(d31)}`);
    assert.ok(d31.includes("mood: '专注'\r\n---\r\n## 随手记\r\n- 11:00 BOM无尾换行测试\r\n"), `D9c unexpected layout: ${JSON.stringify(d31)}`);
    assert.ok(!/(?<!\r)\n/.test(d31), 'D9c mixed LF into CRLF');
    const t31 = await svc.getToday({date: '2026-10-31'});
    assert.equal(t31.diary.effort['实验设计'], 2, 'D9c effort lost');
    assert.deepEqual(t31.diary.journal.map(j => j.text), ['BOM无尾换行测试']);

    // Empty FM LF
    await svc.updateTodayCheckin({
      date: '2026-11-01',
      append_note: {section: '随手记', text: '空FMLF', time: '09:00'},
    });
    const d01 = readVaultFile(env.vaultDir, '日记/2026-11-01.md');
    assert.ok(!d01.includes('---## '), `Empty LF glued: ${JSON.stringify(d01)}`);
    assert.equal(d01, '---\n---\n## 随手记\n- 09:00 空FMLF\n');
    assert.deepEqual((await svc.getToday({date: '2026-11-01'})).diary.journal.map(j => j.text), ['空FMLF']);

    // Empty FM CRLF
    await svc.updateTodayCheckin({
      date: '2026-11-02',
      append_note: {section: '随手记', text: '空FMCRLF', time: '09:30'},
    });
    const d02 = readVaultFile(env.vaultDir, '日记/2026-11-02.md');
    assert.ok(!d02.includes('---## '), `Empty CRLF glued: ${JSON.stringify(d02)}`);
    assert.equal(d02, '---\r\n---\r\n## 随手记\r\n- 09:30 空FMCRLF\r\n');
    assert.ok(!/(?<!\r)\n/.test(d02), 'Empty CRLF mixed LF');
  } finally {
    env.cleanup();
  }
});

// 2. Task no-trailing-EOL FM (CRLF, BOM+CRLF, empty FM) -> update_task markdown only
await check('R2-C1/2: 任务无尾换行 FM（CRLF / BOM / 空 FM）仅改 markdown 不粘连且完整保留 priority/scheduled/status', async () => {
  const env = createRichTempVault('tideline-r2-task-');
  try {
    writeVaultFile(env.vaultDir, '任务/无尾换行任务.md', '---\r\nstatus: open\r\nscheduled: 2026-10-29\r\npriority: high\r\n---');
    writeVaultFile(env.vaultDir, '任务/BOM任务.md', '\uFEFF---\r\nstatus: in_progress\r\nscheduled: 2026-10-30\r\npriority: highest\r\n---');
    writeVaultFile(env.vaultDir, '任务/空FM任务.md', '---\n---');

    const parsed = parseCliArgs(['--vault', env.vaultDir]);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    await svc.updateTask({id: '无尾换行任务', markdown: '新增任务正文'});
    const raw1 = readVaultFile(env.vaultDir, '任务/无尾换行任务.md');
    assert.ok(!raw1.includes('---新增任务正文'), `Task glued delimiter: ${JSON.stringify(raw1)}`);
    assert.ok(!/(?<!\r)\n/.test(raw1), 'Task mixed LF into CRLF');
    const t1 = await svc.getTask({id: '无尾换行任务'});
    assert.equal(t1.status, 'open');
    assert.equal(t1.scheduled, '2026-10-29');
    assert.equal(t1.priority, 'high');
    assert.equal(t1.markdown, '新增任务正文');

    await svc.updateTask({id: 'BOM任务', markdown: 'BOM任务正文'});
    const raw2 = readVaultFile(env.vaultDir, '任务/BOM任务.md');
    assert.ok(!raw2.includes('---BOM任务正文'), `BOM task glued: ${JSON.stringify(raw2)}`);
    const t2 = await svc.getTask({id: 'BOM任务'});
    assert.equal(t2.status, 'in_progress');
    assert.equal(t2.scheduled, '2026-10-30');
    assert.equal(t2.priority, 'highest');
    assert.equal(t2.markdown, 'BOM任务正文');

    await svc.updateTask({id: '空FM任务', markdown: '空FM任务正文'});
    const raw3 = readVaultFile(env.vaultDir, '任务/空FM任务.md');
    assert.equal(raw3, '---\n---\n空FM任务正文\n');
    assert.equal((await svc.getTask({id: '空FM任务'})).markdown, '空FM任务正文');
  } finally {
    env.cleanup();
  }
});

// 3. Project no-trailing-EOL FM (CRLF, BOM+CRLF, empty FM) -> update_project description only
await check('R2-C1/3: 项目无尾换行 FM（CRLF / BOM / 空 FM）仅改 description 不粘连且保留 status/due/milestones', async () => {
  const env = createRichTempVault('tideline-r2-proj-');
  try {
    writeVaultFile(
      env.vaultDir,
      '项目/无尾换行项目.md',
      '---\r\nstatus: active\r\ndue: 2026-12-31\r\nmilestones:\r\n  - title: M1\r\n    state: open\r\n---',
    );
    writeVaultFile(env.vaultDir, '项目/BOM项目.md', '\uFEFF---\r\nstatus: planned\r\ndue: 2026-11-30\r\n---');
    writeVaultFile(env.vaultDir, '项目/空FM项目.md', '---\n---');

    const parsed = parseCliArgs(['--vault', env.vaultDir]);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    await svc.updateProject({id: '无尾换行项目', description: '新增项目说明'});
    const raw1 = readVaultFile(env.vaultDir, '项目/无尾换行项目.md');
    assert.ok(!raw1.includes('---新增项目说明'), `Project glued delimiter: ${JSON.stringify(raw1)}`);
    assert.ok(!/(?<!\r)\n/.test(raw1), 'Project mixed LF into CRLF');
    const p1 = await svc.getProject({id: '无尾换行项目'});
    assert.equal(p1.status, 'active');
    assert.equal(p1.due, '2026-12-31');
    assert.equal(p1.milestones.length, 1);
    assert.equal(p1.milestones[0].title, 'M1');
    assert.equal(p1.description, '新增项目说明');

    await svc.updateProject({id: 'BOM项目', description: 'BOM项目说明'});
    const raw2 = readVaultFile(env.vaultDir, '项目/BOM项目.md');
    assert.ok(!raw2.includes('---BOM项目说明'), `BOM project glued: ${JSON.stringify(raw2)}`);
    const p2 = await svc.getProject({id: 'BOM项目'});
    assert.equal(p2.status, 'planned');
    assert.equal(p2.due, '2026-11-30');
    assert.equal(p2.description, 'BOM项目说明');

    await svc.updateProject({id: '空FM项目', description: '空FM项目说明'});
    const raw3 = readVaultFile(env.vaultDir, '项目/空FM项目.md');
    assert.equal(raw3, '---\n---\n空FM项目说明\n');
    assert.equal((await svc.getProject({id: '空FM项目'})).description, '空FM项目说明');
  } finally {
    env.cleanup();
  }
});

// 4. Recurring task no-trailing-EOL FM -> complete_task advances cleanly & creates valid completion record
await check('R2-C1/4: 重复任务无尾换行 FM 调用 complete_task 原任务顺延与完成记录均 YAML 完好', async () => {
  const env = createRichTempVault('tideline-r2-rec-');
  try {
    writeVaultFile(
      env.vaultDir,
      '任务/无尾换行重复.md',
      '---\r\nstatus: open\r\nscheduled: 2026-10-29\r\nrepeat: 每天\r\npriority: high\r\n---',
    );
    const parsed = parseCliArgs(['--vault', env.vaultDir]);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    const res = await svc.completeTask({id: '无尾换行重复', date: '2026-10-29'});
    assert.equal(res.recurring, true);
    assert.equal(res.nextScheduled, '2026-10-30');
    assert.ok(res.completionRecord?.path);

    const afterOrig = await svc.getTask({id: '无尾换行重复'});
    assert.equal(afterOrig.scheduled, '2026-10-30');
    assert.equal(afterOrig.priority, 'high');
    assert.equal(afterOrig.repeat, '每天');

    const afterRec = await svc.getTask({id: res.completionRecord.path});
    assert.equal(afterRec.status, 'done');
    assert.equal(afterRec.completed, '2026-10-29');
    assert.equal(afterRec.priority, 'high');
    assert.equal(afterRec.repeat, null);
  } finally {
    env.cleanup();
  }
});

// 5. Diary no-trailing-EOL FM frontmatter-only edits (including zeroing last effort key)
await check('R2-C1/5: 日记无尾换行 FM 仅改 frontmatter（含最后一项 effort 归零删键）正常通过不误报 INVALID_YAML', async () => {
  const env = createRichTempVault('tideline-r2-fmonly-');
  try {
    writeVaultFile(env.vaultDir, '日记/2026-10-30.md', '---\r\neffort:\r\n  实验设计: 1.5\r\n---');
    const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/']);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    // Zero out the ONLY key in frontmatter -> should succeed cleanly and keep valid empty FM
    const zeroRes = await svc.logTodayEffort({name: '实验设计', hours: 0, date: '2026-10-30'});
    assert.equal(zeroRes.changed, true);
    assert.deepEqual(zeroRes.after.effort, {});
    const diskAfterZero = readVaultFile(env.vaultDir, '日记/2026-10-30.md');
    assert.equal(diskAfterZero, '---\r\n---\r\n');

    // Re-add effort + habit on the now-empty FM
    const addRes = await svc.logTodayEffort({name: '实验设计', hours: 2, date: '2026-10-30'});
    assert.equal(addRes.after.effort['实验设计'], 2);
    const hRes = await svc.updateTodayCheckin({date: '2026-10-30', habit: {id: 'h1', value: true}});
    assert.equal(hRes.after.habits.h1, true);
  } finally {
    env.cleanup();
  }
});

// 6. Pre-write deterministic FM integrity guard blocks glued/dropped FM before backup or disk write
await check('R2-C1/6: 写前确定性防复发守卫在写盘与备份前拦截 FM 粘连/丢失（INVALID_YAML，磁盘零变，undo 快照 0）', async () => {
  const env = createRichTempVault('tideline-r2-guard-');
  try {
    const parsed = parseCliArgs([
      '--vault',
      env.vaultDir,
      '--allow-ask-read-paths',
      '日记/',
      '--undo-dir',
      env.undoDir,
    ]);
    const vault = new VaultManager(parsed.options);

    const diaryAbs = path.join(env.vaultDir, '日记/2026-10-29.md');
    const taskAbs = path.join(env.vaultDir, '任务/主任务.md');
    const diaryHash0 = sha256File(diaryAbs);
    const taskHash0 = sha256File(taskAbs);

    // Case A: modifyFile producing glued closing delimiter ---## 随手记
    await expectErrorCode(
      () =>
        vault.modifyFile('日记/2026-10-29.md', () => ({
          nextText: "---\r\neffort:\r\n  实验设计: 1\r\n---## 随手记\r\n- 10:00 bad\r\n",
          changed: true,
        })),
      'INVALID_YAML',
    );
    assert.equal(sha256File(diaryAbs), diaryHash0, 'Diary mutated despite FM delimiter corruption');
    assert.equal(fs.readdirSync(env.undoDir).length, 0, 'Undo backup must not be created when pre-write guard rejects');

    // Case B: modifyFile dropping existing FM completely
    await expectErrorCode(
      () =>
        vault.modifyFile('任务/主任务.md', () => ({
          nextText: '纯正文没有属性块\r\n',
          changed: true,
        })),
      'INVALID_YAML',
    );
    assert.equal(sha256File(taskAbs), taskHash0, 'Task mutated despite dropped FM');
    assert.equal(fs.readdirSync(env.undoDir).length, 0, 'Undo backup must remain 0');

    // Case C: modifyFile with preserveFrontmatter=true rejecting unexpected FM key mutation
    await expectErrorCode(
      () =>
        vault.modifyFile(
          '任务/主任务.md',
          cur => ({nextText: cur.replace('priority: high', 'priority: low'), changed: true}),
          {preserveFrontmatter: true},
        ),
      'INVALID_YAML',
    );
    assert.equal(sha256File(taskAbs), taskHash0, 'Task mutated despite preserveFrontmatter violation');
    assert.equal(fs.readdirSync(env.undoDir).length, 0, 'Undo backup must remain 0');

    // Case D: runOptimisticTransaction staging a glued closing delimiter ---新增正文
    await expectErrorCode(
      () =>
        vault.runOptimisticTransaction('test-glued-tx', async writer => {
          await writer.body('任务/主任务.md', () => '---\r\nstatus: open\r\n---新增正文\r\n');
        }),
      'INVALID_YAML',
    );
    assert.equal(sha256File(taskAbs), taskHash0, 'Task mutated via transaction despite glued FM');
    assert.equal(fs.readdirSync(env.undoDir).length, 0, 'Undo backup must remain 0 after rejected transaction');
  } finally {
    env.cleanup();
  }
});

console.log(`test-r2-regressions: passed=${passed}, failed=${failed}`);
process.exitCode = failed ? 1 : 0;
