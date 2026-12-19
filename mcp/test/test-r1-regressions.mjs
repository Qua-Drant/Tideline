// R1 adversarial regression suite covering all counterexamples:
// C1 (D1/D2/D3 + pre-write YAML guard), C2 (C1b same-size/same-mtime cache + C2 concurrent replay),
// G1 (S2 granular askRead + S3 single-file allow-ask-read-paths), G2 (C3 multi-file write preflight),
// G3 (S4 trailing space, ././ & // policy normalization, UNC/ADS vault & undo-dir + D6 whitespace bullet),
// G4 (C5 conflict copy regex vs " 2.md"), G5 (non-idempotent annotations),
// S1 (D4 malformed diary INVALID_YAML), S2 (C6 upsert_event YAMLSeq quote fidelity),
// S3 (Windows reserved device names & long filename truncation).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {assertSafeUndoDir, assertSafeVaultDir, parseCliArgs} from '../src/config.ts';
import {VaultManager} from '../src/fs-vault.ts';
import {matchesPolicyEntry, normalizePolicyEntry} from '../src/security.ts';
import {TidelineService} from '../src/service.ts';
import {createRichTempVault, readVaultFile, sha256File, writeVaultFile} from './helpers.mjs';

const mcpRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = path.join(mcpRoot, 'dist/tideline-mcp.mjs');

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

// =========================================================================
// C1: D1 (fenced code blocks + h3/h1 subheadings), D2 (only fence + no trailing newline), D3 (YAML comment collision + pre-write YAML guard)
// =========================================================================
await check('C1/D1: 日记代码块内假 ## 随手记、### 子标题与 # 一级标题绝不泄露且追加落在真小节', async () => {
  const env = createRichTempVault('tideline-r1-d1-');
  try {
    const complexDiary = [
      '---',
      '# 顶部注释',
      "mood: '焦虑'",
      'effort:',
      '  实验设计: 1',
      'habits:',
      '  h1: true',
      'scores:',
      '  q1: 8',
      '---',
      'LEAD_SECRET_BEFORE_HEADING 开头自由段落绝不可泄露',
      '',
      '```markdown',
      '## 随手记',
      '- 08:00 FENCE_FAKE_JOURNAL_SECRET 假代码块内绝密',
      '```',
      '',
      '~~~text',
      '## 成就',
      '- TILDE_FENCE_SECRET 波浪围栏内绝密',
      '~~~',
      '',
      '## 随手记',
      '- 09:00 真实随手记一条',
      '',
      '### 私人子项',
      '- SUBHEADING_H3_SECRET 三级标题下私密列表项',
      '',
      '# 一级私人大标题',
      '- H1_AFTER_JOURNAL_SECRET 一级标题下私密列表项',
      '',
      'MIDDLE_FREEFORM_SECRET 中间自由段落',
      '',
      '## 其他反思',
      '- OTHER_H2_SECRET 其他二级标题列表项',
      '',
      '## 成就',
      '- 已有成就',
      '',
      '## 感恩',
      '- 已有感恩',
      '',
      'TRAILING_SECRET_NO_NEWLINE 结尾无换行自由段落',
    ].join('\r\n');
    writeVaultFile(env.vaultDir, '日记/2026-10-29.md', complexDiary);

    const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/']);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    const today = await svc.getToday({date: '2026-10-29'});
    const todayJson = JSON.stringify(today);
    for (const secret of [
      'LEAD_SECRET_BEFORE_HEADING',
      'FENCE_FAKE_JOURNAL_SECRET',
      'TILDE_FENCE_SECRET',
      'SUBHEADING_H3_SECRET',
      'H1_AFTER_JOURNAL_SECRET',
      'MIDDLE_FREEFORM_SECRET',
      'OTHER_H2_SECRET',
      'TRAILING_SECRET_NO_NEWLINE',
    ]) {
      assert.ok(!todayJson.includes(secret), `get_today leaked ${secret}`);
    }
    assert.deepEqual(
      today.diary.journal.map(j => j.text),
      ['真实随手记一条'],
    );
    assert.deepEqual(today.diary.achievements, ['已有成就']);

    const upd = await svc.updateTodayCheckin({
      date: '2026-10-29',
      habit: {id: 'h2', value: true},
      append_note: {section: '随手记', text: '真实追加随手记', time: '14:00'},
    });
    const updJson = JSON.stringify(upd);
    for (const secret of [
      'FENCE_FAKE_JOURNAL_SECRET',
      'SUBHEADING_H3_SECRET',
      'H1_AFTER_JOURNAL_SECRET',
      'TRAILING_SECRET_NO_NEWLINE',
    ]) {
      assert.ok(!updJson.includes(secret), `update_today_checkin leaked ${secret}`);
    }

    const disk = readVaultFile(env.vaultDir, '日记/2026-10-29.md');
    // Must keep CRLF only
    assert.ok(!/(?<!\r)\n/.test(disk), 'CRLF broken');
    // Must NOT insert inside/right after fake fence before real ## 随手记
    const fenceBlock = '```markdown\r\n## 随手记\r\n- 08:00 FENCE_FAKE_JOURNAL_SECRET 假代码块内绝密\r\n```';
    assert.ok(disk.includes(fenceBlock), 'Fence block mutated');
    const idxRealH2 = disk.indexOf('\r\n## 随手记\r\n- 09:00 真实随手记一条');
    const idxAppended = disk.indexOf('- 14:00 真实追加随手记');
    const idxH3 = disk.indexOf('### 私人子项');
    assert.ok(idxRealH2 > 0 && idxAppended > idxRealH2 && idxAppended < idxH3, 'Appended bullet misplaced');
    assert.ok(disk.endsWith('TRAILING_SECRET_NO_NEWLINE 结尾无换行自由段落'), 'Trailing freeform altered');
  } finally {
    env.cleanup();
  }
});

