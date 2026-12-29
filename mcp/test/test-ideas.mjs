// Ideas: protected ones stay unseen, writes keep the body and hand-written keys, conversion checks both files first; ideas without a title.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DEFAULT_ASK_READ, DEFAULT_NO_WRITE, createRichTempVault, expectCode, lineDiff, makeService, readVaultFile, setPolicy, snapshotTree, suite, writeVaultFile} from './helpers.mjs';

const TIME = '2023-03-12 02:30:07';

const STEM = '2023-03-12 023007 今天很好', PATH = `想法/flomo/2023/${STEM}.md`;

const note = (created, body = '今天很好。明天呢 #阅读/小说') => `---\nuntitled: true\ncreated: ${created}\ntags: ["阅读/小说", "_2023"]\nflomo: "v1-${'0'.repeat(32)}"\n---\n${body}\n`;

if (process.argv[2] === '--zone') {
  for (const created of [`"${TIME}"`, TIME, TIME.replace(' ', 'T')]) {
    const env = createRichTempVault();
    try {
      writeVaultFile(env.vaultDir, PATH, note(created));
      const svc = makeService(env);
      assert.equal((await svc.listIdeas({id: PATH})).created, TIME, `${process.env.TZ} ${created}`);
      await svc.upsertIdea({id: PATH, stage: 'growing'});
      assert.equal((await svc.listIdeas({id: PATH})).created, TIME, `${process.env.TZ} ${created} after a write`);
    } finally {
      env.cleanup();
    }
  }
  process.exit(0);
}

const {check, done} = suite('test-ideas');

await check('受保护的想法：列表、搜索里都没有，按标题、路径读写和转换都拒绝', async env => {
  writeVaultFile(env.vaultDir, '想法/私密想法.md', '---\nstage: seed\n---\nPRIVATE_IDEA_SENTINEL\n');
  writeVaultFile(env.vaultDir, '想法/私密夹/深处.md', '---\nstage: seed\n---\nPRIVATE_DIR_SENTINEL\n');
  setPolicy(env, {askRead: [...DEFAULT_ASK_READ, '想法/私密想法.md', '想法/私密夹/'], noWrite: DEFAULT_NO_WRITE});
  const svc = makeService(env);
  const list = await svc.listIdeas({query: 'SENTINEL'});
  assert.equal(list.total, 0);
  const all = JSON.stringify(await svc.listIdeas({}));
  assert.ok(!all.includes('PRIVATE_IDEA_SENTINEL') && !all.includes('私密想法') && !all.includes('PRIVATE_DIR_SENTINEL'));
  await expectCode(svc.listIdeas({id: '私密想法'}), 'POLICY_ASK_READ_DENIED', 'detail by title');
  await expectCode(svc.listIdeas({id: '想法/私密想法.md'}), 'POLICY_ASK_READ_DENIED', 'detail by path');
  await expectCode(svc.listIdeas({id: '想法/私密夹/深处.md'}), 'POLICY_ASK_READ_DENIED', 'detail in protected folder');
  const snap = snapshotTree(env.vaultDir);
  await expectCode(svc.upsertIdea({id: '私密想法', review: true}), 'POLICY_ASK_READ_DENIED', 'upsert');
  await expectCode(svc.convertIdea({id: '私密想法', target: 'task'}), 'POLICY_ASK_READ_DENIED', 'convert');
  assert.deepEqual(snapshotTree(env.vaultDir), snap);
});

