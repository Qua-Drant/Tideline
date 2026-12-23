// 迁移脚本（tools/flomo-import.mjs）的中断与撤销：
//   1. 在每一步中断再重跑，结果和一次做完相同；
//   2. 全部撤销后整库逐字节相同；改过的、被链接的、转成任务的、挪走的留下，附件按引用。
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
