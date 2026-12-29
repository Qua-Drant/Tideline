// What the server may read, may write and may never reach: read-ask and no-write lists, system folders,
// paths out of the vault, links to outside, and private diary text that must not come back in any answer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {assertSafeVaultDir, assertSafeUndoDir, parseCliArgs} from '../src/config.ts';
import {VaultManager} from '../src/fs-vault.ts';
import {assertNoProtoPollution, resolveSafeVaultPath, normalizePolicyEntry, matchesPolicyEntry, loadLivePolicy} from '../src/security.ts';
import {TidelineService} from '../src/service.ts';
import {SENTINELS, expectCode, readVaultFile, runtime, sha256File, suite, writeVaultFile} from './helpers.mjs';

const {check, done} = suite('test-security');

await check('写盘层硬拒绝 --read-only 模式返回 READ_ONLY_DENIED', async env => {
  const {service} = runtime(env, ['--read-only']);
  await expectCode(() => service.createTask({title: '禁止写入'}), 'READ_ONLY_DENIED');
  await expectCode(() => service.upsertEvent({date: '2026-10-29', title: '禁止日程'}), 'READ_ONLY_DENIED');
});

await check('ai.askRead 默认 fail-closed 拒读日记/人物/私密目录且汇总工具安全脱敏', async env => {
  const {vault, service} = runtime(env);
  await vault.refresh();

  const today = await service.getToday({date: '2026-10-29'});
  const todayJson = JSON.stringify(today);
  assert.equal(today.diary_redacted_by_policy, true);
  assert.equal(today.diary, null);
  assert.ok(!todayJson.includes(SENTINELS.diaryFreeform1));
  assert.ok(!todayJson.includes('晨间记录'));
  assert.ok(!todayJson.includes('旧高光'));

  const goals = await service.listGoals({date: '2026-10-29'});
  assert.equal(goals.diary_redacted_by_policy, true);
  assert.equal(goals.goals[0].spent, null);
  assert.equal(goals.goals[0].spent_redacted_by_policy, true);

  await expectCode(() => service.logTodayEffort({name: '实验设计', hours: 1, date: '2026-10-29'}), 'POLICY_ASK_READ_DENIED');
  await expectCode(() => service.updateTodayCheckin({date: '2026-10-29', highlight: '试写'}), 'POLICY_ASK_READ_DENIED');
  await expectCode(() => vault.readRawNote('日记/2026-10-29.md'), 'POLICY_ASK_READ_DENIED');
  await expectCode(() => vault.readRawNote('人物/张三.md'), 'POLICY_ASK_READ_DENIED');
  await expectCode(() => vault.readRawNote('笔记与生活/私密随笔.md'), 'POLICY_ASK_READ_DENIED');
  await expectCode(() => vault.readRawNote('归档/旧账单.md'), 'POLICY_ASK_READ_DENIED');
});

