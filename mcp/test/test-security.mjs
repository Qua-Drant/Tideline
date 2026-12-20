// S3 Security & Privacy 6-layer adversarial tests + error isolation assertions
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {assertSafeUndoDir, parseCliArgs, TidelineMcpError} from '../src/config.ts';
import {VaultManager} from '../src/fs-vault.ts';
import {
  assertNoProtoPollution,
  loadLivePolicy,
  resolveSafeVaultPath,
} from '../src/security.ts';
import {TidelineService} from '../src/service.ts';
import {createRichTempVault, readVaultFile, SENTINELS, sha256File, writeVaultFile} from './helpers.mjs';

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`✓ ${name}`);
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

const env = createRichTempVault('tideline-mcp-sec-');
try {
  const makeRuntime = (extraArgs = []) => {
    const parsed = parseCliArgs(['--vault', env.vaultDir, ...extraArgs]);
    assert.equal(parsed.help, false);
    const vault = new VaultManager(parsed.options);
    const service = new TidelineService(vault);
    return {options: parsed.options, vault, service};
  };

  // 1. --read-only write-layer hard guard
  await check('写盘层硬拒绝 --read-only 模式返回 READ_ONLY_DENIED', async () => {
    const {service} = makeRuntime(['--read-only']);
    await expectErrorCode(() => service.createTask({title: '禁止写入'}), 'READ_ONLY_DENIED');
    await expectErrorCode(() => service.upsertEvent({date: '2026-10-29', title: '禁止日程'}), 'READ_ONLY_DENIED');
  });

  // 2. ai.askRead fail-closed by default (日记/, 人物/, 笔记与生活/, 归档/)
  await check('ai.askRead 默认 fail-closed 拒读日记/人物/私密目录且汇总工具安全脱敏', async () => {
    const {vault, service} = makeRuntime();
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

    await expectErrorCode(() => service.logTodayEffort({name: '实验设计', hours: 1, date: '2026-10-29'}), 'POLICY_ASK_READ_DENIED');
    await expectErrorCode(() => service.updateTodayCheckin({date: '2026-10-29', highlight: '试写'}), 'POLICY_ASK_READ_DENIED');
    await expectErrorCode(() => vault.readRawNote('日记/2026-10-29.md'), 'POLICY_ASK_READ_DENIED');
    await expectErrorCode(() => vault.readRawNote('人物/张三.md'), 'POLICY_ASK_READ_DENIED');
    await expectErrorCode(() => vault.readRawNote('笔记与生活/私密随笔.md'), 'POLICY_ASK_READ_DENIED');
    await expectErrorCode(() => vault.readRawNote('归档/旧账单.md'), 'POLICY_ASK_READ_DENIED');
  });

  // 3. Diary field-level minimal exposure even when --allow-ask-read-paths 日记/ is set
  await check('日记字段级最小暴露：放行 日记/ 后零泄露自由正文且多次写入逐字节保留正文、注释与 CRLF', async () => {
    const {service} = makeRuntime(['--allow-ask-read-paths', '日记/']);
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

  // 4. list_projects & get_project never read 人物/
  await check('list_projects / get_project 绝不读取 人物/ 文件', async () => {
    const {service} = makeRuntime();
    const lp = JSON.stringify(await service.listProjects());
    const gp = JSON.stringify(await service.getProject({id: '实验设计'}));
    assert.ok(!lp.includes(SENTINELS.personSecret));
    assert.ok(!gp.includes(SENTINELS.personSecret));
  });

  // 5. ai.noWrite enforcement (including 日记/ in BOTH allow-ask-read-paths and noWrite) + 潮线/配置.md tamper denial
  await check('ai.noWrite 永不可绕过（优先于放行），潮线/配置.md 永久拒写', async () => {
    const configBefore = readVaultFile(env.vaultDir, '潮线/配置.md');
    try {
      writeVaultFile(
        env.vaultDir,
        '潮线/配置.md',
        configBefore.replace('  noWrite:\n    - .obsidian/\n    - 潮线/配置.md', '  noWrite:\n    - .obsidian/\n    - 潮线/配置.md\n    - 日记/\n    - 项目/'),
      );
      const {vault, service} = makeRuntime(['--allow-ask-read-paths', '日记/']);
      await vault.refresh();
      // Read diary structured fields still works
      const today = await service.getToday({date: '2026-10-29'});
      assert.equal(today.diary_redacted_by_policy, false);
      // Writing diary MUST fail with POLICY_NO_WRITE_DENIED even though 日记/ is in allow-ask-read-paths
      await expectErrorCode(() => service.logTodayEffort({name: '实验设计', hours: 1, date: '2026-10-29'}), 'POLICY_NO_WRITE_DENIED');
      await expectErrorCode(() => service.updateProject({id: '实验设计', description: '试图改写'}), 'POLICY_NO_WRITE_DENIED');
      await expectErrorCode(
        () => vault.modifyFile('潮线/配置.md', cur => ({nextText: cur + '\n# tamper', changed: true})),
        'POLICY_NO_WRITE_DENIED',
      );
    } finally {
      writeVaultFile(env.vaultDir, '潮线/配置.md', configBefore);
    }
  });

  // 6. Malformed 潮线/配置.md falls back to strictest defaultLists(configDir)
  await check('损坏的 潮线/配置.md 回退最严 defaultLists(configDir)', async () => {
    const configBefore = readVaultFile(env.vaultDir, '潮线/配置.md');
    try {
      writeVaultFile(env.vaultDir, '潮线/配置.md', '---\nai: [invalid: yaml: {{\n---\n');
      const live = loadLivePolicy(fs.realpathSync(env.vaultDir), '.custom-obs');
      assert.equal(live.degraded, true);
      assert.ok(live.lists.askRead.includes('日记/'));
      assert.ok(live.lists.askRead.includes('人物/'));
      assert.ok(live.lists.noWrite.includes('.custom-obs/'));
      assert.ok(live.lists.noWrite.includes('潮线/配置.md'));
    } finally {
      writeVaultFile(env.vaultDir, '潮线/配置.md', configBefore);
    }
  });

  // 7. System directories (.obsidian/, custom --config-dir, .git/, .trash/) permanently denied even if passed to --allow-ask-read-paths
  await check('系统目录即使传入 --allow-ask-read-paths 也永久拒绝读写', async () => {
    writeVaultFile(env.vaultDir, '.mycfg/secret.json', '{"k":"v"}');
    const {vault} = makeRuntime([
      '--config-dir',
      '.mycfg',
      '--allow-ask-read-paths',
      '.obsidian/,.mycfg/,.git/,.trash/',
    ]);
    await vault.refresh();
    for (const sysPath of ['.obsidian/app.json', '.mycfg/secret.json', '.git/HEAD', '.trash/deleted.md']) {
      await expectErrorCode(() => vault.readRawNote(sysPath), 'SYSTEM_DIR_DENIED');
      await expectErrorCode(
        () => vault.modifyFile(sysPath, cur => ({nextText: cur + 'x', changed: true})),
        'SYSTEM_DIR_DENIED',
      );
    }
  });

  // 8. Lexical path escape & prototype pollution
  await check('词法越界（.. / 绝对路径 / UNC / ADS / 尾点尾空格 / 控制字符）与原型污染键全部拦截', async () => {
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
      await expectErrorCode(() => resolveSafeVaultPath(p, vaultReal, '.obsidian'), 'PATH_ESCAPE_DENIED');
    }

    // Prototype pollution via JSON.parse preserving __proto__ own property + constructor + prototype
    const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
    await expectErrorCode(() => assertNoProtoPollution(polluted), 'PROTOTYPE_POLLUTION_DENIED');
    await expectErrorCode(() => assertNoProtoPollution({nested: {constructor: {}}}), 'PROTOTYPE_POLLUTION_DENIED');
    await expectErrorCode(() => assertNoProtoPollution({prototype: {}}), 'PROTOTYPE_POLLUTION_DENIED');

    const {service} = makeRuntime(['--allow-ask-read-paths', '日记/']);
    await expectErrorCode(() => service.logTodayEffort({name: '__proto__', hours: 1, date: '2026-10-29'}), 'PROTOTYPE_POLLUTION_DENIED');
    await expectErrorCode(
      () => service.updateTodayCheckin({date: '2026-10-29', habit: {id: 'constructor', value: true}}),
      'PROTOTYPE_POLLUTION_DENIED',
    );
    assert.equal(({}).polluted, undefined);
  });

  // 9. Physical escape via real Windows NTFS Junction / POSIX symlink
  await check('物理防逃逸：真实目录联接（NTFS Junction / symlink）读写均拒绝且库外文件零改动', async () => {
    const linkPath = path.join(env.vaultDir, '任务', 'escape-link');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(env.outsideDir, linkPath, linkType);
    const outsideTarget = path.join(env.outsideDir, 'external-secret.md');
    const beforeHash = sha256File(outsideTarget);
    const unrelatedTaskHash = sha256File(path.join(env.vaultDir, '任务/主任务.md'));

    try {
      const {vault, service} = makeRuntime();
      await vault.refresh();
      // Scan must have ignored the junction
      assert.equal(vault.index.tasks.has('任务/escape-link/external-secret.md'), false);
      // Direct read & write through junction MUST fail with SYMLINK_DENIED
      await expectErrorCode(() => vault.readRawNote('任务/escape-link/external-secret.md'), 'SYMLINK_DENIED');
      await expectErrorCode(
        () => vault.modifyFile('任务/escape-link/external-secret.md', () => ({nextText: 'pwned', changed: true})),
        'SYMLINK_DENIED',
      );
      await expectErrorCode(() => service.getTask({id: '任务/escape-link/external-secret.md'}), 'SYMLINK_DENIED');
      // Outside file & unrelated note bytes completely unchanged (error isolation)
      assert.equal(sha256File(outsideTarget), beforeHash);
      assert.equal(sha256File(path.join(env.vaultDir, '任务/主任务.md')), unrelatedTaskHash);
    } finally {
      fs.rmSync(linkPath, {recursive: true, force: true});
    }
  });

  // 10. --undo-dir validation (inside vault, equal to vault, parent of vault, junction pointing to vault)
  await check('--undo-dir 指向 Vault 内/根/父目录/指向 Vault 的联接均拒启动返回 INVALID_UNDO_DIR', async () => {
    const vaultReal = fs.realpathSync(env.vaultDir);
    const junctionToVault = path.join(env.sandbox, 'undo-junction-to-vault');
    fs.symlinkSync(env.vaultDir, junctionToVault, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      await expectErrorCode(() => assertSafeUndoDir(path.join(env.vaultDir, 'undo-inside'), vaultReal), 'INVALID_UNDO_DIR');
      await expectErrorCode(() => assertSafeUndoDir(env.vaultDir, vaultReal), 'INVALID_UNDO_DIR');
      await expectErrorCode(() => assertSafeUndoDir(env.sandbox, vaultReal), 'INVALID_UNDO_DIR');
      await expectErrorCode(() => assertSafeUndoDir(junctionToVault, vaultReal), 'INVALID_UNDO_DIR');
      await expectErrorCode(() => assertSafeUndoDir(path.join(junctionToVault, 'nested'), vaultReal), 'INVALID_UNDO_DIR');
      // Valid external undoDir succeeds
      const okDir = assertSafeUndoDir(env.undoDir, vaultReal);
      assert.ok(okDir.length > 0);
    } finally {
      fs.rmSync(junctionToVault, {recursive: true, force: true});
    }
  });

  // 11. Error isolation: failed operations never corrupt Index or unrelated files
  await check('错误隔离：失败路径后无关文件 SHA-256 与 Index 状态零污染', async () => {
    const {vault, service} = makeRuntime();
    await vault.refresh();
    const taskCountBefore = vault.index.tasks.size;
    const projHashBefore = sha256File(path.join(env.vaultDir, '项目/实验设计.md'));

    await expectErrorCode(() => service.getTask({id: '不存在的任务'}), 'NOT_FOUND');
    await expectErrorCode(() => service.updateTask({id: '主任务', status: 'done'}), 'INVALID_OPERATION');
    await expectErrorCode(() => service.updateProject({id: '实验设计', ideas: {add: ['不存在的想法']}}), 'NOT_FOUND');

    assert.equal(vault.index.tasks.size, taskCountBefore);
    assert.equal(sha256File(path.join(env.vaultDir, '项目/实验设计.md')), projHashBefore);
  });
} finally {
  env.cleanup();
}

console.log(`test-security: ${passed} checks passed`);
