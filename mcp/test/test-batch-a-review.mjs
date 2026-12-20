// Batch A: get_review (week: tasks, 12-week trend, goal plans, per-day diary policy; quarter: 潮线/季度/ read-only)
// and the folder boundaries (人物/ and 书籍/ are never scanned, even when asked).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createRichTempVault,
  DEFAULT_ASK_READ,
  DEFAULT_NO_WRITE,
  expectCode,
  makeService,
  readBytes,
  setPolicy,
  snapshotTree,
  suite,
  writeVaultFile,
} from './batch-a-helpers.mjs';
import {SENTINELS} from './helpers.mjs';

const {check, done} = suite('test-batch-a-review');
const D = '2026-10-29';
const DIARY_SECRETS = [SENTINELS.diaryFreeform1, SENTINELS.diaryFreeform2, SENTINELS.diaryTrailing, 'MONDAY_FREEFORM_SECRET', 'SATURDAY_PRIVATE_SECTION_SECRET', '私有日记', '私密小节'];

function addWeekFixtures(env) {
  writeVaultFile(env.vaultDir, '日记/2026-10-27.md', [
    '---',
    'effort:',
    '  实验设计: 5',
    'habits:',
    '  h1: false',
    '  h2: true',
    'scores:',
    '  q1: 6',
    'quote: 周二金句',
    'mood: 私有字段不应出现',
    '---',
    'MONDAY_FREEFORM_SECRET',
    '',
    '## 成就',
    '- 周二成就',
    '',
  ].join('\n'));
  writeVaultFile(env.vaultDir, '日记/2026-10-31.md', [
    '---',
    'effort:',
    '  实验设计: 3',
    '  其他: 1',
    '---',
    '## 感恩',
    '- 周六感恩',
    '',
    '## 私密小节',
    'SATURDAY_PRIVATE_SECTION_SECRET',
    '',
  ].join('\n'));
  writeVaultFile(env.vaultDir, '任务/完成A.md', '---\nstatus: done\ncompleted: 2026-10-27\nproject: "[[实验设计]]"\n---\n');
  writeVaultFile(env.vaultDir, '任务/完成B.md', '---\nstatus: done\ncompleted: 2026-10-20\n---\n');
  writeVaultFile(env.vaultDir, '任务/取消C.md', '---\nstatus: cancelled\ncompleted: 2026-10-28\n---\n');
}

function assertNoDiaryLeak(result, label) {
  const text = JSON.stringify(result);
  for (const s of DIARY_SECRETS) assert.ok(!text.includes(s), `${label}: leaked "${s}"`);
}