await check('日记字段级最小暴露：放行 日记/ 后零泄露自由正文且多次写入逐字节保留正文、注释与 CRLF', async env => {
  const {service} = runtime(env, ['--allow-ask-read-paths', '日记/']);
  const beforeDiary = readVaultFile(env.vaultDir, '日记/2026-10-29.md');
  const freeformBlock = `## 私有日记\r\n${SENTINELS.diaryFreeform1}\r\n\r\n${SENTINELS.diaryFreeform2}\r\n`;
  assert.ok(beforeDiary.includes(freeformBlock));

  const outputs = [];
  outputs.push(JSON.stringify(await service.getToday({date: '2026-10-29'})));
  outputs.push(JSON.stringify(await service.logTodayEffort({name: '实验设计', hours: 3, date: '2026-10-29'})));
  outputs.push(
    JSON.stringify(
      await service.updateTodayCheckin({
        date: '2026-10-29',
        habit: {id: 'h2', value: false},
        score: {id: 'q1', value: 7},
        append_note: {section: '成就', text: '完成对抗验证'},
      }),
    ),
  );
  outputs.push(JSON.stringify(await service.listGoals({date: '2026-10-29'})));

  for (const out of outputs) {
    assert.ok(!out.includes(SENTINELS.diaryFreeform1), 'Leaked diary freeform sentinel 1');
    assert.ok(!out.includes(SENTINELS.diaryFreeform2), 'Leaked diary freeform sentinel 2');
    assert.ok(!out.includes(SENTINELS.diaryTrailing), 'Leaked diary trailing sentinel');
    assert.ok(!out.includes('私有日记'), 'Leaked private diary heading');
  }

  const afterDiary = readVaultFile(env.vaultDir, '日记/2026-10-29.md');
  assert.ok(afterDiary.includes('\r\n'), 'Must keep CRLF line endings');
  assert.ok(!/(?<!\r)\n/.test(afterDiary), 'Must not mix bare LF into CRLF diary');
  assert.ok(afterDiary.includes('# 日记顶部注释必须保留'));
  assert.ok(afterDiary.includes("mood: '平静' # 保留无关字段与行内注释"));
  assert.ok(afterDiary.includes(freeformBlock), 'Freeform diary block must remain byte-for-byte intact');
  assert.ok(afterDiary.includes(SENTINELS.diaryTrailing), 'Trailing freeform prose must remain intact');
  assert.ok(afterDiary.includes('- 完成对抗验证'));
});

await check('日记代码块内假 ## 随手记、### 子标题与 # 一级标题绝不泄露且追加落在真小节', async env => {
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
  const svc = new TidelineService(new VaultManager(parsed.options));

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
});

await check('list_projects / get_project 绝不读取 人物/ 文件', async env => {
  const {service} = runtime(env);
  const lp = JSON.stringify(await service.listProjects());
  const gp = JSON.stringify(await service.getProject({id: '实验设计'}));
  assert.ok(!lp.includes(SENTINELS.personSecret));
  assert.ok(!gp.includes(SENTINELS.personSecret));
});

await check('ai.noWrite 永不可绕过（优先于放行），潮线/配置.md 永久拒写', async env => {
  const configBefore = readVaultFile(env.vaultDir, '潮线/配置.md');
  writeVaultFile(
    env.vaultDir,
    '潮线/配置.md',
    configBefore.replace('  noWrite:\n    - .obsidian/\n    - 潮线/配置.md', '  noWrite:\n    - .obsidian/\n    - 潮线/配置.md\n    - 日记/\n    - 项目/'),
  );
  const {vault, service} = runtime(env, ['--allow-ask-read-paths', '日记/']);
  await vault.refresh();
  // Read diary structured fields still works
  const today = await service.getToday({date: '2026-10-29'});
  assert.equal(today.diary_redacted_by_policy, false);
  // Writing diary MUST fail with POLICY_NO_WRITE_DENIED even though 日记/ is in allow-ask-read-paths
  await expectCode(() => service.logTodayEffort({name: '实验设计', hours: 1, date: '2026-10-29'}), 'POLICY_NO_WRITE_DENIED');
  await expectCode(() => service.updateProject({id: '实验设计', description: '试图改写'}), 'POLICY_NO_WRITE_DENIED');
  await expectCode(
    () => vault.modifyFile('潮线/配置.md', cur => ({nextText: cur + '\n# tamper', changed: true})),
    'POLICY_NO_WRITE_DENIED',
  );
});

await check('损坏的 潮线/配置.md 回退最严 defaultLists(configDir)', async env => {
  writeVaultFile(env.vaultDir, '潮线/配置.md', '---\nai: [invalid: yaml: {{\n---\n');
  const live = loadLivePolicy(fs.realpathSync(env.vaultDir), '.custom-obs');
  assert.equal(live.degraded, true);
  assert.ok(live.lists.askRead.includes('日记/'));
  assert.ok(live.lists.askRead.includes('人物/'));
  assert.ok(live.lists.noWrite.includes('.custom-obs/'));
  assert.ok(live.lists.noWrite.includes('潮线/配置.md'));
});

