// Writes change only what was asked for: comments, quotes, CRLF, links without a note and private text stay byte for byte,
// broken frontmatter never reaches the disk, and --undo-dir brings every changed file back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {parseCliArgs} from '../src/config.ts';
import {VaultManager} from '../src/fs-vault.ts';
import {TidelineService} from '../src/service.ts';
import {updateFrontmatterAst} from '../src/yaml-io.ts';
import {SENTINELS, expectCode, findTmpFiles, readVaultFile, runtime, sha256File, suite, writeVaultFile} from './helpers.mjs';

const {check, done} = suite('test-format');

/** One call per kind of note, on notes whose frontmatter ends without a line break: nothing may be glued to the closing ---. */
const GLUE = {
  '日记/2026-10-30.md': [(s, text) => s.updateTodayCheckin({date: '2026-10-30', append_note: {section: '随手记', text, time: '10:00'}}), t => `## 随手记\n- 10:00 ${t}\n`, "effort:\n  实验设计: 1\nmood: '平静'\n"],
  '任务/无尾换行.md': [(s, markdown) => s.updateTask({id: '无尾换行', markdown}), t => `${t}\n`, 'status: open\nscheduled: 2026-10-29\npriority: high\n'],
  '项目/无尾换行.md': [(s, description) => s.updateProject({id: '无尾换行', description}), t => `${t}\n`, 'status: active\ndue: 2026-12-31\nmilestones:\n  - title: M1\n    state: open\n'],
  '想法/无尾换行.md': [(s, body) => s.upsertIdea({id: '无尾换行', body, body_mode: 'append'}), t => `${t}\n`, 'stage: seed\n'],
};
for (const [rel, [write, body, props]] of Object.entries(GLUE)) await check(`${rel.split('/')[0]}：属性块末尾没有换行（LF / CRLF / BOM / 空属性），写正文不粘连，属性原样`, async env => {
  const {service} = runtime(env, ['--allow-ask-read-paths', '日记/']);
  for (const fm of [props, '']) for (const [eol, bom] of [['\n', ''], ['\r\n', ''], ['\r\n', '\uFEFF']]) {
    const style = s => s.replace(/\n/g, eol);
    writeVaultFile(env.vaultDir, rel, bom + style(`---\n${fm}---`));
    await write(service, '新写的正文');
    assert.equal(readVaultFile(env.vaultDir, rel), style(`---\n${fm}---\n${body('新写的正文')}`));
  }
});

await check('重复任务的属性块末尾没有换行：顺延和完成记录都完好', async env => {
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
});