await check('R1 week: 7 days of completed tasks, 12-week trend, goal weekly plans', async () => {
  const env = createRichTempVault('tl-review-');
  try {
    addWeekFixtures(env);
    const svc = makeService(env, ['--allow-ask-read-paths', '日记/']);
    const r = await svc.getReview({period: 'week', date: D});
    assert.equal(r.weekStart, '2026-10-26');
    assert.equal(r.weekEnd, '2026-11-01');
    assert.deepEqual(r.weekDates, ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01']);
    assert.deepEqual(r.days.map(d => d.tasks_completed.map(t => t.title)), [[], ['完成A'], [], [], [], [], []]);
    assert.equal(r.days[1].tasks_completed[0].project, '实验设计');
    assert.equal(r.totals.tasks_completed, 1);
    assert.equal(r.trend.length, 12);
    assert.deepEqual(r.trend.at(-1), {weekStart: '2026-10-26', done: 1});
    assert.deepEqual(r.trend.at(-2), {weekStart: '2026-10-19', done: 1});
    assert.deepEqual(r.trend[0], {weekStart: '2026-08-10', done: 0});
    assert.deepEqual(r.goals.map(g => [g.title, g.planned, g.status]), [['年度研究目标', 10, 'active']]);
    assert.equal(r.goals[0].spent, 9.5);
    assert.deepEqual(r.goals[0].projects, [{id: '项目/实验设计.md', title: '实验设计', hours: 9.5}]);
    assert.equal(r.readable_diary_days, 7);
    assert.equal(r.diary_redacted_by_policy, false);
    const tue = r.days[1];
    assert.deepEqual(tue.habits, [{id: 'h1', name: '晨间散步', value: false}, {id: 'h2', name: '晚间阅读', value: true}]);
    assert.equal(tue.scores_avg, 6);
    assert.equal(tue.effort_total, 5);
    assert.deepEqual(tue.achievements, ['周二成就']);
    assert.equal(tue.quote, '周二金句');
    assert.deepEqual(r.days[5].gratitude, ['周六感恩']);
    assert.equal(r.days[5].effort_total, 4);
    assert.equal(r.totals.effort_total, 10.5);
    assert.equal(r.days[0].has_diary, false);
    for (const d of r.days) assert.deepEqual(Object.keys(d).sort(), ['achievements', 'date', 'effort', 'effort_total', 'gratitude', 'habits', 'has_diary', 'quote', 'redacted_by_policy', 'scores_avg', 'tasks_completed'].sort());
    assertNoDiaryLeak(r, 'all days allowed');
    await expectCode(svc.getReview({period: 'week', quarter: '2026-Q4'}), 'INVALID_ARGUMENTS', 'week + quarter');
    await expectCode(svc.getReview({period: 'month'}), 'INVALID_ARGUMENTS', 'bad period');
  } finally {
    env.cleanup();
  }
});

await check('R2 week diary policy: none / one day / two days allowed → exact redaction flags, totals only from allowed days', async () => {
  const env = createRichTempVault('tl-review-');
  try {
    addWeekFixtures(env);
    const cases = [
      {args: [], readable: [], spent: null, total: null},
      {args: ['--allow-ask-read-paths', '日记/2026-10-29.md'], readable: ['2026-10-29'], spent: 1.5, total: 1.5},
      {args: ['--allow-ask-read-paths', '日记/2026-10-29.md,日记/2026-10-31.md'], readable: ['2026-10-29', '2026-10-31'], spent: 4.5, total: 5.5},
    ];
    for (const c of cases) {
      const svc = makeService(env, c.args);
      const r = await svc.getReview({period: 'week', date: D});
      const label = `allowed=${c.readable.join(',') || 'none'}`;
      assert.equal(r.readable_diary_days, c.readable.length, label);
      assert.equal(r.total_diary_days, 7);
      assert.equal(r.diary_redacted_by_policy, true, label);
      for (const d of r.days) {
        const allowed = c.readable.includes(d.date);
        assert.equal(d.redacted_by_policy, !allowed, `${label} ${d.date}`);
        if (!allowed) {
          for (const k of ['has_diary', 'habits', 'scores_avg', 'effort_total', 'effort', 'achievements', 'gratitude', 'quote']) {
            assert.equal(d[k], null, `${label} ${d.date} ${k} must be null`);
          }
        }
      }
      assert.equal(r.days[1].tasks_completed.length, 1, 'tasks are not diary data and stay visible');
      assert.equal(r.goals[0].spent, c.spent, `${label} spent`);
      assert.equal(r.goals[0].spent_redacted_by_policy, true);
      assert.equal(r.totals.effort_total, c.total, `${label} total`);
      if (c.readable.includes('2026-10-29')) {
        const thu = r.days[3];
        assert.deepEqual(thu.effort, {实验设计: 1.5});
        assert.deepEqual(thu.achievements, ['跑通基线']);
        assert.equal(thu.quote, '旧金句');
      }
      assertNoDiaryLeak(r, label);
      assert.ok(!JSON.stringify(r).includes('周二金句') && !JSON.stringify(r).includes('周二成就'), `${label}: refused Tuesday leaked`);
    }
  } finally {
    env.cleanup();
  }
});

const QUARTER = [
  '---',
  '# 季度注释',
  'wheel:',
  '  research: 7',
  '  unknown_area: 3',
  'harvest:',
  '  - title: 投出论文',
  '    done: true',
  '  - title: 学会新方法',
  'directions:',
  '  - icon: compass',
  '    title: 方法学',
  '    progress: 0.6',
  'experiments:',
  '  - title: 晨间写作',
  '    done: false',
  '    trend: [1, 2, "3"]',
  'metrics:',
  '  - icon: book',
  '    title: 阅读',
  '    value: 12',
  '    unit: 篇',
  '    change: "+3"',
  'tasks: [10, 12, 9]',
  'hours: [30.5, 28]',
  'time:',
  '  - title: 研究',
  '    share: 0.7',
  '---',
  '季度导语第一段。',
  '',
  '```markdown',
  '## 代码块里的二级标题不是标题',
  '```',
  '',
  '~~~',
  '# 波浪线代码块',
  '~~~',
  '',
  '导语第三段。',
  '',
  '## 正式小节',
  'QUARTER_SECTION_NOT_IN_LEAD',
  '',
].join('\r\n');

await check('R3 quarter: eight fields + fenced-code-aware lead; date picks the quarter; missing note → exists false', async () => {
  const env = createRichTempVault('tl-review-');
  try {
    writeVaultFile(env.vaultDir, '潮线/季度/2026-Q4.md', QUARTER);
    const before = readBytes(env.vaultDir, '潮线/季度/2026-Q4.md');
    const svc = makeService(env);
    const r = await svc.getReview({period: 'quarter', date: D});
    assert.equal(r.quarter, '2026-Q4');
    assert.equal(r.path, '潮线/季度/2026-Q4.md');
    assert.equal(r.exists, true);
    assert.deepEqual(r.wheel, [{id: 'research', title: '研究', value: 7}]);
    assert.deepEqual(r.harvest, [{title: '投出论文', done: true}, {title: '学会新方法', done: false}]);
    assert.deepEqual(r.directions, [{icon: 'compass', title: '方法学', progress: 0.6}]);
    assert.deepEqual(r.experiments, [{title: '晨间写作', done: false, trend: [1, 2, 3]}]);
    assert.deepEqual(r.metrics, [{icon: 'book', title: '阅读', value: '12', unit: '篇', change: '+3'}]);
    assert.deepEqual(r.tasks, [10, 12, 9]);
    assert.deepEqual(r.hours, [30.5, 28]);
    assert.deepEqual(r.time, [{title: '研究', share: 0.7}]);
    assert.equal(
      r.lead,
      '季度导语第一段。\n\n```markdown\n## 代码块里的二级标题不是标题\n```\n\n~~~\n# 波浪线代码块\n~~~\n\n导语第三段。',
    );
    assert.equal(r.text, r.lead);
    assert.ok(!JSON.stringify(r).includes('QUARTER_SECTION_NOT_IN_LEAD'));
    const explicit = await svc.getReview({period: 'quarter', quarter: '2026-Q4', date: '2026-01-05'});
    assert.deepEqual(explicit, r);
    const missing = await svc.getReview({period: 'quarter', quarter: '2026-Q1'});
    assert.deepEqual(missing, {period: 'quarter', quarter: '2026-Q1', path: '潮线/季度/2026-Q1.md', exists: false});
    assert.equal((await svc.getReview({period: 'quarter', date: '2027-02-03'})).quarter, '2027-Q1');
    await expectCode(svc.getReview({period: 'quarter', quarter: '2026-Q5'}), 'INVALID_ARGUMENTS', 'bad quarter');
    await expectCode(svc.getReview({period: 'quarter', quarter: '../配置'}), 'INVALID_ARGUMENTS', 'path-like quarter');
    writeVaultFile(env.vaultDir, '潮线/季度/2026-Q2.md', '---\nwheel: [unclosed\n---\n');
    await expectCode(svc.getReview({period: 'quarter', quarter: '2026-Q2'}), 'INVALID_YAML', 'malformed quarter');
    // Read-only: the quarter note is never written, not even by other write tools
    await svc.completeTask({id: '逾期任务', date: D});
    await svc.updateProject({id: '实验设计', status: 'paused', date: D});
    assert.deepEqual(readBytes(env.vaultDir, '潮线/季度/2026-Q4.md'), before);
    assert.equal(typeof svc.updateQuarterReview, 'undefined');
  } finally {
    env.cleanup();
  }
});

await check('R4 quarter under ai.askRead (folder or single note): refused, never indexed', async () => {
  const env = createRichTempVault('tl-review-');
  try {
    writeVaultFile(env.vaultDir, '潮线/季度/2026-Q4.md', QUARTER);
    writeVaultFile(env.vaultDir, '潮线/季度/2026-Q3.md', '---\ntasks: [1]\n---\nQ3 导语\n');
    setPolicy(env, {askRead: [...DEFAULT_ASK_READ, '潮线/季度/'], noWrite: DEFAULT_NO_WRITE});
    let svc = makeService(env);
    await expectCode(svc.getReview({period: 'quarter', quarter: '2026-Q4'}), 'POLICY_ASK_READ_DENIED', 'folder');
    await expectCode(svc.getReview({period: 'quarter', quarter: '2026-Q1'}), 'POLICY_ASK_READ_DENIED', 'missing note in protected folder');
    assert.equal(svc.vault.index.quarters.size, 0);
    setPolicy(env, {askRead: [...DEFAULT_ASK_READ, '潮线/季度/2026-Q4.md'], noWrite: DEFAULT_NO_WRITE});
    svc = makeService(env);
    await expectCode(svc.getReview({period: 'quarter', quarter: '2026-Q4'}), 'POLICY_ASK_READ_DENIED', 'single note');
    assert.deepEqual([...svc.vault.index.quarters.keys()], ['2026-Q3']);
    assert.equal((await svc.getReview({period: 'quarter', quarter: '2026-Q3'})).lead, 'Q3 导语');
    // Explicit allow works like every other askRead path
    svc = makeService(env, ['--allow-ask-read-paths', '潮线/季度/2026-Q4.md']);
    assert.equal((await svc.getReview({period: 'quarter', quarter: '2026-Q4'})).exists, true);
  } finally {
    env.cleanup();
  }
});

await check('R5 人物/ (sensitive) and 书籍/ are never scanned or read, even with --allow-ask-read-paths 人物/; people links still work', async () => {
  const env = createRichTempVault('tl-review-');
  const touched = [];
  const names = ['readdirSync', 'lstatSync', 'statSync', 'readFileSync', 'realpathSync', 'existsSync', 'openSync'];
  const originals = Object.fromEntries(names.map(n => [n, fs[n]]));
  try {
    addWeekFixtures(env);
    writeVaultFile(env.vaultDir, '人物/高敏人物.md', '---\nphone: PII_PHONE_SENTINEL\n---\n## 记录\n- PII_RECORD_SENTINEL\n');
    writeVaultFile(env.vaultDir, '书籍/某书.md', '---\nstage: reading\n---\nBOOK_SENTINEL\n');
    for (const n of names) {
      fs[n] = function (p, ...rest) {
        touched.push(String(p));
        return originals[n].call(this, p, ...rest);
      };
    }
    for (const extra of [[], ['--allow-ask-read-paths', '人物/,日记/']]) {
      const svc = makeService(env, extra);
      const outputs = [
        await svc.getToday({date: D}),
        await svc.listTasks({date: D}),
        await svc.getTask({id: '主任务'}),
        await svc.listProjects({}),
        await svc.listGoals({date: D}),
        await svc.listIdeas({}),
        await svc.getReview({period: 'week', date: D}),
        await svc.getReview({period: 'quarter', date: D}),
        await svc.upsertGoal({title: `目标${extra.length}`, projects: {add: ['实验设计']}}),
        await svc.upsertIdea({title: `想法${extra.length}`, source: '实验设计'}),
        await svc.convertIdea({id: `想法${extra.length}`, target: 'project'}),
        await svc.getConfigResource(),
      ];
      const text = JSON.stringify(outputs);
      for (const s of ['PII_PHONE_SENTINEL', 'PII_RECORD_SENTINEL', 'BOOK_SENTINEL', SENTINELS.personSecret]) assert.ok(!text.includes(s), `leaked ${s}`);
      const main = outputs[2];
      assert.deepEqual(main.people, ['张三'], 'people links on tasks keep working through name-only stubs');
      assert.equal(svc.vault.index.people.size, 0);
      assert.equal(svc.vault.index.books.size, 0);
    }
    const bad = touched.filter(p => p.includes(`${path.sep}人物`) || p.includes('/人物') || p.includes(`${path.sep}书籍`) || p.includes('/书籍'));
    assert.deepEqual(bad, [], '人物/ or 书籍/ was touched on disk');
    assert.ok(touched.length > 0, 'fs probe did not observe any access');
  } finally {
    for (const n of names) fs[n] = originals[n];
    env.cleanup();
  }
});

await check('R6 no review write path exists; get_review never writes (whole vault unchanged)', async () => {
  const env = createRichTempVault('tl-review-');
  try {
    addWeekFixtures(env);
    writeVaultFile(env.vaultDir, '潮线/季度/2026-Q4.md', QUARTER);
    const snap = snapshotTree(env.vaultDir);
    const svc = makeService(env, ['--allow-ask-read-paths', '日记/']);
    await svc.getReview({period: 'week', date: D});
    await svc.getReview({period: 'quarter', date: D});
    await svc.getReview({period: 'quarter', quarter: '2025-Q1'});
    assert.deepEqual(snapshotTree(env.vaultDir), snap);
    assert.deepEqual(fs.readdirSync(env.undoDir), []);
    const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(svc));
    assert.ok(!proto.some(n => /quarter/i.test(n) && n !== 'getReview'), `unexpected quarter method: ${proto}`);
  } finally {
    env.cleanup();
  }
});

