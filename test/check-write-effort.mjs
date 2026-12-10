// 今日页投入写回（write.ts setEffort）数据安全与并发/跨午夜回归测试。  node test/check-write-effort.mjs
// 覆盖：
//   1. 手写异常 effort 类型（null / 数组 / 字符串 / 数字 / 布尔 / Date）强制 plain-object 守卫：拒写并报错，原文件内容与 CRLF 100% 零损；Index 读入异常类型不产生乱码条目；
//   2. 名称清洗控制字符、空白折叠、限长 80、空名拒写、__proto__ 安全；时长限 0–24 非 NaN/Infinity、两位小数舍入；
//   3. 同项重记为覆盖编辑现值（不盲目累加）、0 值删键、空表删 effort 块、不存在日记记 0h 不凭空建空文件、保留 CRLF 与其余 frontmatter / 正文零损；
//   4. 周目标累计口径：仅与关联项目同名的 effort 计入周目标 spent，自定义事项记入日记但不污染周目标；
//   5. 同路径串行队列 enqueue：异步乱序延迟下快速连点与随手记并发写入严格保序、零覆盖；
//   6. 跨午夜撤销（写回操作原日期，不误改次日日记）与并发改值后旧撤销被安全跳过。
import assert from 'node:assert/strict';
import YAML from 'yaml';
import {memVault, split} from './mem-vault.mjs';
import {todayActions} from '../src/data/write.ts';
import {Index, FOLDERS} from '../src/data/index.ts';
import {dayView} from '../src/data/day.ts';
import {buildModel} from '../src/data/model.ts';

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (e) {
    failures.push(`${name}\n  ${e.message}`);
    console.error(`✗ ${name}\n  ${e.message}`);
  }
}

// 1. 异常 effort 类型守卫（null / 数组 / 字符串 / 数字 / 布尔 / Date）
await check('手写异常 effort 类型（null / 数组 / 字符串 / 数字 / 布尔 / Date）拒写且不覆写原文件，Index 读入安全降级', async () => {
  const cases = [
    ['null（空值）', '---\r\nhabits:\r\n  habit_1: true\r\neffort: null\r\n---\r\n## 随手记\r\n- 09:00 原文保留\r\n'],
    ['空标量 null', '---\nhabits:\n  habit_1: true\neffort:\n---\n正文段落\n'],
    ['数组', '---\neffort:\n  - 2\n  - 3\nquote: 保持原样\n---\n'],
    ['字符串', '---\neffort: "3.5小时"\n---\n## 随手记\n- 10:00 记录\n'],
    ['数字', '---\neffort: 4\n---\n'],
    ['布尔', '---\neffort: true\n---\n'],
  ];

  for (const [label, rawText] of cases) {
    const date = '2026-12-09', p = `${FOLDERS.journal}/${date}.md`;
    const vault = memVault([[p, rawText]]);
    const actions = todayActions(vault.writer, () => ({date, time: '14:00'}));

    await assert.rejects(
      () => actions.setEffort(date, 'SAR-光学海岸线多尺度提取', 2),
      /不是键值表/,
      `${label} 应拒绝写入`
    );
    assert.equal(vault.files.get(p), rawText, `${label} 拒写后原笔记必须逐字节不变`);

    // 即使传入 0h（归零移除），遇到非键值表也必须拒写，绝不能把原字段误删或静默放过
    await assert.rejects(
      () => actions.setEffort(date, 'SAR-光学海岸线多尺度提取', 0),
      /不是键值表/,
      `${label} 传 0h 时也应拒绝写入`
    );
    assert.equal(vault.files.get(p), rawText, `${label} 传 0h 拒写后原笔记必须逐字节不变`);

    // Index 读取异常 effort 时应安全降级为空表，不在今日页渲染 "0"、"1" 等下标伪条目
    const ix = new Index(vault.source);
    await ix.build();
    const dv = dayView(ix, date, '14:00');
    assert.deepEqual(dv.investments, [], `${label} 在 dayView 中不应渲染出乱码投入项`);
  }

  // Date 实例（某些 YAML 解析器对无引号日期标量产出 Date 对象）
  let dateFmRaw = new Date('2026-12-09T00:00:00Z');
  const customWriter = {
    exists: () => true,
    async frontmatter(_path, fn) {
      const fm = {effort: dateFmRaw, quote: '不动'};
      fn(fm);
      dateFmRaw = fm.effort;
    },
    async body() {},
    async create() {},
    async rename() {},
    async trash() {},
  };
  const dateActions = todayActions(customWriter, () => ({date: '2026-12-09', time: '14:00'}));
  await assert.rejects(() => dateActions.setEffort('2026-12-09', '项目A', 1), /不是键值表/);
  assert.ok(dateFmRaw instanceof Date, 'Date 类型的异常 effort 不应被改写');
});

