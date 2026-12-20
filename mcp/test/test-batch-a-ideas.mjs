// Batch A: list_ideas (summaries, detail, askRead), upsert_idea (tags, review, source, body_mode) and convert_idea
// (task / project, idea stage only, adopted refusal, two-file preflight, undo).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearUndo,
  createRichTempVault,
  DEFAULT_ASK_READ,
  DEFAULT_NO_WRITE,
  expectCode,
  lineDiff,
  makeService,
  readVaultFile,
  restoreFromUndo,
  setPolicy,
  snapshotTree,
  suite,
  writeVaultFile,
} from './batch-a-helpers.mjs';
import {buildModel} from '../../src/data/model.ts';
import {indexWithVirtualPeople} from '../src/service/shared.ts';

const {check, done} = suite('test-batch-a-ideas');
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const graphemes = s => [...new Intl.Segmenter(undefined, {granularity: 'grapheme'}).segment(s)].length;

await check('I1 list_ideas: 160-character summary (CJK, emoji, ZWJ, flags) never splits a character; id returns the full body', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
    const unit = '长文本🙂👨‍👩‍👧‍👦🇨🇳';
    const longBody = `${unit.repeat(60)}\n\n第二段 TAIL_SENTINEL_NOT_IN_LIST`;
    writeVaultFile(env.vaultDir, '想法/长想法.md', `---\nstage: growing\ncreated: 2026-10-20\n---\n${longBody}\n`);
    const svc = makeService(env);
    const list = await svc.listIdeas({});
    const item = list.ideas.find(i => i.title === '长想法');
    assert.equal(graphemes(item.summary), 160);
    assert.equal(item.summaryTruncated, true);
    assert.ok(!LONE_SURROGATE.test(item.summary), 'summary split a surrogate pair');
    assert.ok(longBody.replace(/\s+/g, ' ').startsWith(item.summary), 'summary must be a prefix of the body');
    assert.ok(!JSON.stringify(list).includes('TAIL_SENTINEL_NOT_IN_LIST'), 'list mode leaked the full body');
    assert.equal(item.bodyLength, [...longBody].length);
    for (const i of list.ideas) assert.equal('body' in i, false);
    const detail = await svc.listIdeas({id: '长想法'});
    assert.equal(detail.mode, 'detail');
    assert.equal(detail.body, longBody);
    const short = list.ideas.find(i => i.title === '想法一');
    assert.equal(short.summary, '想法一正文。');
    assert.equal(short.summaryTruncated, false);
  } finally {
    env.cleanup();
  }
});

await check('I2 list_ideas filters (stage, review, tag with/without #, source, project, query, limit) and order', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
    writeVaultFile(env.vaultDir, '想法/回顾想法.md', '---\nstage: ready\nreview: true\ntags: [方法, 工具]\ncreated: 2026-10-01\n---\n需要回顾\n');
    writeVaultFile(env.vaultDir, '想法/新近想法.md', '---\nstage: seed\ntags:\n  - "#方法"\nsource: https://example.org/a\ncreated: 2026-10-28 09:30\n---\n新近\n');
    const svc = makeService(env);
    const titles = r => r.ideas.map(i => i.title);
    assert.deepEqual(titles(await svc.listIdeas({})).slice(0, 2), ['回顾想法', '新近想法'], 'review first, then newest');
    assert.deepEqual(titles(await svc.listIdeas({stage: 'growing'})), ['想法二']);
    assert.deepEqual(titles(await svc.listIdeas({review: true})), ['回顾想法']);
    assert.deepEqual(titles(await svc.listIdeas({tag: '#方法'})).sort(), ['回顾想法', '新近想法'].sort());
    assert.deepEqual(titles(await svc.listIdeas({tag: '工具'})), ['回顾想法']);
    assert.deepEqual(titles(await svc.listIdeas({source: '[[保持原样]]'})), ['想法二']);
    assert.deepEqual(titles(await svc.listIdeas({source: 'https://example.org/a'})), ['新近想法']);
    assert.deepEqual(titles(await svc.listIdeas({project: '实验设计'})), ['想法一']);
    assert.deepEqual(titles(await svc.listIdeas({project: '项目/实验设计.md'})), ['想法一']);
    assert.deepEqual(titles(await svc.listIdeas({project: '[[实验设计]]'})), ['想法一']);
    assert.deepEqual(titles(await svc.listIdeas({project: '项目/不存在.md'})), []);
    assert.deepEqual(titles(await svc.listIdeas({query: '需要回顾'})), ['回顾想法']);
    const limited = await svc.listIdeas({limit: 1});
    assert.equal(limited.returned, 1);
    assert.equal(limited.total, 4);
    await expectCode(svc.listIdeas({id: '没有这个想法'}), 'NOT_FOUND', 'unknown id');
    await expectCode(svc.listIdeas({body: 'x'}), 'INVALID_ARGUMENTS', 'unknown parameter');
  } finally {
    env.cleanup();
  }
});