await check('R7 diary scores / effort: null, empty, blank and boolean values are ignored (never counted as 0)', async () => {
  const env = createRichTempVault('tl-review-');
  try {
    // Review counterexample (minimal form): q2 left empty in the template
    writeVaultFile(env.vaultDir, '日记/2026-10-26.md', '---\nscores:\n  q1: 8\n  q2: null\n---\n');
    // Review counterexample, full form
    const COUNTER = '---\nscores:\n  q1: 8\n  q2: null\n  q3: \'\'\n  q4: \'   \'\neffort:\n  实验设计: 2\n  未填项: null\n  空串项: \'\'\n---\n';
    writeVaultFile(env.vaultDir, '日记/2026-10-28.md', COUNTER);
    // Variants: numeric strings still count, booleans / lists / text / blank never do, a real 0 stays 0
    writeVaultFile(env.vaultDir, '日记/2026-10-30.md', '---\nscores:\n  q1: \'7\'\n  q2: true\n  q3: [1]\n  q4: abc\n  q5: 0\n  q6:\neffort:\n  实验设计: \'1.5\'\n  布尔项: false\n  空白项: \' \'\n  列表项: [2]\n---\n');
    const svc = makeService(env, ['--allow-ask-read-paths', '日记/']);
    const r = await svc.getReview({period: 'week', date: D});
    const day = d => r.days.find(x => x.date === d);
    assert.equal(day('2026-10-26').scores_avg, 8, '{q1: 8, q2: null} must average 8, not 4');
    assert.equal(day('2026-10-28').scores_avg, 8, 'null / empty / blank scores must not pull the average down');
    assert.deepEqual(day('2026-10-28').effort, {实验设计: 2});
    assert.equal(day('2026-10-28').effort_total, 2);
    assert.equal(day('2026-10-30').scores_avg, 3.5);
    assert.deepEqual(day('2026-10-30').effort, {实验设计: 1.5});
    assert.equal(day('2026-10-30').effort_total, 1.5);
    const sumDays = Math.round(r.days.reduce((n, x) => n + (x.effort_total || 0), 0) * 100) / 100;
    assert.equal(r.totals.effort_total, sumDays, 'week total equals the sum of the days');

    // get_today reads the same sanitized view
    const today = await svc.getToday({date: '2026-10-28'});
    assert.deepEqual(today.diary.scores, {q1: 8});
    assert.deepEqual(today.diary.effort, {实验设计: 2});
    const today2 = await svc.getToday({date: '2026-10-30'});
    assert.deepEqual(today2.diary.scores, {q1: 7, q5: 0});
    assert.deepEqual(today2.diary.effort, {实验设计: 1.5});

    // log_today_effort before/after use the same rule; unrelated keys keep their bytes on disk
    const logged = await svc.logTodayEffort({date: '2026-10-28', name: '实验设计', hours: 3});
    assert.deepEqual(logged.before.effort, {实验设计: 2});
    assert.deepEqual(logged.after.effort, {实验设计: 3});
    const after = readBytes(env.vaultDir, '日记/2026-10-28.md').toString('utf8');
    assert.equal(after, COUNTER.replace('  实验设计: 2\n', '  实验设计: 3\n'));
  } finally {
    env.cleanup();
  }
});