// 2. 名称清洗、长度上限 80、特殊键与时长 0–24 边界
await check('名称清洗控制字符与限长 80、空名拒写、__proto__ 安全、时长 0–24 非 NaN 校验', async () => {
  const date = '2026-12-09', p = `${FOLDERS.journal}/${date}.md`;
  const vault = memVault([]);
  const actions = todayActions(vault.writer, () => ({date, time: '14:00'}));

  // 空名与纯控制字符名称拒写
  for (const badName of ['', '   ', '\t\r\n\x00\x07\x1f\x7f']) {
    await assert.rejects(() => actions.setEffort(date, badName, 1), /请输入投入的项目或事项名称/);
  }
  assert.equal(vault.files.has(p), false, '空名拒写不应创建日记文件');

  // 非法时长拒写
  for (const badHours of [NaN, Infinity, -Infinity, -0.5, -0.01, 24.01, 25, '2']) {
    await assert.rejects(() => actions.setEffort(date, '合法项目', badHours), /0 到 24 小时之间/);
  }
  assert.equal(vault.files.has(p), false, '非法时长拒写不应创建日记文件');

  // 控制字符清洗 + 空白折叠 + 限长 80 + 两位小数舍入
  const longRaw = `  \x00SAR\t\n光学\x1f${'海'.repeat(90)}  `;
  await actions.setEffort(date, longRaw, 1.256);
  const [fm1] = split(vault.files.get(p));
  const keys = Object.keys(fm1.effort);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].length, 80, '清洗后名称应截断到 80 字符');
  assert.ok(keys[0].startsWith('SAR 光学 海'), `控制字符应折叠为空格：${keys[0].slice(0, 16)}`);
  assert.equal(fm1.effort[keys[0]], 1.26, '时长应四舍五入保留最多两位小数');

  // 边界时长 24h 与 __proto__ 键名安全
  await actions.setEffort(date, '全天冲刺', 24);
  await actions.setEffort(date, '__proto__', 0.5);
  assert.equal(({}).__proto__, Object.prototype, '不应污染全局 Object.prototype');
  const [fm2] = split(vault.files.get(p));
  assert.equal(fm2.effort['全天冲刺'], 24);
});