await check('I3 ai.askRead: protected idea never listed, refused by id / path, and never written', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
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
  } finally {
    env.cleanup();
  }
});

await check('I4 upsert_idea fields: tags cleaned, review false removes the key, source rules, unspecified keys kept as written', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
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
    await svc.upsertIdea({id: '手写想法', source: '年度研究目标'});
    assert.match(readVaultFile(env.vaultDir, '想法/手写想法.md'), /source: "\[\[年度研究目标\]\]"/);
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
  } finally {
    env.cleanup();
  }
});

await check('I5 body_mode: keep leaves the body byte-for-byte; body with keep is refused (update and create); append / replace', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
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

    // Frontmatter without a line break after the closing --- (CRLF + BOM): append does not glue
    writeVaultFile(env.vaultDir, '想法/无尾换行.md', '\uFEFF---\r\nstage: seed\r\n---');
    await svc.upsertIdea({id: '无尾换行', body: '新正文', body_mode: 'append'});
    assert.equal(readVaultFile(env.vaultDir, '想法/无尾换行.md'), '---\r\nstage: seed\r\n---\r\n新正文\r\n');
    writeVaultFile(env.vaultDir, '想法/空属性.md', '---\n---');
    await svc.upsertIdea({id: '空属性', body: '甲', body_mode: 'append', review: true});
    assert.equal(readVaultFile(env.vaultDir, '想法/空属性.md'), '---\nreview: true\n---\n甲\n');

    await svc.upsertIdea({id: '正文想法', body: '整篇替换', body_mode: 'replace'});
    assert.equal(readVaultFile(env.vaultDir, '想法/正文想法.md'), '---\r\nstage: ready\r\n---\r\n整篇替换\r\n');
    await svc.upsertIdea({title: '新建带正文', body: '第一行\n第二行', body_mode: 'replace', date: '2026-10-29'});
    assert.equal(readVaultFile(env.vaultDir, '想法/新建带正文.md'), '---\nstage: seed\ncreated: 2026-10-29\n---\n第一行\n第二行\n');
  } finally {
    env.cleanup();
  }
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

await check('I6 convert_idea → task: inbox task with the idea body, no back link; idea changes only stage', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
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
  } finally {
    env.cleanup();
  }
});

await check('I7 convert_idea → project: planned, ideas [[idea]], empty body (or description); idea changes only stage', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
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

    writeVaultFile(env.vaultDir, '想法/带说明.md', '---\n---\n');
    await svc.convertIdea({id: '带说明', target: 'project', description: '  项目说明\n第二行  '});
    assert.equal(readVaultFile(env.vaultDir, '项目/带说明.md'), '---\nstatus: planned\nideas:\n  - "[[带说明]]"\n---\n项目说明\n第二行\n');
    assert.equal(readVaultFile(env.vaultDir, '想法/带说明.md'), '---\nstage: adopted\n---\n');
  } finally {
    env.cleanup();
  }
});

