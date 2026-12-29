// 项目页改关联和里程碑：只增减动过的那一条，认不出的链接、别名、纯文本、手写的属性都留在原处，5 秒内撤销恢复原样；
// 别处同时在改笔记、索引正好前进时，刚做的改动也不丢（docs/ARCHITECTURE.md 的 ADR 1：先 lower.touch() 再 render()）；改完不用等别的操作就写，正在写时又改的接着写。
//   node test/check-project-links.mjs
import assert from 'node:assert/strict';
import YAML from 'yaml';
import {NOW, sandboxFiles, TODAY} from '../tools/sandbox-spec.mjs';
import {memVault, split} from './mem-vault.mjs';
import {Index, open, quiet, sleep} from './idea-page.mjs';
import {buildModel} from '../src/data/model.ts';
import {createPersist} from '../src/data/persist.ts';

const P = '项目/论文修改.md', LIT = '文献/边界误差的稳健评价.md', ZOT = 'Zotero/zhang2024sar.md', IDEA = '想法/把失败样本排成一页.md', same = (x, y) => JSON.stringify(x) === JSON.stringify(y), files = () => new Map(Object.entries(sandboxFiles()));
/** 打开这个项目。step 做一件事、写回、再按索引重画；undo 是 5 秒内的撤销；race 让索引在动手前一刻因别处的改动前进 */
async function project(entries){
  const p = await open({files: entries, page: 'projects', zotero: ['Zotero']}), $ = q => { const el = p.root.querySelector('#projects ' + q); assert.ok(el, '页面上没有 ' + q); return el; }; let n = 0;
  const show = () => { p.view.render(); }, fm = (path, key) => p.v.source.frontmatter(path)[key]; p.lower.openObject('project', P); show();
  const step = async act => { await act(); await p.lower.settle(); show(); }, race = async act => { await p.lower.settle(); const {version} = p.view.plugin.index; await p.view.plugin.writer.frontmatter('任务/别处在改.md', x => { x.n = ++n; }); assert.notEqual(p.view.plugin.index.version, version); await act(); await p.lower.settle(); };
  const click = q => p.click(typeof q === 'string' ? $(q) : q), submit = (input, text) => { input.value = text; p.fire(input, 'input'); p.fire(input.closest('form'), 'submit'); };
  return {...p, $, fm, step, race, click, undo: () => p.undoing()(), link: (kind, id) => { click(`[data-plink-open="${kind}"]`); click(`#project-link-picker [data-plink-pick="${id}"]`); }, add: text => submit($('.project-station-add input'), text), rename: text => submit($('.pd-station-input'), text)};
}