await check('ai.askRead 逐路径拦子目录、单文件、日程，单文件放行只放行那一篇', async env => {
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

  // granular askRead blocked across list & direct get
  const tasks = await svc.listTasks({view: 'all'});
  assert.ok(!JSON.stringify(tasks).includes('绝密任务'), 'Subdir askRead task leaked in list_tasks');
  await expectCode(() => svc.getTask({id: '任务/私密/绝密任务.md'}), 'POLICY_ASK_READ_DENIED');

  const projs = await svc.listProjects();
  assert.ok(!JSON.stringify(projs).includes('保密项目'), 'Single-file askRead project leaked in list_projects');
  await expectCode(() => svc.getProject({id: '项目/保密项目.md'}), 'POLICY_ASK_READ_DENIED');

  await expectCode(() => svc.listEvents(), 'POLICY_ASK_READ_DENIED');
  const today29 = await svc.getToday({date: '2026-10-29'});
  assert.deepEqual(today29.events, []);
  assert.equal(today29.events_redacted_by_policy, true);

  // single-file --allow-ask-read-paths 日记/2026-10-29.md loads 10-29 while 10-30 stays redacted!
  assert.equal(today29.diary_redacted_by_policy, false);
  assert.equal(today29.diary.effort['实验设计'], 1.5);

  const today30 = await svc.getToday({date: '2026-10-30'});
  assert.equal(today30.diary_redacted_by_policy, true);
  assert.equal(today30.diary, null);
});

await check('多文件写操作先预检全部目标，任一目标命中 ai.noWrite 时主文件零改动', async env => {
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
  await expectCode(
    () => svc.updateProject({id: '实验设计', literature: {add: ['smith2024']}}),
    'POLICY_NO_WRITE_DENIED',
  );
  assert.equal(
    sha256File(path.join(env.vaultDir, '项目/实验设计.md')),
    projHashBefore,
    'Project note was partially mutated despite Zotero/ noWrite denial!',
  );

  const taskHashBefore = sha256File(path.join(env.vaultDir, '任务/主任务.md'));
  await expectCode(() => svc.completeTask({id: '主任务', date: '2026-10-29'}), 'POLICY_NO_WRITE_DENIED');
  assert.equal(
    sha256File(path.join(env.vaultDir, '任务/主任务.md')),
    taskHashBefore,
    'Main task was partially mutated despite subtask noWrite denial!',
  );
});

await check('系统目录即使传入 --allow-ask-read-paths 也永久拒绝读写', async env => {
  writeVaultFile(env.vaultDir, '.mycfg/secret.json', '{"k":"v"}');
  const {vault} = runtime(env, [
    '--config-dir',
    '.mycfg',
    '--allow-ask-read-paths',
    '.obsidian/,.mycfg/,.git/,.trash/',
  ]);
  await vault.refresh();
  for (const sysPath of ['.obsidian/app.json', '.mycfg/secret.json', '.git/HEAD', '.trash/deleted.md']) {
    await expectCode(() => vault.readRawNote(sysPath), 'SYSTEM_DIR_DENIED');
    await expectCode(
      () => vault.modifyFile(sysPath, cur => ({nextText: cur + 'x', changed: true})),
      'SYSTEM_DIR_DENIED',
    );
  }
});

