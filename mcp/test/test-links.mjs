// Links to protected notes: however a link is written, its name is not returned and is counted; and a write keeps every link
// the result leaves out, every link without a note and every value that is not a plain link. Every protected note carries 暗号.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {parseFrontmatterObject} from '../src/yaml-io.ts';
import {DEFAULT_NO_WRITE, createRichTempVault, expectCode, makeService, readVaultFile, setPolicy, suite, writeVaultFile} from './helpers.mjs';

const {check, done} = suite('test-links');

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
  await check(`${label}: the name of a protected note is in no result, and is counted`, async () => {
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

await check('the same spellings of notes that are not protected are returned as before, without a count', async () => {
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

const KEPT = {'受保护的链接': n => `"[[${n}|别名]]"`, '没有笔记的链接': () => '"[[还没建的条目]]"', '无引号的链接': n => `[[${n}]]`, '无引号且没有笔记': () => '[[还没建的条目]]'};

const LISTS = {
  goals: ['年度研究目标', '年度 目标'],
  ideas: ['想法一', '想法二'],
  literature: ['普通文献', '文献二'],
  people: ['张三', '李四'],
};

for (const [field, [a, b]] of Object.entries(LISTS)) {
  await check(`update_project ${field}: replace, add, remove, clear and unrelated edits keep the links that were not returned`, async () => {
    const bad = [];
    const files = {};
    const steps = [];
    for (const [kind, yaml] of Object.entries(KEPT)) {
      // 人物/ names are returned as written, so a protected person is an ordinary entry here
      if (field === 'people' && kind === '受保护的链接') continue;
      const keep = parseFrontmatterObject(note(['x:', `  - ${yaml('暗号条目')}`])).x[0];
      const run = (what, fn, expected) => {
        const id = `${kind} ${what}`;
        files[`项目/${id}.md`] = ['status: active', `${field}:`, `  - ${yaml('暗号条目')}`, `  - "[[${a}]]"`, '  - 纯文字备忘'];
        steps.push((svc, fm) => step(svc, fm, id, what, fn, expected));
      };
      const step = async (svc, fm, id, what, fn, expected) => {
        const seen = (await svc.getProject({id}))[field];
        const failed = why => bad.push(`${kind}, ${what}: ${why}`);
        let r;
        try {
          r = await fn(svc, id, seen);
        } catch (e) {
          return failed(e.message);
        }
        const list = fm(`项目/${id}.md`)[field] ?? [];
        if (JSON.stringify(list) !== JSON.stringify(expected)) failed(`the note has ${JSON.stringify(list)}, expected ${JSON.stringify(expected)}`);
        if (kind.startsWith('受保护') && r.after[`${field}_redacted_count`] !== 1) failed('no count');
        if (hasSecret([r.before, r.after])) failed('name returned');
      };
      const [A, B, TEXT] = [`[[${a}]]`, `[[${b}]]`, '纯文字备忘'];
      // 人物 entries need no note, so plain text there is an ordinary entry; other fields keep it like a link without a note
      const known = field === 'people' ? [TEXT, ...(kind === '没有笔记的链接' ? [keep] : [])] : [];
      const left = list => list.filter(x => !known.includes(x));
      const upd = patch => (svc, id) => svc.updateProject({id, ...patch});
      run('原样传回', (svc, id, seen) => svc.updateProject({id, [field]: seen}), [keep, A, TEXT]);
      run('整组替换', upd({[field]: [b]}), left([keep, TEXT, B]));
      run('清空', upd({[field]: []}), left([keep, TEXT]));
      run('只改别的字段', upd({due: '2026-12-01', status: 'paused'}), [keep, A, TEXT]);
      if (field === 'ideas' || field === 'literature') {
        run('增加', upd({[field]: {add: [b]}}), [keep, A, TEXT, B]);
        run('去掉', upd({[field]: {remove: [a]}}), [keep, TEXT]);
      }
      if (field === 'goals') {
        const goal = (goalId, op) => async (svc, id) => { await svc.upsertGoal({id: goalId, projects: {[op]: [id]}}); return svc.updateProject({id, due: '2026-12-01'}); };
        run('upsert_goal 增加', goal(b, 'add'), [keep, A, TEXT, B]);
        run('upsert_goal 去掉', goal(a, 'remove'), [keep, TEXT]);
      }
    }
    await withVault(files, async (svc, fm) => { for (const one of steps) await one(svc, fm); });
    assert.deepEqual(bad, []);
  });
}

await check('a protected note with the name of a readable one: its link stays, the readable one is a separate entry', async () => {
  const files = {
    '目标/私密/年度研究目标.md': ['planned: 1'],
    '想法/私密/想法一.md': ['stage: seed'],
    '项目/写回.md': ['status: active', 'goals:', '  - "[[目标/私密/年度研究目标]]"', 'ideas:', '  - "[[想法/私密/想法一]]"', '  - "[[想法二]]"'],
  };
  await withVault(files, async (svc, fm) => {
    const p = await svc.getProject({id: '写回'});
    assert.deepEqual([p.goals, p.goals_redacted_count, p.ideas, p.ideas_redacted_count], [[], 1, ['想法二'], 1]);
    await svc.updateProject({id: '写回', goals: p.goals, ideas: p.ideas});
    await svc.updateProject({id: '写回', ideas: {remove: ['想法一']}});
    await svc.upsertGoal({id: '年度研究目标', projects: {remove: ['写回']}});
    assert.deepEqual([fm('项目/写回.md').goals, fm('项目/写回.md').ideas], [['[[目标/私密/年度研究目标]]'], ['[[想法/私密/想法一]]', '[[想法二]]']]);
    await svc.updateProject({id: '写回', goals: ['年度研究目标'], ideas: {add: ['想法一']}});
    assert.deepEqual(fm('项目/写回.md').goals, ['[[目标/私密/年度研究目标]]', '[[年度研究目标]]']);
    assert.ok(fm('项目/写回.md').ideas.includes('[[想法一]]') && fm('项目/写回.md').ideas.includes('[[想法/私密/想法一]]'));
  });
});

const EMPTY = [null, '', '  '];

await check('update_project: returned names without a note may be sent back, a name that is neither is still NOT_FOUND', async () => {
  const files = {'项目/写回.md': ['status: active', 'ideas:', '  - "[[还没建的条目]]"', '  - "[[想法一]]"', '  - "[[暗号条目]]"']};
  await withVault(files, async (svc, fm) => {
    const before = fm('项目/写回.md').ideas;
    await svc.updateProject({id: '写回', ideas: ['还没建的条目', '想法一']});
    assert.deepEqual(fm('项目/写回.md').ideas, before);
    for (const x of ['从没写过的条目', '暗号条目']) await expectCode(svc.updateProject({id: '写回', ideas: ['想法一', x]}), 'NOT_FOUND', x);
    await expectCode(svc.updateProject({id: '写回', ideas: {add: ['还没建的条目']}}), 'NOT_FOUND', 'add');
    assert.deepEqual(fm('项目/写回.md').ideas, before);
  });
});

await check('update_task project, upsert_idea source: sending back the empty value keeps what is in the note, a new value replaces it', async () => {
  for (const [kind, yaml] of Object.entries(KEPT)) {
    if (kind === '没有笔记的链接') continue; // returned as written, so null clears it (T8)
    const files = {
      '任务/写回.md': ['status: open', `project: ${yaml('暗号条目')}`, `parent: ${yaml('暗号条目')}`],
      '想法/写回.md': ['stage: seed', `source: ${yaml('暗号条目')}`],
    };
    const secret = kind !== '无引号且没有笔记';
    await withVault(files, async (svc, fm) => {
      const [task, idea] = [fm('任务/写回.md'), fm('想法/写回.md')];
      for (const v of EMPTY) {
        const t = await svc.updateTask({id: '写回', project: v, priority: 'low'});
        assert.deepEqual([fm('任务/写回.md').project, fm('任务/写回.md').parent], [task.project, task.parent], `${kind}: ${JSON.stringify(v)}`);
        assert.deepEqual([t.after.project, t.after.project_redacted_count], [null, secret ? 1 : undefined]);
        if (!secret) continue; // an unquoted source without a protected note is returned as text, so null clears it
        const i = await svc.upsertIdea({id: '写回', source: v, stage: 'growing'});
        assert.deepEqual(fm('想法/写回.md').source, idea.source, `${kind}: ${JSON.stringify(v)}`);
        assert.deepEqual([i.after.source, i.after.source_redacted_count], [null, 1]);
      }
      const t = await svc.updateTask({id: '写回', project: '实验设计'});
      const i = await svc.upsertIdea({id: '写回', source: '散步时想到的'});
      assert.deepEqual([fm('任务/写回.md').project, t.after.project, 'project_redacted_count' in t.after], ['[[实验设计]]', '实验设计', false]);
      assert.deepEqual([fm('想法/写回.md').source, i.after.source, 'source_redacted_count' in i.after], ['散步时想到的', '散步时想到的', false]);
    });
  }
});

await check('update_task people: sending the returned names back changes nothing; replace and clear keep values that are not plain links', async () => {
  const files = {'任务/写回.md': ['status: open', 'people:', '  - "[[人物/张三|三儿]]"', '  - [[李四]]', '  - "[[王五]]"']};
  const each = fn => withVault(files, async (svc, fm) => { await fn(svc); return fm('任务/写回.md').people; });
  assert.deepEqual(await each(async svc => svc.updateTask({id: '写回', people: (await svc.getTask({id: '写回'})).people})), ['[[人物/张三|三儿]]', [['李四']], '[[王五]]']);
  assert.deepEqual(await each(svc => svc.updateTask({id: '写回', people: ['王五', '赵六']})), [[['李四']], '[[王五]]', '[[赵六]]']);
  assert.deepEqual(await each(svc => svc.updateTask({id: '写回', people: []})), [[['李四']]]);
  await withVault({'任务/写回.md': ['status: open', 'people: "[[张三]]"']}, async (svc, fm) => {
    await svc.updateTask({id: '写回', people: []});
    assert.ok(!('people' in fm('任务/写回.md')));
  });
});

await check('complete_task, convert_idea and literature links leave the other links of the notes they write as they are', async () => {
  const files = {
    '任务/写回.md': ['status: open', `scheduled: ${DATE}`, 'repeat: 每天', 'project: "[[暗号条目]]"', 'parent: [[暗号条目]]', 'people:', '  - [[李四]]', '  - "[[张三]]"'],
    '想法/写回.md': ['stage: seed', 'source: "[[暗号条目]]"'],
    '文献/写回文献.md': ['stage: inbox', 'projects:', '  - "[[暗号条目]]"', '  - [[暗号条目]]', '  - "[[还没建的条目]]"'],
    '项目/写回.md': ['status: active'],
  };
  await withVault(files, async (svc, fm) => {
    const [task, idea, lit] = ['任务/写回.md', '想法/写回.md', '文献/写回文献.md'].map(fm);
    const c = await svc.completeTask({id: '写回', date: DATE});
    assert.ok(!hasSecret(c), JSON.stringify(c));
    const t = fm('任务/写回.md');
    assert.deepEqual([t.project, t.parent, t.people], [task.project, task.parent, task.people]);
    await svc.convertIdea({id: '写回', target: 'task'});
    assert.deepEqual(fm('想法/写回.md').source, idea.source);
    await svc.updateProject({id: '写回', literature: ['写回文献']});
    assert.deepEqual(fm('文献/写回文献.md').projects, [...lit.projects, '[[写回]]']);
    await svc.updateProject({id: '写回', literature: []});
    assert.deepEqual(fm('文献/写回文献.md').projects, lit.projects);
  });
});

await check('list entries and paths compare the same in composed and decomposed form', async () => {
  const [NFC, NFD] = ['Café', 'Café'.normalize('NFD')];
  for (const [entry, disk] of [[NFC, NFD], [NFD, NFC]]) {
    const env = createRichTempVault('tl-nfc-');
    try {
      writeVaultFile(env.vaultDir, `任务/${disk}/暗号条目.md`, note(['status: open'], '暗号正文'));
      writeVaultFile(env.vaultDir, `项目/${disk}只读.md`, note(['status: active']));
      writeVaultFile(env.vaultDir, '任务/普通.md', note(['status: open', 'parent: "[[暗号条目]]"']));
      setPolicy(env, {askRead: [`任务/${entry}/`], noWrite: [...DEFAULT_NO_WRITE, `项目/${entry}只读.md`]});
      const svc = makeService(env);
      const list = await svc.listTasks({view: 'all'});
      assert.ok(!hasSecret(list), JSON.stringify(list.tasks.map(t => [t.title, t.parent])));
      assert.equal(list.tasks.find(t => t.title === '普通').parent_redacted_count, 1);
      for (const form of [entry, disk]) await expectCode(svc.getTask({id: `任务/${form}/暗号条目.md`}), 'POLICY_ASK_READ_DENIED', form);
      await expectCode(svc.updateProject({id: `项目/${disk}只读.md`, due: '2026-12-01'}), 'POLICY_NO_WRITE_DENIED', 'noWrite');
      const allowed = await makeService(env, ['--allow-ask-read-paths', `任务/${disk}/`]).listTasks({view: 'all'});
      assert.ok(allowed.tasks.some(t => t.title === '暗号条目'));
    } finally {
      env.cleanup();
    }
  }
});

await check('整个文件夹受保护：指进去的链接即使还没有笔记也不返回；明确允许读这个文件夹时，照原样返回、不计数', async env => {
  setPolicy(env, {askRead: ['想法/'], noWrite: DEFAULT_NO_WRITE});
  const p = await makeService(env).getProject({id: '实验设计'});
  assert.deepEqual([p.ideas, p.ideas_redacted_count], [[], 3]);
  assert.deepEqual(p.goals, ['年度研究目标']);
  const open = await makeService(env, ['--allow-ask-read-paths', '想法/']).getProject({id: '实验设计'});
  assert.deepEqual([open.ideas, open.ideas_redacted_count], [['想法一', '已删掉的想法', '纯文本想法备忘'], undefined]);
});

await check('名单改了，下一次调用就按新的', async env => {
  const svc = makeService(env);
  assert.deepEqual((await svc.getProject({id: '实验设计'})).goals, ['年度研究目标']);
  setPolicy(env, {askRead: ['目标/'], noWrite: DEFAULT_NO_WRITE});
  const p = await svc.getProject({id: '实验设计'});
  assert.deepEqual([p.goals, p.goals_redacted_count], [[], 1]);
});

await check('人物/ 和 书籍/ 不列出来：带路径的不返回，只写名字的原样', async env => {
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
