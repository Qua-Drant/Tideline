// 想法页的计算（src/data/idea-list.ts）：标签、搜索、筛选、排序。纯 Node，数据全部虚构。
import assert from 'node:assert/strict';
import {tagPath, tagsOf, tagMarks, tagTree, plainText, queryTerms, findHits, createSearchText, filterIdeas, orderIdeas} from '../src/data/idea-list.ts';

let n = 0, serial = 0; const ok = msg => { n++; console.log('✓', msg); };
const idea = (created, tags = [], body = '', x = {}) => ({id: `想法/${++serial}.md`, title: '标题' + serial, body, stage: 'seed', tags, created, ...x});
const ids = l => l.map(i => i.id), flat = (nodes, d = 0) => nodes.flatMap(x => ['  '.repeat(d) + x.name + ' ' + x.count, ...flat(x.kids, d + 1)]);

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

console.log(`check-idea-list：${n} 项通过`);
