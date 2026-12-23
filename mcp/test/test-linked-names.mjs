// Link names in results: a link that points at a note under ai.askRead is left out and counted; every other name is
// returned as written, and writes keep all links in the notes. Fixtures are fictional.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRichTempVault, DEFAULT_NO_WRITE, makeService, readVaultFile, setPolicy, suite, writeVaultFile} from './batch-a-helpers.mjs';

const {check, done} = suite('test-linked-names');
const DATE = '2026-10-29';
const note = (fm, body = '正文。') => ['---', ...fm, '---', body, ''].join('\n');

// Every protected note carries 暗号 in its file name, so one search over the result finds any of them
function vaultWithProtectedNotes() {
  const env = createRichTempVault('tl-links-');
  const put = (rel, fm, body) => writeVaultFile(env.vaultDir, rel, note(fm, body));
  put('想法/私密/暗号想法甲.md', ['stage: seed']);
  put('想法/私密/深层/暗号想法乙.md', ['stage: seed']);
  put('想法/暗号单篇.md', ['stage: seed']);
  put('目标/私密/暗号目标.md', ['planned: 3']);
  put('文献/私密/暗号文献.md', ['stage: inbox']);
  put('项目/私密/暗号项目.md', ['status: active']);
  put('任务/私密/暗号任务.md', ['status: open']);
  put('项目/关联项目.md', [
    'status: active',
    'goals:', '  - "[[年度研究目标]]"', '  - "[[暗号目标]]"',
    'people:', '  - "[[张三]]"',
    'ideas:', '  - "[[想法一]]"', '  - "[[暗号想法甲]]"', '  - "[[想法/私密/深层/暗号想法乙|别名]]"', '  - "[[私密/暗号想法甲#小节]]"', '  - "[[暗号单篇]]"', '  - "[[还没建的想法]]"', '  - 纯文本备忘',
    'literature:', '  - "[[普通文献]]"', '  - "[[暗号文献]]"',
  ]);
  put('任务/关联任务.md', ['status: done', `scheduled: ${DATE}`, `completed: ${DATE}`, 'project: "[[暗号项目]]"', 'parent: "[[暗号任务]]"']);
  put('任务/关联任务二.md', ['status: open', `scheduled: ${DATE}`, 'project: "[[关联项目]]"', 'parent: "[[主任务]]"']);
  put('想法/来源受保护.md', ['stage: seed', 'source: "[[暗号项目]]"']);
  put('想法/来源是文字.md', ['stage: seed', 'source: 散步时想到的']);
  setPolicy(env, {
    askRead: ['日记/', '人物/', '想法/私密/', '想法/暗号单篇.md', '目标/私密/', '文献/私密/', '项目/私密/', '任务/私密/'],
    noWrite: DEFAULT_NO_WRITE,
  });
  return env;
}
const hasSecret = v => JSON.stringify(v).includes('暗号');
const countKeys = v => [...JSON.stringify(v).matchAll(/"(\w+_redacted_count)":(\d+)/g)].map(m => [m[1], Number(m[2])]);

await check('L1 projects: names of protected notes are left out and counted, the rest stay in order', async () => {
  const env = vaultWithProtectedNotes();
  try {
    const svc = makeService(env);
    const list = (await svc.listProjects({})).projects.find(p => p.title === '关联项目');
    const detail = await svc.getProject({id: '关联项目'});
    const active = (await svc.getActiveProjectsResource()).projects.find(p => p.title === '关联项目');
    for (const [what, p] of Object.entries({list, detail, active})) {
      assert.ok(!hasSecret(p), `${what}: ${JSON.stringify(p)}`);
      assert.deepEqual(p.ideas, ['想法一', '还没建的想法', '纯文本备忘'], what);
      assert.deepEqual(p.goals, ['年度研究目标'], what);
      assert.deepEqual(p.literature, ['普通文献'], what);
      assert.deepEqual(p.people, ['张三'], what);
      assert.deepEqual([p.ideas_redacted_count, p.goals_redacted_count, p.literature_redacted_count], [4, 1, 1], what);
    }
  } finally {
    env.cleanup();
  }
});

await check('L2 update_project and upsert_goal: results leave the names out, the note keeps every link', async () => {
  const env = vaultWithProtectedNotes();
  try {
    const svc = makeService(env);
    const linksOf = () => readVaultFile(env.vaultDir, '项目/关联项目.md').split(/\r?\n/).filter(l => l.includes('暗号'));
    const before = linksOf();
    assert.equal(before.length, 6);
    const plain = await svc.updateProject({id: '关联项目', due: '2026-12-31'});
    assert.ok(!hasSecret([plain.before, plain.after]), JSON.stringify(plain));
    assert.equal(plain.after.ideas_redacted_count, 4);
    assert.deepEqual(linksOf(), before);
    // Sending the returned lists back is what a client does when it edits them
    const back = await svc.updateProject({id: '关联项目', ideas: ['想法一', '想法二'], literature: ['普通文献', '文献二']});
    assert.ok(!hasSecret([back.before, back.after]));
    assert.ok(back.after.ideas.includes('想法二') && back.after.literature.includes('文献二'));
    await svc.updateProject({id: '关联项目', ideas: {remove: ['想法一']}, literature: {remove: ['普通文献']}});
    await svc.upsertGoal({id: '年度研究目标', projects: {remove: ['关联项目']}});
    assert.deepEqual(linksOf(), before);
  } finally {
    env.cleanup();
  }
});