// —— 一、认不出的都留着 ——
{
  const entries = files(), LITS = ['[[论证与研究设计|核心设计]]', '[[一张图只回答一个问题]]', '[[写作中的不确定性]]', '[[某本书-不在文献夹]]'], IDEAS = ['[[先写假设，再讲方法]]', '[[把验证和解释分开写]]', '[[已删除的想法]]'];
  const [fm, body] = split(entries.get(P)); entries.set(P, '---\n' + YAML.stringify({...fm, literature: LITS, ideas: IDEAS}) + '---\n' + body);
  entries.set(LIT, entries.get(LIT).replace(/projects: \[[^\n]*\]/, 'projects: ["[[旧项目已改名]]", "某课题组合作"]')); entries.set(ZOT, '---\ncitekey: zhang2024sar\ntitle: "Dual-Polarimetric SAR"\nitemType: journalArticle\nyear: 2024\nprojects: ["[[已结题旧专项]]", "院级联合攻关"]\n---\n## Annotations\n');
  const p = await project(entries), lits = () => p.fm(P, 'literature'), ideas = () => p.fm(P, 'ideas'), before = entries.get(IDEA), added = [...LITS, '[[边界误差的稳健评价]]'];
  await p.step(() => p.link('lit', LIT)); assert.deepEqual([lits(), p.fm(LIT, 'projects')], [added, ['[[旧项目已改名]]', '某课题组合作', '[[论文修改]]']]);
  await p.step(() => p.link('lit', ZOT)); assert.deepEqual([lits(), p.fm(ZOT, 'projects')], [[...added, '[[zhang2024sar]]'], ['[[已结题旧专项]]', '院级联合攻关', '[[论文修改]]']]);
  await p.step(() => p.click(`[data-plit-unlink="${ZOT}"]`)); assert.deepEqual([lits(), p.fm(ZOT, 'projects')], [added, ['[[已结题旧专项]]', '院级联合攻关']]);
  await p.step(p.undo); assert.deepEqual([lits(), p.fm(ZOT, 'projects')], [[...added, '[[zhang2024sar]]'], ['[[已结题旧专项]]', '院级联合攻关', '[[论文修改]]']]);
  await p.step(() => p.click('[data-plit-unlink="文献/论证与研究设计.md"]')); assert.deepEqual([lits(), p.fm('文献/论证与研究设计.md', 'projects')], [[...added.slice(1), '[[zhang2024sar]]'], undefined]);
  await p.step(p.undo); assert.deepEqual([lits(), p.fm('文献/论证与研究设计.md', 'projects')], [[...added, '[[zhang2024sar]]'], ['[[论文修改]]']], '回到原来的位置和别名');
  await p.step(() => p.link('idea', IDEA)); assert.deepEqual(ideas(), [...IDEAS, '[[把失败样本排成一页]]']); await p.step(() => p.click(`[data-pidea-unlink="${IDEA}"]`)); assert.deepEqual(ideas(), IDEAS); await p.step(p.undo); assert.deepEqual(ideas(), [...IDEAS, '[[把失败样本排成一页]]']); assert.equal(p.files.get(IDEA), before, '想法笔记一个字节都不动');
  await p.close(); console.log('✓ 项目和文献、想法：关联、取消、撤销都只动那一条，认不出的链接、别名、纯文本留在原处');
}
{ // 同样的点击在两个仓库里各做一遍：一个只有认得出的链接，一个掺着认不出的
  const kept = {goals: ['[[改名前的目标]]', [['没加引号的目标']]], people: ['[[没有笔记的人]]', [['没加引号的人']]]};
  const run = async extra => {
    const entries = files(), [fm, body] = split(entries.get(P)); if (extra) for (const k of ['goals', 'people']) fm[k] = [kept[k][0], ...fm[k].map(x => x.replace(']]', '|别名]]')), kept[k][1]]; entries.set(P, '---\n' + YAML.stringify(fm) + '---\n' + body);
    const p = await project(entries), steps = [], me = () => p.lower.data.projects.find(x => x.id === P), {goalIds: [goal], peopleIds: [person]} = structuredClone({goalIds: me().goalIds, peopleIds: me().peopleIds});
    const names = k => { const list = p.fm(P, k) ?? [], mine = x => extra && kept[k].some(y => same(x, y)); if (extra) for (const x of kept[k]) assert.ok(list.some(y => same(x, y)), `${k} 丢了 ${JSON.stringify(x)}`); return list.filter(x => !mine(x)).map(x => x.replace('|别名', '')); };
    const step = async (what, act) => { await p.step(act); steps.push([what, names('goals'), names('people')]); }, pick = (add, attr) => { p.click(add); p.click(p.root.querySelectorAll(`#projects [${attr}]`).sort((a, b) => a.getAttribute(attr) < b.getAttribute(attr) ? -1 : 1)[0]); };
    await step('多关联一个目标', () => pick('[data-pgoal-add]', 'data-goal-pick')); await step('取消第一个目标', () => p.click(`[data-pgoal-unlink="${goal}"]`)); await step('多关联一个人', () => pick('[data-pperson-add]', 'data-person-pick')); await step('取消第一个人', () => p.click(`[data-pperson-unlink="${person}"]`)); await step('撤销', p.undo);
    for (const id of [...me().goalIds]) await step('逐个取消目标', () => p.click(`[data-pgoal-unlink="${id}"]`)); await p.close(); return steps;
  };
  const a = await run(false), b = await run(true); assert.deepEqual(a.at(-1)[1], []); assert.deepEqual(b, a); console.log('✓ 项目的目标和人物：写出的和没有杂项时一样，没有笔记的、带别名的、没加引号的都留着');
}
// 单个字符串的属性、带路径或别名的写法，两篇里有一篇没写成。Zotero 的笔记放在它的文件夹里，或只写了 citekey，都认得
for (const C of ['Zotero/li2025coast.md', '文献/li2025coast.md']) {
  const A = '项目/项目甲.md', B = '文献/单字符串文献.md', D = '想法/新想法.md';
  const v = memVault([[A, '---\nstatus: active\nliterature:\n  - "[[li2025coast|李等 2025]]"\n  - "[[书籍/某本参考书]]"\nideas: "[[已归档旧想法]]"\n---\n'], [B, '---\nstage: inbox\nprojects: "[[旧项目已改名]]"\n---\n'], [C, '---\ncitekey: li2025coast\ntitle: Coast\nyear: 2025\nprojects:\n  - "[[项目/项目甲|甲]]"\n  - 外部合作课题\n---\n'], [D, '---\nstage: seed\n---\n']]);
  const index = new Index(v.source); await index.setZoteroFolders(['Zotero']); await index.build(); const m = buildModel(index, {date: TODAY, time: NOW}, null), persist = createPersist(v.writer), of = (list, id) => list.find(x => x.id === id), p = of(m.projects, A), b = of(m.literature, B), c = of(m.literature, C); persist.reset(m);
  p.literatureIds = [...p.literatureIds, B]; b.projectIds = [...b.projectIds, A]; p.ideaIds = [...p.ideaIds, D]; v.failNext(B); await quiet(() => assert.rejects(() => persist.commit(m), /写回失败/)); await persist.commit(m);
  const fm = path => v.source.frontmatter(path); assert.deepEqual([fm(A).literature, fm(A).ideas, fm(B).projects], [['[[li2025coast|李等 2025]]', '[[书籍/某本参考书]]', '[[单字符串文献]]'], ['[[已归档旧想法]]', '[[新想法]]'], ['[[旧项目已改名]]', '[[项目甲]]']]);
  c.title = '页面上换了的标题'; p.literatureIds = p.literatureIds.filter(x => x !== C); c.projectIds = c.projectIds.filter(x => x !== A); await persist.commit(m); assert.deepEqual([fm(A).literature, fm(C).projects], [['[[书籍/某本参考书]]', '[[单字符串文献]]'], ['外部合作课题']]); assert.ok(v.files.has(C), 'Zotero 的笔记不改文件名');
}
console.log('✓ 两篇里有一篇没写成：重试时不写重，单个字符串和带路径、别名的写法都认得');

