// 链接列表的写回：从任意一组改成任意另一组，认得出的链接和整组重写的结果逐项相同；认不出的（没有笔记的、纯文字、没加引号的嵌套数组）一条不少、先后不变。
// node test/check-link-merge.mjs
import assert from 'node:assert/strict';
import {createPersist, mergeLinks} from '../src/data/persist.ts';
import {Index} from '../src/data/index.ts';
import {buildModel} from '../src/data/model.ts';
import {memVault, split} from './mem-vault.mjs';

let passed = 0, failed = 0;
const check = async (name, fn) => { try { await fn(); passed++; console.log('✓ ' + name); } catch (e) { failed++; console.error('✗ ' + name + '\n  ' + (e.stack || e)); } };
const link = n => `[[${n}]]`, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// 四个名字的所有有序子集（65 个）
const orders = names => names.reduce((all, _, i) => all.concat(all.filter(o => o.length === i).flatMap(o => names.filter(n => !o.includes(n)).map(n => [...o, n]))), [[]]);
const UNKNOWN = ['[[没有笔记]]', '一段文字', [['嵌套']], {题: '目'}];
// 把认不出的插在认得出的之间
const mixed = had => { const out = []; had.forEach((x, i) => out.push(UNKNOWN[i % 4], x)); for (const u of UNKNOWN) if (!out.some(x => same(x, u))) out.push(u); return out; };

await check('mergeLinks：四条链接的全部增、删、换、换先后（65 × 65 种），认得出的与整组写回相同，认不出的原样在', () => {
  const all = orders(['甲', '乙', '丙', '丁']).map(o => o.map(link)); assert.equal(all.length, 65);
  for (const had of all) for (const want of all) {
    assert.deepEqual(mergeLinks(had, want, had) ?? had, want, JSON.stringify({had, want}));
    const cur = mixed(had), out = mergeLinks(cur, want, had) ?? cur, own = x => !UNKNOWN.some(u => same(u, x));
    assert.deepEqual(out.filter(own), want, JSON.stringify({cur, want}));
    assert.deepEqual(out.filter(x => !own(x)), cur.filter(x => !own(x)));
  }
});

const KEYS = [['项目/甲项目.md', 'goals', 'projects', 'goalIds', '目标'], ['项目/甲项目.md', 'people', 'projects', 'peopleIds', '人物'], ['任务/甲任务.md', 'people', 'tasks', 'peopleIds', '人物']];
for (const [path, key, table, ids, folder] of KEYS) await check(`${path.split('/')[0]}的 ${key}：换、加、清空、只改别的属性，和整组写回相同，只多留下认不出的`, async () => {
  const names = ['甲', '乙', '丙'];
  const run = async (cur, want, other = false) => {
    const v = memVault([['项目/甲项目.md', '---\nstatus: active\n---\n'], ['任务/甲任务.md', '---\nstatus: open\n---\n'], ...names.map(n => [`${folder}/${n}.md`, '---\n---\n'])]);
    await v.writer.frontmatter(path, fm => { fm[key] = cur; });
    const ix = new Index(v.source); await ix.build();
    const d = buildModel(ix, {date: '2026-10-29', time: '10:00'}, null), p = createPersist(v.writer); p.reset(d);
    const x = d[table].find(y => y.id === path);
    if (want) x[ids] = want.map(n => `${folder}/${n}.md`);
    if (other) { if (table === 'projects') x.due = '2026-12-01'; else x.priority = 'low'; }
    await p.commit(d);
    return split(v.files.get(path))[0][key];
  };
  const junk = ['[[没有笔记]]', [['没加引号']]], had = ['甲', '乙'].map(link);
  for (const want of orders(names)) {
    assert.deepEqual(await run(had, want), want.length ? want.map(link) : undefined, '只有认得出的：' + want);
    const out = await run([junk[0], ...had, junk[1]], want);
    assert.deepEqual(out.filter(x => junk.some(j => same(j, x))), junk, '认不出的：' + want);
    assert.deepEqual(out.filter(x => !junk.some(j => same(j, x))), want.map(link), '掺着认不出的：' + want);
  }
  assert.deepEqual(await run([...junk, ...had], null, true), [...junk, ...had]);
  assert.deepEqual(await run('[[甲]]', ['甲'], true), '[[甲]]', '单个字符串没有增删时不变成数组');
  assert.deepEqual(await run(['[[甲|别名]]', `[[${folder}/乙]]`], ['乙', '甲', '丙']), [`[[${folder}/乙]]`, '[[甲|别名]]', '[[丙]]'], '别名与路径写法留着');
});

await check('keep：调用方要求留着的原值不删，也不算已经有这条链接', () => {
  const keep = r => r === '[[藏/甲]]', cur = ['[[藏/甲]]', '[[乙]]'];
  assert.deepEqual(mergeLinks(cur, [], ['[[甲]]', '[[乙]]'], {keep}), ['[[藏/甲]]']);
  assert.deepEqual(mergeLinks(cur, ['[[甲]]', '[[乙]]'], ['[[乙]]'], {keep}), ['[[藏/甲]]', '[[甲]]', '[[乙]]']);
});

console.log(failed ? `\n✗ ${failed} 项失败` : `\n✓ 链接列表写回：${passed} 项全部通过`);
process.exitCode = failed ? 1 : 0;
