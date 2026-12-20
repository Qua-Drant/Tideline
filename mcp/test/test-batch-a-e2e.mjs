// Batch A over real stdio: the bundled single file mcp/dist/tideline-mcp.mjs started from an unrelated directory.
// Exactly 21 tools (9 read, 12 write) with honest annotations, 3 resources, the new tools' main paths,
// --read-only (9 tools, all 12 write tools refused), and a stdout that carries nothing but JSON-RPC.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createRichTempVault, readVaultFile, snapshotTree, suite, writeVaultFile} from './batch-a-helpers.mjs';

const {check, done} = suite('test-batch-a-e2e');
const mcpRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = path.join(mcpRoot, 'dist/tideline-mcp.mjs');

const READ_TOOLS = ['get_today', 'list_events', 'list_tasks', 'get_task', 'list_projects', 'get_project', 'list_goals', 'list_ideas', 'get_review'];
const WRITE_TOOLS = {
  // name → [idempotentHint, sample arguments used for the --read-only refusal check]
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
};

async function connect(args) {
  const transport = new StdioClientTransport({command: process.execPath, args: [bundlePath, ...args], cwd: os.tmpdir(), stderr: 'pipe'});
  const client = new Client({name: 'tideline-batch-a-e2e', version: '1.0.0'});
  await client.connect(transport);
  return {client, close: async () => { await client.close(); await transport.close(); }};
}

async function call(client, name, args = {}) {
  const res = await client.callTool({name, arguments: args});
  const text = res.content?.[0]?.type === 'text' ? res.content[0].text : '';
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return {isError: !!res.isError, data};
}