// 3. 覆盖编辑、0 值删键、空表删 effort 块、保留 CRLF 与其余元数据/正文零损
await check('同项重记为覆盖现值、0 值删键、空表删 effort 块，且 CRLF 换行与其余属性/正文 100% 零损', async () => {
  const date = '2026-12-09', p = `${FOLDERS.journal}/${date}.md`;
  const unansweredDate = '2026-12-08', pEmpty = `${FOLDERS.journal}/${unansweredDate}.md`;
  const initialCrlf = [
    '---',
    'habits:',
    '  habit_1: true',
    '  habit_3: false',
    'scores:',
    '  q_focus: 8',
    'quote: 先把物理假设的适用边界画清楚。',
    '---',
    '## 随手记',
    '- 09:15 检查潮位站基准高程',
    '',
    '## 成就',
    '- 跑通双季对照脚本',
    '',
  ].join('\r\n');

  const vault = memVault([[p, initialCrlf]]);
  const actions = todayActions(vault.writer, () => ({date, time: '15:00'}));

  // 不存在的日记传 0h 不凭空建文件
  const noopUndo = await actions.setEffort(unansweredDate, '未记过的项目', 0);
  assert.equal(vault.files.has(pEmpty), false, '未建日记记 0h 不应创建空文件');
  await noopUndo();
  assert.equal(vault.files.has(pEmpty), false);

  // 新增两项，再重记第一项验证覆盖（而非累加）
  await actions.setEffort(date, 'SAR-光学海岸线多尺度提取', 2);
  await actions.setEffort(date, 'SAR-光学海岸线多尺度提取', 3.5);
  await actions.setEffort(date, '组会幻灯片排版', 1);

  let raw = vault.files.get(p);
  assert.ok(!raw.replace(/\r\n/g, '').includes('\n'), 'CRLF 笔记写回后不能混入裸 LF');
  let [fm, body] = split(raw);
  assert.deepEqual(fm.effort, {'SAR-光学海岸线多尺度提取': 3.5, '组会幻灯片排版': 1});
  assert.deepEqual(fm.habits, {habit_1: true, habit_3: false});
  assert.deepEqual(fm.scores, {q_focus: 8});
  assert.equal(fm.quote, '先把物理假设的适用边界画清楚。');
  assert.ok(body.includes('- 09:15 检查潮位站基准高程') && body.includes('- 跑通双季对照脚本'), '正文各节应原样保留');

  // 将其中一项归零：仅删该键，保留另一项
  await actions.setEffort(date, '组会幻灯片排版', 0);
  [fm] = split(vault.files.get(p));
  assert.deepEqual(fm.effort, {'SAR-光学海岸线多尺度提取': 3.5});

  // 将最后一项归零：整个 effort 块从 frontmatter 中删除
  const undoLastZero = await actions.setEffort(date, 'SAR-光学海岸线多尺度提取', 0);
  raw = vault.files.get(p);
  assert.ok(!raw.replace(/\r\n/g, '').includes('\n'), '清空 effort 块后仍保持纯 CRLF');
  [fm, body] = split(raw);
  assert.equal('effort' in fm, false, '所有键归零后应移除空的 effort 属性块');
  assert.equal(fm.quote, '先把物理假设的适用边界画清楚。');
  assert.ok(body.includes('- 09:15 检查潮位站基准高程'));

  // 撤销最后一项（也是唯一剩余项）的归零：必须重新建回 effort 块并恢复原值 3.5h（G1 回归）
  await undoLastZero();
  raw = vault.files.get(p);
  assert.ok(!raw.replace(/\r\n/g, '').includes('\n'), '撤销最后一项归零后仍保持纯 CRLF');
  [fm] = split(raw);
  assert.deepEqual(fm.effort, {'SAR-光学海岸线多尺度提取': 3.5}, '唯一一项归零后点击撤销必须恢复 effort 块与数值');
});

// 4. 周目标累计口径验证（model.ts）
await check('周目标实时累计：仅与关联项目同名的 effort 计入目标 spent，自定义名称只进日记不污染周目标', async () => {
  const vault = memVault([
    [`${FOLDERS.goals}/完成方法初稿.md`, '---\nplanned: 8\n---\n'],
    [`${FOLDERS.projects}/SAR-光学海岸线多尺度提取.md`, '---\nstatus: active\ngoals:\n  - "[[完成方法初稿]]"\n---\n'],
    [`${FOLDERS.journal}/2026-12-07.md`, '---\neffort:\n  SAR-光学海岸线多尺度提取: 2\n---\n'],
  ]);
  const actions = todayActions(vault.writer, () => ({date: '2026-12-09', time: '16:00'}));
  await actions.setEffort('2026-12-09', 'SAR-光学海岸线多尺度提取', 3.5);
  await actions.setEffort('2026-12-09', '组会幻灯片排版', 1.5);

  const ix = new Index(vault.source);
  await ix.build();
  const d = buildModel(ix, {date: '2026-12-09', time: '16:00'}, null);
  const goal = d.goals.find(g => g.title === '完成方法初稿');
  assert.equal(goal.spent, 5.5, '周一 2h + 周三 3.5h = 5.5h，自定义事项 1.5h 不计入周目标');
  assert.equal(d.investments.find(x => x.title === '组会幻灯片排版')?.hours, 1.5, '自定义事项正常显示在今日投入列表中');
});

