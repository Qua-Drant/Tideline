// 指引页旗子的分页与挂点（issue #3：超过 5 篇时旗子叠在第 5 个挂点上）。  node test/check-guidance-flags.mjs
// 核对：每页 5 面、页码夹紧、库里第 i 篇所在的页、一页不足 5 面时沿 5 个挂点居中、5 面时就是原来量好的挂点、翻页控件的锚点。
import assert from 'node:assert/strict';
import {GUIDANCE_FLAGS, FLAGS_PER_PAGE, FLAG_PAGER, flagPageCount, flagPageOf, clampFlagPage, flagPageRange, flagStations} from '../src/draw/proto/guidance-flags.ts';

let n = 0;
const ok = (what, fn) => { n++; try { fn(); } catch (e) { console.error(`✗ ${what}\n  ${e.message}`); process.exitCode = 1; } };
const close = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}：${a} ≠ ${b}`);

// 原来写死的 5 个挂点（paper-guidance-art-r19.ts 改前的 GUIDANCE_FLAGS），一项不差
const ORIGINAL = [[178, 325, 77], [272, 317, 72], [352, 305, 79], [454, 284, 66], [531, 281, 74]].map(([x, y, w]) => ({x, y, k: w / 68}));

ok('挂点与每页面数', () => { assert.deepEqual(GUIDANCE_FLAGS, ORIGINAL); assert.equal(FLAGS_PER_PAGE, 5); });

ok('页数', () => {
  for (const [count, pages] of [[0, 1], [1, 1], [4, 1], [5, 1], [6, 2], [8, 2], [10, 2], [11, 3], [13, 3]]) assert.equal(flagPageCount(count), pages, `${count} 篇`);
});

ok('第几篇在第几页', () => {
  for (const [i, page] of [[-1, 0], [0, 0], [4, 0], [5, 1], [7, 1], [9, 1], [10, 2]]) assert.equal(flagPageOf(i), page, `第 ${i} 篇`);
});

ok('页码夹紧', () => {
  assert.equal(clampFlagPage(undefined, 8), 0);
  assert.equal(clampFlagPage(NaN, 8), 0);
  assert.equal(clampFlagPage(-3, 8), 0);
  assert.equal(clampFlagPage(1, 8), 1);
  assert.equal(clampFlagPage(5, 8), 1, '篇数变少后停在最后一页');
  assert.equal(clampFlagPage(1, 5), 0, '5 篇只有一页');
  assert.equal(clampFlagPage(2, 0), 0, '没有提示词');
});

ok('每页的范围：8 篇 = 5 + 3', () => {
  assert.deepEqual(flagPageRange(8, 0), {page: 0, start: 0, end: 5});
  assert.deepEqual(flagPageRange(8, 1), {page: 1, start: 5, end: 8});
  assert.deepEqual(flagPageRange(8, 7), {page: 1, start: 5, end: 8});
  assert.deepEqual(flagPageRange(3, 0), {page: 0, start: 0, end: 3});
  assert.deepEqual(flagPageRange(0, 0), {page: 0, start: 0, end: 0});
  // 每一篇都恰好落在一页里，且 flagPageOf 指向的那一页包含它
  for (const count of [1, 5, 6, 8, 12, 13]) {
    const seen = [];
    for (let p = 0; p < flagPageCount(count); p++) { const r = flagPageRange(count, p); assert.ok(r.end - r.start <= 5 && r.end > r.start, `${count} 篇第 ${p} 页`); for (let i = r.start; i < r.end; i++) seen.push(i); }
    assert.deepEqual(seen, [...Array(count).keys()], `${count} 篇`);
    for (let i = 0; i < count; i++) { const r = flagPageRange(count, flagPageOf(i)); assert.ok(i >= r.start && i < r.end, `${count} 篇的第 ${i} 篇`); }
  }
});

ok('满 5 面：就是原来的 5 个挂点（同一组对象，画面与改前相同）', () => {
  const s = flagStations(5);
  assert.equal(s.length, 5);
  s.forEach((f, i) => assert.equal(f, GUIDANCE_FLAGS[i]));
});

ok('不足 5 面：沿 5 个挂点居中', () => {
  assert.deepEqual(flagStations(0), []);
  // 奇数面正好落在挂点上
  assert.deepEqual(flagStations(1), [GUIDANCE_FLAGS[2]]);
  assert.deepEqual(flagStations(3), [GUIDANCE_FLAGS[1], GUIDANCE_FLAGS[2], GUIDANCE_FLAGS[3]]);
  // 偶数面落在相邻两个挂点正中
  const mid = (a, b) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, k: (a.k + b.k) / 2});
  const G = GUIDANCE_FLAGS;
  for (const [count, want] of [[2, [mid(G[1], G[2]), mid(G[2], G[3])]], [4, [mid(G[0], G[1]), mid(G[1], G[2]), mid(G[2], G[3]), mid(G[3], G[4])]]]) {
    const got = flagStations(count);
    assert.equal(got.length, count);
    got.forEach((f, i) => { close(f.x, want[i].x, `${count} 面第 ${i} 面 x`); close(f.y, want[i].y, `${count} 面第 ${i} 面 y`); close(f.k, want[i].k, `${count} 面第 ${i} 面 k`); });
  }
  // 居中：首尾两面到整排中点（第 3 个挂点）的“挂点序号距离”相等，且从左到右不交叉
  for (let c = 1; c <= 5; c++) {
    const s = flagStations(c);
    for (let i = 1; i < s.length; i++) assert.ok(s[i].x > s[i - 1].x, `${c} 面从左到右`);
    const idx = x => { for (let j = 0; j < 4; j++) if (x >= G[j].x && x <= G[j + 1].x) return j + (x - G[j].x) / (G[j + 1].x - G[j].x); return NaN; };
    close(idx(s[0].x) + idx(s.at(-1).x), 4, `${c} 面居中`);
  }
  // 超出范围的面数按 0 / 5 处理
  assert.equal(flagStations(8).length, 5);
  assert.equal(flagStations(-1).length, 0);
});

ok('8 篇：第 1 页 5 面在原挂点，第 2 页 3 面居中（第 2–4 个挂点）', () => {
  const p1 = flagPageRange(8, 0), p2 = flagPageRange(8, 1);
  assert.deepEqual(flagStations(p1.end - p1.start), [...GUIDANCE_FLAGS]);
  assert.deepEqual(flagStations(p2.end - p2.start), [GUIDANCE_FLAGS[1], GUIDANCE_FLAGS[2], GUIDANCE_FLAGS[3]]);
});

ok('翻页控件的锚点：5 个挂点旗子外缘的正中，最低一面旗的下缘', () => {
  const a = GUIDANCE_FLAGS[0], z = GUIDANCE_FLAGS[4];
  close(FLAG_PAGER.x, ((a.x - 5 * a.k) + (z.x - 5 * z.k + 80 * z.k)) / 2, 'x');
  close(FLAG_PAGER.y, Math.max(...GUIDANCE_FLAGS.map(f => f.y - 14 * f.k + 124 * f.k)), 'y');
  assert.ok(FLAG_PAGER.y < 626, '在海平线（GUIDANCE_HORIZON）以上');
});

if (!process.exitCode) console.log(`✓ 指引页旗子分页与挂点：${n} 项`);
