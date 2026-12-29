// 迁移脚本（tools/flomo-import.mjs）的中断与撤销：
//   1. 在每一步中断再重跑，结果和一次做完相同；
//   2. 全部撤销后整库逐字节相同；改过的、被链接的、转成任务的、挪走的留下，附件按引用；
//   3. 撤销在每一步中断：续撤或直接再导入，一条不漏；使用者自己删掉的仍不加回；跨盘移动也一样；
//   4. 文件夹换成联接点：外面的东西逐字节不变，空文件夹还在；想法/flomo/ 里还有文件就留着名单；
//   5. 导入后改过配置：没动“读取前先问”那一段就恢复原样，动过就只去掉 想法/flomo/ 这一项，认不准就不动。
// 各节互不相干，写盘又多，所以分到几个进程里跑，同时最多三个，连同这个进程一共四个。单跑一节：node test/check-flomo-undo.mjs 3
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import YAML from 'yaml';
import {askReadEffective, CONFIG} from '../tools/flomo/ask-read.mjs';
import {TMP} from '../tools/flomo/files.mjs';
import {makeSnapshot, plan, planUndo, run, saveReport, undo} from '../tools/flomo/migrate.mjs';
import {A, at, B, C, counts, D, E, fresh, good, makeVault, notesIn, put, refuses, testRun, tree, using, zipOf} from './flomo-vault.mjs';