await check('字段：标签归一、review 为 false 就删键、来源的几种写法，没提到的键原样', async env => {
  const original = '---\r\n# 想法注释\r\nstage: seed\r\nsource: 手写纯文本来源 https://example.org/x\r\nreview: true\r\nmood: 自定义\r\n---\r\n正文一行。\r\n';
  writeVaultFile(env.vaultDir, '想法/手写想法.md', original);
  const svc = makeService(env);
  await svc.upsertIdea({id: '手写想法', tags: ['#方法', ' 方法 ', '＃工具', '', '多  空格']});
  const t1 = readVaultFile(env.vaultDir, '想法/手写想法.md');
  assert.deepEqual(lineDiff(original.replace(/\r\n/g, '\n'), t1.replace(/\r\n/g, '\n')), {removed: [], added: ['tags:', '  - 方法', '  - 工具', '  - 多 空格']});
  await svc.upsertIdea({id: '手写想法', review: false, stage: 'growing'});
  const t2 = readVaultFile(env.vaultDir, '想法/手写想法.md');
  assert.ok(!t2.includes('review'));
  assert.ok(t2.includes('source: 手写纯文本来源 https://example.org/x\r\n'), 'unspecified source must stay as written');
  assert.ok(t2.endsWith('---\r\n正文一行。\r\n'));
  await svc.upsertIdea({id: '手写想法', source: '实验设计'});
  assert.match(readVaultFile(env.vaultDir, '想法/手写想法.md'), /source: "\[\[实验设计\]\]"/);
  await svc.upsertIdea({id: '手写想法', source: '[[别处的笔记|别名]]'});
  assert.match(readVaultFile(env.vaultDir, '想法/手写想法.md'), /source: "\[\[别处的笔记\|别名\]\]"/);
  await svc.upsertIdea({id: '手写想法', source: 'https://example.org/y'});
  assert.match(readVaultFile(env.vaultDir, '想法/手写想法.md'), /source: https:\/\/example.org\/y\r\n/);
  await svc.upsertIdea({id: '手写想法', source: null});
  assert.ok(!readVaultFile(env.vaultDir, '想法/手写想法.md').includes('source'));
  await svc.upsertIdea({id: '手写想法', created: '2026-10-05 08:15'});
  assert.match(readVaultFile(env.vaultDir, '想法/手写想法.md'), /created: 2026-10-05 08:15/);
  await expectCode(svc.upsertIdea({id: '手写想法', created: '2026-13-05'}), 'INVALID_ARGUMENTS', 'bad created');
  assert.ok(readVaultFile(env.vaultDir, '想法/手写想法.md').includes('# 想法注释\r\n'));
  assert.ok(readVaultFile(env.vaultDir, '想法/手写想法.md').includes('mood: 自定义\r\n'));

  // New idea: thought-page key order, created defaults to the reference date
  await svc.upsertIdea({title: '新想法', tags: ['工具'], source: '实验设计', date: '2026-10-29'});
  assert.equal(readVaultFile(env.vaultDir, '想法/新想法.md'), '---\nstage: seed\ntags:\n  - 工具\nsource: "[[实验设计]]"\ncreated: 2026-10-29\n---\n');
  const dup = await svc.upsertIdea({title: '新想法', on_conflict: 'suffix', date: '2026-10-29'});
  assert.equal(dup.path, '想法/新想法 2.md');
});

await check('body_mode：keep 逐字节不动正文，带正文却是 keep 就拒绝；追加、替换', async env => {
  const original = '---\r\nstage: seed\r\n---\r\n第一段\r\n\r\n```\r\n## 代码\r\n```\r\n尾行无换行';
  writeVaultFile(env.vaultDir, '想法/正文想法.md', original);
  const svc = makeService(env);
  await svc.upsertIdea({id: '正文想法', stage: 'ready'});
  const kept = readVaultFile(env.vaultDir, '想法/正文想法.md');
  assert.ok(kept.endsWith('---\r\n第一段\r\n\r\n```\r\n## 代码\r\n```\r\n尾行无换行'), 'keep changed the body');
  const snap = snapshotTree(env.vaultDir);
  await expectCode(svc.upsertIdea({id: '正文想法', body: '覆盖'}), 'INVALID_ARGUMENTS', 'body with default keep');
  await expectCode(svc.upsertIdea({id: '正文想法', body: '覆盖', body_mode: 'keep'}), 'INVALID_ARGUMENTS', 'body with explicit keep');
  await expectCode(svc.upsertIdea({title: '新建带正文', body: '正文'}), 'INVALID_ARGUMENTS', 'create: body with default keep');
  await expectCode(svc.upsertIdea({title: '新建带正文', body: '正文', body_mode: 'keep'}), 'INVALID_ARGUMENTS', 'create: body with explicit keep');
  await expectCode(svc.upsertIdea({id: '正文想法', body_mode: 'replace'}), 'INVALID_ARGUMENTS', 'replace without body');
  await expectCode(svc.upsertIdea({id: '正文想法', body: '  ', body_mode: 'append'}), 'INVALID_ARGUMENTS', 'blank append');
  assert.deepEqual(snapshotTree(env.vaultDir), snap, 'refused body calls must not write');

  await svc.upsertIdea({id: '正文想法', body: '追加一段\n第二行', body_mode: 'append'});
  const appended = readVaultFile(env.vaultDir, '想法/正文想法.md');
  assert.ok(appended.startsWith(kept), 'append must keep every existing byte as a prefix');
  assert.equal(appended.slice(kept.length), '\r\n\r\n追加一段\r\n第二行\r\n');

  await svc.upsertIdea({id: '正文想法', body: '整篇替换', body_mode: 'replace'});
  assert.equal(readVaultFile(env.vaultDir, '想法/正文想法.md'), '---\r\nstage: ready\r\n---\r\n整篇替换\r\n');
  await svc.upsertIdea({title: '新建带正文', body: '第一行\n第二行', body_mode: 'replace', date: '2026-10-29'});
  assert.equal(readVaultFile(env.vaultDir, '想法/新建带正文.md'), '---\nstage: seed\ncreated: 2026-10-29\n---\n第一行\n第二行\n');
});

