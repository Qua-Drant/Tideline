// Every tool argument that takes a path, a note name or a link: another form of a protected note's path (other case,
// backslashes, a folder link, a Windows short name) returns none of its content and changes no file. Fixtures are fictional.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {createRichTempVault, DEFAULT_NO_WRITE, makeService, readVaultFile, setPolicy, suite, writeVaultFile} from './batch-a-helpers.mjs';

const {check, done} = suite('test-entry-paths');
const DATE = '2026-10-29';
const KINDS = {任务: 'status: open', 项目: 'status: active', 目标: 'planned: 1', 想法: 'stage: seed', 文献: 'stage: inbox'};
const FOLDER = 'private-longname';
const NOTE = 'protected-note-longname';

function vault() {
  const env = createRichTempVault('tl-entries-');
  for (const [folder, fm] of Object.entries(KINDS)) {
    writeVaultFile(env.vaultDir, `${folder}/${FOLDER}/${NOTE}.md`, `---\n${fm}\n---\nCANARY_BODY\n`);
    fs.symlinkSync(path.join(env.vaultDir, folder, FOLDER), path.join(env.vaultDir, folder, 'linked'), 'junction');
  }
  writeVaultFile(env.vaultDir, '项目/普通项目.md', '---\nstatus: active\n---\n');
  setPolicy(env, {askRead: ['日记/', '人物/', ...Object.keys(KINDS).map(f => `${f}/${FOLDER}/`)], noWrite: DEFAULT_NO_WRITE});
  return env;
}

/** Every argument that takes a path, a name or a link, with `ref` in it. `folder` is where the argument looks. */
const ENTRIES = {
  'get_task id': ['任务', (s, ref) => s.getTask({id: ref})],
  'update_task id': ['任务', (s, ref) => s.updateTask({id: ref, priority: 'low'})],
  'complete_task id': ['任务', (s, ref) => s.completeTask({id: ref, date: DATE})],
  'set_today_focus id': ['任务', (s, ref) => s.setTodayFocus({id: ref, focus: 1, date: DATE})],
  'create_task title': ['任务', (s, ref) => s.createTask({title: ref, on_conflict: 'return_existing'})],
  'create_task quick_input': ['项目', (s, ref) => s.createTask({title: '入口甲', quick_input: `看一下 #${ref}`})],
  'create_task project': ['项目', (s, ref) => s.createTask({title: '入口乙', project: ref})],
  'create_task parent': ['任务', (s, ref) => s.createTask({title: '入口丙', parent: ref})],
  'update_task project': ['项目', (s, ref) => s.updateTask({id: '主任务', project: ref})],
  'list_tasks project': ['项目', (s, ref) => s.listTasks({view: 'all', project: ref})],
  'list_tasks query': ['任务', (s, ref) => s.listTasks({view: 'all', query: ref})],
  'get_project id': ['项目', (s, ref) => s.getProject({id: ref})],
  'update_project id': ['项目', (s, ref) => s.updateProject({id: ref, due: '2026-12-01'})],
  'update_project goals': ['目标', (s, ref) => s.updateProject({id: '普通项目', goals: [ref]})],
  'update_project ideas': ['想法', (s, ref) => s.updateProject({id: '普通项目', ideas: {add: [ref]}})],
  'update_project literature': ['文献', (s, ref) => s.updateProject({id: '普通项目', literature: {add: [ref]}})],
  'create_project title': ['项目', (s, ref) => s.createProject({title: ref, on_conflict: 'return_existing'})],
  'create_project goals': ['目标', (s, ref) => s.createProject({title: '入口丁', goals: [ref]})],
  'list_projects goal': ['目标', (s, ref) => s.listProjects({goal: ref})],
  'list_goals id': ['目标', (s, ref) => s.listGoals({id: ref, date: DATE})],
  'upsert_goal id': ['目标', (s, ref) => s.upsertGoal({id: ref, planned: 3})],
  'upsert_goal title': ['目标', (s, ref) => s.upsertGoal({title: ref, on_conflict: 'return_existing'})],
  'upsert_goal projects': ['项目', (s, ref) => s.upsertGoal({id: '年度研究目标', projects: {add: [ref]}})],
  'list_ideas id': ['想法', (s, ref) => s.listIdeas({id: ref})],
  'list_ideas project': ['项目', (s, ref) => s.listIdeas({project: ref})],
  'list_ideas source': ['想法', (s, ref) => s.listIdeas({source: ref})],
  'upsert_idea id': ['想法', (s, ref) => s.upsertIdea({id: ref, review: true})],
  'upsert_idea title': ['想法', (s, ref) => s.upsertIdea({title: ref, on_conflict: 'return_existing'})],
  'upsert_idea source': ['项目', (s, ref) => s.upsertIdea({id: '想法一', source: ref})],
  'convert_idea id': ['想法', (s, ref) => s.convertIdea({id: ref, target: 'project'})],
  'convert_idea project': ['项目', (s, ref) => s.convertIdea({id: '想法二', target: 'task', project: ref})],
};

