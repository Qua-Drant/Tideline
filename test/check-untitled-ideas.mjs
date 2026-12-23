// 没有标题的想法与到秒的时间（docs/笔记格式.md“从 flomo 导入的想法”）：
//   1. created 到秒：三个时区、加不加引号、YAML 解析成文字还是 Date，读出来都是同一个时间；
//   2. 显示名 ideaTitle：有标题用标题，没有标题用正文第一句，只有图片或音频用时间；
//   3. 写回只动改了的属性，不改文件名，层级标签和正文原样；没有新属性的想法不多出任何键；
//   4. 打开思索页、切标签、再改别的配置以后，导入的标签不进 潮线/配置.md；自己另外用到的同名标签照常写；
//   5. 卡片不重复显示首句；转成任务、项目用第一句话作标题，链接仍指向原文件名。
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import YAML from 'yaml';
import {sandboxFiles, TODAY, NOW} from '../tools/sandbox-spec.mjs';
import {memVault} from './mem-vault.mjs';
import {doc} from './mini-dom.mjs';
import {Index, FOLDERS} from '../src/data/index.ts';
import {buildModel} from '../src/data/model.ts';
import {createPersist} from '../src/data/persist.ts';

const TIME = '2023-03-12 02:30:07'; // 洛杉矶这一天 02:00–03:00 不存在（夏令时），换算过时区就会露馅
const load = async entries => { const vault = memVault(entries), index = new Index(vault.source); await index.build(); return {vault, index}; };