await check('L3 tasks, today and weekly review: project and parent names of protected notes are left out', async () => {
  const env = vaultWithProtectedNotes();
  try {
    const svc = makeService(env);
    const one = await svc.getTask({id: '关联任务'});
    assert.deepEqual([one.project, one.parent, one.project_redacted_count, one.parent_redacted_count], [null, null, 1, 1]);
    const other = await svc.getTask({id: '关联任务二'});
    assert.deepEqual([other.project, other.parent], ['关联项目', '主任务']);
    assert.deepEqual(countKeys(other), []);
    for (const [what, r] of Object.entries({
      list: await svc.listTasks({view: 'all'}),
      today: await svc.getToday({date: DATE}),
      week: await svc.getReview({period: 'week', date: DATE}),
      update: await svc.updateTask({id: '关联任务', priority: 'low'}),
    })) assert.ok(!hasSecret(r), `${what}: ${JSON.stringify(r)}`);
    const week = (await svc.getReview({period: 'week', date: DATE})).days.flatMap(d => d.tasks_completed).find(t => t.title === '关联任务');
    assert.deepEqual([week.project, week.project_redacted_count], [null, 1]);
    assert.equal((await svc.listTasks({query: '暗号'})).total, 0, 'a query matches only what is returned');
    assert.match(readVaultFile(env.vaultDir, '任务/关联任务.md'), /\[\[暗号项目\]\][\s\S]*\[\[暗号任务\]\]/);
  } finally {
    env.cleanup();
  }
});

await check('L4 ideas: a source link to a protected note is left out, plain text stays', async () => {
  const env = vaultWithProtectedNotes();
  try {
    const svc = makeService(env);
    const list = await svc.listIdeas({});
    assert.ok(!hasSecret(list), JSON.stringify(list));
    const pick = t => list.ideas.find(i => i.title === t);
    assert.deepEqual([pick('来源受保护').source, pick('来源受保护').source_redacted_count], [null, 1]);
    assert.equal(pick('来源是文字').source, '散步时想到的');
    assert.ok(!('source_redacted_count' in pick('来源是文字')));
    assert.ok(!hasSecret(await svc.listIdeas({id: '来源受保护'})));
    assert.equal((await svc.listIdeas({query: '暗号'})).total, 0, 'a query matches only what is returned');
  } finally {
    env.cleanup();
  }
});

await check('L5 a whole protected folder: links into it are left out even when the note does not exist yet', async () => {
  const env = createRichTempVault('tl-links-');
  try {
    setPolicy(env, {askRead: ['想法/'], noWrite: DEFAULT_NO_WRITE});
    const p = await makeService(env).getProject({id: '实验设计'});
    assert.deepEqual([p.ideas, p.ideas_redacted_count], [[], 3]);
    assert.deepEqual(p.goals, ['年度研究目标']);
  } finally {
    env.cleanup();
  }
});

await check('L6 an explicitly allowed folder and a vault without protected links return names as written, no count', async () => {
  const env = vaultWithProtectedNotes();
  const plain = createRichTempVault('tl-links-');
  try {
    const allowed = await makeService(env, ['--allow-ask-read-paths', '想法/私密/,想法/暗号单篇.md,目标/私密/,文献/私密/,项目/私密/,任务/私密/']).getProject({id: '关联项目'});
    assert.deepEqual(allowed.ideas, ['想法一', '暗号想法甲', '暗号想法乙', '暗号想法甲', '暗号单篇', '还没建的想法', '纯文本备忘']);
    assert.deepEqual(countKeys(allowed), []);
    const svc = makeService(plain);
    const p = await svc.getProject({id: '实验设计'});
    assert.deepEqual(p.ideas, ['想法一', '已删掉的想法', '纯文本想法备忘']);
    assert.deepEqual(p.literature, ['普通文献', '未解析文献', '纯文本书目']);
    assert.deepEqual(countKeys([p, await svc.listProjects({}), await svc.listTasks({}), await svc.listIdeas({}), await svc.getToday({date: DATE})]), []);
  } finally {
    env.cleanup();
    plain.cleanup();
  }
});

await check('L7 names follow the current list: protecting a folder takes effect on the next call', async () => {
  const env = createRichTempVault('tl-links-');
  try {
    const svc = makeService(env);
    assert.deepEqual((await svc.getProject({id: '实验设计'})).goals, ['年度研究目标']);
    setPolicy(env, {askRead: ['目标/'], noWrite: DEFAULT_NO_WRITE});
    const p = await svc.getProject({id: '实验设计'});
    assert.deepEqual([p.goals, p.goals_redacted_count], [[], 1]);
  } finally {
    env.cleanup();
  }
});

await check('L8 人物/ and 书籍/ are never listed: a path into them is left out, a bare name stays as written', async () => {
  const env = createRichTempVault('tl-links-');
  const touched = [];
  const original = fs.readdirSync;
  try {
    writeVaultFile(env.vaultDir, '项目/关联人物.md', note(['status: active', 'ideas:', '  - "[[人物/某位]]"', '  - "[[书籍/某书]]"', '  - "[[某位]]"']));
    writeVaultFile(env.vaultDir, '人物/某位.md', note(['phone: 0']));
    writeVaultFile(env.vaultDir, '书籍/某书.md', note(['stage: reading']));
    setPolicy(env, {askRead: ['人物/', '书籍/', '想法/私密/'], noWrite: DEFAULT_NO_WRITE});
    fs.readdirSync = function (p, ...rest) {
      touched.push(String(p).replace(/\\/g, '/'));
      return original.call(this, p, ...rest);
    };
    const p = await makeService(env).getProject({id: '关联人物'});
    assert.deepEqual([p.ideas, p.ideas_redacted_count], [['某位'], 2]);
    assert.ok(touched.length > 0);
    assert.deepEqual(touched.filter(x => /\/(人物|书籍)(\/|$)/.test(x)), []);
  } finally {
    fs.readdirSync = original;
    env.cleanup();
  }
});

done();