await check('词法越界（.. / 绝对路径 / UNC / ADS / 尾点尾空格 / 控制字符）与原型污染键全部拦截', async env => {
  const vaultReal = fs.realpathSync(env.vaultDir);
  const badPaths = [
    '../outside/external-secret.md',
    '任务/../../outside/external-secret.md',
    path.join(env.outsideDir, 'external-secret.md'),
    '\\\\server\\share\\secret.md',
    '//server/share/secret.md',
    '任务/主任务.md:hiddenstream',
    '任务/主任务.md.',
    '任务/主任务.md ',
    '任务/bad\u0000name.md',
    'C:relative.md',
  ];
  for (const p of badPaths) {
    await expectCode(() => resolveSafeVaultPath(p, vaultReal, '.obsidian'), 'PATH_ESCAPE_DENIED');
  }

  // Prototype pollution via JSON.parse preserving __proto__ own property + constructor + prototype
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  await expectCode(() => assertNoProtoPollution(polluted), 'PROTOTYPE_POLLUTION_DENIED');
  await expectCode(() => assertNoProtoPollution({nested: {constructor: {}}}), 'PROTOTYPE_POLLUTION_DENIED');
  await expectCode(() => assertNoProtoPollution({prototype: {}}), 'PROTOTYPE_POLLUTION_DENIED');

  const {service} = runtime(env, ['--allow-ask-read-paths', '日记/']);
  await expectCode(() => service.logTodayEffort({name: '__proto__', hours: 1, date: '2026-10-29'}), 'PROTOTYPE_POLLUTION_DENIED');
  await expectCode(
    () => service.updateTodayCheckin({date: '2026-10-29', habit: {id: 'constructor', value: true}}),
    'PROTOTYPE_POLLUTION_DENIED',
  );
  assert.equal(({}).polluted, undefined);
});

await check('尾空格 id、反复 ./ 与 //、UNC / ADS 的 vault 与 undo-dir、空白 append_note 都拦下', async env => {
  const vaultReal = fs.realpathSync(env.vaultDir);
  const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/']);
  const vault = new VaultManager(parsed.options);
  const svc = new TidelineService(vault);

  // trailing space on path id
  await expectCode(() => svc.getTask({id: '任务/主任务.md '}), 'PATH_ESCAPE_DENIED');
  await expectCode(() => svc.getProject({id: '项目/实验设计.md '}), 'PATH_ESCAPE_DENIED');

  // normalizePolicyEntry collapses ././ and //
  assert.equal(normalizePolicyEntry('././日记/'), '日记/');
  assert.equal(normalizePolicyEntry('日记//'), '日记/');
  assert.equal(matchesPolicyEntry('日记/2026-10-29.md', '././日记/'), true);
  assert.equal(matchesPolicyEntry('日记/2026-10-29.md', '日记//'), true);

  // UNC & ADS rejected in assertSafeVaultDir & assertSafeUndoDir
  await expectCode(() => assertSafeUndoDir(path.join(env.outsideDir, 'undo:stream'), vaultReal), 'INVALID_UNDO_DIR');
  await expectCode(() => assertSafeUndoDir('\\\\server\\share\\undo', vaultReal), 'INVALID_UNDO_DIR');
  await expectCode(() => assertSafeVaultDir('\\\\server\\share\\vault'), 'INVALID_VAULT');
  await expectCode(() => assertSafeVaultDir(path.join(env.outsideDir, 'vault:ads')), 'INVALID_VAULT');

  // whitespace-only append_note.text rejected
  const diaryHash = sha256File(path.join(env.vaultDir, '日记/2026-10-29.md'));
  await expectCode(
    () =>
      svc.updateTodayCheckin({
        date: '2026-10-29',
        append_note: {section: '随手记', text: '   \n  '},
      }),
    'INVALID_ARGUMENTS',
  );
  assert.equal(sha256File(path.join(env.vaultDir, '日记/2026-10-29.md')), diaryHash);
});