await check('R8 quarter rows with missing title / value never return the text "undefined"', async () => {
  const env = createRichTempVault('tl-review-');
  try {
    writeVaultFile(env.vaultDir, '潮线/季度/2026-Q4.md', [
      '---',
      'harvest:',
      '  - done: true',
      '  - title: 有标题',
      'metrics:',
      '  - title: 无值指标',
      '  - icon: x',
      '    value: 0',
      'directions:',
      '  - progress: 30',
      'experiments:',
      '  - done: false',
      'time:',
      '  - share: 40',
      '---',
      '导语',
      '',
    ].join('\n'));
    const svc = makeService(env);
    const q = await svc.getReview({period: 'quarter', quarter: '2026-Q4'});
    assert.ok(!JSON.stringify(q).includes('undefined'), 'no literal "undefined" anywhere in the quarter review');
    assert.deepEqual(q.harvest, [{title: '', done: true}, {title: '有标题', done: false}]);
    assert.deepEqual(q.metrics, [
      {icon: null, title: '无值指标', value: '', unit: '', change: ''},
      {icon: 'x', title: null, value: '0', unit: '', change: ''},
    ]);
    assert.deepEqual(q.directions, [{icon: null, title: null, progress: 30}]);
    assert.deepEqual(q.experiments, [{title: null, done: false, trend: []}]);
    assert.deepEqual(q.time, [{title: null, share: 40}]);
    assert.equal(q.lead, '导语');
  } finally {
    env.cleanup();
  }
});

done();
