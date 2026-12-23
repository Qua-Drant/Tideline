// 迁移脚本（tools/flomo-import.mjs）的中断与撤销：
//   1. 在每一步中断再重跑，结果和一次做完相同；
//   2. 全部撤销后整库逐字节相同；改过的、被链接的、转成任务的、挪走的留下，附件按引用；
//   3. 导入后改过配置：没动“读取前先问”那一段就恢复原样，动过就只去掉 想法/flomo/ 这一项，认不准就不动。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import YAML from 'yaml';
import {askReadEffective, CONFIG} from '../tools/flomo/ask-read.mjs';
import {TMP} from '../tools/flomo/files.mjs';
import {makeSnapshot, plan, planUndo, run, saveReport, undo} from '../tools/flomo/migrate.mjs';
import {A, at, B, C, D, E, fresh, good, makeVault, notesIn, put, refuses, testRun, tree, using, zipOf} from './flomo-vault.mjs';

const CLEAN = (() => { const m = new Map(); return async () => { if (!m.size) { const v = makeVault({test: true}); m.set('before', tree(v.root)); good(await testRun(v, zipOf([A, B, C, D]))); m.set('after', tree(v.root)); } return m; }; })();
{ // 1. 每一步中断
  const want = (await CLEAN()).get('after'), total = []; { const v = makeVault({test: true}); await testRun(v, zipOf([A, B, C, D]), {hooks: {step: k => total.push(k)}}); }
  for (let n = 0; n < total.length; n++) { const v = makeVault({test: true}); let k = 0; await assert.rejects(testRun(v, zipOf([A, B, C, D]), {hooks: {step() { if (k++ === n) throw new Error('模拟中断'); }}}), /模拟中断/);
    const half = tree(v.root); for (const [f, x] of Object.entries(half)) if (!f.startsWith(TMP) && f !== CONFIG) assert.equal(x, want[f], `中断后留下了不完整的 ${f}`);
    const r = good(await testRun(v, zipOf([A, B, C, D]))); assert.deepEqual(tree(v.root), want, `第 ${n} 步中断后重跑结果不同`); assert.equal((await testRun(v, zipOf([A, B, C, D]))).wrote, 0); assert(r); }
  { const v = makeVault({test: true}); let k = 0; await assert.rejects(testRun(v, zipOf([A, B, C, D]), {hooks: {step() { if (k++ === 8) throw new Error('模拟中断'); }}})); await refuses(v, () => testRun(v, zipOf([A, B])), /另一份导出包/); await undo(v); assert.deepEqual(tree(v.root), (await CLEAN()).get('before'), '半途撤销没有复原'); }
  { const v = makeVault(), snap = fresh('快照'); makeSnapshot(v, snap); const input = zipOf([A, B, C, D]), go = hooks => using(input, v, d => { const p = plan(v, d); saveReport(v, p); return run(v, d, {mode: 'formal', confirm: p.code, snapshot: snap, hooks}); }); let k = 0; await assert.rejects(go({step() { if (k++ === 8) throw new Error('模拟中断'); }})); good(await go()); assert.equal(notesIn(v).length, 4); } // 正式导入续写：原来的快照仍然有效
  console.log(`✓ 在全部 ${total.length} 个步骤上中断：没有半个文件，重跑后和一次做完逐字节相同；半途也能撤销`);
}
{ // 2. 撤销
  const c = await CLEAN(), v = makeVault({test: true}); good(await testRun(v, zipOf([A, B, C, D]))); const seen = tree(v.root), p = planUndo(v); assert.deepEqual([p.move.length, p.keep.length, p.attachments.length], [4, 0, 3]); assert.deepEqual(tree(v.root), seen);
  const r = await undo(v); assert.deepEqual(tree(v.root), c.get('before'), '全部撤销后仓库和导入前不同'); assert.equal(Object.keys(tree(r.box)).filter(k => !k.endsWith('/')).length, 7, '应当是移到隔离目录，不是删除'); await assert.rejects(undo(v), /没有可以撤销/);
  assert.equal(good(await testRun(v, zipOf([A, B, C, D]))).wrote, 4, '撤销后可以重新导入'); assert.deepEqual(tree(v.root), c.get('after'));
  // 撤销做到一半中断
  let k = 0; await assert.rejects(undo(v, {hooks: {step() { if (k++ === 3) throw new Error('模拟中断'); }}})); await undo(v); assert.deepEqual(tree(v.root), c.get('before'));

  const w = makeVault({test: true}); good(await testRun(w, zipOf([A, B, C, D, E]))); const [n1, n2, n3, n4, n5] = ['2022/2022-01-02 030405 机密首句甲', '2022/2022-01-02 030405 同一秒的另一条', '2022/2022-02-03 040506 机密首句乙 原有想法', '2023/2023-03-12 023007', '2023/2023-05-01 000000 后来加的'].map(x => `想法/flomo/${x}.md`);
  fs.appendFileSync(at(w.root, n1), '补一句\n'); put(w.root, '项目/关联.md', '---\nstatus: active\nideas: ["[[2022-02-03 040506 机密首句乙 原有想法]]"]\n---\n'); fs.renameSync(at(w.root, n5), at(w.root, '想法/挪走.md'));
  const u = await undo(w); assert.deepEqual(u.keep.map(x => x.why).sort(), ['别的笔记里提到了它', '导入后改过（包括转成任务或项目）', '已经挪到别处或改了名'].sort()); assert(!fs.existsSync(at(w.root, n2)) && fs.existsSync(at(w.root, n1)) && fs.existsSync(at(w.root, n3)) && !fs.existsSync(at(w.root, n4)) && fs.existsSync(at(w.root, '想法/挪走.md')));
  assert.equal(u.kept, 2, '还有笔记引用的附件被移走了'); assert.equal(u.attachments.length, 1); assert.equal(u.list, '留着'); assert(askReadEffective(w.root, fs.readFileSync(at(w.root, CONFIG), 'utf8'), '.obsidian'));
  const x = makeVault({test: true}); good(await testRun(x, zipOf([A, D]))); const conv = at(x.root, n4); fs.writeFileSync(conv, fs.readFileSync(conv, 'utf8').replace('flomo:', 'stage: adopted\nflomo:')); assert.match((await undo(x)).keep[0].why, /转成任务或项目/);
  // 两批共用一个附件
  const y = makeVault({test: true}), y0 = tree(y.root); good(await testRun(y, zipOf([A]))); good(await testRun(y, zipOf([A, B]))); const [first] = planUndo(y).state.batches; const u1 = await undo(y, {id: first.id}); assert.deepEqual([u1.move.length, u1.keep.length], [1, 0]); assert.equal(u1.attachments.length, 0); await undo(y); assert.deepEqual(tree(y.root), y0);
  console.log('✓ 撤销：全部撤销后整库逐字节相同；改过、被链接、转换过、挪走的留下并说明原因；附件按引用；中断可重跑');
}
{ // 3. 导入 → 使用者改配置 → 撤销。每行：导入前，改法，撤销后应有的配置（null：不动文件，请使用者自己去掉）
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
    '写了两遍': [none, add('    - 想法/flomo/\n'), null], '改成了一串字': [none, t => t.replace(/askRead:[\s\S]*?flomo\/\n/, 'askRead: 想法/flomo/\n'), null], '用了锚点': [none, t => t.replace('askRead:', 'askRead: &甲').replace('---\n正文', '另: *甲\n---\n正文'), null], '语法错误': [none, t => t.replace('type: 配置', 'type: ['), null], '行内列表里有注释': [none, t => t.replace('askRead:\n' + D2 + own, 'askRead: [\n    日记/, # 甲\n    想法/flomo/ # 乙\n    ]\n'), null], '不是 UTF-8': [none, t => Buffer.concat([Buffer.from(t), Buffer.from([0xff])]), null],
  };
  const lists = t => YAML.parse(t.split(/^---\r?$/m)[1]), page = (fm, crlf) => { const t = `---\n${fm}---\n正文里也写着\n    - 想法/flomo/\n`; return crlf ? t.replace(/\n/g, '\r\n') : t; }, failed = [];
  for (const [name, [before, edit, want]] of Object.entries(cases)) for (const crlf of [false, true]) {
    const v = makeVault({test: true, edit: () => page(before, crlf)}), file = at(v.root, CONFIG); good(await testRun(v, zipOf([A])));
    const now = fs.readFileSync(file, 'utf8'), changed = edit(now.replace(/\r\n/g, '\n')), mid = Buffer.isBuffer(changed) ? changed : Buffer.from(crlf ? changed.replace(/\n/g, '\r\n') : changed); if (!name.startsWith('F')) assert(!mid.equals(Buffer.from(now)), `${name}：没有改到`); fs.writeFileSync(file, mid);
    const u = await undo(v), got = fs.readFileSync(file), right = want === null ? got.equals(mid) && /请自己去掉/.test(u.list) : got.toString() === page(want, crlf) && u.list === '已经去掉'; assert.equal(u.move.length, 1);
    // 不靠上面手写的预期，再比一次意思：除了这一项，什么都没变
    let kept = true; if (want !== null && !name.startsWith('F') && !['只改了别的属性', '有 autoWrite，只改 autoWrite', '删了整个 ai', '清空了属性'].includes(name)) try { const x = lists(mid.toString()); x.ai.askRead = x.ai.askRead.filter(y => y !== '想法/flomo/'); kept = isDeepStrictEqual(lists(got.toString()), x); } catch { kept = false; }
    if (!right || !kept) failed.push(`${name}${crlf ? '（CRLF）' : ''}：${u.list}\n${got}`);
  }
  assert.deepEqual(failed, []); console.log(`✓ 导入后改过配置再撤销：${Object.keys(cases).length} 种改法 × LF、CRLF，只去掉 想法/flomo/ 这一项；认不准的不动，请使用者自己去掉`);
}