await check('C1/D2: 仅代码块内含 ## 随手记且文末无换行时，在文末新建真正 ## 随手记而不裸拼自由正文', async () => {
  const env = createRichTempVault('tideline-r1-d2-');
  try {
    const d2 = [
      '---',
      "mood: '平静'",
      '---',
      '自由正文开头',
      '',
      '```markdown',
      '## 随手记',
      '- 08:00 代码块示例',
      '```',
      '',
      '自由正文结尾无换行',
    ].join('\r\n');
    writeVaultFile(env.vaultDir, '日记/2026-10-29.md', d2);

    const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/']);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    await svc.updateTodayCheckin({
      date: '2026-10-29',
      append_note: {section: '随手记', text: '应当建在文末', time: '15:00'},
    });
    const disk = readVaultFile(env.vaultDir, '日记/2026-10-29.md');
    assert.ok(!/(?<!\r)\n/.test(disk), 'Must remain CRLF');
    assert.ok(
      disk.includes('自由正文结尾无换行\r\n\r\n## 随手记\r\n- 15:00 应当建在文末'),
      `Unexpected D2 disk layout:\n${JSON.stringify(disk)}`,
    );
  } finally {
    env.cleanup();
  }
});

await check('C1/D3: frontmatter 含合法 YAML 注释 ## 随手记时绝不写入 frontmatter，且写前 YAML 校验防落盘损坏', async () => {
  const env = createRichTempVault('tideline-r1-d3-');
  try {
    const d3 = [
      '---',
      '## 随手记',
      '# 另一条注释',
      'effort:',
      '  实验设计: 1',
      '---',
      '自由日记正文。',
      '',
      '## 随手记',
      '- 09:00 正文随手记',
      '',
    ].join('\n');
    writeVaultFile(env.vaultDir, '日记/2026-10-29.md', d3);

    const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/']);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    const res = await svc.updateTodayCheckin({
      date: '2026-10-29',
      append_note: {section: '随手记', text: 'YAML注释碰撞', time: '16:00'},
    });
    assert.equal(res.changed, true);
    const disk = readVaultFile(env.vaultDir, '日记/2026-10-29.md');
    assert.ok(disk.startsWith('---\n## 随手记\n# 另一条注释\neffort:\n  实验设计: 1\n---\n'), 'Frontmatter comment corrupted');
    assert.ok(disk.includes('## 随手记\n- 09:00 正文随手记\n- 16:00 YAML注释碰撞\n'));

    // Also verify modifyFile pre-write YAML validation aborts BEFORE touching disk!
    const taskPath = path.join(env.vaultDir, '任务/主任务.md');
    const hashBefore = sha256File(taskPath);
    await expectErrorCode(
      () => vault.modifyFile('任务/主任务.md', () => ({nextText: '---\nfoo: [unclosed\n---\nbody\n', changed: true})),
      'INVALID_YAML',
    );
    assert.equal(sha256File(taskPath), hashBefore, 'Disk must NOT change when generated YAML is invalid');
  } finally {
    env.cleanup();
  }
});

