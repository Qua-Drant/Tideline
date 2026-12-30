// The bundled single file mcp/dist/tideline-mcp.mjs over real stdio, started from an unrelated directory:
// 24 tools (11 read, 13 write) with honest annotations, 3 resources, the main path of the tools, --read-only,
// and a stdout that carries nothing but JSON-RPC.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {findTmpFiles, readVaultFile, SENTINELS, snapshotTree, suite, writeVaultFile} from './helpers.mjs';

const {check, done} = suite('test-stdio');
const bundlePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/tideline-mcp.mjs');
const D = '2026-10-29';
const READ_TOOLS = ['get_today', 'list_events', 'list_tasks', 'get_task', 'list_projects', 'get_project', 'list_goals', 'list_ideas', 'get_review', 'list_library', 'get_library_item'];
// name → [idempotentHint, arguments for the --read-only refusal check]
const WRITE_TOOLS = {
  set_today_focus: [true, {id: '主任务', focus: 1}],
  log_today_effort: [true, {name: '实验设计', hours: 1}],
  update_today_checkin: [false, {highlight: 'x'}],
  upsert_event: [true, {date: '2026-10-30', title: 'x'}],
  create_task: [false, {title: 'x'}],
  update_task: [false, {id: '主任务', priority: 'low'}],
  complete_task: [false, {id: '主任务'}],
  create_project: [false, {title: 'x'}],
  update_project: [false, {id: '实验设计', status: 'paused'}],
  upsert_goal: [false, {title: 'x'}],
  upsert_idea: [false, {title: 'x'}],
  convert_idea: [false, {id: '想法一', target: 'task'}],
  update_library_item: [false, {id: '普通文献', favorite: true}],
};

