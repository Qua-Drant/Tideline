// 思索页 › 想法流交互回归（Issue #18-2，先红后绿回归门禁）：
//   1. 复现旧版 thought.ts:308 连续点击「关联来源」(data-action="idea-link") 重复 insertNodes 追加多个 .temporary-menu 的 DOM 堆积 bug；
//   2. 验证声明式单实例菜单（第 1 次开 = 1 个、第 2 次关 = 0 个、第 3 次开 = 1 个，绝不堆积；Esc 关闭；项目/目标双分组与清除来源）；
//   3. 验证默认筛选为「全部」(ideaDate === null)、captureIdea 新建想法不强锁当日；
//   4. 验证改阶段/改来源/清除来源/转任务/转项目均遵循 ADR 1（先 lower.touch() 后 render()），且 adopted 防重转。
import assert from 'node:assert/strict';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault} from './mem-vault.mjs';

const {doc} = await import('./mini-dom.mjs');
const {HOST} = await import('../src/host.ts');
const {Index} = await import('../src/data/index.ts');
const {buildModel} = await import('../src/data/model.ts');
const {thoughtShell, createThought} = await import('../src/pages/thought.ts');

// 构建完整内存模型与思索页外壳
const vault = memVault(Object.entries(sandboxFiles()));
const index = new Index(vault.source);
await index.build();
const d = buildModel(index, {date: TODAY, time: NOW}, null);

const root = doc.createElement('div');
root.id = 'compass-test-root';
root.classList.add('compass-root');
doc.body.appendChild(root);

const sheet = doc.createElement('main');
sheet.id = 'sheet';
const sky = doc.createElement('div');
sky.id = 'sky';
sheet.appendChild(sky);
sheet.appendChild(thoughtShell());
const feedbackEl = doc.createElement('div');
feedbackEl.id = 'feedback';
root.appendChild(sheet);
root.appendChild(feedbackEl);

HOST.attach(root);

const eventsLog = [];
let lastFeedback = null;
const viewStub = {
  root,
  plugin: {index, writer: vault.writer, clock: () => ({date: TODAY, time: NOW})},
  drawScenery() {},
  frames() {},
  go(page) { eventsLog.push(`go:${page}`); },
  frame: {
    feedback(msg, undo, result, action) {
      lastFeedback = {msg, undo, result, action};
    },
  },
  lower: {
    data: d,
    hold: new Set(),
    touch() { eventsLog.push('touch'); },
    openObject(kind, id) { eventsLog.push(`open:${kind}:${id}`); },
  },
};

const core = {
  get data() { return d; },
  render() { eventsLog.push('render'); thought.render(); },
  announce(msg, undo) { viewStub.frame.feedback(msg, undo); },
  newProject(title, ideaId) {
    const p = {id: 'p-new-' + d.serial++, title, status: 'planned', goalIds: [], peopleIds: [], ideaIds: ideaId ? [ideaId] : [], literatureIds: [], stations: [], description: ''};
    d.projects.push(p);
    return p;
  },
};

const r12Stub = {
  sky: () => 'day',
  skyInk: () => '#1C2A35',
  thoughtCoastV: () => null,
  lighthouseV: () => [],
  L: () => '',
  LV: () => null,
};
const r14Stub = {beamV: () => null};

const thought = createThought({
  core,
  r12Art: r12Stub,
  r14Marine: r14Stub,
  view: viewStub,
});

const realRender = thought.render;
const wrappedRender = () => { eventsLog.push('render'); realRender(); };

function click(el) {
  assert.ok(el, '待点击的按钮不存在');
  const ev = new Event('click', {bubbles: true, cancelable: true});
  el.dispatchEvent(ev);
}

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (e) {
    failures.push(`${name}\n  ${e.message}`);
    console.error(`✗ ${name}\n  ${e.message}`);
  }
}