const IDEA_SRC = [
  '---',
  '# 想法注释保留',
  'stage: ready',
  "source: '[[实验设计]]'",
  'tags:',
  '  - 方法',
  'review: true',
  "created: '2026-10-10 21:05'",
  '---',
  '转换想法的正文。',
  '',
  '- [ ] 一项',
  '',
].join('\r\n');

await check('转成任务：正文带过去，想法只改 stage；转过的不能再转', async env => {
  writeVaultFile(env.vaultDir, '想法/转换想法.md', IDEA_SRC);
  writeVaultFile(env.vaultDir, '任务/转换想法.md', '---\nstatus: open\n---\n已存在的同名任务\n');
  const svc = makeService(env);
  const r = await svc.convertIdea({id: '转换想法', target: 'task'});
  assert.equal(r.path, '任务/转换想法 2.md');
  assert.equal(readVaultFile(env.vaultDir, '任务/转换想法 2.md'), '---\nstatus: open\npriority: medium\n---\n转换想法的正文。\n\n- [ ] 一项\n');
  const inbox = await svc.listTasks({view: 'inbox'});
  assert.ok(inbox.tasks.some(t => t.path === '任务/转换想法 2.md'), 'converted task must be in the inbox');
  const idea = readVaultFile(env.vaultDir, '想法/转换想法.md');
  assert.deepEqual(lineDiff(IDEA_SRC.replace(/\r\n/g, '\n'), idea.replace(/\r\n/g, '\n')), {removed: ['stage: ready'], added: ['stage: adopted']});
  assert.ok(idea.includes('\r\n') && !idea.replace(/\r\n/g, '').includes('\n'), 'CRLF lost');
  assert.ok(!readVaultFile(env.vaultDir, '任务/转换想法 2.md').includes('[['), 'no back link to the idea');
  assert.equal(readVaultFile(env.vaultDir, '任务/转换想法.md'), '---\nstatus: open\n---\n已存在的同名任务\n');
  await expectCode(svc.convertIdea({id: '转换想法', target: 'task'}), 'INVALID_OPERATION', 'second conversion');
  await expectCode(svc.convertIdea({id: '转换想法', target: 'project'}), 'INVALID_OPERATION', 'second conversion (project)');
  assert.equal(fs.readdirSync(path.join(env.vaultDir, '任务')).filter(f => f.startsWith('转换想法')).length, 2);
  assert.equal(fs.existsSync(path.join(env.vaultDir, '项目', '转换想法.md')), false);

  // Overrides
  writeVaultFile(env.vaultDir, '想法/排期想法.md', '---\nstage: seed\n---\n排期正文\n');
  await svc.convertIdea({id: '排期想法', target: 'task', scheduled: '2026-11-03', project: '[[实验设计]]', list: '研究', priority: 'high'});
  assert.equal(
    readVaultFile(env.vaultDir, '任务/排期想法.md'),
    '---\nstatus: open\nscheduled: 2026-11-03\nproject: "[[实验设计]]"\nlist: 研究\npriority: high\n---\n排期正文\n',
  );
  await expectCode(svc.convertIdea({id: '想法一', target: 'task', description: 'x'}), 'INVALID_ARGUMENTS', 'description on task');
  await expectCode(svc.convertIdea({id: '想法一', target: 'project', scheduled: '2026-11-03'}), 'INVALID_ARGUMENTS', 'scheduled on project');
});

await check('转成项目：ideas 写想法的文件名，想法只改 stage', async env => {
  writeVaultFile(env.vaultDir, '想法/转换想法.md', IDEA_SRC);
  const svc = makeService(env);
  const r = await svc.convertIdea({id: '转换想法', target: 'project'});
  assert.equal(r.path, '项目/转换想法.md');
  assert.equal(readVaultFile(env.vaultDir, '项目/转换想法.md'), '---\nstatus: planned\nideas:\n  - "[[转换想法]]"\n---\n');
  assert.deepEqual(lineDiff(IDEA_SRC.replace(/\r\n/g, '\n'), readVaultFile(env.vaultDir, '想法/转换想法.md').replace(/\r\n/g, '\n')), {
    removed: ['stage: ready'],
    added: ['stage: adopted'],
  });
  const p = await svc.getProject({id: '转换想法'});
  assert.equal(p.status, 'planned');
  assert.deepEqual(p.ideas, ['转换想法']);
  assert.deepEqual((await svc.listIdeas({id: '转换想法'})).projectIds, ['项目/转换想法.md']);
});