await check('写盘和备份之前先查属性块：粘连、丢失、不该改的改了都拒绝，磁盘与 undo 零变化', async env => {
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
  await expectCode(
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
  await expectCode(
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
  await expectCode(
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
  await expectCode(
    () =>
      vault.runOptimisticTransaction('test-glued-tx', async writer => {
        await writer.body('任务/主任务.md', () => '---\r\nstatus: open\r\n---新增正文\r\n');
      }),
    'INVALID_YAML',
  );
  assert.equal(sha256File(taskAbs), taskHash0, 'Task mutated via transaction despite glued FM');
  assert.equal(fs.readdirSync(env.undoDir).length, 0, 'Undo backup must remain 0 after rejected transaction');
});

await check('只有代码块里写着 ## 随手记、文末没有换行：在文末新建真正的小节', async env => {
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
});

await check('属性块注释里写着 ## 随手记：不写进属性块；生成的 YAML 有错就不落盘', async env => {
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
  await expectCode(
    () => vault.modifyFile('任务/主任务.md', () => ({nextText: '---\nfoo: [unclosed\n---\nbody\n', changed: true})),
    'INVALID_YAML',
  );
  assert.equal(sha256File(taskPath), hashBefore, 'Disk must NOT change when generated YAML is invalid');
});

await check('日记字段不是对象返回 INVALID_YAML，日程保留单引号，保留设备名和截断的标题安全', async env => {
  const parsed = parseCliArgs(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/']);
  const vault = new VaultManager(parsed.options);
  const svc = new TidelineService(vault);

  // malformed diary effort/habits/scores return INVALID_YAML & zero disk mutation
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
    await expectCode(call, 'INVALID_YAML');
    assert.equal(sha256File(abs), h0);
  }

  // upsert_event preserves existing single quotes on untouched events
  await svc.upsertEvent({date: '2026-10-30', title: '次日会议', time: '11:00'});
  const calDisk = readVaultFile(env.vaultDir, '潮线/日程.md');
  assert.ok(calDisk.includes('# 手写日程注释必须保留'));
  assert.ok(calDisk.includes("date: '2026-10-29'"), `Existing single-quoted date lost:\n${calDisk}`);
  assert.ok(calDisk.includes("time: '09:30'"), `Existing single-quoted time lost:\n${calDisk}`);

  // Windows reserved device name (NUL) gets safe suffix; long title truncated then trimmed
  const nulTask = await svc.createTask({title: 'NUL'});
  assert.notEqual(nulTask.path.toLowerCase(), '任务/nul.md');
  assert.ok(nulTask.path.startsWith('任务/NUL'), `Unexpected path: ${nulTask.path}`);

  const longTitle = 'A'.repeat(79) + '   tail';
  const longTask = await svc.createTask({title: longTitle});
  assert.ok(!longTask.path.endsWith(' .md'), `Trailing space left before .md: ${JSON.stringify(longTask.path)}`);
});

/** [call, properties, the source that goes with the deleted key]: every other line stays, once. */
const clearFocus = (s, id) => s.setTodayFocus({id, focus: null});
const clearTags = (s, id) => s.updateTask({id, tags: []});
const CLEARED = {
  首键: [clearFocus, '# 顶部说明\n\n# 焦点: "1-3" [必做] & #1\nfocus: 1\nstatus: open\n', 'focus: 1\n'],
  中间键: [clearFocus, 'people:\n  - 甲\n  # 列表尾\nlist: 研究\n# 焦点\nfocus: 1 # 行内\n# 状态\nstatus: open\n', 'focus: 1 # 行内\n'],
  末键: [clearFocus, 'status: open\n\n# 焦点\nfocus: 1\n', 'focus: 1\n'],
  唯一键: [clearFocus, '# 顶部说明\n\n# 焦点\nfocus: 1\n', 'focus: 1\n'],
  '列表，尾注释留下': [clearTags, 'status: open\n# 标签\ntags:\n  - 甲\n# 清单\nlist: 研究\n', 'tags:\n  - 甲\n'],
  '列表里的文字块，# 行是正文': [clearTags, '# 标签\ntags:\n  - |-\n    甲\n    # 正文\n# 备注\nnote: |\n  乙\n  # 正文\nstatus: open\n', 'tags:\n  - |-\n    甲\n    # 正文\n'],
};
await check('清空属性：上方、顶部和列表尾的注释各留一份，文字块里的 # 行不当成注释（LF / CRLF / 文末没有换行）', async env => {
  const {service} = runtime(env);
  const rel = '任务/带注释.md';
  for (const [label, [clear, props, gone]] of Object.entries(CLEARED)) for (const [eol, body] of [['\n', '\n正文\n'], ['\r\n', '\n# 正文'], ['\r\n', '']]) {
    const note = (p, rest) => `---\n${p}---${rest}`.replace(/\n/g, eol);
    writeVaultFile(env.vaultDir, rel, note(props, body));
    await clear(service, '带注释');
    assert.equal(readVaultFile(env.vaultDir, rel), note(props.replace(gone, ''), body || '\n'), label);
  }
  // Deleting the last link of a list, and one entry of a nested mapping
  writeVaultFile(env.vaultDir, '项目/带注释.md', '---\n# 目标\ngoals:\n  - "[[年度研究目标]]"\n  # 列表尾\n---\n');
  await service.upsertGoal({id: '年度研究目标', projects: {remove: ['带注释']}});
  assert.equal(readVaultFile(env.vaultDir, '项目/带注释.md'), '---\n# 目标\n# 列表尾\n---\n');
  const nested = updateFrontmatterAst('---\neffort:\n  甲: 1\n  # 乙的说明\n  乙: 2\n  丙: 3\n---\n', fm => { delete fm.effort.乙; });
  assert.equal(nested.text, '---\neffort:\n  甲: 1\n  # 乙的说明\n  丙: 3\n---\n');
});

/** [calls, properties, the same properties afterwards]: only the value changes, comments below the old one stay, once. */
const setFocus = (s, id) => s.setTodayFocus({id, focus: 1, date: '2026-10-29'});
const setTags = (s, id) => s.updateTask({id, tags: ['新']});
const REPLACED = {
  空键: [[setFocus], 'focus:\n# 说明\nscheduled: 2026-10-29\n', 'focus: 1\n# 说明\nscheduled: 2026-10-29\n'],
  '空键，先改过别的键': [[(s, id) => s.updateTask({id, priority: 'low'}), setFocus], 'priority: high\nfocus:\n# 说明\n\n# 日期\nscheduled: 2026-10-29\n', 'priority: low\nfocus: 1\n# 说明\n\n# 日期\nscheduled: 2026-10-29\n'],
  空的末键: [[setFocus], 'scheduled: 2026-10-29\nfocus:\n# 说明\n', 'scheduled: 2026-10-29\nfocus: 1\n\n# 说明\n'],
  '列表尾和下一个键上方的注释挨着': [[setTags], 'tags:\n  - 甲\n  # 列表尾\n# 清单\nlist: 研究\n', 'tags:\n  - 新\n# 列表尾\n# 清单\nlist: 研究\n'],
  '列表里的文字块，# 行是正文': [[setTags], 'tags:\n  - |-\n    甲\n    # 正文\n  # 列表尾\nnote: |\n  乙\n  # 正文\n', 'tags:\n  - 新\n# 列表尾\nnote: |\n  乙\n  # 正文\n'],
};
await check('换掉属性的值：旧值下面的注释各留一份，文字块里的 # 行不当成注释（LF / CRLF / 文末没有换行）', async env => {
  const {service} = runtime(env);
  const rel = '任务/带注释.md';
  for (const [label, [calls, props, want]] of Object.entries(REPLACED)) for (const [eol, body] of [['\n', '\n正文\n'], ['\r\n', '\n# 正文'], ['\r\n', '']]) {
    const note = (p, rest) => `---\n${p}---${rest}`.replace(/\n/g, eol);
    writeVaultFile(env.vaultDir, rel, note(props, body));
    for (const call of calls) await call(service, '带注释');
    assert.equal(readVaultFile(env.vaultDir, rel), note(want, body || '\n'), label);
  }
  // The first link under an empty key, and one entry of a nested mapping
  writeVaultFile(env.vaultDir, '项目/带注释.md', '---\ngoals:\n# 说明\nstatus: active\n---\n');
  await service.upsertGoal({id: '年度研究目标', projects: {add: ['带注释']}});
  assert.equal(readVaultFile(env.vaultDir, '项目/带注释.md'), '---\ngoals:\n  - "[[年度研究目标]]"\n# 说明\nstatus: active\n---\n');
  const nested = updateFrontmatterAst('---\neffort:\n  甲:\n  # 乙的说明\n  乙: 2\n---\n', fm => { fm.effort.甲 = 1; });
  assert.equal(nested.text, '---\neffort:\n  甲: 1\n  # 乙的说明\n  乙: 2\n---\n');
});

await check('清空日程的时间和描述：首键、中间键、末键四周的注释各留一份，单引号和别的日程不变', async env => {
  const {service} = runtime(env);
  const rel = '潮线/日程.md';
  const FIELDS = {date: ["date: '2026-10-29'"], title: ["title: '组会'"], time: ["time: '09:30' # 行内"], description: ['description: |', '  讨论', '  # 正文']};
  for (const order of ['time date description title', 'date time title description', 'description title date time']) for (const eol of ['\n', '\r\n']) {
    const entry = keys => keys.flatMap((k, i) => [...(i ? [`# ${k} 上方`] : []), ...(FIELDS[k] || [])]).concat('# 条目尾');
    const file = lines => ['---', '# 顶部', 'events:', '  # 条目前', ...lines.map((l, i) => (i ? '    ' : '  - ') + l), "  - date: '2026-10-30'", '    # 别的说明', "    title: '次日'", '---', '说明。', ''].join(eol);
    writeVaultFile(env.vaultDir, rel, file(entry(order.split(' '))));
    await service.upsertEvent({date: '2026-10-29', title: '组会', time: '', description: ''});
    const left = entry(order.split(' ').map(k => (k === 'time' || k === 'description' ? `${k}\0` : k))).map(l => l.replace('\0', ''));
    assert.equal(readVaultFile(env.vaultDir, rel), file(left), order);
  }
  // An empty description has the comment below it, and an empty list of events the one below that
  writeVaultFile(env.vaultDir, rel, "---\nevents:\n  - date: '2026-10-29'\n    title: '组会'\n    description:\n    # 说明\n    time: '09:30'\n---\n");
  await service.upsertEvent({date: '2026-10-29', title: '组会', description: ''});
  assert.equal(readVaultFile(env.vaultDir, rel), "---\nevents:\n  - date: '2026-10-29'\n    title: '组会'\n    # 说明\n    time: '09:30'\n---\n");
  writeVaultFile(env.vaultDir, rel, '---\nevents:\n# 说明\nother: 1\n---\n');
  await service.upsertEvent({date: '2026-10-29', title: '组会'});
  assert.equal(readVaultFile(env.vaultDir, rel), '---\nevents:\n  - date: 2026-10-29\n    title: 组会\n# 说明\nother: 1\n---\n');
});

await check('七类写入后注释、引号、CRLF、没有笔记的链接都在；--undo-dir 逐字节还原，写失败再试也一样', async env => {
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
    fs.writeFileSync(path.join(env.vaultDir, ...rel.split('/')), fs.readFileSync(snap.snapshotPath));
    const restoredHash = sha256File(path.join(env.vaultDir, ...rel.split('/')));
    assert.equal(restoredHash, origHashes.get(rel), `Byte-for-byte SHA-256 mismatch after undo restore for ${rel}`);
  }
  // Remove newly created completion record to verify clean full rollback
  fs.unlinkSync(path.join(env.vaultDir, ...comp.completionRecord.path.split('/')));
  assert.equal(fs.existsSync(path.join(env.vaultDir, ...comp.completionRecord.path.split('/'))), false);
});

done();