const env = createRichTempVault('tl-e2e-a-');
writeVaultFile(env.vaultDir, '潮线/季度/2026-Q4.md', '---\ntasks: [3]\n---\n季度导语。\n\n```\n## 不是标题\n```\n\n## 标题\n正文\n');
try {
  await check('E1 tools/list: exactly 21 tools, 9 read + 12 write, honest annotations; 3 resources; strict schemas', async () => {
    const {client, close} = await connect(['--vault', env.vaultDir, '--undo-dir', env.undoDir, '--allow-ask-read-paths', '日记/']);
    try {
      const tools = (await client.listTools()).tools;
      assert.deepEqual(tools.map(t => t.name).sort(), [...READ_TOOLS, ...Object.keys(WRITE_TOOLS)].sort());
      assert.equal(tools.length, 21);
      for (const t of tools) {
        assert.equal(t.annotations.openWorldHint, false, `${t.name} openWorldHint`);
        assert.equal(t.annotations.destructiveHint, false, `${t.name} destructiveHint`);
        if (READ_TOOLS.includes(t.name)) {
          assert.equal(t.annotations.readOnlyHint, true, `${t.name} readOnlyHint`);
          assert.equal(t.annotations.idempotentHint, true, `${t.name} idempotentHint`);
        } else {
          assert.equal(t.annotations.readOnlyHint, false, `${t.name} readOnlyHint`);
          assert.equal(t.annotations.idempotentHint, WRITE_TOOLS[t.name][0], `${t.name} idempotentHint`);
        }
      }
      assert.ok(!tools.some(t => /quarter|library|book|person|people|trash|rename|delete/i.test(t.name)), 'unexpected tool family');
      const byName = new Map(tools.map(t => [t.name, t]));
      for (const n of ['upsert_goal', 'upsert_idea', 'convert_idea', 'list_ideas', 'get_review']) {
        assert.equal(byName.get(n).inputSchema.additionalProperties, false, `${n} must reject unknown parameters`);
      }
      const goalProps = Object.keys(byName.get('upsert_goal').inputSchema.properties);
      assert.ok(!goalProps.includes('body') && !goalProps.includes('markdown'));
      assert.deepEqual(Object.keys(byName.get('list_goals').inputSchema.properties).sort(), ['date', 'id', 'status']);
      assert.deepEqual(byName.get('get_review').inputSchema.required, ['period']);
      const resources = (await client.listResources()).resources.map(r => r.uri).sort();
      assert.deepEqual(resources, ['tideline://config', 'tideline://projects/active', 'tideline://today']);
    } finally {
      await close();
    }
  });

  await check('E2 the five tools over stdio: goals, ideas, conversion, reviews; refusals come back as tool errors', async () => {
    const {client, close} = await connect(['--vault', env.vaultDir, '--undo-dir', env.undoDir, '--allow-ask-read-paths', '日记/']);
    try {
      const g = await call(client, 'upsert_goal', {title: '端到端目标', planned: 2.5, projects: {add: ['实验设计']}});
      assert.equal(g.isError, false, JSON.stringify(g.data));
      assert.equal(readVaultFile(env.vaultDir, '目标/端到端目标.md'), '---\nplanned: 2.5\n---\n');
      assert.ok(readVaultFile(env.vaultDir, '项目/实验设计.md').includes('"[[端到端目标]]"'));
      const body = await call(client, 'upsert_goal', {id: '端到端目标', body: '不应写入'});
      assert.equal(body.isError, true);
      assert.ok(String(body.data).includes('body') || JSON.stringify(body.data).includes('body'));
      assert.equal(readVaultFile(env.vaultDir, '目标/端到端目标.md'), '---\nplanned: 2.5\n---\n');
      const goals = await call(client, 'list_goals', {status: 'active', date: '2026-10-29'});
      assert.deepEqual(goals.data.goals.map(x => x.title).sort(), ['年度研究目标', '端到端目标'].sort());

      const keepErr = await call(client, 'upsert_idea', {title: '端到端想法', body: '正文'});
      assert.equal(keepErr.isError, true);
      assert.equal(keepErr.data.code, 'INVALID_ARGUMENTS');
      const idea = await call(client, 'upsert_idea', {title: '端到端想法', body: '正文', body_mode: 'replace', tags: ['#方法'], date: '2026-10-29'});
      assert.equal(idea.isError, false, JSON.stringify(idea.data));
      const list = await call(client, 'list_ideas', {tag: '方法'});
      assert.deepEqual(list.data.ideas.map(i => i.title), ['端到端想法']);
      const detail = await call(client, 'list_ideas', {id: '端到端想法'});
      assert.equal(detail.data.body, '正文');
      const conv = await call(client, 'convert_idea', {id: '端到端想法', target: 'task'});
      assert.equal(conv.isError, false, JSON.stringify(conv.data));
      assert.equal(readVaultFile(env.vaultDir, '任务/端到端想法.md'), '---\nstatus: open\npriority: medium\n---\n正文\n');
      const again = await call(client, 'convert_idea', {id: '端到端想法', target: 'project'});
      assert.equal(again.isError, true);
      assert.equal(again.data.code, 'INVALID_OPERATION');

      const week = await call(client, 'get_review', {period: 'week', date: '2026-10-29'});
      assert.equal(week.data.readable_diary_days, 7);
      assert.ok(!JSON.stringify(week.data).includes('SECRET_FREEFORM_PARAGRAPH_DO_NOT_LEAK'));
      const quarter = await call(client, 'get_review', {period: 'quarter', date: '2026-10-29'});
      assert.equal(quarter.data.lead, '季度导语。\n\n```\n## 不是标题\n```');
      const mixed = await call(client, 'get_review', {period: 'week', quarter: '2026-Q4'});
      assert.equal(mixed.isError, true);
      const unknown = await call(client, 'update_quarter_review', {quarter: '2026-Q4'});
      assert.equal(unknown.isError, true);
    } finally {
      await close();
    }
  });

  await check('E3 --read-only: only the 9 read tools; every one of the 12 write tools is refused and nothing is written', async () => {
    const {client, close} = await connect(['--vault', env.vaultDir, '--read-only']);
    try {
      const tools = (await client.listTools()).tools.map(t => t.name).sort();
      assert.deepEqual(tools, [...READ_TOOLS].sort());
      const before = snapshotTree(env.vaultDir);
      for (const [name, [, args]] of Object.entries(WRITE_TOOLS)) {
        let refused = false;
        try {
          const res = await client.callTool({name, arguments: args});
          refused = !!res.isError;
        } catch {
          refused = true;
        }
        assert.equal(refused, true, `${name} must be refused in --read-only mode`);
      }
      assert.deepEqual(snapshotTree(env.vaultDir), before, '--read-only wrote to the vault');
      const r = await call(client, 'get_review', {period: 'quarter', date: '2026-10-29'});
      assert.equal(r.data.exists, true);
    } finally {
      await close();
    }
  });

  await check('E4 stdout carries only JSON-RPC messages (no logging noise)', async () => {
    const child = spawn(process.execPath, [bundlePath, '--vault', env.vaultDir, '--allow-ask-read-paths', '日记/'], {cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe']});
    // Every stdout line is parsed as it arrives; a line that is not a JSON-RPC 2.0 message fails the check.
    // Responses may come back in any order (a schema refusal returns before a call that scans the vault),
    // so the check waits for each sent id by its parsed id, never by text matching or arrival order.
    let pending = '';
    const messages = [];
    const badLines = [];
    const waiters = [];
    const settle = () => {
      for (const w of [...waiters]) {
        if (w.ids.every(id => messages.some(m => m.id === id))) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve();
        }
      }
    };
    child.stdout.on('data', c => {
      pending += c.toString('utf8');
      let nl;
      while ((nl = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, nl).replace(/\r$/, '');
        pending = pending.slice(nl + 1);
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          badLines.push(line);
          continue;
        }
        if (!msg || msg.jsonrpc !== '2.0') badLines.push(line);
        else messages.push(msg);
      }
      settle();
    });
    child.stderr.on('data', () => {});
    let exited = false;
    const exitPromise = new Promise(resolve => child.on('exit', () => { exited = true; resolve(); }));
    const waitForIds = (ids, ms = 15000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const got = messages.map(m => m.id).filter(x => x !== undefined);
          reject(new Error(`timed out waiting for ids ${ids.join(',')}; received ${got.join(',') || 'none'}`));
        }, ms);
        waiters.push({ids, resolve: () => { clearTimeout(timer); resolve(); }});
        settle();
      });
    const send = m => child.stdin.write(`${JSON.stringify(m)}\n`);
    const sent = [];
    const request = m => { sent.push(m.id); send(m); };
    try {
      request({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'raw', version: '1'}}});
      await waitForIds([1]);
      send({jsonrpc: '2.0', method: 'notifications/initialized'});
      request({jsonrpc: '2.0', id: 2, method: 'tools/list'});
      request({jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'get_review', arguments: {period: 'week', date: '2026-10-29'}}});
      request({jsonrpc: '2.0', id: 4, method: 'tools/call', params: {name: 'list_ideas', arguments: {}}});
      request({jsonrpc: '2.0', id: 5, method: 'tools/call', params: {name: 'upsert_goal', arguments: {title: 'x', markdown: 'no'}}});
      await waitForIds(sent);
    } finally {
      // Close stdin so the server exits on its own; kill only if it has not exited shortly after
      child.stdin.end();
      await Promise.race([exitPromise, new Promise(r => setTimeout(r, 2000))]);
      if (!exited) {
        child.kill();
        await exitPromise;
      }
    }
    assert.deepEqual(badLines, [], 'stdout carried non JSON-RPC lines');
    assert.equal(pending.trim(), '', 'stdout ended with a partial line');
    const ids = messages.map(m => m.id).filter(x => x !== undefined).sort((a, b) => a - b);
    assert.deepEqual(sent, [1, 2, 3, 4, 5]);
    assert.deepEqual(ids, [1, 2, 3, 4, 5], 'every request gets exactly one response');
    const byId = id => messages.find(m => m.id === id);
    assert.equal(byId(1).result.serverInfo.name, 'tideline-mcp');
    assert.equal(byId(2).result.tools.length, 21);
    for (const id of [3, 4]) {
      assert.equal(byId(id).error, undefined, `request ${id} returned a protocol error`);
      assert.notEqual(byId(id).result.isError, true, `request ${id} returned a tool error`);
      assert.ok(Array.isArray(byId(id).result.content) && byId(id).result.content.length > 0);
    }
    assert.equal(JSON.parse(byId(3).result.content[0].text).period, 'week');
    assert.equal(JSON.parse(byId(4).result.content[0].text).mode, 'list');
    assert.equal(byId(5).result.isError, true);
  });
} finally {
  env.cleanup();
}

done();
