// S3/S4 Concurrency, iCloud Drive resilience, format preservation diff, and byte-for-byte --undo-dir restore
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {parseCliArgs} from '../src/config.ts';
import {VaultManager} from '../src/fs-vault.ts';
import {TidelineService} from '../src/service.ts';
import {createRichTempVault, findTmpFiles, readVaultFile, SENTINELS, sha256File, writeVaultFile} from './helpers.mjs';

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`✓ ${name}`);
}

function restoreFromSnapshot(vaultDir, snap) {
  const bytes = fs.readFileSync(snap.snapshotPath);
  const abs = path.join(vaultDir, ...snap.originalPath.split('/'));
  fs.writeFileSync(abs, bytes);
}

// 1. External disk edit -> next tool call automatically refreshes via stat(mtimeMs, size)
await check('外部直接修改磁盘笔记后，下一次工具调用自动增量刷新读到最新内容', async () => {
  const env = createRichTempVault('tideline-mcp-refresh-');
  try {
    const parsed = parseCliArgs(['--vault', env.vaultDir]);
    const vault = new VaultManager(parsed.options);
    const service = new TidelineService(vault);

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
  } finally {
    env.cleanup();
  }
});

// 2. Optimistic lock: 1 concurrent external edit -> replay succeeds without losing external edit; >2 conflicts -> CONFLICT_RETRY
await check('写前乐观并发锁：1 次外部变更自动重放保双边修改，持续冲突超 2 次返回 CONFLICT_RETRY 且不覆盖外部修改', async () => {
  const env = createRichTempVault('tideline-mcp-lock-');
  try {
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
  } finally {
    env.cleanup();
  }
});

// 3. Transient EBUSY/EPERM retry succeeds; exhausted returns IO_BUSY_EXHAUSTED with original file intact
await check('Windows iCloud 写盘退避重试：瞬时 EBUSY/EPERM 恢复成功，耗尽返回 IO_BUSY_EXHAUSTED 且原文件无损', async () => {
  const env = createRichTempVault('tideline-mcp-busy-');
  try {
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
  } finally {
    env.cleanup();
  }
});

// 4. Cloud placeholder unavailable error & iCloud conflict copy gentle detection
await check('云端占位符不可用返回 CLOUD_PLACEHOLDER_UNAVAILABLE，iCloud 冲突副本温和告警且不覆盖', async () => {
  const env = createRichTempVault('tideline-mcp-cloud-');
  try {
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
  } finally {
    env.cleanup();
  }
});