await check('物理防逃逸：真实目录联接（NTFS Junction / symlink）读写均拒绝且库外文件零改动', async env => {
  const linkPath = path.join(env.vaultDir, '任务', 'escape-link');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(env.outsideDir, linkPath, linkType);
  const outsideTarget = path.join(env.outsideDir, 'external-secret.md');
  const beforeHash = sha256File(outsideTarget);
  const unrelatedTaskHash = sha256File(path.join(env.vaultDir, '任务/主任务.md'));

  try {
    const {vault, service} = runtime(env);
    await vault.refresh();
    // Scan must have ignored the junction
    assert.equal(vault.index.tasks.has('任务/escape-link/external-secret.md'), false);
    // Direct read & write through junction MUST fail with SYMLINK_DENIED
    await expectCode(() => vault.readRawNote('任务/escape-link/external-secret.md'), 'SYMLINK_DENIED');
    await expectCode(
      () => vault.modifyFile('任务/escape-link/external-secret.md', () => ({nextText: 'pwned', changed: true})),
      'SYMLINK_DENIED',
    );
    await expectCode(() => service.getTask({id: '任务/escape-link/external-secret.md'}), 'SYMLINK_DENIED');
    // Outside file & unrelated note bytes completely unchanged (error isolation)
    assert.equal(sha256File(outsideTarget), beforeHash);
    assert.equal(sha256File(path.join(env.vaultDir, '任务/主任务.md')), unrelatedTaskHash);
  } finally {
    fs.rmSync(linkPath, {recursive: true, force: true});
  }
});

await check('库内的目录联接指向库内另一个文件夹：读写同样拒绝，原文件零改动', async env => {
  const linkPath = path.join(env.vaultDir, '任务', 'inner-link');
  fs.symlinkSync(path.join(env.vaultDir, '日记'), linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  const target = path.join(env.vaultDir, '日记/2026-10-29.md');
  const beforeHash = sha256File(target);
  const {vault} = runtime(env);
  await expectCode(() => vault.readRawNote('任务/inner-link/2026-10-29.md'), 'SYMLINK_DENIED');
  await expectCode(
    () => vault.modifyFile('任务/inner-link/2026-10-29.md', () => ({nextText: 'pwned', changed: true})),
    'SYMLINK_DENIED',
  );
  assert.equal(sha256File(target), beforeHash);
});

await check('--undo-dir 指向 Vault 内/根/父目录/指向 Vault 的联接均拒启动返回 INVALID_UNDO_DIR', async env => {
  const vaultReal = fs.realpathSync(env.vaultDir);
  const junctionToVault = path.join(env.sandbox, 'undo-junction-to-vault');
  fs.symlinkSync(env.vaultDir, junctionToVault, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    await expectCode(() => assertSafeUndoDir(path.join(env.vaultDir, 'undo-inside'), vaultReal), 'INVALID_UNDO_DIR');
    await expectCode(() => assertSafeUndoDir(env.vaultDir, vaultReal), 'INVALID_UNDO_DIR');
    await expectCode(() => assertSafeUndoDir(env.sandbox, vaultReal), 'INVALID_UNDO_DIR');
    await expectCode(() => assertSafeUndoDir(junctionToVault, vaultReal), 'INVALID_UNDO_DIR');
    await expectCode(() => assertSafeUndoDir(path.join(junctionToVault, 'nested'), vaultReal), 'INVALID_UNDO_DIR');
    // Valid external undoDir succeeds
    const okDir = assertSafeUndoDir(env.undoDir, vaultReal);
    assert.ok(okDir.length > 0);
  } finally {
    fs.rmSync(junctionToVault, {recursive: true, force: true});
  }
});

await check('错误隔离：失败路径后无关文件 SHA-256 与 Index 状态零污染', async env => {
  const {vault, service} = runtime(env);
  await vault.refresh();
  const taskCountBefore = vault.index.tasks.size;
  const projHashBefore = sha256File(path.join(env.vaultDir, '项目/实验设计.md'));

  await expectCode(() => service.getTask({id: '不存在的任务'}), 'NOT_FOUND');
  await expectCode(() => service.updateTask({id: '主任务', status: 'done'}), 'INVALID_OPERATION');
  await expectCode(() => service.updateProject({id: '实验设计', ideas: {add: ['不存在的想法']}}), 'NOT_FOUND');

  assert.equal(vault.index.tasks.size, taskCountBefore);
  assert.equal(sha256File(path.join(env.vaultDir, '项目/实验设计.md')), projHashBefore);
});

done();
