// Ideas without a title (`untitled: true`) and created times with seconds (docs/笔记格式.md, imported ideas).
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRichTempVault, expectCode, lineDiff, makeService, readVaultFile, suite, writeVaultFile} from './batch-a-helpers.mjs';

const TIME = '2023-03-12 02:30:07'; // does not exist as local time in America/Los_Angeles
const STEM = '2023-03-12 023007 今天很好', PATH = `想法/flomo/2023/${STEM}.md`;
const note = (created, body = '今天很好。明天呢 #阅读/小说') => `---\nuntitled: true\ncreated: ${created}\ntags: ["阅读/小说", "_2023"]\nflomo: "v1-${'0'.repeat(32)}"\n---\n${body}\n`;

if (process.argv[2] === '--zone') {
  for (const created of [`"${TIME}"`, TIME, TIME.replace(' ', 'T')]) {
    const env = createRichTempVault('tl-untitled-');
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

const {check, done} = suite('test-untitled-ideas');

await check('U1 created keeps its seconds in UTC, Asia/Shanghai and America/Los_Angeles, quoted, unquoted or with T, also after a write', async () => {
  const runs = ['UTC', 'Asia/Shanghai', 'America/Los_Angeles'].map(TZ => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--zone'], {env: {...process.env, TZ}, encoding: 'utf8'}));
  for (const r of runs) assert.equal(r.status, 0, r.stderr);
});

await check('U2 list_ideas marks untitled ideas, keeps hierarchical tags, and adds nothing to other ideas', async () => {
  const env = createRichTempVault('tl-untitled-');
  try {
    writeVaultFile(env.vaultDir, PATH, note(`"${TIME}"`));
    const svc = makeService(env), {ideas} = await svc.listIdeas({}), idea = ideas.find(i => i.path === PATH);
    assert.equal(idea.untitled, true);
    assert.equal(idea.title, STEM);
    assert.deepEqual(idea.tags, ['阅读/小说', '_2023']);
    assert.equal((await svc.listIdeas({tag: '阅读/小说'})).total, 1);
    for (const i of ideas.filter(x => x.path !== PATH)) assert.equal('untitled' in i, false);
  } finally {
    env.cleanup();
  }
});

await check('U3 upsert_idea changes only what it was asked to; created accepts seconds', async () => {
  const env = createRichTempVault('tl-untitled-');
  try {
    writeVaultFile(env.vaultDir, PATH, note(`"${TIME}"`));
    const svc = makeService(env), before = readVaultFile(env.vaultDir, PATH);
    await svc.upsertIdea({id: PATH, stage: 'growing'});
    const after = readVaultFile(env.vaultDir, PATH);
    assert.deepEqual(lineDiff(before.split('---\n')[2], after.split('---\n')[2]), {removed: [], added: []});
    const made = await svc.upsertIdea({title: '带秒的想法', created: '2024-01-02 03:04:05'});
    assert.match(readVaultFile(env.vaultDir, made.path), /created: "?2024-01-02 03:04:05"?\n/);
    await expectCode(svc.upsertIdea({title: 'x', created: '2024-01-02 03:04:61'}), 'INVALID_ARGUMENTS', 'bad seconds');
  } finally {
    env.cleanup();
  }
});

await check('U4 convert_idea names the new note after the first sentence (or the time) and links the idea by its file name', async () => {
  const env = createRichTempVault('tl-untitled-');
  try {
    const picture = '想法/flomo/2023/2023-03-12 023008.md';
    writeVaultFile(env.vaultDir, PATH, note(`"${TIME}"`));
    writeVaultFile(env.vaultDir, picture, note('"2023-03-12 02:30:08"', '![[想法/flomo/附件/a.png]]'));
    const svc = makeService(env);
    assert.equal((await svc.convertIdea({id: PATH, target: 'task'})).path, '任务/今天很好.md');
    const project = await svc.convertIdea({id: picture, target: 'project'});
    assert.equal(project.path, '项目/2023-03-12 02 30 08.md');
    assert.match(readVaultFile(env.vaultDir, project.path), /\[\[2023-03-12 023008\]\]/);
  } finally {
    env.cleanup();
  }
});

done();