const part = process.argv[2];
if (!part) {
  const parts = ['1', '2', '3', '3b', '4', '5'], left = [...parts.keys()], all = [], one = p => new Promise(done => { const c = spawn(process.execPath, [fileURLToPath(import.meta.url), p]); let out = ''; for (const s of [c.stdout, c.stderr]) s.setEncoding('utf8').on('data', x => { out += x; }); c.on('close', code => done({code, out})); });
  await Promise.all(Array.from({length: 3}, async () => { while (left.length) { const i = left.shift(); all[i] = await one(parts[i]); } }));
  process.stdout.write(all.map(x => x.out).join('')); process.exit(all.some(x => x.code !== 0) ? 1 : 0);
}
const CLEAN = (() => { const m = new Map(); return async () => { if (!m.size) { const v = makeVault({test: true}); m.set('before', tree(v.root)); good(await testRun(v, zipOf([A, B, C, D]))); m.set('after', tree(v.root)); } return m; }; })();
if (part === '1') { // 每一步中断
  const want = (await CLEAN()).get('after'), total = []; { const v = makeVault({test: true}); await testRun(v, zipOf([A, B, C, D]), {hooks: {step: k => total.push(k)}}); }
  for (let n = 0; n < total.length; n++) { const v = makeVault({test: true}); let k = 0; await assert.rejects(testRun(v, zipOf([A, B, C, D]), {hooks: {step() { if (k++ === n) throw new Error('模拟中断'); }}}), /模拟中断/);
    const half = tree(v.root); for (const [f, x] of Object.entries(half)) if (!f.startsWith(TMP) && f !== CONFIG) assert.equal(x, want[f], `中断后留下了不完整的 ${f}`);
    const r = good(await testRun(v, zipOf([A, B, C, D]))); assert.deepEqual(tree(v.root), want, `第 ${n} 步中断后重跑结果不同`); assert.equal((await testRun(v, zipOf([A, B, C, D]))).wrote, 0); assert(r); }
  { const v = makeVault({test: true}); let k = 0; await assert.rejects(testRun(v, zipOf([A, B, C, D]), {hooks: {step() { if (k++ === 8) throw new Error('模拟中断'); }}})); await refuses(v, () => testRun(v, zipOf([A, B])), /另一份导出包/); await undo(v); assert.deepEqual(tree(v.root), (await CLEAN()).get('before'), '半途撤销没有复原'); }
  { const v = makeVault(), snap = fresh('快照'); makeSnapshot(v, snap); const input = zipOf([A, B, C, D]), go = hooks => using(input, v, d => { const p = plan(v, d); saveReport(v, p); return run(v, d, {mode: 'formal', confirm: p.code, snapshot: snap, hooks}); }); let k = 0; await assert.rejects(go({step() { if (k++ === 8) throw new Error('模拟中断'); }})); good(await go()); assert.equal(notesIn(v).length, 4); } // 正式导入续写：原来的快照仍然有效
  console.log(`✓ 在全部 ${total.length} 个步骤上中断：没有半个文件，重跑后和一次做完逐字节相同；半途也能撤销`);
}
if (part === '2') { // 撤销
  const c = await CLEAN(), v = makeVault({test: true}); good(await testRun(v, zipOf([A, B, C, D]))); const seen = tree(v.root), p = planUndo(v); assert.deepEqual([p.move.length, p.keep.length, p.attachments.length], [4, 0, 3]); assert.deepEqual(tree(v.root), seen);
  const r = await undo(v); assert.deepEqual(tree(v.root), c.get('before'), '全部撤销后仓库和导入前不同'); assert.equal(Object.keys(tree(r.box)).filter(k => !k.endsWith('/')).length, 7, '应当是移到隔离目录，不是删除'); await assert.rejects(undo(v), /没有可以撤销/);
  assert.equal(good(await testRun(v, zipOf([A, B, C, D]))).wrote, 4, '撤销后可以重新导入'); assert.deepEqual(tree(v.root), c.get('after'));
  // 撤销做到一半中断
  let k = 0; await assert.rejects(undo(v, {hooks: {step() { if (k++ === 3) throw new Error('模拟中断'); }}})); await undo(v); assert.deepEqual(tree(v.root), c.get('before'));

  const w = makeVault({test: true}); good(await testRun(w, zipOf([A, B, C, D, E]))); const [n1, n2, n3, n4, n5] = ['2022/2022-01-02 030405 机密首句甲', '2022/2022-01-02 030405 同一秒的另一条', '2022/2022-02-03 040506 机密首句乙 原有想法', '2023/2023-03-12 023007', '2023/2023-05-01 000000 后来加的'].map(x => `想法/flomo/${x}.md`);
  fs.appendFileSync(at(w.root, n1), '补一句\n'); put(w.root, '项目/关联.md', '---\nstatus: active\nideas: ["[[2022-02-03 040506 机密首句乙 原有想法]]"]\n---\n'); fs.renameSync(at(w.root, n5), at(w.root, '想法/挪走.md'));
  const u = await undo(w); assert.deepEqual(u.keep.map(x => x.why).sort(), ['别的笔记里提到了它', '导入后改过（包括转成任务或项目）', '已经挪到别处或改了名'].sort()); assert(!fs.existsSync(at(w.root, n2)) && fs.existsSync(at(w.root, n1)) && fs.existsSync(at(w.root, n3)) && !fs.existsSync(at(w.root, n4)) && fs.existsSync(at(w.root, '想法/挪走.md')));
  assert.equal(u.kept, 2, '还有笔记引用的附件被移走了'); assert.equal(u.attachments.length, 1); assert.equal(u.list, '留着：“想法/flomo/”里还有 4 个文件，清空后可以自己去掉'); assert(askReadEffective(w.root, fs.readFileSync(at(w.root, CONFIG), 'utf8'), '.obsidian'));
  const x = makeVault({test: true}); good(await testRun(x, zipOf([A, D]))); const conv = at(x.root, n4); fs.writeFileSync(conv, fs.readFileSync(conv, 'utf8').replace('flomo:', 'stage: adopted\nflomo:')); assert.match((await undo(x)).keep[0].why, /转成任务或项目/);
  // 两批共用一个附件
  const y = makeVault({test: true}), y0 = tree(y.root); good(await testRun(y, zipOf([A]))); good(await testRun(y, zipOf([A, B]))); const [first] = planUndo(y).state.batches; const u1 = await undo(y, {id: first.id}); assert.deepEqual([u1.move.length, u1.keep.length], [1, 0]); assert.equal(u1.attachments.length, 0); await undo(y); assert.deepEqual(tree(y.root), y0);
  console.log('✓ 撤销：全部撤销后整库逐字节相同；改过、被链接、转换过、挪走的留下并说明原因；附件按引用；中断可重跑');
}
const crash = n => { let k = 0; return {step() { if (k++ === n) throw new Error('模拟中断'); }}; }, undoAll = async v => { while (planUndoable(v)) await undo(v); }, planUndoable = v => { try { return planUndo(v); } catch { return null; } };
if (part[0] === '3') { // 撤销在每一步中断。3：续撤以后再导入；3b：不续撤，直接再导入，以及别的情况
  const c = await CLEAN(), input = zipOf([A, B, C, D]), before = c.get('before'), after = c.get('after'), steps = []; { const v = makeVault({test: true}); good(await testRun(v, input)); await undo(v, {hooks: {step: k => steps.push(k)}}); }
  const stopped = async n => { const v = makeVault({test: true}); good(await testRun(v, input)); await assert.rejects(undo(v, {hooks: crash(n)}), /模拟中断/); return v; }, back = async (v, n) => { const r = good(await testRun(v, input)), m = counts(r); assert.equal(m.deleted, undefined, `第 ${n} 步（${steps[n]}）中断后漏了笔记`); assert.equal((m.new ?? 0) + (m.present ?? 0), 4); assert.deepEqual(tree(v.root), after); return m; };
  if (part === '3') for (let n = 0; n < steps.length; n++) {
    const v = await stopped(n); await undo(v); assert.deepEqual(tree(v.root), before, `第 ${n} 步`); if (n % 2) fs.rmSync(at(v.stateDir, 'quarantine'), {recursive: true}); /* 续撤时已经补记，之后清掉隔离目录也不影响 */ assert.equal((await back(v, n)).new, 4); await undoAll(v); assert.deepEqual(tree(v.root), before, `第 ${n} 步之后再撤销`);
  }
  else {
  for (let n = 0; n < steps.length; n++) { const w = await stopped(n); await back(w, n); await undoAll(w); assert.deepEqual(tree(w.root), before, `第 ${n} 步，没有续撤`); }
  // 导入做到一半、撤销也做到一半，再接着导入
  for (let n = 0; n < 6; n++) { const v = makeVault({test: true}); await assert.rejects(testRun(v, input, {hooks: crash(13)}), /模拟中断/); await assert.rejects(undo(v, {hooks: crash(n)}), /模拟中断/); await back(v, n); fs.rmSync(at(v.root, notesIn(v)[0])); assert.equal(counts(good(await testRun(v, input))).deleted, 1, '续写之后自己删掉的又加回来了'); }
  // 使用者自己删掉的：中断、续撤之后仍不加回
  for (const n of [0, 1, 3, steps.length - 3]) { const v = makeVault({test: true}); good(await testRun(v, input)); const own = notesIn(v)[3]; fs.rmSync(at(v.root, own)); await assert.rejects(undo(v, {hooks: crash(n)}), /模拟中断/); await undo(v); assert.deepEqual(counts(good(await testRun(v, input))), {new: 3, deleted: 1}); assert(!notesIn(v).includes(own)); }
  { const v = makeVault({test: true}); good(await testRun(v, input)); const [own] = notesIn(v), {box} = planUndo(v); fs.rmSync(at(v.root, own)); put(box, own, '别的内容'); assert.deepEqual(counts(good(await testRun(v, input))), {present: 3, deleted: 1}); } // 隔离目录里的同名文件内容不同：不算撤销过
  // 隔离目录在别的盘上：复制、核对、再删；停在删原件之前也能接着做
  { const v = makeVault({test: true}), {renameSync, unlinkSync} = fs; good(await testRun(v, input)); let cut = 2; const away = p => String(p).startsWith(v.stateDir) && String(p).includes('quarantine'), home = p => String(p).startsWith(at(v.root, '想法'));
    try { fs.renameSync = (a, b) => { if (home(a) && away(b)) throw Object.assign(new Error('跨盘'), {code: 'EXDEV'}); return renameSync(a, b); }; fs.unlinkSync = p => { if (home(p) && !--cut) throw new Error('模拟中断'); return unlinkSync(p); }; await assert.rejects(undo(v), /模拟中断/); const r = await undo(v); assert.deepEqual(tree(v.root), before); assert.equal(Object.keys(tree(r.box)).filter(k => !k.endsWith('/')).length, 7); }
    finally { Object.assign(fs, {renameSync, unlinkSync}); } assert.equal((await back(v, 0)).new, 4); }
  { const v = makeVault({test: true}); good(await testRun(v, input)); const p = planUndo(v); put(p.box, p.move[0].path, '别的内容'); await assert.rejects(undo(v), /已经有同名文件/); assert.equal(notesIn(v).length, 4); } // 隔离目录里的同名文件内容不同：不覆盖
  }
  console.log(`✓ 撤销在全部 ${steps.length} 个步骤上中断，${part === '3' ? '续撤再导入：4 条全部重新导入，“导入后被你删掉”为 0' : '不续撤直接再导入：也一条不漏；自己删掉的仍不加回；跨盘移动也能接着做'}`);
}
if (part === '4') { // 联接点与名单
  const input = zipOf([A, B, C, D]), link = (target, p) => fs.symlinkSync(target, p, 'junction'), cfg = v => fs.readFileSync(at(v.root, CONFIG));
  // 换成联接点：外面先是原来那些文件，再是只有空文件夹
  for (const rel of ['潮线', '想法', '想法/flomo', '想法/flomo/2022', '想法/flomo/附件']) for (const empty of [false, true]) {
    const v = makeVault({test: true}), out = fresh('外面'), name = rel + (empty ? '（只有空文件夹）' : ''); good(await testRun(v, input)); const conf = cfg(v), dir = at(v.root, rel);
    if (empty && rel !== '潮线') { fs.rmSync(dir, {recursive: true}); for (const d of ['2022', '2023', '附件', 'flomo/2022', 'flomo/附件']) fs.mkdirSync(at(out, d), {recursive: true}); } else { fs.renameSync(dir, out); fs.mkdirSync(at(out, '空的')); }
    link(out, dir); const seen = tree(out), r = await undo(v); assert.deepEqual(tree(out), seen, `${name}：撤销动了仓库外面的东西`); assert(fs.lstatSync(dir).isSymbolicLink(), name); assert.deepEqual(cfg(v), conf, name); assert.match(r.list, rel === '潮线' ? /没有动.*请自己去掉/ : /还有 \d+ 个文件/, name);
    if (rel === '潮线') assert.equal(r.move.length, 4); else if (rel !== '想法/flomo/附件') assert(r.keep.some(k => /换成了符号链接或联接点/.test(k.why)), name);
  }
  { const v = makeVault({test: true}), out = fresh('外面'); good(await testRun(v, input)); const conf = cfg(v); put(out, 'replace', '外面的文件'); fs.mkdirSync(at(out, '空的')); link(out, at(v.root, TMP)); const seen = tree(out), r = await undo(v); assert.deepEqual(tree(out), seen, '撤销动了临时文件夹外面的东西'); assert.deepEqual(cfg(v), conf); assert.match(r.list, /没有动.*请自己去掉/); assert.equal(r.move.length, 4); }
  { const v = makeVault({test: true}), out = fresh('外面'); good(await testRun(v, input)); put(out, 'a', '外面的文件'); put(v.root, TMP + '/半个', 'x'); link(out, at(v.root, TMP + '/里面')); const seen = tree(out); await undo(v); assert.deepEqual(tree(out), seen); assert.deepEqual(fs.readdirSync(at(v.root, TMP)), ['里面']); }
  // 撤销做到一半才换
  { const v = makeVault({test: true}), out = fresh('外面'), dir = at(v.root, '想法/flomo/2022'); good(await testRun(v, input)); let k = 0, seen; await assert.rejects(undo(v, {hooks: {step(what) { if (what !== 'note' || k++ !== 1) return; fs.renameSync(dir, out); link(out, dir); seen = tree(out); }}}), /联接点/); assert.deepEqual(tree(out), seen); }

  // 想法/flomo/ 里还有东西：留着名单
  const kept = (v, r, n) => { assert.equal(r.list, `留着：“想法/flomo/”里还有 ${n} 个文件，清空后可以自己去掉`); assert(askReadEffective(v.root, cfg(v).toString(), '.obsidian')); };
  { const v = makeVault({test: true}); good(await testRun(v, zipOf([A]))); fs.renameSync(at(v.root, notesIn(v)[0]), at(v.root, '想法/挪出来的.md')); const r = await undo(v); assert.equal(r.kept, 1); kept(v, r, 1); } // 笔记挪走了，附件还在用
  for (const [name, n, more] of [['自己放的附件', 1, v => put(v.root, '想法/flomo/附件/自己的.pdf', 'x')], ['点开头的文件', 1, v => put(v.root, '想法/flomo/.草稿/x.md', 'x')], ['联接点', 1, v => { const out = fresh('外面'); put(out, 'a.md', 'x'); put(out, 'b.md', 'x'); link(out, at(v.root, '想法/flomo/链接')); }], ['自己写的两篇', 2, v => { put(v.root, '想法/flomo/1.md', 'x'); put(v.root, '想法/flomo/别的/2.md', 'x'); }]]) { const v = makeVault({test: true}); good(await testRun(v, zipOf([A]))); more(v); const r = await undo(v); assert.equal(r.move.length, 1, name); kept(v, r, n); }
  { const v = makeVault({test: true}); good(await testRun(v, zipOf([A]))); fs.mkdirSync(at(v.root, '想法/flomo/空的')); assert.equal((await undo(v)).list, '已经去掉'); }
  console.log('✓ 撤销不穿过联接点：外面逐字节不变，空文件夹还在；想法/flomo/ 里还有笔记、附件或链接时留着名单，并说还剩几个');
}
if (part === '5') { // 导入 → 使用者改配置 → 撤销。每行：导入前，改法，撤销后应有的配置（null：不动文件，请使用者自己去掉）
  const own = '    - 想法/flomo/\n', add = x => t => t.replace(own, own + x), none = 'type: 配置\n', auto = 'ai:\n  autoWrite:\n    - 草稿/\n', block = 'ai:\n  askRead:\n    - 日记/\n', D2 = '    - 日记/\n    - 人物/\n', made = none + 'ai:\n  askRead:\n' + D2;
  const cases = {
    'A 没有 ai，往名单末尾加一项': [none, add('    - 私密/\n'), made + '    - 私密/\n'],
    'B 没有 ai，前面是列表，往名单末尾加一项': ['状态:\n    - 甲\n', add('    - 私密/\n'), '状态:\n    - 甲\nai:\n  askRead:\n' + D2 + '    - 私密/\n'],
    'C 没有 ai，在 ai 下加 noWrite': [none, add('  noWrite:\n    - 合同/\n'), made + '  noWrite:\n    - 合同/\n'],
    'D 有 autoWrite，往名单末尾加一项': [auto, add('    - 私密/\n'), 'ai:\n  askRead:\n' + D2 + '    - 私密/\n  autoWrite:\n    - 草稿/\n'],
    'E 已有名单，往末尾加一项': [block, add('    - 私密/\n'), block + '    - 私密/\n'],
    'F 没再改': [none, t => t, none], 'F 有 autoWrite，没再改': [auto, t => t, auto],
    '只改了别的属性': [none, t => t.replace('type: 配置', 'type: 别的配置\n新: 1').replace('---\n正文', '尾: 2\n---\n正文'), 'type: 别的配置\n新: 1\n尾: 2\n'], '有 autoWrite，只改 autoWrite': [auto, t => t.replace('草稿/', '草稿/\n    - 乙/'), auto + '    - 乙/\n'],
    '换了顺序': [none, t => t.replace(D2 + own, own + '    - 人物/\n    - 日记/\n'), none + 'ai:\n  askRead:\n    - 人物/\n    - 日记/\n'],
    '删了默认的两项': [none, t => t.replace(D2, ''), none + 'ai:\n  askRead: []\n'], '删了默认的两项，名单后面有注释': [none, t => t.replace(D2, '').replace('askRead:', 'askRead: # 我的'), none + 'ai:\n  askRead: [] # 我的\n'], '删了默认的一项': [auto, t => t.replace('    - 人物/\n', ''), 'ai:\n  askRead:\n    - 日记/\n  autoWrite:\n    - 草稿/\n'],
    '项后面加注释': [none, t => t.replace(own, '    - 想法/flomo/ # 导入的\n'), made + '    # 导入的\n'], '名单里加注释': [none, t => t.replace(own, '    # 导入的\n' + own), made + '    # 导入的\n'], '名单末尾加注释': [none, add('    # 我的注释\n'), made + '    # 我的注释\n'],
    '加了引号': [none, t => t.replace('- 想法/flomo/', '- "想法/flomo/"'), made], '默认项加了引号': [none, t => t.replace('- 日记/', "- '日记/'"), made.replace('- 日记/', "- '日记/'")], '换了缩进': [none, t => t.replace(D2 + own, (D2 + own).replace(/ {4}- /g, '  - ')), made.replace(/ {4}- /g, '  - ')],
    '改成行内列表': [none, t => t.replace('askRead:\n' + D2 + own, 'askRead: [日记/, "想法/flomo/", 私密/]\n'), none + 'ai:\n  askRead: [日记/, 私密/]\n'], '行内列表末尾加一项': ['ai:\n  askRead: [日记/]\n', t => t.replace('flomo/]', 'flomo/, 私密/]'), 'ai:\n  askRead: [日记/, 私密/]\n'], '行内列表换了顺序': ['ai:\n  askRead: [日记/]\n', t => t.replace('日记/, 想法/flomo/', '想法/flomo/, 日记/'), 'ai:\n  askRead: [日记/]\n'], '行内列表只剩这一项': ['ai:\n  askRead: [日记/]\n', t => t.replace('日记/, 想法/flomo/', '想法/flomo/'), 'ai:\n  askRead: []\n'],
    '整个 ai 写成行内': [none, t => t.replace(/ai:[\s\S]*?flomo\/\n/, 'ai: {askRead: [日记/, 想法/flomo/], noWrite: [合同/]}\n'), none + 'ai: {askRead: [日记/], noWrite: [合同/]}\n'],
    '自己去掉了这一项': [none, t => t.replace(own, ''), made], '换成了子文件夹': ['ai:\n  askRead: [日记/]\n', t => t.replace('flomo/]', 'flomo/草稿/]'), 'ai:\n  askRead: [日记/, 想法/flomo/草稿/]\n'], '又加了上级': [none, add('    - 想法/\n'), made + '    - 想法/\n'],
    '删了整个 ai': [none, t => t.replace(/ai:[\s\S]*?flomo\/\n/, ''), none], '清空了属性': [none, t => t.replace(/type:[\s\S]*?flomo\/\n/, ''), ''],
    '原有不带斜杠的一项': [block + '    - 想法/flomo\n', t => t, block + '    - 想法/flomo\n'], '原有不带斜杠的一项，又加了一项': ['ai:\n  askRead: [想法/flomo]\n', t => t.replace('flomo/]', 'flomo/, 私密/]'), 'ai:\n  askRead: [想法/flomo, 私密/]\n'], '原有不带斜杠的一项，换了顺序': [block + '    - 想法/flomo\n', t => t.replace('    - 想法/flomo\n' + own, own + '    - 想法/flomo\n'), block + '    - 想法/flomo\n'],
    '写了两遍': [none, add('    - 想法/flomo/\n'), null], '改成了一串字': [none, t => t.replace(/askRead:[\s\S]*?flomo\/\n/, 'askRead: 想法/flomo/\n'), null], '用了锚点': [none, t => t.replace('askRead:', 'askRead: &甲').replace('---\n正文', '另: *甲\n---\n正文'), null], '语法错误': [none, t => t.replace('type: 配置', 'type: ['), null], '行内列表里有注释': [none, t => t.replace('askRead:\n' + D2 + own, 'askRead: [\n    日记/, # 甲\n    想法/flomo/ # 乙\n    ]\n'), null], '不是 UTF-8': [none, t => Buffer.concat([Buffer.from(t), Buffer.from([0xff])]), null],
  };
  const lists = t => YAML.parse(t.split(/^---\r?$/m)[1]), page = (fm, crlf) => { const t = `---\n${fm}---\n正文里也写着\n    - 想法/flomo/\n`; return crlf ? t.replace(/\n/g, '\r\n') : t; }, failed = [];
  for (const [name, [before, edit, want]] of Object.entries(cases)) for (const crlf of [false, true]) {
    const v = makeVault({test: true, edit: () => page(before, crlf)}), file = at(v.root, CONFIG); good(await testRun(v, zipOf([A])));
    const now = fs.readFileSync(file, 'utf8'), changed = edit(now.replace(/\r\n/g, '\n')), mid = Buffer.isBuffer(changed) ? changed : Buffer.from(crlf ? changed.replace(/\n/g, '\r\n') : changed); if (!name.startsWith('F') && name !== '原有不带斜杠的一项') assert(!mid.equals(Buffer.from(now)), `${name}：没有改到`); fs.writeFileSync(file, mid);
    const u = await undo(v), got = fs.readFileSync(file), right = want === null ? got.equals(mid) && /请自己去掉/.test(u.list) : got.toString() === page(want, crlf) && u.list === '已经去掉'; assert.equal(u.move.length, 1);
    // 不靠上面手写的预期，再比一次意思：除了这一项，什么都没变
    let kept = true; if (want !== null && !name.startsWith('F') && !['只改了别的属性', '有 autoWrite，只改 autoWrite', '删了整个 ai', '清空了属性'].includes(name)) try { const x = lists(mid.toString()); x.ai.askRead = x.ai.askRead.filter(y => y !== '想法/flomo/'); kept = isDeepStrictEqual(lists(got.toString()), x); } catch { kept = false; }
    if (!right || !kept) failed.push(`${name}${crlf ? '（CRLF）' : ''}：${u.list}\n${got}`);
  }
  assert.deepEqual(failed, []); console.log(`✓ 导入后改过配置再撤销：${Object.keys(cases).length} 种改法 × LF、CRLF，只去掉 想法/flomo/ 这一项；认不准的不动，请使用者自己去掉`);
}
