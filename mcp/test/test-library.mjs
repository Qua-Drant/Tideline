// Literature and books: a long book is read in pieces of at most 8,000 characters, a write changes only the part it names,
// literature is linked from both sides and a book from one, and nothing the Zotero template wrote is changed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {DEFAULT_ASK_READ, DEFAULT_NO_WRITE, expectCode, lineDiff, makeService, readBytes, readVaultFile, restoreFromUndo, runtime, setPolicy, sha256File, snapshotTree, suite, writeVaultFile} from './helpers.mjs';

const {check, done} = suite('test-library');

const D = '2026-10-29';
const LIMIT = 8000;
const chars = s => [...s].length;
/** Length of a result as the server sends it. */
const sent = v => JSON.stringify(v, null, 2).length;

const BOOK = '书籍/星空漫谈.md';
const chapter = n => `第${n}章的句子🌌，`.repeat(750);
const CHAPTERS = Array.from({length: 9}, (_, i) => `## 第${i + 1}章\r\n\r\n${chapter(i + 1)}\r\n`).join('\r\n');
/** About 54,000 characters: CRLF, a comment, a "## 笔记" inside a code block, no line break at the end. */
const LONG_BOOK = [
  '---', '# 书籍注释保留', 'stage: reading', "authors: '虚构作者'", 'projects:', "  - '[[实验设计]]' # 行内注释", "  - '[[不存在的项目]]'", 'shelf: 自定义字段', '---',
  '开头结论一句话。', '', '导语第二段。', '', '```', '## 笔记', '代码里的不是标题', '```', '', '## 摘要', '摘要正文暗记', '', '## 笔记', '旧笔记第一条。', '',
  '### 小节', '旧笔记第二条。', '', CHAPTERS, '## 摘录', '- 摘录暗记，文末没有换行',
].join('\r\n');

const ZOTERO = [
  '---', 'title: "Deep Sea Navigation"', 'authors: ["Smith, J."]', 'year: 2024', 'itemType: journalArticle', 'tags: [ocean]', 'citekey: smith2024', 'projects:', '  - "[[保留未知项目]]"', '---',
  '> [!info] Deep Sea Navigation', '> [Open in Zotero](zotero://select/library/items/ABCD1234)', '', '## Abstract', 'Abstract text from Zotero.', '',
  '## 笔记', '%% begin notes %%', '手写笔记。', '%% end notes %%', '', '### Annotations', '- "First highlight" [p. 3](zotero://open-pdf/library/items/ABCD1234?page=3)', '', '%% Import Date: 2026-10-01 %%', '',
].join('\n');

await check('列表：按类型、阶段、项目、关键词、收藏、搜索筛选，只有元数据和结论摘要，没有正文', async env => {
  writeVaultFile(env.vaultDir, BOOK, LONG_BOOK);
  writeVaultFile(env.vaultDir, '书籍/想读的书.md', '---\nfavorite: true\nkeywords: [写作]\nadded: 2026-10-20\n---\n## 笔记\n正文暗记\n');
  writeVaultFile(env.vaultDir, '书籍/长结论.md', `---\nstage: done\n---\n${'长'.repeat(500)}\n`);
  writeVaultFile(env.vaultDir, 'Zotero/smith2024.md', ZOTERO);
  const svc = makeService(env, ['--zotero-folders', 'Zotero']);
  const titles = async p => (await svc.listLibrary(p)).items.map(x => x.title).sort();
  assert.equal((await svc.listLibrary({})).total, 6);
  assert.deepEqual(await titles({kind: 'literature'}), ['Deep Sea Navigation', '文献二', '普通文献'].sort());
  assert.deepEqual(await titles({kind: 'book', stage: 'reading'}), ['星空漫谈']);
  assert.deepEqual(await titles({project: '项目/实验设计.md'}), ['星空漫谈', '普通文献'].sort());
  assert.deepEqual([await titles({keyword: '写作'}), await titles({favorite: true}), await titles({keyword: 'Ocean'})], [['想读的书'], ['想读的书'], ['Deep Sea Navigation']]);
  assert.deepEqual([await titles({query: '虚构作者'}), await titles({query: '开头结论'}), await titles({query: '暗记'})], [['星空漫谈'], ['星空漫谈'], []]);
  const all = await svc.listLibrary({});
  assert.ok(!/暗记|旧笔记|导语第二段|的句子|zotero:|Abstract text|手写笔记/.test(JSON.stringify(all)));
  const of = t => all.items.find(x => x.title === t);
  assert.deepEqual([chars(of('长结论').conclusion), of('长结论').conclusion_truncated, of('星空漫谈').conclusion], [160, true, '开头结论一句话。']);
  assert.deepEqual([of('Deep Sea Navigation').conclusion, of('Deep Sea Navigation').citekey, of('Deep Sea Navigation').authors], ['', 'smith2024', 'Smith, J.']);
  assert.equal(of('星空漫谈').total_chars, chars(LONG_BOOK.split('---\r\n')[2].replaceAll('\r\n', '\n')));
});