// =========================================================================
// C2: C1b (same-size same-mtime external edit) & C2 (update_project concurrent replay)
// =========================================================================
await check('C2/C1b: 同字节大小同毫秒 mtimeMs 外部修改不命中陈旧缓存且 update_project 不覆回旧态', async () => {
  const env = createRichTempVault('tideline-r1-c1b-');
  try {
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
  } finally {
    env.cleanup();
  }
});

await check('C2: update_project 并发冲突重放基于最新磁盘重建 model，绝不抹除外部并发里程碑修改', async () => {
  const env = createRichTempVault('tideline-r1-c2-');
  try {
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
  } finally {
    env.cleanup();
  }
});

// =========================================================================
// G1: S2 (granular ai.askRead on subdir/single file/calendar) & S3 (single-file --allow-ask-read-paths)
// =========================================================================
await check('G1/S2 & S3: ai.askRead 逐路径拦子目录/单文件/日程，且单文件 --allow-ask-read-paths 精准放行生效', async () => {
  const env = createRichTempVault('tideline-r1-g1-');
  try {
    writeVaultFile(env.vaultDir, '任务/私密/绝密任务.md', '---\nstatus: open\n---\nSECRET_SUBDIR_TASK\n');
    writeVaultFile(env.vaultDir, '项目/保密项目.md', '---\nstatus: active\n---\nSECRET_SINGLE_PROJECT\n');
    writeVaultFile(env.vaultDir, '日记/2026-10-30.md', '---\neffort:\n  实验设计: 4\n---\n## 随手记\n- 10:00 次日秘密\n');
    const cfg = readVaultFile(env.vaultDir, '潮线/配置.md');
    writeVaultFile(
      env.vaultDir,
      '潮线/配置.md',
      cfg.replace(
        '    - 归档/',
        '    - 归档/\n    - 任务/私密/\n    - 项目/保密项目.md\n    - 潮线/日程.md',
      ),
    );

    const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/2026-10-29.md']);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    // S2: granular askRead blocked across list & direct get
    const tasks = await svc.listTasks({view: 'all'});
    assert.ok(!JSON.stringify(tasks).includes('绝密任务'), 'Subdir askRead task leaked in list_tasks');
    await expectErrorCode(() => svc.getTask({id: '任务/私密/绝密任务.md'}), 'POLICY_ASK_READ_DENIED');

    const projs = await svc.listProjects();
    assert.ok(!JSON.stringify(projs).includes('保密项目'), 'Single-file askRead project leaked in list_projects');
    await expectErrorCode(() => svc.getProject({id: '项目/保密项目.md'}), 'POLICY_ASK_READ_DENIED');

    await expectErrorCode(() => svc.listEvents(), 'POLICY_ASK_READ_DENIED');
    const today29 = await svc.getToday({date: '2026-10-29'});
    assert.deepEqual(today29.events, []);
    assert.equal(today29.events_redacted_by_policy, true);

    // S3: single-file --allow-ask-read-paths 日记/2026-10-29.md loads 10-29 while 10-30 stays redacted!
    assert.equal(today29.diary_redacted_by_policy, false);
    assert.equal(today29.diary.effort['实验设计'], 1.5);

    const today30 = await svc.getToday({date: '2026-10-30'});
    assert.equal(today30.diary_redacted_by_policy, true);
    assert.equal(today30.diary, null);
  } finally {
    env.cleanup();
  }
});

// =========================================================================
// G2: C3 multi-file write preflight prevents partial dirty writes
// =========================================================================
await check('G2/C3: 多文件写操作全目标预检，任一目标命中 ai.noWrite 时主文件零改动', async () => {
  const env = createRichTempVault('tideline-r1-g2-');
  try {
    const cfg = readVaultFile(env.vaultDir, '潮线/配置.md');
    writeVaultFile(
      env.vaultDir,
      '潮线/配置.md',
      cfg.replace('    - 潮线/配置.md', '    - 潮线/配置.md\n    - Zotero/\n    - 任务/子任务A.md'),
    );
    const parsed = parseCliArgs(['--vault', env.vaultDir, '--zotero-folders', 'Zotero']);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    const projHashBefore = sha256File(path.join(env.vaultDir, '项目/实验设计.md'));
    await expectErrorCode(
      () => svc.updateProject({id: '实验设计', literature: {add: ['smith2024']}}),
      'POLICY_NO_WRITE_DENIED',
    );
    assert.equal(
      sha256File(path.join(env.vaultDir, '项目/实验设计.md')),
      projHashBefore,
      'Project note was partially mutated despite Zotero/ noWrite denial!',
    );

    const taskHashBefore = sha256File(path.join(env.vaultDir, '任务/主任务.md'));
    await expectErrorCode(() => svc.completeTask({id: '主任务', date: '2026-10-29'}), 'POLICY_NO_WRITE_DENIED');
    assert.equal(
      sha256File(path.join(env.vaultDir, '任务/主任务.md')),
      taskHashBefore,
      'Main task was partially mutated despite subtask noWrite denial!',
    );
  } finally {
    env.cleanup();
  }
});