// 5. S4: Full format-preservation diff & byte-for-byte --undo-dir restore across ALL write operations & edge cases
await check('S4 保格式写回差异对比与 --undo-dir 全受改文件逐字节 SHA-256 恢复（含最后一项投入归零、失败重试、重复任务完成）', async () => {
  const env = createRichTempVault('tideline-mcp-s4-');
  try {
    const parsed = parseCliArgs([
      '--vault',
      env.vaultDir,
      '--allow-ask-read-paths',
      '日记/',
      '--undo-dir',
      env.undoDir,
      '--zotero-folders',
      'Zotero',
    ]);

    // Record pre-write SHA-256 of EVERY existing note we will modify
    const trackedPaths = [
      '日记/2026-10-29.md',
      '潮线/日程.md',
      '任务/主任务.md',
      '任务/重复任务.md',
      '项目/实验设计.md',
      '文献/普通文献.md',
      'Zotero/smith2024.md',
      '想法/想法二.md',
    ];
    const origHashes = new Map(trackedPaths.map(p => [p, sha256File(path.join(env.vaultDir, ...p.split('/')))]));
    const firstSnapshotByPath = new Map();
    const recordFirstSnap = res => {
      for (const snap of res.undoSnapshots || (res.undoSnapshot ? [res.undoSnapshot] : [])) {
        if (!firstSnapshotByPath.has(snap.originalPath)) {
          firstSnapshotByPath.set(snap.originalPath, snap);
        }
      }
    };

    const vault = new VaultManager(parsed.options);
    const service = new TidelineService(vault);

    // 5a) Diary: zero out LAST effort item (deletes fm.effort completely), update checkin & append_note
    const zeroEffort = await service.logTodayEffort({name: '实验设计', hours: 0, date: '2026-10-29'});
    assert.equal(zeroEffort.changed, true);
    assert.deepEqual(zeroEffort.after.effort, {});
    recordFirstSnap(zeroEffort);
    const diaryAfterZero = readVaultFile(env.vaultDir, '日记/2026-10-29.md');
    assert.ok(!/^effort:/m.test(diaryAfterZero), 'effort block should be deleted when last entry becomes 0');
    assert.ok(diaryAfterZero.includes('# 日记顶部注释必须保留'));
    assert.ok(diaryAfterZero.includes("mood: '平静' # 保留无关字段与行内注释"));
    assert.ok(diaryAfterZero.includes(SENTINELS.diaryFreeform1));
    assert.ok(diaryAfterZero.includes('\r\n') && !/(?<!\r)\n/.test(diaryAfterZero));

    const checkin = await service.updateTodayCheckin({
      date: '2026-10-29',
      habit: {id: 'h1', value: false},
      append_note: {section: '感恩', text: '测试保格式追加'},
    });
    recordFirstSnap(checkin);

    // 5b) Calendar upsert preserving comment & CRLF
    const ev = await service.upsertEvent({date: '2026-10-29', title: '新事件', time: '16:00'});
    recordFirstSnap(ev);
    const calText = readVaultFile(env.vaultDir, '潮线/日程.md');
    assert.ok(calText.includes('# 手写日程注释必须保留'));
    assert.ok(calText.includes('\r\n') && !/(?<!\r)\n/.test(calText));

    // 5c) Task update preserving comment, quotes, CRLF
    const updTask = await service.updateTask({id: '主任务', focus: 3});
    recordFirstSnap(updTask);
    const taskText = readVaultFile(env.vaultDir, '任务/主任务.md');
    assert.ok(taskText.includes('# 任务顶部注释保留'));
    assert.ok(taskText.includes("project: '[[实验设计]]'"));
    assert.ok(taskText.includes('\r\n') && !/(?<!\r)\n/.test(taskText));

    // 5d) Project update: milestone op preserving extra, bidirectional literature (Zotero + unlink 普通文献), one-way idea
    const updProj = await service.updateProject({
      id: '实验设计',
      milestones_ops: [{op: 'rename', title: '写初稿', new_title: '写初稿 v2'}],
      literature: {add: ['smith2024'], remove: ['普通文献']},
      ideas: {add: ['想法二']},
    });
    recordFirstSnap(updProj);
    const projText = readVaultFile(env.vaultDir, '项目/实验设计.md');
    assert.ok(projText.includes('# 项目顶部注释保留'));
    assert.ok(projText.includes('note: 手写备注'));
    assert.ok(projText.includes('note: 保留额外字段'));
    assert.ok(projText.includes('[[未解析文献]]'));
    assert.ok(projText.includes('纯文本书目'));
    assert.ok(projText.includes('[[smith2024]]'));
    assert.ok(!projText.includes('[[普通文献]]'));
    assert.ok(projText.includes('[[已删掉的想法]]'));
    assert.ok(projText.includes('纯文本想法备忘'));
    assert.ok(projText.includes('\r\n') && !/(?<!\r)\n/.test(projText));
    // 普通文献 unlinked from 实验设计 while preserving [[不存在的项目]] and its comment & CRLF
    const litText = readVaultFile(env.vaultDir, '文献/普通文献.md');
    assert.ok(litText.includes('# 文献注释保留'));
    assert.ok(!litText.includes('[[实验设计]]'));
    assert.ok(litText.includes('[[不存在的项目]]'));
    assert.ok(litText.includes('\r\n') && !/(?<!\r)\n/.test(litText));
    // Zotero note filename unchanged & linked
    assert.equal(fs.existsSync(path.join(env.vaultDir, 'Zotero/smith2024.md')), true);
    assert.ok(readVaultFile(env.vaultDir, 'Zotero/smith2024.md').includes('[[实验设计]]'));
    // 想法/想法二.md untouched (one-way)
    assert.equal(sha256File(path.join(env.vaultDir, '想法/想法二.md')), origHashes.get('想法/想法二.md'));

    // 5e) Recurring complete_task creates completion record + advances original
    const comp = await service.completeTask({id: '重复任务', date: '2026-10-29'});
    recordFirstSnap(comp);
    assert.equal(comp.recurring, true);
    assert.ok(comp.completionRecord?.path);

    // 5f) Failed write mid-way then retry -> undo snapshot still restores original cleanly
    let failFirst = true;
    const vaultFlaky = new VaultManager(parsed.options, {
      retryDelaysMs: [],
      writeFileSync(abs, data) {
        if (failFirst) {
          failFirst = false;
          const err = new Error('transient failure');
          err.code = 'EBUSY';
          throw err;
        }
        fs.writeFileSync(abs, data);
      },
    });
    const svcFlaky = new TidelineService(vaultFlaky);
    let flakyErr = null;
    try {
      await svcFlaky.updateTask({id: '主任务', order: 50});
    } catch (e) {
      flakyErr = e;
    }
    assert.equal(flakyErr?.code, 'IO_BUSY_EXHAUSTED');
    const retryOk = await svcFlaky.updateTask({id: '主任务', order: 50});
    assert.equal(retryOk.changed, true);

    // Zero .tmp files in vault & all snapshots strictly inside external undoDir
    assert.deepEqual(findTmpFiles(env.vaultDir), []);
    assert.ok(fs.readdirSync(env.undoDir).some(f => f.endsWith('.bak')));

    // Restore EVERY modified existing file from its initial --undo-dir snapshot and verify byte-for-byte SHA-256!
    const modifiedExisting = [
      '日记/2026-10-29.md',
      '潮线/日程.md',
      '任务/主任务.md',
      '任务/重复任务.md',
      '项目/实验设计.md',
      '文献/普通文献.md',
      'Zotero/smith2024.md',
    ];
    for (const rel of modifiedExisting) {
      const snap = firstSnapshotByPath.get(rel);
      assert.ok(snap, `Missing undo snapshot for modified file ${rel}`);
      assert.ok(snap.snapshotPath.startsWith(fs.realpathSync(env.undoDir)), 'Undo snapshot must live outside vault');
      restoreFromSnapshot(env.vaultDir, snap);
      const restoredHash = sha256File(path.join(env.vaultDir, ...rel.split('/')));
      assert.equal(restoredHash, origHashes.get(rel), `Byte-for-byte SHA-256 mismatch after undo restore for ${rel}`);
    }
    // Remove newly created completion record to verify clean full rollback
    fs.unlinkSync(path.join(env.vaultDir, ...comp.completionRecord.path.split('/')));
    assert.equal(fs.existsSync(path.join(env.vaultDir, ...comp.completionRecord.path.split('/'))), false);
  } finally {
    env.cleanup();
  }
});

console.log(`test-concurrency-undo: ${passed} checks passed`);