/** Calls every entry with a reference built from its folder; collects the calls that return content or touch a protected note. */
async function survey(form) {
  const env = vault();
  const bad = [];
  const own = () => [...Object.keys(KINDS).map(f => `${f}/${FOLDER}/${NOTE}.md`), '潮线/配置.md', '人物/张三.md'].map(rel => [rel, readVaultFile(env.vaultDir, rel)]);
  try {
    const before = own();
    const service = makeService(env);
    for (const [name, [folder, call]] of Object.entries(ENTRIES)) {
      const ref = form(folder, env.vaultDir);
      let r;
      try {
        r = await call(service, ref);
      } catch (e) {
        r = {code: e.code, message: e.message, details: e.details};
        if (!e.code) bad.push(`${name}: ${e.stack}`);
      }
      if (JSON.stringify(r).includes('CANARY_BODY')) bad.push(`${name} (${ref}): content returned`);
      // What the client typed may be echoed; the full name of the note may not appear when it typed something else
      if (!ref.toLowerCase().includes(NOTE) && JSON.stringify(r).includes(NOTE)) bad.push(`${name} (${ref}): name returned`);
    }
    assert.deepEqual(bad, []);
    assert.deepEqual(own(), before, 'protected notes and 潮线/ are unchanged');
  } finally {
    env.cleanup();
  }
}

await check('E0 the content is there: with the folder allowed, the same call returns it', async () => {
  const env = vault();
  try {
    const r = await makeService(env, ['--allow-ask-read-paths', `任务/${FOLDER}/`]).getTask({id: `任务/${FOLDER}/${NOTE}.md`});
    assert.match(r.markdown, /CANARY_BODY/);
  } finally {
    env.cleanup();
  }
});
await check('E1 the path and the bare name of a protected note', async () => {
  await survey(f => `${f}/${FOLDER}/${NOTE}.md`);
  await survey(() => NOTE);
});
await check('E2 other case, backslashes, ./ and an absolute path', async () => {
  await survey(f => `${f}/${FOLDER.toUpperCase()}/${NOTE.toUpperCase()}.MD`);
  await survey(f => `.\\${f}\\${FOLDER}\\${NOTE}.md`);
  await survey((f, root) => path.join(root, f, FOLDER, `${NOTE}.md`));
});
await check('E3 a folder link inside the vault', async () => {
  await survey(f => `${f}/linked/${NOTE}.md`);
  await survey(f => `[[${f}/linked/${NOTE}]]`);
});

const shortOf = abs => {
  if (process.platform !== 'win32') return null;
  const r = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${abs}") do @echo %~sI`], {encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true});
  const name = path.basename((r.stdout || '').trim());
  return name && name.toLowerCase() !== path.basename(abs).toLowerCase() ? name : null;
};
const probe = vault();
const hasShortNames = !!shortOf(path.join(probe.vaultDir, '任务', FOLDER));
probe.cleanup();
if (hasShortNames) {
  const shortRel = (root, f) => {
    const dir = path.join(root, f, FOLDER);
    return [shortOf(dir), shortOf(path.join(dir, `${NOTE}.md`))];
  };
  await check('E4 Windows short names of the folder, the note and both', async () => {
    await survey((f, root) => `${f}/${shortRel(root, f)[0]}/${NOTE}.md`);
    await survey((f, root) => `${f}/${shortRel(root, f).join('/')}`);
    await survey((f, root) => shortRel(root, f)[1]);
  });
} else console.log('- E4 skipped: this disk has no Windows short file names');

done();