await check('I8 convert_idea two-file preflight: ai.noWrite on the target folder or the idea aborts with no file written', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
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
  } finally {
    env.cleanup();
  }
});

await check('I9 --undo-dir restores every changed file byte-for-byte after upsert_idea and convert_idea', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
    writeVaultFile(env.vaultDir, '想法/转换想法.md', IDEA_SRC);
    const svc = makeService(env);
    const pristine = snapshotTree(env.vaultDir);
    await svc.upsertIdea({id: '转换想法', tags: [], review: false, body: '附加', body_mode: 'append'});
    restoreFromUndo(env);
    assert.deepEqual(snapshotTree(env.vaultDir), pristine);
    clearUndo(env);
    const t = await svc.convertIdea({id: '转换想法', target: 'task'});
    assert.deepEqual(t.undoSnapshots.map(s => s.originalPath), ['想法/转换想法.md']);
    restoreFromUndo(env, [t.path]);
    assert.deepEqual(snapshotTree(env.vaultDir), pristine);
    clearUndo(env);
    const p = await svc.convertIdea({id: '转换想法', target: 'project'});
    restoreFromUndo(env, [p.path]);
    assert.deepEqual(snapshotTree(env.vaultDir), pristine);
  } finally {
    env.cleanup();
  }
});

await check('I10 convert_idea → task with a path-style project: link is [[name]] without .md and matches the project', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
    const svc = makeService(env);
    const forms = [['路径想法', '项目/实验设计.md'], ['裸名想法', '实验设计.md'], ['链接想法', '[[实验设计]]'], ['标题想法', '实验设计']];
    for (const [title] of forms) writeVaultFile(env.vaultDir, `想法/${title}.md`, '---\nstage: seed\n---\n正文\n');
    for (const [title, project] of forms) {
      await svc.convertIdea({id: title, target: 'task', project});
      assert.equal(readVaultFile(env.vaultDir, `任务/${title}.md`), '---\nstatus: open\nproject: "[[实验设计]]"\npriority: medium\n---\n正文\n', `project form ${project}`);
      const task = await svc.getTask({id: title});
      assert.equal(task.project, '实验设计', `task must belong to the project (${project})`);
    }
    const listed = await svc.listTasks({view: 'all', project: '实验设计'});
    for (const [title] of forms) assert.ok(listed.tasks.some(t => t.title === title), `${title} listed under the project`);
    // The plugin's own model links each converted task to the project note
    await svc.vault.refresh();
    const model = buildModel(indexWithVirtualPeople(svc.vault.index), {date: '2026-10-29', time: '09:00'}, null);
    for (const [title] of forms) {
      assert.equal(model.tasks.find(t => t.title === title)?.projectId, '项目/实验设计.md', `${title} → project in buildModel`);
    }
  } finally {
    env.cleanup();
  }
});

await check('I11 service-layer enum guard: an invalid stage is refused before any file is written', async () => {
  const env = createRichTempVault('tl-ideas-');
  try {
    const svc = makeService(env);
    const before = snapshotTree(env.vaultDir);
    for (const stage of ['done', 'Seed', '', 'archived']) {
      await expectCode(svc.upsertIdea({title: '非法阶段', stage}), 'INVALID_ARGUMENTS', `create with stage ${JSON.stringify(stage)}`);
      await expectCode(svc.upsertIdea({id: '想法一', stage}), 'INVALID_ARGUMENTS', `update with stage ${JSON.stringify(stage)}`);
      await expectCode(svc.listIdeas({stage}), 'INVALID_ARGUMENTS', `list_ideas stage ${JSON.stringify(stage)}`);
    }
    assert.deepEqual(snapshotTree(env.vaultDir), before);
    for (const stage of ['seed', 'growing', 'ready', 'adopted', 'parked']) await svc.listIdeas({stage});
  } finally {
    env.cleanup();
  }
});

done();