// 5. 连点并发串行队列 enqueue（慢写在前、快写在后绝不逆序覆盖）
await check('连点并发写入（enqueue 同路径串行队列）：异步乱序延迟下严格保序，不丢键、不逆序覆写', async () => {
  const date = '2026-12-09', p = `${FOLDERS.journal}/${date}.md`;
  const files = new Map([[p, '---\nquote: 并发基准\n---\n']]);
  const delays = [35, 10, 5, 2];
  let callIdx = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // 故意先同步读旧文本、异步等待后再写回：若无 enqueue 串行保护，后发起的快写会被先发起的慢写覆盖丢失
  const slowWriter = {
    exists: path => files.has(path),
    async create(path, text) { if (!files.has(path)) files.set(path, text); },
    async frontmatter(path, fn, init = '---\n---\n') {
      const textBefore = files.get(path) ?? init;
      const wait = delays[callIdx++] ?? 2;
      await sleep(wait);
      const [fm, body] = split(textBefore);
      fn(fm);
      const y = Object.keys(fm).length ? YAML.stringify(fm) : '';
      files.set(path, '---\n' + y + '---\n' + body);
    },
    async body(path, fn, init = '') {
      const textBefore = files.get(path) ?? init;
      const wait = delays[callIdx++] ?? 2;
      await sleep(wait);
      files.set(path, fn(textBefore));
    },
    async rename() {},
    async trash() {},
  };

  const actions = todayActions(slowWriter, () => ({date, time: '18:30'}));
  await Promise.all([
    actions.setEffort(date, '项目甲', 1),
    actions.setEffort(date, '项目甲', 2.5),
    actions.setEffort(date, '项目乙', 1.5),
    actions.addJournal('并发随手记不丢失'),
  ]);

  const [fm, body] = split(files.get(p));
  assert.deepEqual(fm.effort, {'项目甲': 2.5, '项目乙': 1.5}, `串行队列应保证后点的 2.5h 与项目乙均落盘：${JSON.stringify(fm.effort)}`);
  assert.equal(fm.quote, '并发基准');
  assert.ok(body.includes('- 18:30 并发随手记不丢失'), `并发随手记不应被属性写回覆盖：${body}`);
});

// 6. 跨午夜撤销与并发改值后撤销安全跳过
await check('跨午夜撤销写回操作原日期且不误改次日；并发改值后旧撤销闭包安全跳过不倒退', async () => {
  let nowClock = {date: '2026-12-09', time: '23:58'};
  const vault = memVault([]);
  const actions = todayActions(vault.writer, () => nowClock);

  // 23:58 在 12-09 记录 3h，随后时钟跨过午夜到 12-10，并在 12-10 也记了同名项目 1.5h
  const undoDec09 = await actions.setEffort(nowClock.date, '海岸线提取', 3);
  nowClock = {date: '2026-12-10', time: '00:03'};
  await actions.setEffort(nowClock.date, '海岸线提取', 1.5);

  await undoDec09();
  const [fm09] = split(vault.files.get(`${FOLDERS.journal}/2026-12-09.md`));
  const [fm10] = split(vault.files.get(`${FOLDERS.journal}/2026-12-10.md`));
  assert.equal(fm09.effort, undefined, '跨午夜撤销应清空 12-09 的 effort');
  assert.deepEqual(fm10.effort, {'海岸线提取': 1.5}, '跨午夜撤销绝不能误改次日 12-10 的同名投入');

  // 情况 A：新增 2h 后又覆盖改成 3.5h，此时旧的 undo1 不应把 3.5h 错误删掉
  const undo1 = await actions.setEffort('2026-12-10', '消融实验', 2);
  const undo2 = await actions.setEffort('2026-12-10', '消融实验', 3.5);
  await undo1();
  assert.equal(split(vault.files.get(`${FOLDERS.journal}/2026-12-10.md`))[0].effort['消融实验'], 3.5, '现值已变更为 3.5h 时，旧 undo1 必须安全跳过');

  // 情况 B：现值仍是 3.5h 时触发最新 undo2，应恢复为修改前的 2h（而非误删键）
  await undo2();
  assert.equal(split(vault.files.get(`${FOLDERS.journal}/2026-12-10.md`))[0].effort['消融实验'], 2, '现值未变时 undo2 应精准恢复修改前的 2h');

  // 情况 C：归零移除后用户又重新记了 4h，此时旧的归零撤销 undoClear 不应把 4h 倒退回 2h
  const undoClear = await actions.setEffort('2026-12-10', '消融实验', 0);
  await actions.setEffort('2026-12-10', '消融实验', 4);
  await undoClear();
  assert.equal(split(vault.files.get(`${FOLDERS.journal}/2026-12-10.md`))[0].effort['消融实验'], 4, '归零后已重记新值 4h 时，旧 undoClear 必须安全跳过');
});

if (failures.length) {
  console.error(`\ncheck-write-effort：通过 ${passed} 项，失败 ${failures.length} 项`);
  process.exitCode = 1;
} else {
  console.log(`✓ 今日投入写回与并发/跨午夜撤销回归：${passed} 项全部通过`);
}
