// Link fields: how a link is written does not change whether its name is returned. Fixtures are fictional; every protected note carries 暗号 in its file name.
import assert from 'node:assert/strict';
import {createRichTempVault, DEFAULT_NO_WRITE, expectCode, makeService, readVaultFile, setPolicy, suite, writeVaultFile} from './batch-a-helpers.mjs';
import {parseFrontmatterObject} from '../src/yaml-io.ts';

const {check, done} = suite('test-link-fields');
const DATE = '2026-10-29';
const note = (fm, body = '正文。') => ['---', ...fm, '---', body, ''].join('\n');
const SECRETS = ['目标/私密/暗号条目.md', '想法/私密/暗号条目.md', '文献/私密/暗号条目.md', '项目/私密/暗号条目.md', '任务/私密/暗号条目.md'];
const POLICY = {askRead: ['日记/', '人物/', '目标/私密/', '想法/私密/', '文献/私密/', '项目/私密/', '任务/私密/'], noWrite: DEFAULT_NO_WRITE};

function vault(files) {
  const env = createRichTempVault('tl-fields-');
  for (const s of SECRETS) writeVaultFile(env.vaultDir, s, note(['stage: seed']));
  writeVaultFile(env.vaultDir, '目标/年度 目标.md', note(['planned: 2']));
  for (const [rel, fm] of Object.entries(files)) writeVaultFile(env.vaultDir, rel, note(fm));
  setPolicy(env, POLICY);
  return env;
}
async function withVault(files, fn) {
  const env = vault(files);
  try {
    return await fn(makeService(env), rel => parseFrontmatterObject(readVaultFile(env.vaultDir, rel)), env);
  } finally {
    env.cleanup();
  }
}
const hasSecret = v => /暗号|%E6%9A%97/i.test(JSON.stringify(v));

// ---- 1. Spellings × fields × results --------------------------------------------------------------------------------
// Each spelling gets the folder and the name of a note and returns the YAML text of one value
const pct = s => encodeURIComponent(s);
const SPELLINGS = {
  '链接': (f, n) => `"[[${n}]]"`,
  '首尾空白': (f, n) => `"  [[ ${n} ]]  "`,
  '嵌入': (f, n) => `"![[${n}]]"`,
  '别名与小节': (f, n) => `"[[${f}/${n}#小节|别名]]"`,
  '表格里的别名': (f, n) => String.raw`'[[${f}/${n}\|别名]]'`,
  '带扩展名': (f, n) => `"[[${n}.md]]"`,
  '大小写与反斜杠': (f, n) => `'[[${f.replaceAll('/', '\\')}\\${n}.MD]]'`,
  '无引号': (f, n) => `[[${n}]]`,
  '无引号带别名': (f, n) => `[[${n}|别名]]`,
  '无引号带路径': (f, n) => `[[${f}/${n}]]`,
  '多包一层': (f, n) => `[[["${n}"]]]`,
  '一段文字两个链接': (f, n) => `"[[普通条目]]、[[${n}]]"`,
  '文字里的链接': (f, n) => `"见 [[${n}]] 一节"`,
  '逗号隔开': (f, n) => `"普通条目, ${n}"`,
  'Markdown 链接': (f, n) => `"[题目](${f}/${n}.md)"`,
  'Markdown 尖括号与标题': (f, n) => `'[题目](<${f}/${n}.md> "说明")'`,
  '百分号编码': (f, n) => `"[题目](${f.split('/').map(pct).join('/')}/${pct(n)}.md)"`,
  '编码后的链接': (f, n) => `"[[${pct(n)}]]"`,
  '应用链接': (f, n) => `"obsidian://open?vault=v&file=${pct(`${f}/${n}`)}"`,
  '只写名字': (f, n) => n,
};
const filesFor = (spell, n, sub, id = '') => {
  const v = f => spell(`${f}/${sub}`.replace(/\/$/, ''), n);
  return {
    [`项目/字段项目${id}.md`]: ['status: active', 'goals:', `  - ${v('目标')}`, 'ideas:', `  - ${v('想法')}`, 'literature:', `  - ${v('文献')}`],
    '项目/单值项目.md': ['status: active', `goals: ${v('目标')}`, `ideas: ${v('想法')}`, `literature: ${v('文献')}`],
    [`任务/字段任务${id}.md`]: ['status: open', `scheduled: ${DATE}`, `project: ${v('项目')}`, `parent: ${v('任务')}`],
    '任务/完成任务.md': ['status: done', `scheduled: ${DATE}`, `completed: ${DATE}`, `project: ${v('项目')}`, `parent: ${v('任务')}`],
    '任务/重复任务.md': ['status: open', `scheduled: ${DATE}`, 'repeat: 每天', `project: ${v('项目')}`],
    [`想法/字段想法${id}.md`]: ['stage: seed', `source: ${v('项目')}`],
    '文献/字段文献.md': ['stage: inbox', 'projects:', `  - ${v('项目')}`],
  };
};
/** Every tool and resource that returns one of these notes, writes included. */
async function allResults(svc) {
  const out = {};
  const run = async (name, p) => { out[name] = await p; };
  await run('list_projects', svc.listProjects({}));
  await run('get_project', svc.getProject({id: '字段项目'}));
  await run('get_project 单值', svc.getProject({id: '单值项目'}));
  await run('projects/active', svc.getActiveProjectsResource());
  await run('list_tasks', svc.listTasks({view: 'all'}));
  await run('get_task', svc.getTask({id: '字段任务'}));
  await run('get_today', svc.getToday({date: DATE}));
  await run('list_goals', svc.listGoals({date: DATE}));
  await run('list_ideas', svc.listIdeas({}));
  await run('list_ideas id', svc.listIdeas({id: '字段想法'}));
  await run('get_review', svc.getReview({period: 'week', date: DATE}));
  await run('update_project', svc.updateProject({id: '字段项目', due: '2026-12-01'}));
  await run('update_project 单值', svc.updateProject({id: '单值项目', ideas: {add: ['想法一']}, literature: {add: ['字段文献']}}));
  await run('update_task', svc.updateTask({id: '字段任务', priority: 'low'}));
  await run('complete_task', svc.completeTask({id: '重复任务', date: DATE}));
  await run('upsert_idea', svc.upsertIdea({id: '字段想法', stage: 'growing'}));
  await run('upsert_goal', svc.upsertGoal({id: '年度研究目标', projects: {add: ['字段项目']}}));
  await run('create_project', svc.createProject({title: '字段项目', on_conflict: 'return_existing'}));
  await run('create_task', svc.createTask({title: '字段任务', on_conflict: 'return_existing'}));
  await run('convert_idea', svc.convertIdea({id: '字段想法', target: 'project'}));
  await run('query', svc.listTasks({query: '暗号'}));
  return out;
}

