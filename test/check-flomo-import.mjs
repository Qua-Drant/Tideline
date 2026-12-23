// 迁移脚本（tools/flomo-import.mjs）：报告、导入、再导入、越界。中断与撤销在 check-flomo-undo.mjs。
//   1. 报告不写仓库，输出里没有正文、首句、标签名和文件名；
//   2. 测试库标记、确认码、快照缺一不可，不满足时仓库一个字节都不变；
//   3. 原有文件逐字节不变（配置只多名单那一项），名单生效之后才写第一个文件，对账一致；
//   4. 重复导入、增量、挪走、删掉、同一秒多条、疑似在 flomo 改过；
//   5. 条数怎么来的、仓库里有重复副本时的提醒、自动断开的段落在哪几条；
//   6. 名单的各种写法；符号链接与联接点、放在仓库里的状态 / 明细 / 快照 / 导出包都拒绝。
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import YAML from 'yaml';
import {sandboxFiles} from '../tools/sandbox-spec.mjs';
import {askReadEffective, CONFIG, planAskRead, removeAskRead} from '../tools/flomo/ask-read.mjs';
import {TMP} from '../tools/flomo/files.mjs';
import {makeSnapshot, openVault, plan, readExport, report, run, saveReport, undo} from '../tools/flomo/migrate.mjs';
import {A, at, B, C, counts, D, E, fresh, good, html, makeVault, MEDIA, memo, notesIn, put, refuses, SECRET, testRun, tree, using, zipOf} from './flomo-vault.mjs';