// =========================================================================
// G3: S4 (trailing space, ././ & // policy normalization, UNC/ADS vault & undo-dir) + D6 (whitespace bullet)
// =========================================================================
await check('G3/S4 & D6: 尾空格 id 拦截、策略路径反复 ./ 与 // 归一化、UNC/ADS vault/undo-dir 拦截、空白 append_note 拒写', async () => {
  const env = createRichTempVault('tideline-r1-g3-');
  try {
    const vaultReal = fs.realpathSync(env.vaultDir);
    const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/']);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    // G3-1: trailing space on path id
    await expectErrorCode(() => svc.getTask({id: '任务/主任务.md '}), 'PATH_ESCAPE_DENIED');
    await expectErrorCode(() => svc.getProject({id: '项目/实验设计.md '}), 'PATH_ESCAPE_DENIED');

    // G3-2: normalizePolicyEntry collapses ././ and //
    assert.equal(normalizePolicyEntry('././日记/'), '日记/');
    assert.equal(normalizePolicyEntry('日记//'), '日记/');
    assert.equal(matchesPolicyEntry('日记/2026-10-29.md', '././日记/'), true);
    assert.equal(matchesPolicyEntry('日记/2026-10-29.md', '日记//'), true);

    // G3-3: UNC & ADS rejected in assertSafeVaultDir & assertSafeUndoDir
    await expectErrorCode(() => assertSafeUndoDir(path.join(env.outsideDir, 'undo:stream'), vaultReal), 'INVALID_UNDO_DIR');
    await expectErrorCode(() => assertSafeUndoDir('\\\\server\\share\\undo', vaultReal), 'INVALID_UNDO_DIR');
    await expectErrorCode(() => assertSafeVaultDir('\\\\server\\share\\vault'), 'INVALID_VAULT');
    await expectErrorCode(() => assertSafeVaultDir(path.join(env.outsideDir, 'vault:ads')), 'INVALID_VAULT');

    // G3-4 / D6: whitespace-only append_note.text rejected
    const diaryHash = sha256File(path.join(env.vaultDir, '日记/2026-10-29.md'));
    await expectErrorCode(
      () =>
        svc.updateTodayCheckin({
          date: '2026-10-29',
          append_note: {section: '随手记', text: '   \n  '},
        }),
      'INVALID_ARGUMENTS',
    );
    assert.equal(sha256File(path.join(env.vaultDir, '日记/2026-10-29.md')), diaryHash);
  } finally {
    env.cleanup();
  }
});

// =========================================================================
// G4: C5 conflict copy regex must NOT false-positive on "重复任务 2.md"
// =========================================================================
await check('G4/C5: 重复任务完成记录「重复任务 2.md」绝不误报为云冲突副本', async () => {
  const env = createRichTempVault('tideline-r1-g4-');
  try {
    const parsed = parseCliArgs(['--vault', env.vaultDir]);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    const comp = await svc.completeTask({id: '重复任务', date: '2026-10-29'});
    assert.equal(comp.completionRecord.path, '任务/重复任务 2.md');

    const upd = await svc.updateTask({id: '重复任务', priority: 'high'});
    assert.equal(upd.warnings, undefined, `False positive conflict warning: ${JSON.stringify(upd.warnings)}`);
  } finally {
    env.cleanup();
  }
});