await check('转换先预检两个文件：目标文件夹或想法不可写就作罢，一个字不写', async env => {
  writeVaultFile(env.vaultDir, '想法/锁定想法.md', '---\nstage: seed\n---\n锁定\n');
  setPolicy(env, {askRead: DEFAULT_ASK_READ, noWrite: [...DEFAULT_NO_WRITE, '任务/', '想法/锁定想法.md']});
  const svc = makeService(env);
  const snap = snapshotTree(env.vaultDir);
  await expectCode(svc.convertIdea({id: '想法一', target: 'task'}), 'POLICY_NO_WRITE_DENIED', 'noWrite tasks folder');
  await expectCode(svc.convertIdea({id: '锁定想法', target: 'project'}), 'POLICY_NO_WRITE_DENIED', 'noWrite idea');
  await expectCode(svc.upsertIdea({id: '锁定想法', review: true}), 'POLICY_NO_WRITE_DENIED', 'noWrite idea upsert');
  assert.deepEqual(snapshotTree(env.vaultDir), snap, 'aborted conversion left files behind');
  assert.deepEqual(fs.readdirSync(env.undoDir), []);
  // Idea untouched, still convertible once the policy allows it
  setPolicy(env, {askRead: DEFAULT_ASK_READ, noWrite: DEFAULT_NO_WRITE});
  const ok = await svc.convertIdea({id: '想法一', target: 'task'});
  assert.equal(ok.idea.stage_after, 'adopted');
});

await check('没有标题的想法：created 到秒，三个时区、三种写法读写都一样', async env => {
  const runs = ['UTC', 'Asia/Shanghai', 'America/Los_Angeles'].map(TZ => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--zone'], {env: {...process.env, TZ}, encoding: 'utf8'}));
  for (const r of runs) assert.equal(r.status, 0, r.stderr);
});

await check('没有标题的想法：只改要改的', async env => {
  writeVaultFile(env.vaultDir, PATH, note(`"${TIME}"`));
  const svc = makeService(env), before = readVaultFile(env.vaultDir, PATH);
  await svc.upsertIdea({id: PATH, stage: 'growing'});
  const after = readVaultFile(env.vaultDir, PATH);
  assert.deepEqual(lineDiff(before.split('---\n')[2], after.split('---\n')[2]), {removed: [], added: []});
  const made = await svc.upsertIdea({title: '带秒的想法', created: '2024-01-02 03:04:05'});
  assert.match(readVaultFile(env.vaultDir, made.path), /created: "?2024-01-02 03:04:05"?\n/);
  await expectCode(svc.upsertIdea({title: 'x', created: '2024-01-02 03:04:61'}), 'INVALID_ARGUMENTS', 'bad seconds');
});

await check('没有标题的想法转换：新笔记用第一句（或时间）命名，链接用原文件名', async env => {
  const picture = '想法/flomo/2023/2023-03-12 023008.md';
  writeVaultFile(env.vaultDir, PATH, note(`"${TIME}"`));
  writeVaultFile(env.vaultDir, picture, note('"2023-03-12 02:30:08"', '![[想法/flomo/附件/a.png]]'));
  const svc = makeService(env);
  assert.equal((await svc.convertIdea({id: PATH, target: 'task'})).path, '任务/今天很好.md');
  const project = await svc.convertIdea({id: picture, target: 'project'});
  assert.equal(project.path, '项目/2023-03-12 02 30 08.md');
  assert.match(readVaultFile(env.vaultDir, project.path), /\[\[2023-03-12 023008\]\]/);
});

await check('不认识的阶段：新建、更新都拒绝，一个字也不写', async env => {
  const svc = makeService(env), before = snapshotTree(env.vaultDir);
  for (const stage of ['done', 'Seed', '']) for (const which of [{title: '非法阶段'}, {id: '想法一'}]) await expectCode(svc.upsertIdea({...which, stage}), 'INVALID_ARGUMENTS', JSON.stringify({...which, stage}));
  assert.deepEqual(snapshotTree(env.vaultDir), before);
});

done();
