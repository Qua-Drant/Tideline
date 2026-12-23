// 迁移脚本检查共用的东西：在系统临时目录里造仓库和导出包（全是虚构内容），退出时删掉。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {sandboxFiles} from '../tools/sandbox-spec.mjs';
import {CONFIG} from '../tools/flomo/ask-read.mjs';
import {openVault, readExport, run, TEST_MARKER} from '../tools/flomo/migrate.mjs';
import {makeZip} from './zip-maker.mjs';

const top = fs.mkdtempSync(path.join(os.tmpdir(), 'tideline-flomo-test-')); process.on('exit', () => fs.rmSync(top, {recursive: true, force: true}));
let serial = 0; export const fresh = name => path.join(top, `${++serial}-${name}`);
export const at = (root, rel) => path.join(root, ...rel.split('/')), put = (root, rel, data) => { fs.mkdirSync(path.dirname(at(root, rel)), {recursive: true}); fs.writeFileSync(at(root, rel), data); };
// 整棵树（含空文件夹、点开头的）→ 内容
export const tree = root => { const out = {}; const go = (dir, rel) => { for (const e of fs.readdirSync(dir, {withFileTypes: true})) { const r = rel ? rel + '/' + e.name : e.name, p = path.join(dir, e.name); if (e.isDirectory()) { out[r + '/'] = ''; go(p, r); } else out[r] = fs.readFileSync(p).toString('base64'); } }; go(root, ''); return out; };

// 每个文件夹取一篇，够看出有没有被动过
const FILES = Object.fromEntries(Object.entries(sandboxFiles()).filter(([k], i, all) => k === CONFIG || all.filter(([x], j) => j < i && path.dirname(x) === path.dirname(k)).length < 1));
export function makeVault({test = false, edit = t => t} = {}){
  const root = fresh('库'), base = FILES; for (const [k, v] of Object.entries(base)) put(root, k, k === CONFIG ? edit(v) : v);
  put(root, '想法/原有想法.md', '---\r\nstage: growing\r\ntags: [父/子]\r\ncreated: 2026-10-01 09:30\r\n---\r\nCRLF 正文\r\n'); put(root, '附件/图.png', Buffer.from([0, 255, 13, 10, 128])); put(root, '画布.canvas', '{"nodes":[]}'); put(root, '.obsidian/app.json', '{}'); fs.mkdirSync(at(root, '空文件夹')); if (test) put(root, TEST_MARKER, '');
  return openVault(root, {state: fresh('状态')});
}
export const SECRET = ['机密首句', '机密正文', '机密标签', '机密用户'];
export const memo = (time, content, files = '') => ({time, html: `<div class="memo"><div class="time">${time}</div><div class="content">${content}</div><div class="files">${files}</div></div>`});
export const A = memo('2022-01-02 03:04:05', '<p>机密首句甲。机密正文 #机密标签/子</p>', '<img src="file/a.png">'), B = memo('2022-01-02 03:04:05', '<p>同一秒的另一条</p>', '<img src="file/a.png">'), C = memo('2022-02-03 04:05:06', '<p>机密首句乙 [[原有想法]]</p>', '<audio src="file/录音.m4a"></audio>'), D = memo('2023-03-12 02:30:07', '', '<img src="file/b.png">'), E = memo('2023-05-01 00:00:00', '<p>#机密标签 后来加的</p>');
export const MEDIA = {'file/a.png': 'AAA', 'file/b.png': 'BBB', 'file/录音.m4a': '音频'};
export const html = memos => `<html><body><div class="user">机密用户</div><div class="memos">${memos.map(m => m.html).join('')}</div></body></html>`;
export function zipOf(memos, media = MEDIA){ const file = fresh('flomo@机密用户.zip'); fs.writeFileSync(file, makeZip([{name: '机密用户的笔记.html', data: html(memos)}, ...Object.entries(media).map(([name, data]) => ({name, data}))])); return file; }
export const using = async (input, vault, fn) => { const data = readExport(input, vault); try { return await fn(data); } finally { data.source.close(); } };
export const testRun = (vault, input, more = {}) => using(input, vault, data => run(vault, data, {mode: 'test', ...more}));
export const counts = r => { const m = {}; for (const x of r.items) m[x.kind] = (m[x.kind] || 0) + 1; return m; };
export const good = r => { assert(r.check.every(c => c.ok), JSON.stringify(r.check)); return r; };
export const notesIn = v => Object.keys(tree(v.root)).filter(k => /^想法\/flomo\/.*\.md$/.test(k)).sort();
export const refuses = async (vault, fn, why) => { const before = tree(vault.root); await assert.rejects(async () => fn(), why); assert.deepEqual(tree(vault.root), before, `拒绝之后仓库变了：${why}`); };