// =========================================================================
// G5: Non-idempotent write tools annotations via real stdio (and S1/S2/S3)
// =========================================================================
await check('S1/D4, S2/C6, S3: 非对象日记字段返回 INVALID_YAML、upsert_event 保留单引号、Windows 保留设备名与截断安全', async () => {
  const env = createRichTempVault('tideline-r1-s123-');
  try {
    const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/']);
    const vault = new VaultManager(parsed.options);
    const svc = new TidelineService(vault);

    // S1 / D4: malformed diary effort/habits/scores return INVALID_YAML & zero disk mutation
    const malformedCases = [
      ['effort:\n  - a\n', () => svc.logTodayEffort({name: '实验设计', hours: 1, date: '2026-10-29'})],
      ['effort: "bad"\n', () => svc.logTodayEffort({name: '实验设计', hours: 1, date: '2026-10-29'})],
      ['effort: null\n', () => svc.logTodayEffort({name: '实验设计', hours: 1, date: '2026-10-29'})],
      ['effort: 42\n', () => svc.logTodayEffort({name: '实验设计', hours: 1, date: '2026-10-29'})],
      ['habits: "bad"\n', () => svc.updateTodayCheckin({date: '2026-10-29', habit: {id: 'h1', value: true}})],
      ['scores:\n  - 8\n', () => svc.updateTodayCheckin({date: '2026-10-29', score: {id: 'q1', value: 8}})],
    ];
    for (const [fmYaml, call] of malformedCases) {
      const abs = writeVaultFile(env.vaultDir, '日记/2026-10-29.md', `---\n${fmYaml}---\n自由正文\n`);
      const h0 = sha256File(abs);
      await expectErrorCode(call, 'INVALID_YAML');
      assert.equal(sha256File(abs), h0);
    }

    // S2 / C6: upsert_event preserves existing single quotes on untouched events
    await svc.upsertEvent({date: '2026-10-30', title: '次日会议', time: '11:00'});
    const calDisk = readVaultFile(env.vaultDir, '潮线/日程.md');
    assert.ok(calDisk.includes('# 手写日程注释必须保留'));
    assert.ok(calDisk.includes("date: '2026-10-29'"), `Existing single-quoted date lost:\n${calDisk}`);
    assert.ok(calDisk.includes("time: '09:30'"), `Existing single-quoted time lost:\n${calDisk}`);

    // S3: Windows reserved device name (NUL) gets safe suffix; long title truncated then trimmed
    const nulTask = await svc.createTask({title: 'NUL'});
    assert.notEqual(nulTask.path.toLowerCase(), '任务/nul.md');
    assert.ok(nulTask.path.startsWith('任务/NUL'), `Unexpected path: ${nulTask.path}`);

    const longTitle = 'A'.repeat(79) + '   tail';
    const longTask = await svc.createTask({title: longTitle});
    assert.ok(!longTask.path.endsWith(' .md'), `Trailing space left before .md: ${JSON.stringify(longTask.path)}`);
  } finally {
    env.cleanup();
  }
});

// G5 + D1 tideline://today via real stdio bundle
await check('G5 & C1/D1(stdio): 非幂等写工具 idempotentHint 为 false 且 tideline://today 不泄露代码块/子标题隐私', async () => {
  const env = createRichTempVault('tideline-r1-stdio-');
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  writeVaultFile(
    env.vaultDir,
    `日记/${todayStr}.md`,
    [
      '---',
      'effort:',
      '  实验设计: 1',
      '---',
      '```markdown',
      '## 随手记',
      '- 08:00 STDIO_FENCE_SECRET',
      '```',
      '',
      '## 随手记',
      '- 09:00 真实条目',
      '',
      '### 私有子节',
      '- STDIO_H3_SECRET',
      '',
      '# 私有大节',
      '- STDIO_H1_SECRET',
      '',
    ].join('\n'),
  );

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bundlePath, '--vault', env.vaultDir, '--allow-ask-read-paths', '日记/'],
    cwd: os.tmpdir(),
    stderr: 'pipe',
  });
  const client = new Client({name: 'tideline-r1-check', version: '1.0.0'});
  await client.connect(transport);
  try {
    const tools = (await client.listTools()).tools;
    const byName = new Map(tools.map(t => [t.name, t]));
    assert.equal(byName.get('update_task').annotations.idempotentHint, false, 'update_task must have idempotentHint=false');
    assert.equal(byName.get('complete_task').annotations.idempotentHint, false, 'complete_task must have idempotentHint=false');
    assert.equal(byName.get('update_project').annotations.idempotentHint, false, 'update_project must have idempotentHint=false');

    const rr = await client.readResource({uri: 'tideline://today'});
    const text = rr.contents[0].text;
    assert.ok(!text.includes('STDIO_FENCE_SECRET'), 'tideline://today leaked fenced code secret');
    assert.ok(!text.includes('STDIO_H3_SECRET'), 'tideline://today leaked h3 secret');
    assert.ok(!text.includes('STDIO_H1_SECRET'), 'tideline://today leaked h1 secret');
  } finally {
    await client.close();
    await transport.close();
    env.cleanup();
  }
});

console.log(`test-r1-regressions: passed=${passed}, failed=${failed}`);
process.exitCode = failed ? 1 : 0;