if (process.argv[2] === '--zone') {
  const forms = {加引号: `created: "${TIME}"`, 不加引号: `created: ${TIME}`, 带T: `created: ${TIME.replace(' ', 'T')}`};
  for (const [name, line] of Object.entries(forms)) for (const parse of ['文字', 'Date']) {
    const {vault, index} = await load([['想法/flomo/2023/x.md', `---\nuntitled: true\n${line}\n---\n正文\n`]]);
    if (parse === 'Date') { vault.source.frontmatter = () => YAML.parse(`untitled: true\n${line}`, {version: '1.1'}); await index.build(); }
    const [i] = index.ideas.values(), m = buildModel(index, {date: TODAY, time: NOW}, null).ideas[0];
    assert.equal(i.created, TIME, `${process.env.TZ} ${name} ${parse}`); assert.equal(m.created, TIME);
  }
  process.exit(0);
}
const zones = ['UTC', 'Asia/Shanghai', 'America/Los_Angeles'];
for (const TZ of zones) { const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--zone'], {env: {...process.env, TZ}, encoding: 'utf8'}); assert.equal(r.status, 0, r.stderr); }
console.log(`✓ created 到秒：${zones.join('、')} × 加引号 / 不加引号 / 带 T × 文字 / Date，读出来都是同一个时间`);

const {ideaTitle, firstSentence} = await import('../src/data/ideas.ts');
{
  const cases = [['今天很好。明天呢', '今天很好'], ['#阅读/小说 #方法\n\n第一句！第二句', '第一句！'], ['#阅读 **粗体**和[链接](https://a.b/c)，还有 [\\[内链]]', '粗体和链接，还有 [[内链]]'],
    ['- 列表一\n- 列表二', '列表一'], ['> 引用里的话；后面', '引用里的话'], ['![[想法/flomo/附件/a.png]]\n\n图后面的字', '图后面的字'], ['#只有标签', '只有标签'], ['***\n\n正文', '正文'], ['版本 1.2 发布了. 好', '版本 1.2 发布了'], ['', ''], ['![[想法/flomo/附件/a.m4a]]', '']];
  for (const [body, want] of cases) assert.equal(firstSentence(body), want, JSON.stringify(body));
  assert.equal([...new Intl.Segmenter('zh', {granularity: 'grapheme'}).segment(firstSentence('👨‍👩‍👧‍👦'.repeat(100)))].length, 48, '长句截断时切断了 emoji');
  const at = {title: '2023-03-12 023007 今天', created: TIME, body: '今天很好。明天呢'};
  assert.equal(ideaTitle({...at, untitled: true}), '今天很好'); assert.equal(ideaTitle(at), at.title); assert.equal(ideaTitle({...at, untitled: true, body: '![[a.png]]'}), TIME);
  console.log('✓ 显示名：有标题用标题，没有标题用正文第一句，只有图片或音频用时间');
}

const A = '想法/flomo/2023/2023-03-12 023007 今天很好.md', B = '想法/flomo/2023/2023-03-12 023008.md';
const note = (time, tags, body) => `---\nuntitled: true\ncreated: "${time}"\ntags: ${JSON.stringify(tags)}\nflomo: "v1-${'0'.repeat(32)}"\n---\n${body}\n`;
const imported = [[A, note(TIME, ['阅读/小说', '仅导入', 'Ⅳ类'], '今天很好。#阅读/小说 明天呢')], [B, note('2023-03-12 02:30:08', ['仅导入'], '![[想法/flomo/附件/a.png]]')]];
{
  const {vault: {files, writer, source}, index} = await load([...Object.entries(sandboxFiles()), ...imported]), d = buildModel(index, {date: TODAY, time: NOW}, null), persist = createPersist(writer); persist.reset(d);
  for (const i of d.ideas.filter(i => !i.id.startsWith('想法/flomo/'))) assert(!('untitled' in i) && !('imported' in i), '普通想法多出了键');
  assert(!('configIdeaTags' in buildModel((await load(Object.entries(sandboxFiles()))).index, {date: TODAY, time: NOW}, null)), '没有导入的想法时模型多出了键');
  const i = d.ideas.find(x => x.id === A), body = files.get(A).split('---\n')[2]; assert.deepEqual(i.tags, ['阅读/小说', '仅导入', 'Ⅳ类']);
  i.stage = 'growing'; i.title = '改过的标题'; await persist.commit(d);
  assert(files.has(A), '没有标题的想法改了内容就被改了文件名'); const fm = source.frontmatter(A);
  assert.deepEqual(fm, {untitled: true, created: TIME, tags: ['阅读/小说', '仅导入', 'Ⅳ类'], flomo: 'v1-' + '0'.repeat(32), stage: 'growing'}); assert.equal(files.get(A).split('---\n')[2], body);
  i.body = '另一句开头。'; await persist.commit(d); assert(files.has(A)); assert(files.get(A).endsWith('---\n另一句开头。\n') || files.get(A).endsWith('---\n另一句开头。'));
  console.log('✓ 写回只动改了的属性：文件名、时间、层级标签、指纹和正文原样；普通想法不多出任何键');
}

// —— 真的打开思索页 ——
const {HOST} = await import('../src/host.ts'), {thoughtShell, createThought} = await import('../src/pages/thought.ts');
async function open(entries){
  const {vault, index} = await load(entries), d = buildModel(index, {date: TODAY, time: NOW}, null), persist = createPersist(vault.writer); persist.reset(d);
  const root = doc.createElement('div'); root.id = 'compass-test-root'; root.classList.add('compass-root'); doc.body.replaceChildren(root);
  const sheet = doc.createElement('main'), sky = doc.createElement('div'), feedback = doc.createElement('div'); sheet.id = 'sheet'; sky.id = 'sky'; feedback.id = 'feedback'; sheet.append(sky, thoughtShell()); root.append(sheet, feedback); HOST.attach(root);
  let said = ''; const view = {root, plugin: {index, writer: vault.writer}, drawScenery() {}, frames() {}, go() {}, frame: {feedback(m) { said = m; }}, lower: {data: d, hold: new Set(), touch() {}, openObject() {}}};
  const core = {get data() { return d; }, render() { page.render(); }, announce() {}, newProject(title, ideaId) { const p = {id: 'p-new-' + d.serial++, title, status: 'planned', goalIds: [], peopleIds: [], ideaIds: [ideaId], literatureIds: [], stations: [], description: ''}; d.projects.push(p); return p; }};
  const page = createThought({core, r12Art: {sky: () => 'day', skyInk: () => '#1C2A35', thoughtCoastV: () => null, lighthouseV: () => [], L: () => '', LV: () => null}, r14Marine: {beamV: () => null}, view});
  d.ui.page = 'thought'; d.ui.lamp = false; page.render();
  return {d, vault, persist, page, root, said: () => said, click: sel => { const el = typeof sel === 'string' ? root.querySelector(sel) : sel; assert(el, `找不到 ${sel}`); el.dispatchEvent(new Event('click', {bubbles: true, cancelable: true})); }, close: () => HOST.detach()};
}
const own = '想法/自己的.md', imported4 = ['仅导入', '阅读/小说', 'Ⅳ类', 'IV类'];
for (const listed of [false, true]) {
  const name = listed ? '配置里已经列全自己的标签' : '配置里没有想法标签', base = sandboxFiles(); base[own] = '---\nstage: seed\ntags: [自己的标签]\ncreated: 2026-10-01\n---\n自己写的\n';
  const mine0 = [...new Set([...(await load(Object.entries(base))).index.ideas.values()].flatMap(i => i.tags))], [, fmText, rest] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(base[FOLDERS.config]), {ideaTags: _, ...cfg} = YAML.parse(fmText);
  base[FOLDERS.config] = `---\n${YAML.stringify(listed ? {...cfg, ideaTags: mine0} : cfg)}---\n${rest}`;
  const p = await open([...Object.entries(base), ...imported]), before = p.vault.files.get(FOLDERS.config);
  assert(p.d.ideaTags.includes('仅导入') && p.d.ideaTags.includes('IV类'), '思索页应能按导入的标签筛选'); // 归一后的写法也在
  assert.equal(p.persist.pending(p.d), false, `${name}：打开思索页就算有改动`); await p.persist.commit(p.d); assert.equal(p.vault.files.get(FOLDERS.config), before, `${name}：打开思索页后配置变了`);
  // 随后改别的配置，也不顺带写进去
  p.d.lists.push({id: '新清单', title: '新清单', archived: false}); p.page.render(); await p.persist.commit(p.d);
  const twice = p.vault.source.frontmatter(FOLDERS.config); assert(twice.lists.some(l => l.title === '新清单')); for (const t of imported4) assert(!(twice.ideaTags || []).includes(t));
  // 自己另外用到同名标签：照常写
  const mine = p.d.ideas.find(i => i.id === own); mine.tags = ['自己的标签', '仅导入']; p.page.render(); await p.persist.commit(p.d);
  const last = p.vault.source.frontmatter(FOLDERS.config).ideaTags || []; assert(last.includes('仅导入')); assert(!last.includes('阅读/小说')); p.close();
}
{ // 配置里原有的标签，写法没有统一过的：一个不少，写法和次序不变
  const base = sandboxFiles(), mine0 = [...new Set([...(await load(Object.entries(base))).index.ideas.values()].flatMap(i => i.tags))], odd = ['Ⅳ类', '#井号', 'IV类', ' 前后空格 ', ...mine0, 'ＡＢ', '两  个空格'], [, fmText, rest] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(base[FOLDERS.config]);
  base[FOLDERS.config] = `---\n${YAML.stringify({...YAML.parse(fmText), ideaTags: odd})}---\n${rest}`; const p = await open([...Object.entries(base), ...imported]), before = p.vault.files.get(FOLDERS.config), tags = () => p.vault.source.frontmatter(FOLDERS.config).ideaTags;
  assert.equal(p.persist.pending(p.d), false, '打开思索页就算有改动'); await p.persist.commit(p.d); assert.equal(p.vault.files.get(FOLDERS.config), before, '打开思索页后配置变了');
  p.d.lists.push({id: '新清单', title: '新清单', archived: false}); p.page.render(); await p.persist.commit(p.d); assert.deepEqual(tags(), odd);
  p.d.ideas.find(i => !i.imported).tags.push('新的标签'); p.page.render(); await p.persist.commit(p.d); assert.deepEqual(tags(), [...odd, '新的标签']); p.close();
}
console.log('✓ 打开思索页、再改别的配置之后，只在导入的想法里出现的标签都不进配置；自己另外用到的照常写，配置里原有的写法不变');

{
  const p = await open([...Object.entries(sandboxFiles()), ...imported]), card = id => p.root.querySelectorAll('.idea-card').find(x => x.dataset.ideaCard === id);
  assert(!card(A).querySelector('.idea-card-title'), '没有标题的卡片又显示了一遍首句'); const star = card(A).querySelector('.idea-card-star'); assert.match(star.getAttribute('aria-label'), /今天很好$/); assert(star.hasAttribute('aria-expanded'));
  const plain = p.d.ideas.find(i => !i.untitled), pc = card(plain.id); assert.equal(pc.querySelector('.idea-card-title').textContent, plain.title); assert(!pc.querySelector('.idea-card-star').hasAttribute('aria-expanded'), '有标题的卡片变了');
  const convert = async (id, to) => { p.d.ui.idea = id; p.d.ui.ideaExpanded = true; p.page.render(); p.click(`[data-convert="${to}"]`); await p.persist.commit(p.d); };
  await convert(A, 'task'); assert.match(p.said(), /今天很好$/); assert(p.vault.files.has('任务/今天很好.md')); assert(p.vault.files.has(A)); assert.equal(p.vault.source.frontmatter(A).stage, 'adopted');
  await convert(B, 'project'); const proj = '项目/2023-03-12 02 30 08.md'; assert(p.vault.files.has(proj), [...p.vault.files.keys()].filter(k => k.startsWith('项目/')).join()); assert.deepEqual(p.vault.source.frontmatter(proj).ideas, ['[[2023-03-12 023008]]']); p.close();
  console.log('✓ 卡片不重复显示首句；转任务用第一句话、只有图片的用时间，项目里的链接仍指向原文件名');
}
