// Someone else edits the vault at the same time: refresh, optimistic lock, replay, cloud-drive locks and half-finished writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {parseCliArgs} from '../src/config.ts';
import {VaultManager} from '../src/fs-vault.ts';
import {TidelineService} from '../src/service.ts';
import {expectCode, makeService, readVaultFile, restoreFromUndo, runtime, sha256File, snapshotTree, suite, writeVaultFile} from './helpers.mjs';

const {check, done} = suite('test-concurrency');

await check('外部直接修改磁盘笔记后，下一次工具调用自动增量刷新读到最新内容', async env => {
  const {service} = runtime(env);

  const before = await service.getTask({id: '逾期任务'});
  assert.equal(before.priority, 'highest');

  // Simulate external Obsidian / iCloud edit directly on disk
  const abs = path.join(env.vaultDir, '任务/逾期任务.md');
  const externalText = ['---', 'status: in_progress', 'scheduled: 2026-10-30', 'priority: low', '---', '外部更新正文。', ''].join('\n');
  fs.writeFileSync(abs, externalText, 'utf8');
  // Ensure mtime advances even on fast filesystems
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(abs, future, future);

  const after = await service.getTask({id: '逾期任务'});
  assert.equal(after.status, 'in_progress');
  assert.equal(after.priority, 'low');
  assert.equal(after.scheduled, '2026-10-30');
  assert.equal(after.markdown, '外部更新正文。');
});

await check('同字节大小、同毫秒 mtime 的外部修改不命中陈旧缓存，也不被覆回旧态', async env => {
  const parsed = parseCliArgs(['--vault', env.vaultDir]);
  const vault = new VaultManager(parsed.options);
  const svc = new TidelineService(vault);

  // Pin exact mtimeMs on task & project and warm cache
  const fixedTime = new Date(1793268000000);
  const taskAbs = path.join(env.vaultDir, '任务/主任务.md');
  const projAbs = path.join(env.vaultDir, '项目/实验设计.md');
  fs.utimesSync(taskAbs, fixedTime, fixedTime);
  fs.utimesSync(projAbs, fixedTime, fixedTime);
  await vault.refresh();
  assert.equal((await svc.getTask({id: '主任务'})).focus, 1);

  // Same-byte-length edits with identical mtimeMs
  const taskCur = fs.readFileSync(taskAbs, 'utf8');
  fs.writeFileSync(taskAbs, taskCur.replace('focus: 1', 'focus: 2'), 'utf8');
  fs.utimesSync(taskAbs, fixedTime, fixedTime);

  const projCur = fs.readFileSync(projAbs, 'utf8');
  fs.writeFileSync(projAbs, projCur.replace('state: done', 'state: open'), 'utf8');
  fs.utimesSync(projAbs, fixedTime, fixedTime);

  const taskAfter = await svc.getTask({id: '主任务'});
  assert.equal(taskAfter.focus, 2, 'Stale cache returned focus=1 on same-size/same-mtime edit');

  await svc.updateProject({
    id: '实验设计',
    milestones_ops: [{op: 'add', title: '新阶段', state: 'open'}],
  });
  const projAfter = await svc.getProject({id: '实验设计'});
  assert.equal(projAfter.milestones[0].state, 'open', 'External state: open was overwritten back to done!');
  assert.ok(projAfter.milestones.some(m => m.title === '新阶段'));
});

