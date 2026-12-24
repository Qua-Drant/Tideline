// 想法页的计算（src/data/idea-list.ts）：标签树、搜索、筛选、排序、星空、热力图。纯 Node，数据全部虚构。
import assert from 'node:assert/strict';
import {tagPath, tagsOf, tagMarks, tagTree, tagLines, plainText, queryTerms, findHits, createSearchText, withoutTagLines, filterIdeas, orderIdeas, litIdeas, placeStars, STAR_SPOTS, LIT_MAX, heatCounts, yearMonths, heatStart} from '../src/data/idea-list.ts';

let n = 0, serial = 0; const ok = msg => { n++; console.log('✓', msg); };
const idea = (created, tags = [], body = '', x = {}) => ({id: `想法/${++serial}.md`, title: '标题' + serial, body, stage: 'seed', tags, created, ...x});
const ids = l => l.map(i => i.id), flat = (nodes, d = 0) => nodes.flatMap(x => ['  '.repeat(d) + x.name + ' ' + x.count, ...flat(x.kids, d + 1)]);

// —— 只有标签的行 ——
assert.equal(withoutTagLines('开头\n\n#方法/实验 #生活\n\n结尾', ['方法/实验', '生活']), '开头\n\n结尾'); assert.equal(withoutTagLines('#方法 写在句子里', ['方法']), '#方法 写在句子里');
assert.equal(withoutTagLines('开头\n#没有登记', ['方法']), '开头\n#没有登记', '不在 tags 里的照样显示'); assert.equal(withoutTagLines('```\n#方法\n```', ['方法']), '```\n#方法\n```', '代码块不动');
ok('标签已经列在卡片上时，只写着标签的行不再显示');

// —— 标签 ——
assert.equal(tagPath(' ##读书 / 小说/ '), '读书/小说'); assert.equal(tagPath('/a//b/'), 'a/b'); assert.equal(tagPath(null), '');
assert.deepEqual(tagsOf({tags: ['读书/小说', '#读书/小说', '', '跑步']}), ['读书/小说', '跑步']);
const T = [idea('2026-10-01', ['读书/小说', '读书/散文']), idea('2026-10-02', ['读书']), idea('2026-10-03', ['跑步']), idea('2026-10-04', ['读书/小说/科幻', '跑步']), idea('2026-10-05')];
const tree = tagTree(T, ['摄影/光线', '跑步']);
assert.deepEqual(flat(tree), ['读书 3', '  小说 2', '    科幻 1', '  散文 1', '跑步 2', '摄影 0', '  光线 0']);
ok('标签树：父标签含子标签，一条想法在同一支里只算一次；没用过的父标签和配置里的空标签也在');
for (const [node] of tree.map(x => [x])) assert.equal(filterIdeas(T, {tag: node.path}).length, node.count, node.path);
assert.equal(filterIdeas(T, {tag: '读书/小说'}).length, 2); assert.equal(filterIdeas([idea('2026-10-01', ['读书笔记'])], {tag: '读书'}).length, 0);
ok('点一个标签看到的条数，等于树上写的条数；“读书”不会带出“读书笔记”');
const line = l => l.map(x => '  '.repeat(x.depth) + x.node.name + (x.open ? ' ▾' : ''));
assert.deepEqual(line(tagLines(tree, new Set())), ['读书', '跑步', '摄影']);
assert.deepEqual(line(tagLines(tree, new Set(['读书']))), ['读书 ▾', '  小说', '  散文', '跑步', '摄影']);
assert.deepEqual(line(tagLines(tree, new Set(), '#科幻')), ['读书 ▾', '  小说 ▾', '    科幻']);
assert.deepEqual(line(tagLines(tree, new Set(), '没有的')), []);
ok('标签树的展开与查找：找到的标签连同它的上层一起列出');
const marks = (s, start) => tagMarks(s, start).map(m => [s.slice(m.at, m.end), m.path]);
assert.deepEqual(marks('#读书/小说 今天 #a_b-c，后面 #C++ 邮箱a#b http://x.y/#z #2023 #2023/书 # 空 #/'), [['#读书/小说', '读书/小说'], ['#a_b-c', 'a_b-c'], ['#C', 'C'], ['#2023', '_2023'], ['#2023/书', '2023/书']]);
assert.deepEqual(marks('#标签', false), []); assert.deepEqual(marks('第一行\n#标签/'), [['#标签', '标签']]); assert.deepEqual(marks('#📚/好书'), [['#📚/好书', '📚/好书']]);
ok('正文里的 #标签：到标点为止，网址和词中间的 # 不算，纯数字按约定加 _');