async function connected(args, fn) {
  const transport = new StdioClientTransport({command: process.execPath, args: [bundlePath, ...args], cwd: os.tmpdir(), stderr: 'pipe'});
  const client = new Client({name: 'tideline-stdio-test', version: '1.0.0'});
  await client.connect(transport);
  const call = async (name, a = {}) => {
    const res = await client.callTool({name, arguments: a});
    const text = res.content?.[0]?.type === 'text' ? res.content[0].text : '';
    for (const s of [SENTINELS.diaryFreeform1, SENTINELS.diaryTrailing, SENTINELS.personSecret]) assert.ok(!text.includes(s), `${name} leaked ${s}`);
    try {
      return {isError: !!res.isError, data: JSON.parse(text)};
    } catch {
      return {isError: !!res.isError, data: text};
    }
  };
  /** The call must succeed; returns its data. */
  const ok = async (name, a) => {
    const r = await call(name, a);
    assert.equal(r.isError, false, `${name}: ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await fn({client, call, ok});
  } finally {
    await client.close();
    await transport.close();
  }
}

await check('24 个工具、3 个资源：注解如实，参数不认识就拒绝，资源不带私密文字和本地路径', env => connected(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/'], async ({client}) => {
  const {tools} = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), [...READ_TOOLS, ...Object.keys(WRITE_TOOLS)].sort());
  for (const t of tools) {
    const read = READ_TOOLS.includes(t.name);
    const {readOnlyHint, idempotentHint, destructiveHint, openWorldHint} = t.annotations;
    assert.deepEqual([readOnlyHint, idempotentHint, destructiveHint, openWorldHint], [read, read || WRITE_TOOLS[t.name][0], false, false], t.name);
  }
  for (const n of ['upsert_goal', 'upsert_idea', 'convert_idea', 'list_ideas', 'get_review', 'list_library', 'get_library_item', 'update_library_item']) {
    assert.equal(tools.find(t => t.name === n).inputSchema.additionalProperties, false, `${n} must reject unknown parameters`);
  }
  const uris = (await client.listResources()).resources.map(r => r.uri).sort();
  assert.deepEqual(uris, ['tideline://config', 'tideline://projects/active', 'tideline://today']);
  for (const uri of uris) {
    const {text} = (await client.readResource({uri})).contents[0];
    assert.ok(text.startsWith('{'), uri);
    for (const s of [SENTINELS.diaryFreeform1, SENTINELS.personSecret, env.vaultDir]) assert.ok(!text.includes(s), `${uri} leaked ${s}`);
  }
}));

await check('读写主路径：今日、日程、任务、项目、目标、想法、回顾、文献和书籍，拒绝的作为工具错误返回，不留 .tmp', env => connected(['--vault', env.vaultDir, '--allow-ask-read-paths', '日记/', '--undo-dir', env.undoDir, '--zotero-folders', 'Zotero'], async ({call, ok}) => {
  const today = await ok('get_today', {date: D});
  assert.deepEqual([today.diary_redacted_by_policy, today.focus.length, today.overdue.length, today.events.length, today.diary.effort['实验设计']], [false, 1, 1, 1, 1.5]);
  const focus = await ok('set_today_focus', {id: '逾期任务', focus: 2, schedule_today: true, date: D});
  assert.deepEqual([focus.before.focus, focus.after.focus, focus.after.scheduled], [null, 2, D]);
  const effort = await ok('log_today_effort', {name: '实验设计', hours: 2.5, date: D});
  assert.deepEqual([effort.before.effort['实验设计'], effort.after.effort['实验设计']], [1.5, 2.5]);
  const checkin = await ok('update_today_checkin', {date: D, habit: {id: 'h2', value: true}, score: {id: 'q1', value: 9}, highlight: '新高光', append_note: {section: '随手记', text: '核对数据', time: '14:20'}});
  assert.deepEqual([checkin.after.habits.h2, checkin.after.scores.q1, checkin.after.highlight, checkin.append_note.appended], [true, 9, '新高光', true]);
  const again = await ok('update_today_checkin', {date: D, append_note: {section: '随手记', text: '核对数据', time: '14:21'}});
  assert.equal(again.append_note.appended, false, 'the same line is not appended twice');

  await ok('upsert_event', {date: D, title: '评审会', time: '15:00'});
  const event = await ok('upsert_event', {date: D, match_title: '评审会', title: '评审会（更新）', time: '15:30'});
  assert.deepEqual([event.before.title, event.after.time], ['评审会', '15:30']);
  assert.equal((await ok('list_events', {from: '2026-10-01', to: '2026-10-31'})).count, 2);

  const task = await ok('create_task', {quick_input: '整理图表 明天 !高 #实验设计 #图表', date: D});
  assert.deepEqual([task.after.title, task.after.scheduled, task.after.priority, task.after.project, task.after.tags], ['整理图表', '2026-10-30', 'high', '实验设计', ['图表']]);
  assert.equal((await ok('create_task', {title: '整理图表', on_conflict: 'return_existing'})).existed, true);
  assert.equal((await ok('create_task', {title: '整理图表', on_conflict: 'suffix'})).path, '任务/整理图表 2.md');
  const refused = await call('update_task', {id: '整理图表', status: 'done'});
  assert.deepEqual([refused.isError, refused.data.code], [true, 'INVALID_OPERATION']);
  const updated = await ok('update_task', {id: '整理图表', defer_days: 2, status: 'in_progress', add_comment: '推进顺利', date: D});
  assert.deepEqual([updated.after.scheduled, updated.after.status, updated.after.commentsCount], ['2026-11-01', 'in_progress', 1]);
  const repeat = await ok('complete_task', {id: '重复任务', date: D});
  assert.deepEqual([repeat.recurring, repeat.nextScheduled, repeat.completionRecord.status], [true, '2026-10-30', 'done']);
  assert.ok(readVaultFile(env.vaultDir, '任务/重复任务.md').includes('- [ ] 检查仪器'));
  assert.deepEqual((await ok('complete_task', {id: '主任务', date: D})).completedSubtasks, ['任务/子任务A.md']);
  assert.equal((await ok('complete_task', {id: '主任务', date: D})).alreadyCompleted, true);
  assert.deepEqual([(await ok('get_task', {id: '主任务'})).checklist.total, (await ok('list_tasks', {view: 'today', date: D})).total > 0], [2, true]);

  assert.equal((await ok('create_project', {title: '新航线项目', status: 'planned', milestones: [{title: '调研', state: 'open'}]})).path, '项目/新航线项目.md');
  const project = await ok('update_project', {id: '实验设计', milestones_ops: [{op: 'set_state', title: '写初稿', state: 'done'}, {op: 'add', title: '投稿', state: 'open'}], ideas: {add: ['想法二']}, literature: {add: ['smith2024']}, status: 'completed', date: D});
  assert.deepEqual([project.after.completed, project.after.milestones.map(m => m.extra?.note)], [D, ['手写备注', '保留额外字段', undefined]]);
  assert.ok(readVaultFile(env.vaultDir, 'Zotero/smith2024.md').includes('[[实验设计]]'));
  assert.ok(readVaultFile(env.vaultDir, '想法/想法二.md').includes('[[保持原样]]'));
  assert.deepEqual((await ok('get_project', {id: '实验设计'})).people, ['张三']);
  assert.equal((await ok('list_projects', {})).count, 2);

  await ok('upsert_goal', {title: '端到端目标', planned: 2.5, projects: {add: ['实验设计']}});
  assert.equal(readVaultFile(env.vaultDir, '目标/端到端目标.md'), '---\nplanned: 2.5\n---\n');
  assert.equal((await call('upsert_goal', {id: '端到端目标', body: '不应写入'})).isError, true);
  assert.equal((await ok('list_goals', {date: D})).goals.find(g => g.title === '年度研究目标').spent, 2.5);
  await ok('upsert_idea', {title: '端到端想法', body: '正文', body_mode: 'replace', tags: ['#方法'], date: D});
  assert.deepEqual((await ok('list_ideas', {tag: '方法'})).ideas.map(i => i.title), ['端到端想法']);
  await ok('convert_idea', {id: '端到端想法', target: 'task'});
  assert.equal(readVaultFile(env.vaultDir, '任务/端到端想法.md'), '---\nstatus: open\npriority: medium\n---\n正文\n');
  assert.equal((await ok('get_review', {period: 'week', date: D})).readable_diary_days, 7);
  writeVaultFile(env.vaultDir, '书籍/某书.md', `---\nstage: reading\n---\n结论。\n\n## 摘要\n${'长'.repeat(9000)}\n`);
  assert.deepEqual((await ok('list_library', {kind: 'book'})).items.map(i => [i.title, i.conclusion]), [['某书', '结论。']]);
  const piece = await ok('get_library_item', {id: '某书', section: '摘要'});
  assert.deepEqual([piece.text.length, piece.truncated, piece.total_chars, piece.next_offset], [8000, true, 9000, 8000]);
  assert.equal((await call('get_library_item', {id: '某书', limit: 8001})).isError, true);
  assert.equal((await ok('update_library_item', {id: '某书', stage: 'done', notes: '读完了。', date: D})).after.read, D);
  assert.equal((await call('update_library_item', {id: '某书', body: '不应写入'})).isError, true);
  assert.equal((await call('no_such_tool')).isError, true);
  assert.deepEqual(findTmpFiles(env.vaultDir), []);
}));