for (const [label, spell] of Object.entries(SPELLINGS)) {
  await check(`T1 ${label}: the name of a protected note is in no result, and is counted`, async () => {
    await withVault(filesFor(spell, '暗号条目', '私密'), async svc => {
      const all = await allResults(svc);
      const leaks = Object.entries(all).filter(([, r]) => hasSecret(r)).map(([k, r]) => `${k}: ${/.{0,40}(?:暗号|%E6%9A%97).{0,30}/i.exec(JSON.stringify(r))?.[0]}`);
      assert.deepEqual(leaks, []);
      for (const p of [all.get_project, all['get_project 单值'], all.update_project.after]) {
        assert.deepEqual([p.goals_redacted_count, p.ideas_redacted_count, p.literature_redacted_count], [1, 1, 1]);
      }
      assert.deepEqual([all.get_task.project, all.get_task.parent, all.get_task.project_redacted_count, all.get_task.parent_redacted_count], [null, null, 1, 1]);
      assert.deepEqual([all['list_ideas id'].source, all['list_ideas id'].source_redacted_count], [null, 1]);
    });
  });
}

await check('T2 the same spellings of notes that are not protected are returned as before, without a count', async () => {
  const files = Object.assign({}, ...Object.entries(SPELLINGS).map(([label, spell]) => filesFor(spell, '普通条目二', '', label)));
  await withVault(files, async svc => {
    for (const label of Object.keys(SPELLINGS)) {
      const p = await svc.getProject({id: `字段项目${label}`});
      const t = await svc.getTask({id: `字段任务${label}`});
      const i = await svc.listIdeas({id: `字段想法${label}`});
      assert.ok(!/redacted_count/.test(JSON.stringify([p, t, i])), `${label}: ${JSON.stringify([p.goals, p.ideas, p.literature, t.project, t.parent, i.source])}`);
      if (!/^(无引号|多包)/.test(label)) assert.ok(p.goals.length === 1 && t.project && t.parent && i.source, label);
      else assert.ok(i.source.includes('普通条目二'), label);
    }
  });
});

done();