// —— 搜索 ——
assert.equal(plainText('# 大标题\n\n- **只换了**样本 `x`\n1. [[笔记/某篇|别名]] 和 [[另一篇]]\n> ==要紧== ~~删掉~~ <u>线</u>\n- [x] 做完\n![[想法/flomo/附件/abc.png]]\n[网页](https://e.com/a) \\*不是强调\\* a_b_c 3 * 4 * 5'),
  '大标题\n\n只换了样本 x\n别名 和 另一篇\n要紧 删掉 线\n做完\n网页 *不是强调* a_b_c 3 * 4 * 5');
ok('搜的是看得见的文字：记号、附件行去掉，转义的标点还原');
assert.deepEqual(queryTerms('  误差　样本 误差 '), ['误差', '样本']);
assert.deepEqual(findHits('Abc 误差 aBC 误差误差', ['abc', '误差']), [[0, 3], [4, 6], [7, 10], [11, 15]]);
assert.deepEqual(findHits('abcd', ['ab', 'bc']), [[0, 3]]); assert.deepEqual(findHits('a.c abc (x', ['a.c', '(x']), [[0, 3], [8, 10]]);
assert.deepEqual(findHits('İİ误差', ['误差']), [[2, 4]]);
ok('命中位置：不分大小写，重叠的并起来，式子里的特殊字符照字面，遇到转小写会变长的字也不错位');
const S = [idea('2026-10-01 08:00:00', ['方法'], '算法**误差**有四成', {untitled: true, title: '2026-10-01 080000 png 误差大'}), idea('2026-10-01', ['方法/样本'], '样本不够\n![[附件/a.png]]'), idea('2026-10-02', ['生活'], '面馆', {title: '误差之外'})];
const text = createSearchText();
assert.deepEqual(ids(filterIdeas(S, {query: '误差'}, text)), [S[0].id, S[2].id]);
assert.equal(filterIdeas(S, {query: 'png'}, text).length, 0); assert.equal(filterIdeas(S, {query: '法误差有'}, text).length, 1);
assert.equal(filterIdeas(S, {query: '误差 四成'}, text).length, 1); assert.equal(filterIdeas(S, {query: '误差 面馆'}, text).length, 1);
S[1].body = '改成误差'; assert.equal(filterIdeas(S, {query: '误差'}, text).length, 3);
ok('搜标题和正文，几个词都要有；没有标题的不搜文件名，附件名不搜；正文改了结果跟着变');
assert.deepEqual(ids(filterIdeas(S, {query: '误差', tag: '方法', date: '2026-10-01'}, text)), [S[0].id, S[1].id]);
assert.deepEqual(ids(filterIdeas(S, {query: '误差', tag: '方法/样本', date: '2026-10-01'}, text)), [S[1].id]);
assert.equal(filterIdeas(S, {query: '误差', tag: '方法', date: '2026-10-02'}, text).length, 0); assert.equal(filterIdeas(S, {}, text).length, 3);
ok('标签、日期、搜索叠加');

// —— 排序 ——
const O = [idea('2026-10-01'), idea('2026-10-03 09:00:00'), idea('2026-10-02', [], '', {review: true}), idea('2026-09-01', [], '', {pinned: true}), idea('2026-10-03 21:00:05'), idea('2026-10-01'), idea('2026-09-15', [], '', {pinned: true})];
assert.deepEqual(ids(orderIdeas(O)), [6, 3, 4, 1, 2, 0, 5].map(k => O[k].id));
ok('置顶在前，其余按时间从新到旧，待回顾的不再插队；同一天没写时刻的保持原来先后');