await check('读 5.4 万字的书：默认只给结论、笔记和目录；分段每次最多 8,000 字，拼起来一字不差', async env => {
  writeVaultFile(env.vaultDir, BOOK, LONG_BOOK);
  const body = LONG_BOOK.split('---\r\n')[2].replaceAll('\r\n', '\n');
  assert.ok(chars(body) > 54000);
  const svc = makeService(env);
  const o = await svc.getLibraryItem({id: '星空漫谈'});
  assert.deepEqual([o.conclusion, o.notes, o.total_chars, o.truncated], ['开头结论一句话。', '旧笔记第一条。\n\n### 小节\n旧笔记第二条。', chars(body), false]);
  assert.deepEqual(o.outline.map(x => x.title), ['摘要', '笔记', ...Array.from({length: 9}, (_, i) => `第${i + 1}章`), '摘录']);
  assert.ok(!/暗记|的句子/.test(JSON.stringify(o)));

  const pages = async p => {
    let text = '';
    for (let offset = 0, n = 0; offset !== null; n++) {
      const r = await svc.getLibraryItem({id: '星空漫谈', offset, ...p});
      assert.ok(chars(r.text) <= LIMIT && r.returned_chars === chars(r.text) && r.truncated === (r.next_offset !== null) && n < 20);
      text += r.text;
      offset = r.next_offset;
    }
    return text;
  };
  assert.equal(await pages({}), body);
  assert.equal(await pages({limit: 99999}), body, 'a larger limit is cut down to 8,000');
  assert.equal(await pages({limit: 777, section: '第3章'}), chapter(3));
  const ch = o.outline.find(x => x.title === '第5章');
  assert.ok((await svc.getLibraryItem({id: '星空漫谈', offset: ch.offset, limit: 50})).text.startsWith('## 第5章\n'));
  const first = await svc.getLibraryItem({id: '星空漫谈', offset: 0});
  assert.deepEqual([first.returned_chars, first.total_chars, first.truncated, first.next_offset], [LIMIT, chars(body), true, LIMIT]);
  assert.equal((await svc.getLibraryItem({id: '星空漫谈.md', section: '摘要'})).text, '摘要正文暗记');
  await expectCode(svc.getLibraryItem({id: '星空漫谈', section: '没有这节'}), 'NOT_FOUND');
  await expectCode(svc.getLibraryItem({id: '星空漫谈', offset: chars(body) + 1}), 'INVALID_ARGUMENTS');

  // Every part over-long at once: no headings at all, thousands of authors, hundreds of chapters and keywords
  writeVaultFile(env.vaultDir, '书籍/整段.md', `---\nstage: want\n---\n${'字'.repeat(54000)}`);
  writeVaultFile(env.vaultDir, '书籍/处处超长.md', `---\nauthors: "${'某作者、'.repeat(3000)}"\ntype: ${'类'.repeat(900)}\nkeywords: [${Array.from({length: 900}, (_, i) => `关键词${i}`)}]\nprojects: [${Array.from({length: 900}, (_, i) => `没有的项目${i}`)}]\n---\n${'结'.repeat(5000)}\n\n## 笔记\n${'记'.repeat(30000)}\n${Array.from({length: 900}, (_, i) => `## 第${i}回${'题'.repeat(90)}\n`).join('')}`);
  // Parts that cost little text but much JSON: blank and one-letter headings, blank keywords, quotes and line breaks
  writeVaultFile(env.vaultDir, '书籍/碎.md', `---\nkeywords: [${'"", '.repeat(2000)}a]\n---\n${'"'.repeat(1500)}\n\n## 笔记\n${'"\n'.repeat(5000)}\n${'## \n'.repeat(2000)}${'## b\n'.repeat(1400)}`);
  for (const id of ['整段', '处处超长', '碎']) {
    const r = await svc.getLibraryItem({id});
    assert.ok(sent(r) <= LIMIT, `${id}: ${sent(r)} characters`);
    assert.ok(r.truncated && r.outline.length <= 50 && r.outline.every(x => x.title));
    const missing = await expectCode(svc.getLibraryItem({id, section: '没有这节'}), 'NOT_FOUND');
    assert.ok(sent(missing.details) <= LIMIT);
  }
  assert.deepEqual((await svc.getLibraryItem({id: '处处超长'})).clipped_fields, ['authors', 'type', 'keywords', 'projects']);
  assert.deepEqual((await svc.listLibrary({query: '碎'})).items.map(x => [x.keywords, x.clipped_fields]), [[['a'], undefined]]);
});

await check('局部写：5.4 万字正文、注释、引号、CRLF 都不动，只多出要写的那几行；撤销后逐字节还原', async env => {
  writeVaultFile(env.vaultDir, BOOK, LONG_BOOK);
  const original = readBytes(env.vaultDir, BOOK);
  const svc = makeService(env);
  const now = () => readVaultFile(env.vaultDir, BOOK);
  const r = await svc.updateLibraryItem({id: '星空漫谈', stage: 'done', progress: 99.6, favorite: true, started: '2026-09-01', keywords: ['天文', ' 天文 ', '科普'], date: D});
  assert.deepEqual([r.before.stage, r.after.stage, r.after.read, r.after.progress, r.after.keywords], ['reading', 'done', D, 100, ['天文', '科普']]);
  const props = lineDiff(LONG_BOOK.replaceAll('\r\n', '\n'), now().replaceAll('\r\n', '\n'));
  assert.deepEqual(props, {removed: ['stage: reading'], added: ['stage: done', 'started: 2026-09-01', 'favorite: true', 'progress: 100', 'keywords:', '  - 天文', '  - 科普', `read: ${D}`]});
  assert.ok(now().endsWith(LONG_BOOK.split('---\r\n')[2]) && !now().replaceAll('\r\n', '').includes('\n'));
  await svc.updateLibraryItem({id: '星空漫谈', stage: 'done', read: null, favorite: false, progress: null, started: null, keywords: []});
  assert.equal(now(), LONG_BOOK.replace('stage: reading', 'stage: done'), 'cleared properties are removed');

  // Default mode appends: the text before and after is untouched
  const base = now();
  const a = await svc.updateLibraryItem({id: '星空漫谈', conclusion: '结论补一行。', notes: '新笔记。\n第二行。'});
  assert.deepEqual(a.written, {conclusion: 'appended', notes: 'appended'});
  assert.equal(now(), base.replace('开头结论一句话。', '开头结论一句话。\r\n结论补一行。').replace('旧笔记第二条。', '旧笔记第二条。\r\n\r\n新笔记。\r\n第二行。'));
  const b = await svc.updateLibraryItem({id: '星空漫谈', conclusion: '换掉的结论。', conclusion_mode: 'replace', notes: '只剩这条。', notes_mode: 'replace'});
  assert.deepEqual(b.written, {conclusion: 'replaced', notes: 'replaced'});
  assert.equal(now(), base.replace('开头结论一句话。', '换掉的结论。').replace('旧笔记第一条。\r\n\r\n### 小节\r\n旧笔记第二条。', '只剩这条。'));
  assert.ok(!JSON.stringify([r, a, b]).includes('的句子'), 'a write does not return body text');
  restoreFromUndo(env);
  assert.deepEqual(readBytes(env.vaultDir, BOOK), original);

  // Notes without the parts yet, a frontmatter block without a final line break, and no frontmatter at all
  for (const [text, want] of [
    ['---\r\nstage: want\r\n---', '---\r\nstage: want\r\n---\r\n结论。\r\n\r\n## 笔记\r\n笔记。\r\n'],
    ['## 笔记\n\n## 摘要\n摘要', '结论。\n\n## 笔记\n笔记。\n\n## 摘要\n摘要'],
    ['只有一段', '只有一段\n结论。\n\n## 笔记\n笔记。\n'],
  ]) {
    writeVaultFile(env.vaultDir, '书籍/空白.md', text);
    await svc.updateLibraryItem({id: '空白', conclusion: '结论。', notes: '笔记。'});
    assert.equal(readVaultFile(env.vaultDir, '书籍/空白.md'), want);
  }
});

await check('写不了的：整篇正文、改名、新建、越级标题、没关的代码块、不对的阶段，一个字节都不写', async env => {
  writeVaultFile(env.vaultDir, BOOK, LONG_BOOK);
  writeVaultFile(env.vaultDir, '书籍/普通文献.md', '---\nstage: want\n---\n');
  writeVaultFile(env.vaultDir, '书籍/没关.md', '---\nstage: want\n---\n开头。\n```\n没关\n\n## 笔记\n珍贵笔记\n');
  writeVaultFile(env.vaultDir, '书籍/整段.md', '字'.repeat(54000));
  writeVaultFile(env.vaultDir, '书籍/长笔记.md', `## 笔记\n${'字'.repeat(54000)}`);
  const svc = makeService(env);
  const before = snapshotTree(env.vaultDir);
  const refuse = (p, code = 'INVALID_ARGUMENTS') => expectCode(svc.updateLibraryItem({id: '星空漫谈', ...p}), code, JSON.stringify(p));
  for (const p of [{body: 'x'}, {markdown: 'x'}, {title: 'x'}, {authors: 'x'}, {}, {stage: 'skimmed'}, {id: '普通文献', stage: 'done'}, {progress: 101}, {progress: NaN}, {progress: '50'}, {read: '2026-02-30'},
    {conclusion: ' \n'}, {conclusion: '一段\n\n两段'}, {conclusion: '## 摘要'}, {conclusion: '---\nstage: x\n---'}, {conclusion: '字'.repeat(2001)}, {notes: '## 摘要\n覆盖'}, {notes: '```\n没关'}, {notes: ''}, {notes_mode: 'replace'},
    {projects: {add: ['实验设计'], remove: ['实验设计']}}]) await refuse(p);
  // The "first paragraph" would be the rest of the book: a code block that is never closed, or one endless paragraph
  for (const p of [{id: '没关'}, {id: '没关', conclusion_mode: 'replace'}, {id: '没关', conclusion: undefined, notes: 'x'}, {id: '整段', conclusion_mode: 'replace'}, {id: '长笔记', conclusion: undefined, notes: 'x', notes_mode: 'replace'}]) await refuse({conclusion: '结论。', ...p}, 'INVALID_OPERATION');
  await refuse({id: '没有这本书', stage: 'done'}, 'NOT_FOUND');
  await refuse({stage: 'done', projects: {add: ['没有这个项目']}}, 'NOT_FOUND');
  await refuse({id: '任务/主任务.md', stage: 'done'}, 'DIRECTORY_NOT_ALLOWED');
  await refuse({id: '../外面.md', stage: 'done'}, 'PATH_ESCAPE_DENIED');
  await refuse({id: '.obsidian/app.json', stage: 'done'}, 'SYSTEM_DIR_DENIED');
  assert.deepEqual(snapshotTree(env.vaultDir), before);
});

await check('项目关联：文献两边一起改，书籍只改自己；没有对应笔记的链接、注释和引号原样', async env => {
  writeVaultFile(env.vaultDir, BOOK, LONG_BOOK);
  writeVaultFile(env.vaultDir, '项目/新项目.md', '---\nstatus: active\n---\n说明。\n');
  writeVaultFile(env.vaultDir, '书籍/另一本.md', '---\nprojects: "[[新项目]]"\n# 注释\ntags: [a,  b]\n---\n');
  // smith2024 is linked here by its title, as older versions wrote it
  writeVaultFile(env.vaultDir, '项目/旧写法.md', "---\nstatus: active\nliterature:\n  - '[[Deep Sea Navigation]]'\n  - 纯文本书目 # 保留\n---\n");
  const svc = makeService(env, ['--zotero-folders', 'Zotero']);
  const file = rel => readVaultFile(env.vaultDir, rel);
  const start = snapshotTree(env.vaultDir);

  const b = await svc.updateLibraryItem({id: '星空漫谈', projects: {add: ['新项目'], remove: ['实验设计']}});
  assert.deepEqual([b.affectedPaths, b.projects.added, b.projects.removed], [[BOOK], ['项目/新项目.md'], ['项目/实验设计.md']]);
  assert.equal(file(BOOK), LONG_BOOK.replace("  - '[[实验设计]]' # 行内注释\r\n  - '[[不存在的项目]]'\r\n", "  - '[[不存在的项目]]'\r\n  - '[[新项目]]'\r\n"));

  const [litBefore, projBefore] = [file('文献/普通文献.md'), file('项目/实验设计.md')];
  const l = await svc.updateLibraryItem({id: '普通文献', projects: {remove: ['实验设计'], add: ['新项目']}});
  assert.deepEqual(l.affectedPaths.sort(), ['文献/普通文献.md', '项目/实验设计.md', '项目/新项目.md'].sort());
  assert.equal(file('文献/普通文献.md'), litBefore.replace('  - "[[实验设计]]"\r\n  - "[[不存在的项目]]"\r\n', '  - "[[不存在的项目]]"\r\n  - "[[新项目]]"\r\n'));
  assert.equal(file('项目/实验设计.md'), projBefore.replace('  - "[[普通文献]]"\r\n', ''));
  assert.match(file('项目/新项目.md'), /^literature:\n {2}- "\[\[普通文献\]\]"$/m);

  // Zotero: the link is the file name (the citekey), and a link written with the title counts as the same one
  await svc.updateLibraryItem({id: 'Deep Sea Navigation', projects: {add: ['新项目', '旧写法']}});
  assert.match(file('项目/新项目.md'), /\[\[smith2024\]\]/);
  assert.ok(!file('项目/旧写法.md').includes('smith2024'));
  assert.deepEqual((await svc.updateLibraryItem({id: 'smith2024', projects: {add: ['旧写法']}})).affectedPaths, []);
  await svc.updateLibraryItem({id: 'smith2024', projects: {remove: ['新项目', '旧写法']}});
  assert.equal(file('项目/旧写法.md'), '---\nstatus: active\nliterature:\n  - 纯文本书目 # 保留\n---\n');
  // A list that ends up empty goes away as a whole, also when it comes first
  await svc.updateLibraryItem({id: '另一本', projects: {remove: ['新项目']}});
  assert.equal(file('书籍/另一本.md'), '---\n# 注释\ntags: [a,  b]\n---\n');
  // Comment lines stay when the property below them goes; a # line inside a block of text is not a comment
  const noted = "---\n# 顶部说明\n\nfavorite: true\nabstract: |\n  第一行\n  # 不是注释\n# 读完\nread: |\n  2026\n  # 也不是注释\ntags: [a,  b]\nstage: want\n# 尾注\n---\n";
  writeVaultFile(env.vaultDir, '书籍/另一本.md', noted);
  await svc.updateLibraryItem({id: '另一本', favorite: false, read: null, stage: 'reading'});
  assert.equal(file('书籍/另一本.md'), noted.replace('favorite: true\n', '').replace('read: |\n  2026\n  # 也不是注释\n', '').replace('want', 'reading'));
  writeVaultFile(env.vaultDir, '书籍/另一本.md', '---\n# 顶部说明\nfavorite: true\n---\n');
  await svc.updateLibraryItem({id: '另一本', favorite: false});
  assert.equal(file('书籍/另一本.md'), '---\n# 顶部说明\n---\n');
  // Every comment stays once when keys are changed, deleted and added in one call; the # line of a text block in a list goes with the list
  const mixed = '---\n# 顶部说明\nkeywords:\n  - |\n    词\n    # 正文\n  # 列表尾\n# 阶段\nstage: want # 行内\n# 收藏\nfavorite: true\n---\n';
  for (const [keywords, left] of [[['新'], 'keywords:\n  - 新\n  '], [[], '']]) {
    writeVaultFile(env.vaultDir, '书籍/另一本.md', mixed);
    await svc.updateLibraryItem({id: '另一本', keywords, favorite: false, progress: 5});
    assert.equal(file('书籍/另一本.md'), `---\n# 顶部说明\n${left}# 列表尾\n# 阶段\nstage: want # 行内\n# 收藏\nprogress: 5\n---\n`);
  }
  // Adding again restores the missing side only (a Zotero re-import may drop the property in the literature note)
  writeVaultFile(env.vaultDir, '项目/新项目.md', '---\nstatus: active\nliterature:\n  - "[[smith2024]]"\n---\n');
  assert.deepEqual((await svc.updateLibraryItem({id: 'smith2024', projects: {add: ['新项目']}})).affectedPaths, ['Zotero/smith2024.md']);

  assert.ok(!Object.keys(start).some(f => /\bbooks:/.test(file(f))), 'no books key in any project');
  assert.deepEqual(Object.keys(snapshotTree(env.vaultDir)), Object.keys(start), 'nothing created, renamed or removed');
});

await check('Zotero：导入的属性、摘要、标注和模板标记原样留着，只写自己的属性、结论和笔记', async env => {
  const rel = 'Zotero/smith2024.md';
  writeVaultFile(env.vaultDir, rel, ZOTERO);
  const svc = makeService(env, ['--zotero-folders', 'Zotero']);
  const now = () => readVaultFile(env.vaultDir, rel);
  const o = await svc.getLibraryItem({id: 'smith2024'});
  assert.deepEqual([o.conclusion, o.notes, (await svc.getLibraryItem({id: 'smith2024', section: 'Annotations'})).truncated], ['', '手写笔记。', false]);
  // The first paragraph is the template's, so even "replace" goes in front of it; notes stay inside the persist markers
  await svc.updateLibraryItem({id: 'smith2024', stage: 'skimmed', conclusion: '我的结论。', conclusion_mode: 'replace', notes: '补一条。'});
  const want = ZOTERO.replace('  - "[[保留未知项目]]"\n', '  - "[[保留未知项目]]"\nstage: skimmed\n').replace('---\n> [!info]', '---\n我的结论。\n\n> [!info]').replace('手写笔记。', '手写笔记。\n\n补一条。');
  assert.equal(now(), want);
  await svc.updateLibraryItem({id: 'smith2024', conclusion: '改过的结论。', conclusion_mode: 'replace', notes: '重写。', notes_mode: 'replace'});
  assert.equal(now(), want.replace('我的结论。', '改过的结论。').replace('手写笔记。\n\n补一条。', '重写。'));
  const kept = snapshotTree(env.vaultDir);
  // A template heading in the notes would hide them from the next read
  for (const p of [{conclusion: '> 引用'}, {conclusion: 'Abstract: x'}, {notes: '%% end notes %%'}, {notes: '### Annotations\n- 假标注'}, {notes: '想法\n#### **摘要**\nx'}]) await expectCode(svc.updateLibraryItem({id: 'smith2024', ...p}), 'INVALID_ARGUMENTS', JSON.stringify(p));
  assert.deepEqual(snapshotTree(env.vaultDir), kept);

  // Text the template puts under ## 笔记, a citation as first paragraph, and "# Annotations" open to the end of the note
  const head = ZOTERO.split('> [!info]')[0];
  for (const mine of ['[p. 3](zotero://open-pdf/library/items/ABCD1234)', '%%\n模板\n%%\n我的', '我的 %% 模板 %%']) {
    writeVaultFile(env.vaultDir, rel, `${head}## 笔记\n${mine}\n`);
    await expectCode(svc.updateLibraryItem({id: 'smith2024', notes: 'x', notes_mode: 'replace'}), 'INVALID_OPERATION', mine);
  }
  for (const top of ['Smith, J. (2024). Deep Sea Navigation.', '```dataview\nTABLE x\n\n```', '![[cover.png]]', '图\n![](cover.png)']) {
    writeVaultFile(env.vaultDir, rel, `${head}${top}\n\n## Abstract\nx\n`);
    await svc.updateLibraryItem({id: 'smith2024', conclusion: '**核心结论**：第一版。'});
    await svc.updateLibraryItem({id: 'smith2024', conclusion: '结论。', conclusion_mode: 'replace'});
    assert.equal(now(), `${head}结论。\n\n${top}\n\n## Abstract\nx\n`);
  }
  writeVaultFile(env.vaultDir, rel, `${head}# Annotations\n- "Only highlight"\n`);
  await svc.updateLibraryItem({id: 'smith2024', notes: '笔记。'});
  assert.equal(now(), `${head}## 笔记\n笔记。\n\n# Annotations\n- "Only highlight"\n`);
});

await check('保护：askRead 的读写都拒绝、不列出，受保护的项目名不返回；任一目标 noWrite 就全都不写', async env => {
  const book = '---\nstage: want\nprojects:\n  - "[[项目/私密/暗号项目]]"\n  - "[[实验设计]]"\n---\n';
  writeVaultFile(env.vaultDir, '书籍/公开书.md', book);
  writeVaultFile(env.vaultDir, '书籍/私密/暗号书.md', '---\nstage: want\n---\n暗号正文\n');
  writeVaultFile(env.vaultDir, '项目/私密/暗号项目.md', '---\nstatus: active\n---\n');
  setPolicy(env, {askRead: [...DEFAULT_ASK_READ, '书籍/私密/', '项目/私密/', '文献/文献二.md'], noWrite: [...DEFAULT_NO_WRITE, '项目/实验设计.md']});
  const svc = makeService(env);
  const list = await svc.listLibrary({});
  assert.deepEqual(list.items.map(x => x.title).sort(), ['公开书', '普通文献'].sort());
  assert.ok(!JSON.stringify(list).includes('暗号'));
  const open = list.items.find(x => x.kind === 'book');
  assert.deepEqual([open.projects, open.projects_redacted_count], [['实验设计'], 1]);
  const before = snapshotTree(env.vaultDir);
  for (const id of ['书籍/私密/暗号书.md', '文献二', '文献/文献二.md']) {
    await expectCode(svc.getLibraryItem({id}), 'POLICY_ASK_READ_DENIED', id);
    await expectCode(svc.updateLibraryItem({id, stage: 'inbox'}), 'POLICY_ASK_READ_DENIED', id);
  }
  await expectCode(svc.getLibraryItem({id: '暗号书'}), 'NOT_FOUND');
  // The project may not be written, so the literature note is not written either
  await expectCode(svc.updateLibraryItem({id: '普通文献', stage: 'skimmed', notes: 'x', projects: {remove: ['实验设计']}}), 'POLICY_NO_WRITE_DENIED');
  assert.deepEqual(snapshotTree(env.vaultDir), before);
  await svc.updateLibraryItem({id: '公开书', projects: {remove: ['实验设计']}});
  assert.equal(readVaultFile(env.vaultDir, '书籍/公开书.md'), book.replace('  - "[[实验设计]]"\n', ''));
  assert.equal((await makeService(env, ['--allow-ask-read-paths', '书籍/私密/']).getLibraryItem({id: '暗号书'})).conclusion, '暗号正文');
  await expectCode(makeService(env, ['--read-only']).updateLibraryItem({id: '公开书', favorite: true}), 'READ_ONLY_DENIED');
});

await check('写到一半出错、别处同时改动或删掉：不丢别人的字，重试后完整，撤销后逐字节还原', async env => {
  writeVaultFile(env.vaultDir, '项目/新项目.md', '---\nstatus: active\n---\n说明。');
  const abs = rel => path.join(env.vaultDir, ...rel.split('/'));
  const start = snapshotTree(env.vaultDir);
  const call = {id: '普通文献', notes: '新笔记。', projects: {add: ['新项目']}};
  let writes = 0;
  const broken = makeService(env, [], {writeFileSync: (file, data) => {
    if (++writes === 2) throw Object.assign(new Error('disk full'), {code: 'ENOSPC'});
    fs.writeFileSync(file, data);
  }});
  await expectCode(broken.updateLibraryItem(call), 'IO_ERROR');
  const retry = await makeService(env).updateLibraryItem({id: '普通文献', projects: {add: ['新项目']}});
  assert.deepEqual(retry.affectedPaths, ['项目/新项目.md'], 'only the missing side is written');
  restoreFromUndo(env);
  assert.deepEqual(snapshotTree(env.vaultDir), start);

  let edited = false;
  const racing = makeService(env, [], {beforeCommitWrite: rel => {
    if (edited || rel !== '文献/普通文献.md') return;
    edited = true;
    fs.appendFileSync(abs(rel), '别处刚写的一行。\r\n');
  }});
  await racing.updateLibraryItem(call);
  const text = readVaultFile(env.vaultDir, '文献/普通文献.md');
  assert.ok(text.includes('别处刚写的一行。') && text.split('新笔记。').length === 2);
  // A project deleted right after the scan is not created again, and the literature note is left alone
  const {vault, service} = runtime(env);
  const scan = vault.refresh.bind(vault);
  vault.refresh = async () => { await scan(); fs.rmSync(abs('项目/新项目.md'), {force: true}); };
  await expectCode(service.updateLibraryItem({id: '文献二', projects: {add: ['新项目']}}), 'NOT_FOUND');
  assert.ok(!fs.existsSync(abs('项目/新项目.md')) && sha256File(abs('文献/文献二.md')) === start['文献/文献二.md']);
  const deleting = makeService(env, [], {beforeCommitWrite: rel => fs.rmSync(abs(rel), {force: true})});
  await expectCode(deleting.updateLibraryItem({id: '文献二', favorite: true}), 'NOT_FOUND');
  assert.ok(!fs.existsSync(abs('文献/文献二.md')));
});

done();