await check('写前乐观并发锁：1 次外部变更自动重放保双边修改，持续冲突超 2 次返回 CONFLICT_RETRY 且不覆盖外部修改', async env => {
  const parsed = parseCliArgs(['--vault', env.vaultDir, '--undo-dir', env.undoDir]);
  // Case A: 1 external edit during first write attempt -> replay merges cleanly
  let injectedOnce = false;
  const vaultA = new VaultManager(parsed.options, {
    beforeCommitWrite(rel, attempt) {
      if (rel === '任务/主任务.md' && attempt === 0 && !injectedOnce) {
        injectedOnce = true;
        const abs = path.join(env.vaultDir, ...rel.split('/'));
        const cur = fs.readFileSync(abs, 'utf8');
        fs.writeFileSync(abs, cur.replace('list: 研究', 'list: 外部改清单'), 'utf8');
      }
    },
  });
  const svcA = new TidelineService(vaultA);
  const resA = await svcA.updateTask({id: '主任务', priority: 'low'});
  assert.equal(resA.changed, true);
  assert.equal(resA.after.priority, 'low');
  assert.equal(resA.after.list, '外部改清单', 'External edit must survive conflict replay!');

  // Case B: persistent external modification on every attempt -> aborts with CONFLICT_RETRY
  const vaultB = new VaultManager(parsed.options, {
    beforeCommitWrite(rel, attempt) {
      if (rel === '任务/主任务.md') {
        const abs = path.join(env.vaultDir, ...rel.split('/'));
        const cur = fs.readFileSync(abs, 'utf8');
        fs.writeFileSync(abs, cur + `<!-- ext-${attempt} -->\r\n`, 'utf8');
      }
    },
  });
  const svcB = new TidelineService(vaultB);
  let caught = null;
  try {
    await svcB.updateTask({id: '主任务', priority: 'highest'});
  } catch (e) {
    caught = e;
  }
  assert.ok(caught);
  assert.equal(caught.code, 'CONFLICT_RETRY');
  assert.equal(caught.details.retries, 2);
  const diskText = readVaultFile(env.vaultDir, '任务/主任务.md');
  assert.ok(diskText.includes('<!-- ext-2 -->'), 'External edits must NOT be overwritten');
  assert.ok(!diskText.includes('priority: highest'), 'Aborted MCP write must NOT be committed');
});

await check('update_project 冲突重放以最新磁盘为准，不抹掉外部同时改的里程碑', async env => {
  const parsed = parseCliArgs(['--vault', env.vaultDir, '--undo-dir', env.undoDir]);
  let injected = false;
  const vault = new VaultManager(parsed.options, {
    beforeCommitWrite(rel, attempt) {
      if (rel === '项目/实验设计.md' && attempt === 0 && !injected) {
        injected = true;
        const abs = path.join(env.vaultDir, ...rel.split('/'));
        const cur = fs.readFileSync(abs, 'utf8');
        fs.writeFileSync(
          abs,
          cur.replace('state: done', 'state: open').replace('note: 手写备注', 'note: 外部并发修改备注'),
          'utf8',
        );
      }
    },
  });
  const svc = new TidelineService(vault);
  const res = await svc.updateProject({
    id: '实验设计',
    milestones_ops: [{op: 'add', title: '并发新站', state: 'open'}],
  });
  assert.equal(res.changed, true);
  assert.equal(injected, true);

  const projDisk = readVaultFile(env.vaultDir, '项目/实验设计.md');
  assert.ok(projDisk.includes('note: 外部并发修改备注'), 'External milestone note was lost on replay!');
  assert.ok(projDisk.includes('state: open'), 'External milestone state was lost on replay!');
  assert.ok(projDisk.includes('title: 并发新站'), 'New milestone must also be persisted');
  const afterProj = await svc.getProject({id: '实验设计'});
  assert.equal(afterProj.milestones[0].state, 'open');
  assert.equal(afterProj.milestones[0].extra?.note, '外部并发修改备注');
});