// —— 星空 ——
const today = '2026-10-29', sky = [idea('2026-09-30'), idea('2026-09-29'), idea('2020-01-01', [], '', {stage: 'growing'}), idea('2020-01-02', [], '', {stage: 'ready'}), idea('2020-01-03', [], '', {stage: 'adopted'}), idea('2020-01-04', [], '', {stage: 'parked'}), idea('2026-10-29 13:00:00')];
assert.deepEqual(ids(litIdeas(sky, today)), [2, 3, 0, 6].map(k => sky[k].id));
const many = Array.from({length: 70}, (_, k) => idea(`2026-10-${String(1 + k % 29).padStart(2, '0')} 08:00:${String(k % 60).padStart(2, '0')}`)), lit = litIdeas(many, today);
assert.equal(lit.length, LIT_MAX); assert(lit.every(i => many.filter(x => !lit.includes(x)).every(x => x.created <= i.created)));
const due = [idea('2020-05-01', [], '', {review: true}), idea('2021-05-01', [], '', {review: true}), idea('2022-05-01')], full = litIdeas([...many, ...due], today);
assert.deepEqual(ids(litIdeas(due, today)), ids(due.slice(0, 2)), '待回顾的不论多旧都亮'); assert.equal(full.length, LIT_MAX); assert.deepEqual(ids(full), [...ids(due.slice(0, 2)), ...ids(lit.slice(2))], '满了先留待回顾的，挤掉的是别的里最旧的；仍从旧到新');
const allDue = many.map(i => ({...i, review: true})); assert.deepEqual(ids(litIdeas([...allDue, idea('2026-10-29 23:00:00')], today)), ids(lit), '待回顾的自己就满了：留新的');
ok('星空：近 30 天（含今天）记下的、待回顾的，加上发展中、已成形的；最多 48 颗，先留待回顾的，再留新的');
const spots = placeStars(ids(lit)); assert.equal(new Set(spots.values()).size, LIT_MAX);
assert.deepEqual([...placeStars(ids(lit))], [...spots]);
const next = [...ids(lit).slice(5), '想法/新的.md'], moved = placeStars(next, spots); for (const id of ids(lit).slice(5)) assert.equal(moved.get(id), spots.get(id)); assert.equal(new Set(moved.values()).size, next.length);
assert.deepEqual(new Map([...placeStars([...next].reverse(), spots)].sort()), new Map([...placeStars(next, spots)].sort()));
for (const [a, [x, y]] of STAR_SPOTS.entries()) { assert(x >= .05 && x <= .79 && y >= 40 && y <= 189); for (const [u, v] of STAR_SPOTS.slice(a + 1)) assert(Math.max(Math.abs(u - x) * 800, Math.abs(v - y)) >= 14); }
ok('星星的位置跟着笔记走：同样的笔记落在同样的地方，增减一条、换个先后，别的星不动；两颗不会互相盖住');

// —— 热力图 ——
const heat = heatCounts([idea('2024-02-29 23:59:59'), idea('2024-02-29'), idea('2026-10-29'), idea('')]);
assert.equal(heat.first, 2024); assert.equal(heat.days.get('2024-02-29'), 2); assert.deepEqual(yearMonths(heat, 2024), [0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); assert.equal(yearMonths(heat, 2025).reduce((a, b) => a + b), 0); assert.equal(heatCounts([]).first, null);
assert.equal(heatStart(today), '2026-08-03'); assert.equal(heatStart(today, '2025-09'), '2025-09-01'); assert.equal(heatStart(today, '2025-10'), '2025-09-29'); assert.equal(heatStart(today, '2026-10'), '2026-08-03');
ok('热力图：按天、按月的条数，最早到哪一年；13 周的窗口不越过本周');
// 几千条也要快：这里只防退化成平方级，宽松地给上限
const big = Array.from({length: 5000}, (_, k) => idea(`202${k % 6}-0${1 + k % 9}-1${k % 9} 08:00:00`, [`甲${k % 40}/乙${k % 7}`], '一段**虚构**的正文 '.repeat(12) + `第${k}条`)), t0 = performance.now(), T5 = createSearchText();
tagTree(big); orderIdeas(big); heatCounts(big); placeStars(ids(litIdeas(big, today))); assert.equal(filterIdeas(big, {query: '正文 第4999条'}, T5).length, 1); const t1 = performance.now(); filterIdeas(big, {query: '虚构'}, T5); const t2 = performance.now();
assert(t1 - t0 < 3000 && t2 - t1 < 500, `${t1 - t0} / ${t2 - t1}`); ok(`5000 条：全部算一遍 ${Math.round(t1 - t0)} 毫秒，再搜一次 ${Math.round(t2 - t1)} 毫秒`);
console.log(`check-idea-list：${n} 项通过`);
