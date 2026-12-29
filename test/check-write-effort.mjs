// 今日投入写回日记：手写坏了的不覆盖，名称和时长清理过再写，连点不丢，撤销只退自己那一次、只动那一天。
//   node test/check-write-effort.mjs
import assert from 'node:assert/strict';
import {memVault, split} from './mem-vault.mjs';
import {checks, tick} from './ai-agent.mjs';
import {todayActions} from '../src/data/write.ts';
import {Index, FOLDERS} from '../src/data/index.ts';
import {dayView} from '../src/data/day.ts';
import {buildModel} from '../src/data/model.ts';

const {ok, done} = checks(), DAY = '2026-12-09', at = date => `${FOLDERS.journal}/${date}.md`, P = at(DAY);
/** 一个仓库和当天的写回；effort 读出某天的投入 */
const start = (text, clock = () => ({date: DAY, time: '14:00'})) => { const v = memVault(text === undefined ? [] : [[P, text]]); return {v, act: todayActions(v.writer, clock), effort: (date = DAY) => split(v.files.get(at(date)))[0].effort}; };

await ok('手写的投入不是键值表：不写、报错，原文逐字节不变，今日页也不列出来', async () => {
  for (const text of ['effort: null\r\n', 'effort:\r\n', 'effort:\r\n  - 2\r\n', 'effort: "3.5小时"\r\n', 'effort: 4\r\n', 'effort: true\r\n'].map(x => `---\r\nquote: 原样\r\n${x}---\r\n正文\r\n`)) {
    const {v, act} = start(text); for (const hours of [2, 0]) { await assert.rejects(() => act.setEffort(DAY, '甲', hours), /不是键值表/); assert.equal(v.files.get(P), text); }
    const index = new Index(v.source); await index.build(); assert.deepEqual(dayView(index, DAY, '14:00').investments, []); }
});
await ok('名称去掉控制字符、最长 80 字；空名、不在 0 到 24 小时之间的不写，也不建日记', async () => {
  const {v, act, effort} = start(); for (const name of ['', '  ', '\t\r\n\x00\x7f']) await assert.rejects(() => act.setEffort(DAY, name, 1), /请输入投入的项目或事项名称/); for (const hours of [NaN, Infinity, -0.01, 24.01, '2']) await assert.rejects(() => act.setEffort(DAY, '甲', hours), /0 到 24 小时之间/);
  await act.setEffort('2026-12-08', '没记过的', 0); assert.equal(v.files.size, 0);
  await act.setEffort(DAY, `  \x00甲\t\n乙\x1f${'海'.repeat(90)}  `, 1.256); const [name] = Object.keys(effort()); assert.equal(name.length, 80); assert.ok(name.startsWith('甲 乙 海')); assert.equal(effort()[name], 1.26);
});
await ok('同一项重记是改数，记 0 是删掉，删空了连属性一起去掉；换行和别的内容不动，撤销回到原来的数', async () => {
  const {v, act, effort} = start('---\r\nhabits:\r\n  habit_1: true\r\nquote: 原样\r\n---\r\n## 随手记\r\n- 09:15 记一笔\r\n'); await act.setEffort(DAY, '甲', 2); await act.setEffort(DAY, '甲', 3.5); await act.setEffort(DAY, '乙', 1); assert.deepEqual(effort(), {甲: 3.5, 乙: 1});
  await act.setEffort(DAY, '乙', 0); assert.deepEqual(effort(), {甲: 3.5}); const undo = await act.setEffort(DAY, '甲', 0); assert.equal('effort' in split(v.files.get(P))[0], false); await undo(); assert.deepEqual(effort(), {甲: 3.5});
  const [fm, body] = split(v.files.get(P)); assert.deepEqual([fm.habits, fm.quote, body], [{habit_1: true}, '原样', '## 随手记\r\n- 09:15 记一笔\r\n']); assert.ok(!v.files.get(P).replaceAll('\r\n', '').includes('\n'));
});
await ok('连点、同时记随手记：写得再慢也按先后，一个不丢', async () => {
  const {v, act, effort} = start('---\nquote: 原样\n---\n'), waits = [35, 10, 5, 2], slow = f => async (p, fn, ...x) => { const was = v.files.get(p); await tick(waits.shift() ?? 2); v.files.set(p, was); await f(p, fn, ...x); }; // 先读旧文，过一会儿才写
  for (const k of ['frontmatter', 'body']) v.writer[k] = slow(v.writer[k]); await Promise.all([act.setEffort(DAY, '甲', 1), act.setEffort(DAY, '甲', 2.5), act.setEffort(DAY, '乙', 1.5), act.addJournal('同时记的')]);
  assert.deepEqual(effort(), {甲: 2.5, 乙: 1.5}); assert.ok(v.files.get(P).includes('- 14:00 同时记的'));
});
await ok('撤销：过了半夜也只退原来那一天；之后又改过的、被手写坏的不动', async () => {
  let now = {date: DAY, time: '23:58'}; const NEXT = '2026-12-10', {v, act, effort} = start(undefined, () => now), first = await act.setEffort(DAY, '甲', 3); now = {date: NEXT, time: '00:03'}; await act.setEffort(NEXT, '甲', 1.5); await first(); assert.deepEqual([effort(), effort(NEXT)], [undefined, {甲: 1.5}]);
  const one = await act.setEffort(NEXT, '乙', 2), two = await act.setEffort(NEXT, '乙', 3.5); await one(); assert.equal(effort(NEXT).乙, 3.5); await two(); assert.equal(effort(NEXT).乙, 2); const zero = await act.setEffort(NEXT, '乙', 0); await act.setEffort(NEXT, '乙', 4); await zero(); assert.equal(effort(NEXT).乙, 4);
  const last = await act.setEffort(NEXT, '乙', 0); v.files.set(at(NEXT), '---\neffort: 手写的\n---\n'); await last(); assert.equal(effort(NEXT), '手写的');
});
await ok('周目标只累计和它关联的项目', async () => {
  const v = memVault([[`${FOLDERS.goals}/初稿.md`, '---\nplanned: 8\n---\n'], [`${FOLDERS.projects}/甲.md`, '---\nstatus: active\ngoals:\n  - "[[初稿]]"\n---\n'], [at('2026-12-07'), '---\neffort:\n  甲: 2\n---\n'], [P, '---\neffort:\n  甲: 3.5\n  别的: 1.5\n---\n']]), index = new Index(v.source); await index.build(); assert.equal(buildModel(index, {date: DAY, time: '16:00'}, null).goals[0].spent, 5.5);
});

done();