{ // 1. 报告
  const v = makeVault(), input = zipOf([A, B, C, D]), before = tree(v.root);
  const text = await using(input, v, data => report(data, plan(v, data)).join('\n')); assert.deepEqual(tree(v.root), before); for (const s of SECRET) assert(!text.includes(s), `报告里有 ${s}：\n${text}`);
  for (const part of ['笔记：4 条，全部解析出来；导出文件自己写的条数：没有读到', '时间：2022-01-02 03:04:05 到 2023-03-12 02:30:07；和别的笔记同一秒的 2 条', '  2022  3\n', '  2023  1\n', '2022-01  2', '2022-02  1', '2023-03  1', '标签：1 个，带标签的 1 条，用了 1 次', '没有文字的 1 条，其中附件也没有的 0 条', '有列表的 0 条，有加粗的 0 条，有高亮的 0 条，有网址的 0 条', '指向别的 flomo 笔记的链接：0 处', '图片 2（png 2），音频 1，其他 0；缺失 0', '新导入：4']) assert(text.includes(part), `${part}\n${text}`);
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../tools/flomo-import.mjs', import.meta.url)), ...args, '--state', v.stateDir], {encoding: 'utf8'}), out = cli('report', '--export', input, '--vault', v.root), details = fresh('明细');
  assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /确认码：[0-9a-f]{12}/); assert.match(out.stdout, /自定义代理自己读文件时，“读取前先问”不一定拦得住/); for (const s of [...SECRET, path.basename(input)]) assert(!(out.stdout + out.stderr).includes(s));
  assert.equal(cli('report', '--export', input, '--vault', v.root, '--details', details).status, 0); assert(fs.readFileSync(path.join(details, fs.readdirSync(details)[0]), 'utf8').includes('机密首句甲')); assert.deepEqual(tree(v.root), before);
  const broken = cli('import', '--export', input, '--vault', v.root); assert.equal(broken.status, 1); for (const s of SECRET) assert(!(broken.stdout + broken.stderr).includes(s)); assert.deepEqual(tree(v.root), before);
  // 条数核对：使用者填的、页面自己写的；认不准的那条说出次序和时间
  const right = cli('report', '--export', input, '--vault', v.root, '--expect-count', '4'), wrong = cli('report', '--export', input, '--vault', v.root, '--expect-count', '5'); assert.equal(right.status, 0); assert.equal(wrong.status, 1); assert.match(wrong.stdout, /你填的条数是 5，导出文件里有 4 条/); assert(!wrong.stdout.includes('确认码')); assert.equal(cli('report', '--export', input, '--expect-count', '5').status, 1); assert.match(cli('report', '--export', input, '--expect-count', '四').stderr, /要填一个数字/);
  const t = makeVault({test: true}), said = fresh('自报'); put(said, 'a.html', html([A, B]).replace('机密用户', '机密用户 导出 3 条 MEMO')); put(said, 'file/a.png', 'AAA'); await refuses(t, () => testRun(t, said), /自己写着 3 条，实际有 2 条/); await refuses(t, async () => { const d = readExport(input, t, {expect: 5}); try { await run(t, d, {mode: 'test'}); } finally { d.source.close(); } }, /你填的条数是 5/);
  const odd = cli('report', '--export', zipOf([A, memo('2022-05-06 07:08:09', '<p>机密</div><div class="files"></div></div>机密正文</p>')])); assert.equal(odd.status, 1); assert.match(odd.stderr, /第 2 条（2022-05-06 07:08:09）：正文到哪里结束认不准/); for (const s of SECRET) assert(!(odd.stdout + odd.stderr).includes(s));
  console.log('✓ 报告：仓库一个字节都没写，终端里没有正文、首句、标签名和文件名；明细只在指定目录里');
}
{ // 2. 三道门
  const v = makeVault(), input = zipOf([A, C]), snap = fresh('快照'), go = more => using(input, v, d => run(v, d, {mode: 'formal', ...more})), ask = (x = input) => using(x, v, d => { const p = plan(v, d); saveReport(v, p); return p.code; });
  await refuses(v, () => testRun(v, input), /不是测试库/); await refuses(v, () => go({}), /要带上最近一次报告/); const code = await ask(); await refuses(v, () => go({confirm: 'x'.repeat(12), snapshot: snap}), /确认码不对/); await refuses(v, () => go({confirm: code}), /快照/); await refuses(v, () => go({confirm: code, snapshot: snap}), /找不到快照/);
  makeSnapshot(v, snap); const file = at(v.root, '任务/新加的.md'); fs.writeFileSync(file, 'x'); await refuses(v, () => go({confirm: code, snapshot: snap}), /确认码不对/); const code2 = await ask(); await refuses(v, () => go({confirm: code2, snapshot: snap}), /有 1 处不同/); fs.rmSync(file);
  const other = await ask(zipOf([A])); await refuses(v, () => go({confirm: other, snapshot: snap}), /确认码不对/); await refuses(v, () => go({confirm: code, snapshot: snap}), /确认码不对/); // 不是最近一次报告的
  put(snap, '附件/图.png', 'x'); const last = await ask(); await refuses(v, () => go({confirm: last, snapshot: snap}), /有 1 处不同/); fs.copyFileSync(at(v.root, '附件/图.png'), at(snap, '附件/图.png')); good(await go({confirm: last, snapshot: snap})); assert.equal(notesIn(v).length, 2);
  console.log('✓ 测试库标记、最近一次报告的确认码、和仓库一致的快照，缺一个都不写');
}
{ // 3. 导入
  const v = makeVault({test: true}), before = tree(v.root), order = [], r = good(await testRun(v, zipOf([A, B, C, D]), {hooks: {step(k) { order.push(k); if (k === 'file' || k === 'note') assert(askReadEffective(v.root, fs.readFileSync(at(v.root, CONFIG), 'utf8'), '.obsidian'), '名单还没生效就开始写'); }}})), after = tree(v.root);
  assert.equal(order[0], 'config'); assert.equal(r.wrote, 4); for (const [k, x] of Object.entries(before)) if (k !== CONFIG) assert.equal(after[k], x, `${k} 变了`);
  const cfg = [before, after].map(t => Buffer.from(t[CONFIG], 'base64').toString()), list = YAML.parse(cfg[1].split('---')[1]).ai.askRead; assert.deepEqual(list, ['日记/', '人物/', '想法/flomo/']); assert.equal(cfg[1].replace('ai:\n  askRead:\n    - 日记/\n    - 人物/\n    - 想法/flomo/\n', ''), cfg[0]);
  assert.deepEqual(Object.keys(after).filter(k => !(k in before)).filter(k => !k.startsWith('想法/flomo/')), []); assert.deepEqual(notesIn(v), ['想法/flomo/2022/2022-01-02 030405 同一秒的另一条.md', '想法/flomo/2022/2022-01-02 030405 机密首句甲.md', '想法/flomo/2022/2022-02-03 040506 机密首句乙 原有想法.md', '想法/flomo/2023/2023-03-12 023007.md'].sort()); assert.equal(Object.keys(after).filter(k => k.startsWith('想法/flomo/附件/') && !k.endsWith('/')).length, 3);
  // 从解压后的文件夹导入，结果一样
  const dir = fresh('文件夹'); put(dir, 'flomo/x.html', html([A, B, C, D])); for (const [k, x] of Object.entries(MEDIA)) put(dir, 'flomo/' + k, x); const w = makeVault({test: true}); good(await testRun(w, dir)); assert.deepEqual(tree(w.root), after);
  console.log('✓ 导入：原有文件逐字节不变，配置只多名单那一项，名单先生效，对账一致；ZIP 与文件夹结果相同');

  // 4. 再导入
  assert.deepEqual(counts(good(await testRun(v, zipOf([A, B, C, D])))), {present: 4}); assert.deepEqual(tree(v.root), after, '重复导入写了东西');
  const more = good(await testRun(v, zipOf([A, B, C, D, E]))); assert.equal(more.wrote, 1); assert.deepEqual(counts(more), {present: 4, new: 1});
  fs.mkdirSync(at(v.root, '归档')); fs.renameSync(at(v.root, '想法/flomo/2023/2023-03-12 023007.md'), at(v.root, '归档/改名.md')); fs.rmSync(at(v.root, '想法/flomo/2022/2022-02-03 040506 机密首句乙 原有想法.md'));
  const third = good(await testRun(v, zipOf([A, B, C, D, E]))); assert.equal(third.wrote, 0); assert.deepEqual(counts(third), {present: 4, deleted: 1});
  const A2 = memo(A.time, '<p>在 flomo 里改过的甲</p>'), F = memo('2024-01-01 00:00:00', '<p>新的</p>'), edited = good(await testRun(v, zipOf([A2, B, C, D, E, F, F]))); assert.equal(edited.wrote, 1); assert.deepEqual(counts(edited), {edited: 1, present: 3, deleted: 1, new: 1, duplicate: 1});
  const G = memo('2024-02-01 00:00:00', '<p>缺图</p>', '<img src="file/没有.png">'), H = memo('2024-02-02 00:00:00', '<p>越界</p>', '<img src="../../x.png">'); assert.deepEqual(counts(good(await testRun(v, zipOf([A, B, C, D, E, F, G, H])))), {present: 5, deleted: 1, missing: 2}); const allowed = good(await testRun(v, zipOf([A, B, C, D, E, F, G, H]), {allowMissing: true})); assert.equal(allowed.wrote, 2);
  { const w2 = makeVault({test: true}), twins = [memo('2024-03-01 08:00:00', '<p>一样的话</p>'), memo('2024-03-02 08:00:00', '<p>一样的话</p>')]; assert.equal(good(await testRun(w2, zipOf(twins))).wrote, 2); assert.deepEqual(counts(good(await testRun(w2, zipOf(twins)))), {present: 2}); assert.equal(notesIn(w2).length, 2); } // 正文相同、时间不同
  console.log('✓ 再导入：同一份零新增，增量只加新的；挪走算导入过，删掉的不补回，疑似改过和缺附件的单列');
}
{ // 5. 条数的说明与提醒
  const v = makeVault({test: true}), F = memo('2024-01-01 00:00:00', '<p>新的</p>'), P = memo('2024-01-02 00:00:00', '<p>机密首句丙<p>机密正文<p>机密正文</p>'), cli = (command, input) => { const r = spawnSync(process.execPath, [fileURLToPath(new URL('../tools/flomo-import.mjs', import.meta.url)), command, '--export', input, '--vault', v.root, '--state', v.stateDir], {encoding: 'utf8'}); assert.equal(r.status, 0, r.stdout + r.stderr); for (const s of SECRET) assert(!r.stdout.includes(s), s); return r.stdout; };
  good(await testRun(v, zipOf([A, B, C]))); fs.rmSync(at(v.root, '想法/flomo/2022/2022-02-03 040506 机密首句乙 原有想法.md')); const all = zipOf([A, B, C, F, F, P]), text = cli('report', all);
  for (const part of ['其中完全相同的重复 1 条，只导入一次，所以不同的笔记是 5 条', '导出 6 条 = 已经导入过 2 + 导入后被你删掉 1 + 新导入 2 + 导出里完全相同的重复 1', '自动断开（写得太乱分不清、当文字留下的也算）：2 处', '  第 6 条（2024-01-02 00:00:00）：2 处\n']) assert(text.includes(part), `${part}\n${text}`); assert(!text.includes('不止一份'));
  assert.match(cli('test-import', all), /写了 2 条笔记\n导出 6 条 = 已经导入过 2 \+ 导入后被你删掉 1 \+ 新导入 2 \+ 导出里完全相同的重复 1\n/);
  // 同步留下的冲突副本：提醒几份，不影响导入
  const a = at(v.root, '想法/flomo/2022/2022-01-02 030405 机密首句甲.md'); fs.copyFileSync(a, a.replace('.md', ' (冲突).md')); fs.copyFileSync(a, at(v.root, '想法/副本.md')); for (const out of [cli('report', all), cli('test-import', all)]) assert.match(out, /提醒：仓库里有 1 条导入的笔记不止一份.*\n {2}2022-01-02 03:04:05 {2}[0-9a-f]{8}：3 份\n/); assert.match(cli('report', zipOf([A])), /自动断开（写得太乱分不清、当文字留下的也算）：0 处\n/);
  console.log('✓ 条数说明：每一条都有归类，加起来等于导出的条数；重复副本给出份数；自动断开的段落指到第几条、什么时间');
}
{ // 6. 名单写法与越界
  const base = sandboxFiles()[CONFIG], end = base.indexOf('\n---', 4) + 1, forms = {没有ai: base, 块列表: base.slice(0, end) + 'ai:\n  askRead:\n    - 日记/ # 注释\n    - "人物/"\n  noWrite:\n    - 归档/\n' + base.slice(end), 行内列表: base.slice(0, end) + 'ai:\n  askRead: [日记/, "人物/"] # 注释\n' + base.slice(end), 空的行内列表: base.slice(0, end) + 'ai: \n  askRead: []\n' + base.slice(end), 末尾逗号: base.slice(0, end) + 'ai:\n  askRead: [\n    日记/,\n  ]\n' + base.slice(end), 没有askRead: base.slice(0, end) + 'ai:\n    noWrite: [归档/]\n' + base.slice(end), 缩进与键平齐: base.slice(0, end) + 'ai:\n  askRead:\n  - 日记/\n' + base.slice(end)};
  for (const [name, text0] of Object.entries(forms)) for (const text of [text0, text0.replace(/\n/g, '\r\n')]) { const v = makeVault({test: true, edit: () => text}), {next, ...edit} = planAskRead(text, '.obsidian'); assert.equal(next.length, text.length + edit.insert.length); assert.equal(removeAskRead(next, edit), text, name); const before = tree(v.root); good(await testRun(v, zipOf([A]))); assert.equal(fs.readFileSync(at(v.root, CONFIG), 'utf8'), next, name); await undo(v); assert.deepEqual(tree(v.root), before, name); }
  { const v = makeVault({test: true, edit: () => forms.块列表.replace('    - "人物/"', '    - 想法/')}), before = fs.readFileSync(at(v.root, CONFIG)); good(await testRun(v, zipOf([A]))); assert.deepEqual(fs.readFileSync(at(v.root, CONFIG)), before, '上级已经在名单里时不该再加'); const r = await undo(v); assert.equal(r.list, '不是脚本加的，没有动'); assert.deepEqual(fs.readFileSync(at(v.root, CONFIG)), before); }
  { const v = makeVault({test: true}); good(await testRun(v, zipOf([A]))); const f = at(v.root, CONFIG); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('effortScaleHours: 2', 'effortScaleHours: 12')); assert.equal((await undo(v)).list, '已经去掉'); assert.equal(fs.readFileSync(f, 'utf8'), base.replace('effortScaleHours: 2', 'effortScaleHours: 12')); } // 之后改过别的设置
  for (const [name, text] of Object.entries({askRead是一个字符串: base.slice(0, end) + 'ai:\n  askRead: 日记/\n' + base.slice(end), ai是行内: base.slice(0, end) + 'ai: {askRead: [日记/]}\n' + base.slice(end), 语法错误: base.slice(0, end) + 'ai: [\n' + base.slice(end), 没有属性块: '正文\n'})) { const v = makeVault({test: true, edit: () => text}); await refuses(v, () => testRun(v, zipOf([A])), /./, name); }
  { const v = makeVault({test: true}); fs.rmSync(at(v.root, CONFIG)); await refuses(v, () => testRun(v, zipOf([A])), /没有“潮线\/配置\.md”/); }

  const link = (target, p) => fs.symlinkSync(target, p, 'junction');
  for (const rel of ['想法/flomo', '想法/flomo/附件', '想法/flomo/2022', TMP]) { const v = makeVault({test: true}), out = fresh('外面'); fs.mkdirSync(out); fs.mkdirSync(path.dirname(at(v.root, rel)), {recursive: true}); link(out, at(v.root, rel)); await assert.rejects(testRun(v, zipOf([A])), /符号链接或联接点/, rel); assert.deepEqual(fs.readdirSync(out), [], '写到联接点外面去了'); }
  { const v = makeVault({test: true}), out = fresh('外面'); fs.renameSync(at(v.root, '潮线'), out); link(out, at(v.root, '潮线')); const before = tree(out); await assert.rejects(testRun(v, zipOf([A])), /符号链接或联接点/); assert.deepEqual(tree(out), before, '写到联接点外面的配置去了'); }
  { const v = makeVault({test: true}), out = fresh('外面'), dir = at(v.root, '想法/flomo/附件'); good(await testRun(v, zipOf([A]))); fs.renameSync(dir, out); link(out, dir); const before = tree(out); assert.equal((await undo(v)).attachments.length, 0); assert.deepEqual(tree(out), before, '撤销移走了联接点外面的文件'); }
  { const v = makeVault({test: true}), dir = fresh('文件夹'), out = fresh('外面'); put(out, 'a.png', 'x'); put(dir, 'x.html', html([A])); link(out, path.join(dir, 'file')); await refuses(v, () => testRun(v, dir), /符号链接/); const l = fresh('联接'); link(dir, l); await refuses(v, () => testRun(v, l), /符号链接/); }
  { const v = makeVault({test: true}); for (const s of [v.root, at(v.root, '状态'), path.dirname(v.root)]) assert.throws(() => openVault(v.root, {state: s}), /仓库外面/); const inner = at(v.root, 'x.zip'); fs.copyFileSync(zipOf([A]), inner); await refuses(v, () => testRun(v, inner), /仓库外面/); assert.throws(() => makeSnapshot(v, at(v.root, '快照')), /仓库外面/); const l = fresh('绕回'); link(v.root, l); assert.throws(() => makeSnapshot(v, path.join(l, '快照')), /仓库外面/); assert.throws(() => openVault(v.root, {state: path.join(l, '状态')}), /仓库外面/); }
  { const v = makeVault({test: true}); good(await testRun(v, zipOf([A]))); const lost = openVault(v.root, {state: fresh('新状态')}); await refuses(lost, () => testRun(lost, zipOf([A, E])), /没有导入记录/); }
  { const v = makeVault({test: true}); put(v.root, '想法/flomo/2022/2022-01-02 030405 机密首句甲.MD', '自己的'); good(await testRun(v, zipOf([A]))); assert.equal(fs.readFileSync(at(v.root, '想法/flomo/2022/2022-01-02 030405 机密首句甲.MD'), 'utf8'), '自己的'); assert(fs.existsSync(at(v.root, '想法/flomo/2022/2022-01-02 030405 机密首句甲 2.md'))); }
  for (const [name, bad] of Object.entries({藏在注释里: [A, {html: '<!-- <div class="memo"></div> -->'}], 没有笔记: []})) { const v = makeVault({test: true}); await refuses(v, () => testRun(v, zipOf(bad)), /没有导入|没有找到/, name); }
  // 同一个仓库同时只跑一个：锁的主人还在就拒绝，已经不在的锁不挡路
  { const v = makeVault({test: true}), lock = path.join(v.stateDir, 'lock'); fs.mkdirSync(v.stateDir); fs.writeFileSync(lock, String(process.ppid)); await refuses(v, () => testRun(v, zipOf([A])), /另一个迁移命令正在处理/); assert(fs.existsSync(lock)); fs.writeFileSync(lock, String(spawnSync(process.execPath, ['-e', '']).pid)); good(await testRun(v, zipOf([A]))); assert(!fs.existsSync(lock));
    // 空的、写坏了的锁算失效；真有命令在跑时，另一个进程仍然进不来
    for (const bad of ['', ' \n', '0', '-5', 'abc', '12abc', '1e3', '\0\0\0\0', '99999999999999']) { fs.writeFileSync(lock, bad); assert.equal(good(await testRun(v, zipOf([A]))).wrote, 0, JSON.stringify(bad)); assert(!fs.existsSync(lock)); }
    let tried = 0; good(await testRun(v, zipOf([A, B, C]), {hooks: {step() { if (tried++) return; assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid)); const before = tree(v.root), r = spawnSync(process.execPath, [fileURLToPath(new URL('../tools/flomo-import.mjs', import.meta.url)), 'undo', '--yes', '--vault', v.root, '--state', v.stateDir], {encoding: 'utf8'}); assert.equal(r.status, 1); assert.match(r.stderr, /另一个迁移命令正在处理/); assert.deepEqual(tree(v.root), before); }}})); assert(tried); assert.deepEqual(fs.readdirSync(v.stateDir).filter(f => f.startsWith('lock')), []); }
  // 没料到的错误：只说类型和代码位置，不带路径
  { const v = makeVault(), state = fresh('机密首句'), before = tree(v.root); fs.writeFileSync(state, ''); const r = spawnSync(process.execPath, [fileURLToPath(new URL('../tools/flomo-import.mjs', import.meta.url)), 'report', '--export', zipOf([A]), '--vault', v.root, '--state', state], {encoding: 'utf8'}); assert.equal(r.status, 1); assert.match(r.stderr, /^出错了，没有做完：E[A-Z]+（[\w-]+\.mjs:\d+）/); for (const x of [...SECRET, path.dirname(state)]) assert(!(r.stdout + r.stderr).includes(x)); assert.deepEqual(tree(v.root), before); }
  const code = ['tools/flomo-import.mjs', ...fs.readdirSync(new URL('../tools/flomo/', import.meta.url)).map(f => 'tools/flomo/' + f), ...fs.readdirSync(new URL('../src/import/', import.meta.url)).map(f => 'src/import/' + f)].map(f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8')).join('\n'); assert(!/\bfetch\(|node:(https?|net|tls|dgram|dns|http2)|XMLHttpRequest|WebSocket/.test(code), '迁移代码里有联网的写法'); assert(!/from 'node:/.test(fs.readdirSync(new URL('../src/import/', import.meta.url)).map(f => fs.readFileSync(new URL('../src/import/' + f, import.meta.url), 'utf8')).join('\n')), '解析模块用了 Node 模块');
  console.log('✓ 名单的各种写法都只多那一项；符号链接、联接点、仓库内的状态 / 快照 / 导出包、丢了记录、重名、占用中的锁、意外错误都按规矩处理');
}