await check('--read-only：只有 11 个只读工具，13 个写工具逐个拒绝，仓库一个字节不变', env => connected(['--vault', env.vaultDir, '--read-only'], async ({client}) => {
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), [...READ_TOOLS].sort());
  const before = snapshotTree(env.vaultDir);
  for (const [name, [, args]] of Object.entries(WRITE_TOOLS)) {
    const refused = await client.callTool({name, arguments: args}).then(r => !!r.isError, () => true);
    assert.equal(refused, true, `${name} must be refused in --read-only mode`);
  }
  assert.deepEqual(snapshotTree(env.vaultDir), before);
}));

await check('标准输出只有 JSON-RPC：每个请求正好一个回答，没有别的字', async env => {
  const child = spawn(process.execPath, [bundlePath, '--vault', env.vaultDir, '--allow-ask-read-paths', '日记/'], {cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'ignore']});
  const exited = new Promise(resolve => child.on('exit', resolve));
  let out = '';
  let seen = () => {};
  child.stdout.setEncoding('utf8').on('data', c => { out += c; seen(); });
  const messages = () => out.split('\n').slice(0, -1).filter(l => l.trim()).map(l => JSON.parse(l)); // throws on anything that is not JSON
  // Answers may come back in any order, so wait for the ids and never for the arrival order
  const answered = ids => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer for ${ids}; stdout: ${out.slice(0, 500)}`)), 15000);
    (seen = () => {
      try {
        if (ids.every(id => messages().some(m => m.id === id))) { clearTimeout(timer); resolve(); }
      } catch (e) { clearTimeout(timer); reject(e); }
    })();
  });
  const send = m => child.stdin.write(`${JSON.stringify({jsonrpc: '2.0', ...m})}\n`);
  const tool = (id, name, args) => send({id, method: 'tools/call', params: {name, arguments: args}});
  try {
    send({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'raw', version: '1'}}});
    await answered([1]);
    send({method: 'notifications/initialized'});
    send({id: 2, method: 'tools/list'});
    tool(3, 'get_review', {period: 'week', date: D});
    tool(4, 'list_ideas', {});
    tool(5, 'upsert_goal', {title: 'x', markdown: 'no'});
    tool(6, 'get_library_item', {id: '普通文献'});
    await answered([2, 3, 4, 5, 6]);
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 2000);
    await exited;
    clearTimeout(timer);
  }
  assert.ok(!out || out.endsWith('\n'), 'stdout ended with a partial line');
  const all = messages();
  assert.ok(all.every(m => m.jsonrpc === '2.0'));
  assert.deepEqual(all.map(m => m.id).filter(id => id !== undefined).sort(), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([3, 4, 5, 6].map(id => !!all.find(m => m.id === id).result.isError), [false, false, true, false]);
});

done();