await check('Windows iCloud 写盘退避重试：瞬时 EBUSY/EPERM 恢复成功，耗尽返回 IO_BUSY_EXHAUSTED 且原文件无损', async env => {
  const parsed = parseCliArgs(['--vault', env.vaultDir, '--undo-dir', env.undoDir]);
  const taskAbs = path.join(env.vaultDir, '任务/主任务.md');

  // Transient 2x EBUSY/EPERM then succeed
  let failCount = 0;
  const vaultRetry = new VaultManager(parsed.options, {
    retryDelaysMs: [5, 10, 15],
    writeFileSync(abs, data) {
      if (failCount < 2) {
        failCount++;
        const err = new Error('resource busy or locked');
        err.code = failCount === 1 ? 'EBUSY' : 'EPERM';
        throw err;
      }
      fs.writeFileSync(abs, data);
    },
  });
  const svcRetry = new TidelineService(vaultRetry);
  const okRes = await svcRetry.updateTask({id: '主任务', priority: 'low'});
  assert.equal(okRes.changed, true);
  assert.equal(failCount, 2);
  assert.equal(okRes.after.priority, 'low');

  // Exhausted EBUSY -> IO_BUSY_EXHAUSTED & original bytes intact
  const hashBeforeFail = sha256File(taskAbs);
  const vaultExhaust = new VaultManager(parsed.options, {
    retryDelaysMs: [5, 10, 15],
    writeFileSync() {
      const err = new Error('locked by cloud sync');
      err.code = 'EBUSY';
      throw err;
    },
  });
  const svcExhaust = new TidelineService(vaultExhaust);
  let errExhaust = null;
  try {
    await svcExhaust.updateTask({id: '主任务', priority: 'highest'});
  } catch (e) {
    errExhaust = e;
  }
  assert.ok(errExhaust);
  assert.equal(errExhaust.code, 'IO_BUSY_EXHAUSTED');
  assert.equal(sha256File(taskAbs), hashBeforeFail, 'Original file must remain untouched after exhausted EBUSY');
});

await check('云端占位符不可用返回 CLOUD_PLACEHOLDER_UNAVAILABLE，iCloud 冲突副本温和告警且不覆盖', async env => {
  const parsed = parseCliArgs(['--vault', env.vaultDir]);
  // Create an iCloud conflict copy alongside 任务/主任务.md
  const conflictRel = '任务/主任务 (1).md';
  const conflictAbs = writeVaultFile(env.vaultDir, conflictRel, '---\nstatus: open\n---\n冲突副本原文。\n');
  const conflictHash = sha256File(conflictAbs);

  const vaultNormal = new VaultManager(parsed.options);
  const svcNormal = new TidelineService(vaultNormal);
  const res = await svcNormal.updateTask({id: '主任务', pinned: true});
  assert.equal(res.changed, true);
  assert.ok(res.warnings?.some(w => w.includes('主任务 (1).md')), 'Should warn about iCloud conflict copy');
  assert.equal(sha256File(conflictAbs), conflictHash, 'Conflict copy must never be overwritten or deleted');

  // Cloud placeholder read error (ETIMEDOUT)
  const vaultCloud = new VaultManager(parsed.options, {
    readFileSync() {
      const err = new Error('cloud placeholder timed out');
      err.code = 'ETIMEDOUT';
      throw err;
    },
  });
  let cloudErr = null;
  try {
    await vaultCloud.modifyFile('任务/主任务.md', cur => ({nextText: cur + 'x', changed: true}));
  } catch (e) {
    cloudErr = e;
  }
  assert.ok(cloudErr);
  assert.equal(cloudErr.code, 'CLOUD_PLACEHOLDER_UNAVAILABLE');
});

const PROJECT = [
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

await check('多文件写到一半出错：按 id 再试一次就收敛，不多出一篇，undo 全部还原', async env => {
  writeVaultFile(env.vaultDir, '项目/链接项目.md', PROJECT);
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
  assert.equal(readVaultFile(env.vaultDir, '项目/链接项目.md'), PROJECT);
  const retry = await svc.upsertGoal({id: '半写目标', projects: {add: ['实验设计', '链接项目']}});
  assert.equal(retry.changed, true);
  assert.equal(fs.readdirSync(path.join(env.vaultDir, '目标')).filter(f => f.startsWith('半写目标')).length, 1, 'duplicate goal note');
  for (const p of ['项目/实验设计.md', '项目/链接项目.md']) {
    assert.equal(readVaultFile(env.vaultDir, p).split('[[半写目标]]').length - 1, 1, `${p} must link the goal exactly once`);
  }
  restoreFromUndo(env, ['目标/半写目标.md']);
  assert.deepEqual(snapshotTree(env.vaultDir), pristine);
});

done();