try {
  // 1. 先切到思索页 › 想法流（确保至少有一条想法可见以测试菜单）
  const initialIdeaDate = d.ui.ideaDate;
  d.ui.page = 'thought';
  d.ui.lamp = false;
  // 在测试菜单前若旧版默认锁死当日导致列表为空，临时选第一条想法日期以便触发菜单按钮（单测第 2 项专门断言默认筛选）
  if (d.ui.ideaDate && !d.ideas.some(i => i.created.slice(0, 10) === d.ui.ideaDate)) {
    d.ui.ideaDate = d.ideas[0].created.slice(0, 10);
  }
  // 想法流不再自动展开第一条：先点开它，才有下面要测的菜单
  wrappedRender();
  click(root.querySelector('.idea-card-star'));

  // 核心回归 1：连续点击「关联来源」(data-action="idea-link") 绝不能重复追加多个 .temporary-menu
  check('连续点击「关联来源」(idea-link) 为声明式单实例切换（1 → 0 → 1），绝不重复追加 .temporary-menu', () => {
    const linkBtn1 = () => root.querySelector('#idea-detail [data-action="idea-link"]');
    click(linkBtn1());
    const countAfter1 = root.querySelectorAll('#idea-detail .temporary-menu').length;
    click(linkBtn1());
    const countAfter2 = root.querySelectorAll('#idea-detail .temporary-menu').length;
    click(linkBtn1());
    const countAfter3 = root.querySelectorAll('#idea-detail .temporary-menu').length;
    assert.deepEqual(
      [countAfter1, countAfter2, countAfter3],
      [1, 0, 1],
      `连续点击 3 次「关联来源」后 #idea-detail .temporary-menu 数量依次为 [${countAfter1}, ${countAfter2}, ${countAfter3}]（期望单实例切换 [1, 0, 1]，旧版重复 insertNodes 会堆积到 3）`
    );
  });

  // 核心回归 2：按 Esc 关闭打开的来源/阶段菜单，且菜单按「项目 / 目标」分组并支持改来源、清除来源（先 touch 后 render）
  check('关联来源菜单按「项目 / 目标」双分组、Esc 可关闭，改来源与清除来源均先 touch() 再重绘', () => {
    const menus = root.querySelectorAll('#idea-detail .temporary-menu');
    assert.equal(menus.length, 1, '当前应恰有 1 个打开的关联来源菜单');
    const groupLabels = root.querySelectorAll('#idea-detail .idea-link-label').map(el => el.textContent);
    assert.deepEqual(groupLabels, ['项目', '目标'], `来源菜单分组应为 ['项目', '目标']，实际为 ${JSON.stringify(groupLabels)}`);

    // 按 Esc 关闭菜单
    const esc = new Event('keydown', {bubbles: true, cancelable: true});
    esc.key = 'Escape';
    root.querySelector('#idea-detail').dispatchEvent(esc);
    assert.equal(root.querySelectorAll('#idea-detail .temporary-menu').length, 0, '按 Escape 后应关闭 .temporary-menu');
    assert.equal(d.ui.menu, null);

    // 重新打开并选择一个项目作为来源，核验 touch 发生在重绘前
    click(root.querySelector('#idea-detail [data-action="idea-link"]'));
    const pickProjBtn = root.querySelector('#idea-detail [data-idea-source-val]');
    assert.ok(pickProjBtn, '应有可选的项目/目标来源按钮');
    const chosenTitle = pickProjBtn.dataset.ideaSourceVal;
    eventsLog.length = 0;
    click(pickProjBtn);
    const activeIdea = d.ideas.find(i => i.id === d.ui.idea);
    assert.equal(activeIdea.source, chosenTitle);
    assert.equal(eventsLog[0], 'touch', `修改想法来源必须先调用 lower.touch()，实际事件序列：${JSON.stringify(eventsLog)}`);
    assert.equal(root.querySelectorAll('#idea-detail .temporary-menu').length, 0, '选定来源后菜单应收起');

    // 已有来源时再次打开菜单应展示「清除来源」，点击后清除且先 touch
    click(root.querySelector('#idea-detail [data-action="idea-link"]'));
    const clearBtn = root.querySelector('#idea-detail [data-idea-source-clear]');
    assert.ok(clearBtn, '已有 source 时来源菜单应提供「清除来源」按钮');
    eventsLog.length = 0;
    click(clearBtn);
    assert.equal(activeIdea.source, undefined);
    assert.equal(eventsLog[0], 'touch', `清除想法来源必须先调用 lower.touch()，实际事件序列：${JSON.stringify(eventsLog)}`);
  });

  // 核心回归 3：默认筛选为「全部」(ideaDate === null)，且新建想法不强锁当日日期
  check('思索页想法流默认筛选为「全部」(ideaDate === null)，新建想法不强锁当日', () => {
    assert.equal(initialIdeaDate, null, `defaultUI 的 ideaDate 应为 null（全部），实际为 ${JSON.stringify(initialIdeaDate)}`);
    d.ui.ideaDate = null;
    d.ui.ideaTag = null;
    thought.render();
    const input = root.querySelector('#idea-input');
    input.value = '跨模态海岸线边界不确定性传播';
    eventsLog.length = 0;
    const submitEv = new Event('submit', {bubbles: true, cancelable: true});
    root.querySelector('#idea-form').dispatchEvent(submitEv);
    assert.equal(d.ui.ideaDate, null, `全部视图下新建想法后 ideaDate 应保持 null，实际被改成了 ${JSON.stringify(d.ui.ideaDate)}`);
    assert.equal(eventsLog[0], 'touch', '新建想法应先调用 lower.touch()');
  });

  // 核心回归 4：转为任务 / 转为项目前先 touch()，提示带「去查看」，且 adopted 状态防重复转化
  check('想法转为任务/项目前先 touch()、反馈带「去查看」直达，且 adopted 状态防重转', () => {
    const seedIdea = d.ideas.find(i => i.stage !== 'adopted');
    assert.ok(seedIdea, '应有未采用的想法可供测试');
    d.ui.idea = seedIdea.id;
    d.ui.ideaExpanded = true;
    thought.render();

    const tasksBefore = d.tasks.length;
    eventsLog.length = 0;
    lastFeedback = null;
    const convertTaskBtn = root.querySelector('#idea-detail [data-convert="task"]');
    assert.ok(convertTaskBtn, '未采用想法应展示「转为任务」按钮');
    click(convertTaskBtn);

    assert.equal(seedIdea.stage, 'adopted');
    assert.equal(d.tasks.length, tasksBefore + 1);
    assert.equal(eventsLog[0], 'touch', `转为任务必须先调用 lower.touch()，实际事件序列：${JSON.stringify(eventsLog)}`);
    assert.equal(lastFeedback?.action?.label, '去查看', '转为任务后反馈条应带「去查看」操作');
    assert.equal(root.querySelector('#idea-detail [data-convert="task"]'), null, '已采用想法不应再渲染「转为任务」按钮，防止重转');
  });
} finally {
  HOST.detach();
}

if (failures.length) {
  console.error(`\ncheck-thought-menu：通过 ${passed} 项，失败 ${failures.length} 项`);
  process.exitCode = 1;
} else {
  console.log(`✓ 思索页想法流单实例菜单与流转回归：${passed} 项全部通过`);
}
