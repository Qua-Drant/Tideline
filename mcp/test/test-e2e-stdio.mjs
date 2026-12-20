// S1 real stdio E2E test:
// Spawns the bundled single-file mcp/dist/tideline-mcp.mjs from an unrelated working directory (os.tmpdir()),
// connects using real @modelcontextprotocol/sdk StdioClientTransport + Client over real JSON-RPC stdio,
// verifies exact 3 resources + 21 tools + annotations + all 16 V1 tool main paths + --read-only mode (9 read tools).
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createRichTempVault, findTmpFiles, readVaultFile, SENTINELS} from './helpers.mjs';

const mcpRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = path.join(mcpRoot, 'dist/tideline-mcp.mjs');

const EXPECTED_READ_TOOLS = [
  'get_today',
  'list_events',
  'list_tasks',
  'get_task',
  'list_projects',
  'get_project',
  'list_goals',
  'list_ideas',
  'get_review',
].sort();

const EXPECTED_WRITE_TOOLS = [
  'set_today_focus',
  'log_today_effort',
  'update_today_checkin',
  'upsert_event',
  'create_task',
  'update_task',
  'complete_task',
  'create_project',
  'update_project',
  'upsert_goal',
  'upsert_idea',
  'convert_idea',
].sort();

const EXPECTED_ALL_TOOLS = [...EXPECTED_READ_TOOLS, ...EXPECTED_WRITE_TOOLS].sort();

async function connectClient(args) {
  const stderrChunks = [];
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bundlePath, ...args],
    cwd: os.tmpdir(), // Unrelated working directory with zero local node_modules
    stderr: 'pipe',
  });
  transport.stderr?.on('data', chunk => stderrChunks.push(chunk.toString('utf8')));
  const client = new Client({name: 'tideline-e2e-test', version: '1.0.0'});
  await client.connect(transport);
  return {client, transport, stderrChunks};
}

async function callJson(client, name, args = {}) {
  const res = await client.callTool({name, arguments: args});
  const text = res.content?.[0]?.type === 'text' ? res.content[0].text : '';
  const data = JSON.parse(text);
  return {isError: !!res.isError, data, rawText: text};
}