// —— 二、里程碑：手写的属性留着，页面上补出来的日期不写进笔记 ——
{
  const entries = files(), first = {title: '厘清问题与假设', state: 'done', date: '2026-10-01', note: '手写备注', owner: '[[林老师]]'}; entries.set(P, '---\n' + YAML.stringify({status: 'active', due: '2026-11-18', milestones: [first, {title: '整理关键对照', state: 'done'}, {title: '写顺方法论证', state: 'in_progress', note: '第二站备注'}, {title: '收紧局限与结论', state: 'open'}]}) + '---\n把方法和证据放到同一条线上。\n');
  const p = await project(entries); assert.ok(p.lower.data.projects.find(x => x.id === P).stations[1].date, '页面上给没写日期的站补了一个日期');
  await p.step(() => p.add('补充对照实验')); await p.step(() => p.click('[data-pstation-cycle$="|s3"]')); await p.step(() => { p.click('[data-pstation-edit$="|s2"]'); p.rename('写顺方法与理论论证'); }); await p.step(() => p.click('[data-pstation-del$="|s0"]')); assert.equal(p.fm(P, 'milestones').length, 4); await p.step(p.undo);
  assert.deepEqual(p.fm(P, 'milestones'), [first, {title: '整理关键对照', state: 'done'}, {title: '写顺方法与理论论证', state: 'in_progress', note: '第二站备注'}, {title: '收紧局限与结论', state: 'in_progress'}, {title: '补充对照实验', state: 'open'}]);
  await p.close(); console.log('✓ 里程碑新增、切换、改名、删除、撤销：手写的日期和备注都在，不写出页面上补的日期');
}

// —— 三、动手的那一刻索引正好前进 ——
{
  const p = await project(files()), titles = () => p.fm(P, 'milestones').map(m => m.title), last = attr => p.click(p.root.querySelectorAll(`#projects [${attr}]`).at(-1)), again = async () => { const undo = p.undoing(); p.view.render(); await p.race(undo); };
  await p.race(() => p.add('甲站')); assert.ok(titles().includes('甲站')); await again(); assert.ok(!titles().includes('甲站'), '重画以后撤销新增照样有效');
  await p.step(() => p.add('乙站')); await p.race(() => last('data-pstation-cycle')); assert.equal(p.fm(P, 'milestones').at(-1).state, 'in_progress'); last('data-pstation-edit'); await p.race(() => p.rename('丙站')); assert.equal(titles().at(-1), '丙站');
  await p.race(() => last('data-pstation-del')); assert.ok(!titles().includes('丙站')); await again(); assert.ok(titles().includes('丙站'), '重画以后撤销删除照样有效');
  const has = (path, key, name) => (p.fm(path, key) ?? []).includes(`[[${name}]]`);
  await p.race(() => p.link('lit', LIT)); assert.ok(has(P, 'literature', '边界误差的稳健评价') && has(LIT, 'projects', '论文修改')); await p.race(() => p.click(`[data-plit-unlink="${LIT}"]`)); assert.ok(!has(P, 'literature', '边界误差的稳健评价') && !has(LIT, 'projects', '论文修改'));
  await p.race(() => p.link('idea', IDEA)); assert.ok(has(P, 'ideas', '把失败样本排成一页')); await p.race(() => p.click(`[data-pidea-unlink="${IDEA}"]`)); assert.ok(!has(P, 'ideas', '把失败样本排成一页'));
  await p.close(); console.log('✓ 别处同时在改笔记：里程碑和关联的改动、撤销都写进去');
}

// —— 四、改完自己就写 ——
{ // 上面每一步都由 settle() 催着写，它自己会标记“改过”；这里不催，只等页面自己写
  const p = await project(files()), has = t => p.fm(P, 'milestones').some(m => m.title === t), until = async (f, what) => { for (let i = 0; i < 400; i++) { if (f()) return; await sleep(5); } assert.fail('等不到：' + what); }; let go;
  p.breaks('frontmatter', path => path === P && !go && new Promise(r => { go = () => r(false); }));
  p.add('丁站'); await until(() => go, '改完就开始写'); p.add('戊站'); await sleep(250); assert.ok(!has('丁站') && !has('戊站')); go(); // 第二次改动的写回时间到了，第一次还没写完
  await until(() => has('戊站'), '正在写时又改的，写完接着写'); assert.ok(has('丁站'));
  await p.close(); console.log('✓ 里程碑改完自己就写进笔记，正在写时又改的写完接着写');
}