const env = createRichTempVault('tideline-mcp-e2e-');
try {
  // === Part 1: Full Read/Write mode ===
  const {client, transport} = await connectClient([
    '--vault',
    env.vaultDir,
    '--allow-ask-read-paths',
    '日记/',
    '--undo-dir',
    env.undoDir,
    '--zotero-folders',
    'Zotero',
  ]);

  try {
    // 1) Resources list & read (exact 3 resources)
    const resourcesList = await client.listResources();
    const uris = resourcesList.resources.map(r => r.uri).sort();
    assert.deepEqual(uris, ['tideline://config', 'tideline://projects/active', 'tideline://today']);

    for (const uri of uris) {
      const rr = await client.readResource({uri});
      const text = rr.contents[0].text;
      assert.ok(text && text.startsWith('{'), `Resource ${uri} must return JSON`);
      assert.ok(!text.includes(SENTINELS.diaryFreeform1), `Resource ${uri} leaked diary freeform!`);
      assert.ok(!text.includes(SENTINELS.personSecret), `Resource ${uri} leaked person secret!`);
      assert.ok(!text.includes(env.vaultDir), `Resource ${uri} leaked local vault path!`);
    }
    console.log('✓ 3 Resources 列表与读取通过（零日记自由正文/人物/路径泄露）');

    // 2) Tools list & annotations (exact 21 tools)
    const toolsList = await client.listTools();
    const toolNames = toolsList.tools.map(t => t.name).sort();
    assert.deepEqual(toolNames, EXPECTED_ALL_TOOLS);
    const IDEMPOTENT_WRITE_TOOLS = new Set(['set_today_focus', 'log_today_effort', 'upsert_event']);
    for (const tool of toolsList.tools) {
      assert.ok(tool.annotations, `Missing annotations on tool ${tool.name}`);
      assert.equal(tool.annotations.destructiveHint, false, `${tool.name} destructiveHint must be false`);
      assert.equal(tool.annotations.openWorldHint, false, `${tool.name} openWorldHint must be false`);
      if (EXPECTED_READ_TOOLS.includes(tool.name)) {
        assert.equal(tool.annotations.readOnlyHint, true, `${tool.name} readOnlyHint must be true`);
        assert.equal(tool.annotations.idempotentHint, true, `${tool.name} idempotentHint must be true`);
      } else {
        assert.equal(tool.annotations.readOnlyHint, false, `${tool.name} readOnlyHint must be false`);
        assert.equal(
          tool.annotations.idempotentHint,
          IDEMPOTENT_WRITE_TOOLS.has(tool.name),
          `${tool.name} idempotentHint mismatch`,
        );
      }
    }
    console.log('✓ 精确 21 个工具及标准 MCP annotations 校验通过');

    // 3) Tool 1: get_today
    const todayRes = await callJson(client, 'get_today', {date: '2026-10-29'});
    assert.equal(todayRes.isError, false);
    assert.equal(todayRes.data.diary_redacted_by_policy, false);
    assert.equal(todayRes.data.focus.length, 1);
    assert.equal(todayRes.data.overdue.length, 1);
    assert.equal(todayRes.data.events.length, 1);
    assert.equal(todayRes.data.diary.effort['实验设计'], 1.5);
    assert.ok(!todayRes.rawText.includes(SENTINELS.diaryFreeform1));
    assert.ok(!todayRes.rawText.includes(SENTINELS.diaryTrailing));

    // 4) Tool 2: set_today_focus
    const focusRes = await callJson(client, 'set_today_focus', {
      id: '逾期任务',
      focus: 2,
      schedule_today: true,
      date: '2026-10-29',
    });
    assert.equal(focusRes.isError, false);
    assert.equal(focusRes.data.changed, true);
    assert.equal(focusRes.data.before.focus, null);
    assert.equal(focusRes.data.after.focus, 2);
    assert.equal(focusRes.data.after.scheduled, '2026-10-29');

    // 5) Tool 3: log_today_effort
    const effortRes = await callJson(client, 'log_today_effort', {
      name: '实验设计',
      hours: 2.5,
      date: '2026-10-29',
    });
    assert.equal(effortRes.isError, false);
    assert.equal(effortRes.data.changed, true);
    assert.equal(effortRes.data.before.effort['实验设计'], 1.5);
    assert.equal(effortRes.data.after.effort['实验设计'], 2.5);
    assert.ok(!effortRes.rawText.includes(SENTINELS.diaryFreeform1));

    // 6) Tool 4: update_today_checkin
    const checkinRes = await callJson(client, 'update_today_checkin', {
      date: '2026-10-29',
      habit: {id: 'h2', value: true},
      score: {id: 'q1', value: 9},
      highlight: '新高光',
      quote: '新金句',
      append_note: {section: '随手记', text: '完成实验数据核对', time: '14:20'},
    });
    assert.equal(checkinRes.isError, false);
    assert.equal(checkinRes.data.changed, true);
    assert.equal(checkinRes.data.after.habits.h2, true);
    assert.equal(checkinRes.data.after.scores.q1, 9);
    assert.equal(checkinRes.data.after.highlight, '新高光');
    assert.equal(checkinRes.data.after.quote, '新金句');
    assert.equal(checkinRes.data.append_note.appended, true);
    assert.ok(!checkinRes.rawText.includes(SENTINELS.diaryFreeform1));
    // Duplicate protection on same append_note
    const checkinDup = await callJson(client, 'update_today_checkin', {
      date: '2026-10-29',
      append_note: {section: '随手记', text: '完成实验数据核对', time: '14:21'},
    });
    assert.equal(checkinDup.isError, false);
    assert.equal(checkinDup.data.append_note.appended, false);

    // 7) Tool 5 & 6: list_events & upsert_event
    const evList = await callJson(client, 'list_events', {from: '2026-10-01', to: '2026-10-31'});
    assert.equal(evList.isError, false);
    assert.equal(evList.data.count, 1);

    const evUpsert = await callJson(client, 'upsert_event', {
      date: '2026-10-29',
      title: '评审会',
      time: '15:00',
      description: '阶段评审',
    });
    assert.equal(evUpsert.isError, false);
    assert.equal(evUpsert.data.changed, true);
    assert.equal(evUpsert.data.before, null);
    assert.equal(evUpsert.data.after.title, '评审会');

    const evUpdate = await callJson(client, 'upsert_event', {
      date: '2026-10-29',
      match_title: '评审会',
      title: '评审会（更新）',
      time: '15:30',
    });
    assert.equal(evUpdate.isError, false);
    assert.equal(evUpdate.data.changed, true);
    assert.equal(evUpdate.data.before.title, '评审会');
    assert.equal(evUpdate.data.after.time, '15:30');

    // 8) Tool 7 & 8: list_tasks & get_task
    const taskList = await callJson(client, 'list_tasks', {view: 'today', date: '2026-10-29'});
    assert.equal(taskList.isError, false);
    assert.ok(taskList.data.total >= 3);

    const taskDetail = await callJson(client, 'get_task', {id: '主任务'});
    assert.equal(taskDetail.isError, false);
    assert.equal(taskDetail.data.checklist.total, 2);
    assert.equal(taskDetail.data.checklist.done, 1);
    assert.equal(taskDetail.data.subtasks.length, 1);

    // 9) Tool 9: create_task (quick_input + on_conflict)
    const createdTask = await callJson(client, 'create_task', {
      quick_input: '整理图表 明天 !高 #实验设计 #图表',
      date: '2026-10-29',
    });
    assert.equal(createdTask.isError, false);
    assert.equal(createdTask.data.changed, true);
    assert.equal(createdTask.data.after.title, '整理图表');
    assert.equal(createdTask.data.after.scheduled, '2026-10-30');
    assert.equal(createdTask.data.after.priority, 'high');
    assert.equal(createdTask.data.after.project, '实验设计');
    assert.ok(createdTask.data.after.tags.includes('图表'));

    const conflictReturn = await callJson(client, 'create_task', {
      title: '整理图表',
      on_conflict: 'return_existing',
    });
    assert.equal(conflictReturn.isError, false);
    assert.equal(conflictReturn.data.changed, false);
    assert.equal(conflictReturn.data.existed, true);

    const conflictSuffix = await callJson(client, 'create_task', {
      title: '整理图表',
      on_conflict: 'suffix',
    });
    assert.equal(conflictSuffix.isError, false);
    assert.equal(conflictSuffix.data.path, '任务/整理图表 2.md');

    // 10) Tool 10: update_task (patch + defer_days + add_comment + reject status='done')
    const badDone = await callJson(client, 'update_task', {id: '整理图表', status: 'done'});
    assert.equal(badDone.isError, true);
    assert.equal(badDone.data.code, 'INVALID_OPERATION');

    const updTask = await callJson(client, 'update_task', {
      id: '整理图表',
      defer_days: 2,
      status: 'in_progress',
      add_comment: '推进顺利',
      date: '2026-10-29',
    });
    assert.equal(updTask.isError, false);
    assert.equal(updTask.data.after.scheduled, '2026-11-01');
    assert.equal(updTask.data.after.status, 'in_progress');
    assert.equal(updTask.data.after.commentsCount, 1);

    // 11) Tool 11: complete_task (recurring + normal with subtask + idempotent re-call)
    const compRec = await callJson(client, 'complete_task', {id: '重复任务', date: '2026-10-29'});
    assert.equal(compRec.isError, false);
    assert.equal(compRec.data.recurring, true);
    assert.equal(compRec.data.nextScheduled, '2026-10-30');
    assert.ok(compRec.data.completionRecord);
    assert.equal(compRec.data.completionRecord.repeat, null);
    assert.equal(compRec.data.completionRecord.status, 'done');
    assert.ok(readVaultFile(env.vaultDir, '任务/重复任务.md').includes('- [ ] 检查仪器'));

    const compMain = await callJson(client, 'complete_task', {id: '主任务', date: '2026-10-29'});
    assert.equal(compMain.isError, false);
    assert.equal(compMain.data.after.status, 'done');
    assert.deepEqual(compMain.data.completedSubtasks, ['任务/子任务A.md']);

    const compMainAgain = await callJson(client, 'complete_task', {id: '主任务', date: '2026-10-29'});
    assert.equal(compMainAgain.isError, false);
    assert.equal(compMainAgain.data.changed, false);
    assert.equal(compMainAgain.data.alreadyCompleted, true);

    // 12) Tool 12 & 13: list_projects & get_project (never reads 人物/)
    const projList = await callJson(client, 'list_projects', {status: 'active'});
    assert.equal(projList.isError, false);
    assert.equal(projList.data.count, 1);
    assert.ok(!projList.rawText.includes(SENTINELS.personSecret));

    const projDetail = await callJson(client, 'get_project', {id: '实验设计'});
    assert.equal(projDetail.isError, false);
    assert.deepEqual(projDetail.data.people, ['张三']);
    assert.equal(projDetail.data.milestones[0].extra.note, '手写备注');
    assert.ok(!projDetail.rawText.includes(SENTINELS.personSecret));

    // 13) Tool 14: create_project
    const newProj = await callJson(client, 'create_project', {
      title: '新航线项目',
      status: 'planned',
      due: '2026-12-20',
      description: '新项目简介。',
      milestones: [{title: '调研', state: 'open'}],
    });
    assert.equal(newProj.isError, false);
    assert.equal(newProj.data.changed, true);
    assert.equal(newProj.data.path, '项目/新航线项目.md');

    // 14) Tool 15: update_project (milestones_ops + extra + Zotero bidirectional + ideas one-way + completed date)
    const updProj = await callJson(client, 'update_project', {
      id: '实验设计',
      milestones_ops: [
        {op: 'set_state', title: '写初稿', state: 'done'},
        {op: 'add', title: '投稿', state: 'open'},
      ],
      ideas: {add: ['想法二']},
      literature: {add: ['smith2024', '文献二']},
      status: 'completed',
      date: '2026-10-29',
    });
    assert.equal(updProj.isError, false);
    assert.equal(updProj.data.changed, true);
    assert.equal(updProj.data.after.status, 'completed');
    assert.equal(updProj.data.after.completed, '2026-10-29');
    assert.equal(updProj.data.after.milestones[0].extra.note, '手写备注');
    assert.equal(updProj.data.after.milestones[1].extra.note, '保留额外字段');
    // Verify Zotero note kept citekey filename and got bidirectional link
    const zotText = readVaultFile(env.vaultDir, 'Zotero/smith2024.md');
    assert.ok(zotText.includes('[[实验设计]]'));
    assert.ok(zotText.includes('[[保留未知项目]]'));
    const projRaw = readVaultFile(env.vaultDir, '项目/实验设计.md');
    assert.ok(projRaw.includes('[[smith2024]]'));
    assert.ok(projRaw.includes('[[已删掉的想法]]'));
    assert.ok(projRaw.includes('纯文本想法备忘'));
    assert.ok(projRaw.includes('[[未解析文献]]'));
    assert.ok(projRaw.includes('纯文本书目'));
    // Idea source must be untouched
    assert.ok(readVaultFile(env.vaultDir, '想法/想法二.md').includes('[[保持原样]]'));

    // 15) Tool 16: list_goals
    const goalsRes = await callJson(client, 'list_goals', {date: '2026-10-29'});
    assert.equal(goalsRes.isError, false);
    assert.equal(goalsRes.data.diary_redacted_by_policy, false);
    assert.equal(goalsRes.data.weekStart, '2026-10-26');
    assert.equal(goalsRes.data.weekEnd, '2026-11-01');
    assert.equal(goalsRes.data.goals[0].spent, 2.5);

    // Zero .tmp files anywhere inside vault
    assert.deepEqual(findTmpFiles(env.vaultDir), []);
    console.log('✓ 全部 16 个工具 E2E 主路径通过（独立工作目录 + 真实 stdio JSON-RPC + 零 .tmp 垃圾）');
  } finally {
    await client.close();
    await transport.close();
  }

  // === Part 2: --read-only mode over real stdio ===
  const ro = await connectClient(['--vault', env.vaultDir, '--read-only']);
  try {
    const roTools = await ro.client.listTools();
    assert.deepEqual(roTools.tools.map(t => t.name).sort(), EXPECTED_READ_TOOLS);
    const roResources = await ro.client.listResources();
    assert.equal(roResources.resources.length, 3);
    // Attempt to call an unregistered write tool must fail
    let writeRejected = false;
    try {
      const res = await ro.client.callTool({name: 'create_task', arguments: {title: '不应创建'}});
      writeRejected = !!res.isError;
    } catch {
      writeRejected = true;
    }
    assert.equal(writeRejected, true, '--read-only must reject write tool call');
    console.log('✓ --read-only 真实 stdio 模式校验通过（仅注册 9 个只读工具且拒绝写调用）');
  } finally {
    await ro.client.close();
    await ro.transport.close();
  }
} finally {
  env.cleanup();
}

console.log('test-e2e-stdio: all checks passed');
