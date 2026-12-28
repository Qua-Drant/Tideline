// Shared by the MCP suites: a fictional vault in the temp folder, the service under test, and small assertions.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseCliArgs} from '../src/config.ts';
import {VaultManager} from '../src/fs-vault.ts';
import {TidelineService} from '../src/service.ts';

export const SENTINELS = {
  diaryFreeform1: 'SECRET_FREEFORM_PARAGRAPH_DO_NOT_LEAK',
  diaryFreeform2: 'SECRET_DIARY_LINE_2_PRIVATE',
  diaryTrailing: 'TRAILING_FREEFORM_SECRET_999',
  personSecret: 'SECRET_PERSON_RECORD_DO_NOT_LEAK',
  lifeSecret: 'SECRET_LIFE_NOTE_DO_NOT_LEAK',
  archiveSecret: 'SECRET_ARCHIVE_DO_NOT_LEAK',
  obsidianSecret: 'SECRET_OBSIDIAN_PLUGIN_TOKEN',
  gitSecret: 'SECRET_GIT_REF_DO_NOT_LEAK',
  trashSecret: 'SECRET_TRASH_DO_NOT_LEAK',
};

const abs = (dir, rel) => path.join(dir, ...rel.split('/'));
export const sha256File = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export const readVaultFile = (dir, rel) => fs.readFileSync(abs(dir, rel), 'utf8');
export const readBytes = (dir, rel) => fs.readFileSync(abs(dir, rel));
export function writeVaultFile(dir, rel, content) {
  const file = abs(dir, rel);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

/** Comments, quotes, CRLF, links without a note and private text: everything a write must leave alone. */
const VAULT = {
  '潮线/配置.md': [
    '---', 'effortScaleHours: 4', 'habits:', '  - id: h1', '    name: 晨间散步', '  - id: h2', '    name: 晚间阅读', 'questions:', '  - id: q1',
    '    title: 今日专注度', 'lists:', '  - title: 工作', '    archived: false', '  - title: 研究', '    archived: false', 'areas:', '  - id: research',
    '    title: 研究', 'ideaTags:', '  - 方法', '  - 工具', 'ai:', '  askRead:', '    - 日记/', '    - 人物/', '    - 笔记与生活/', '    - 归档/', '  noWrite:',
    '    - .obsidian/', '    - 潮线/配置.md', '  autoWrite: []', '---', '配置说明正文。', '',
  ].join('\n'),
  '潮线/日程.md': [
    '---', '# 手写日程注释必须保留', 'events:', "  - date: '2026-10-29'", "    time: '09:30'", '    title: 组会', '    description: 讨论实验进度', '---', '日程说明正文。',
    '',
  ].join('\r\n'),
  '日记/2026-10-29.md': [
    '---', '# 日记顶部注释必须保留', "mood: '平静' # 保留无关字段与行内注释", 'effort:', '  实验设计: 1.5', 'habits:', '  h1: true', 'scores:', '  q1: 8', "highlight: '旧高光'",
    'quote: "旧金句"', '---', '## 随手记', '- 09:00 晨间记录', '', '## 私有日记', SENTINELS.diaryFreeform1, '', SENTINELS.diaryFreeform2, '', '## 成就', '- 跑通基线',
    '', '## 感恩', '- 感谢队友', '', SENTINELS.diaryTrailing, '',
  ].join('\r\n'),
  '人物/张三.md': [
    '---', 'initial: 张', 'cadence: 14', '---', '## 记录', `- 2026-10-20 ${SENTINELS.personSecret}`, '',
  ].join('\n'),
  '笔记与生活/私密随笔.md': `---\ntitle: 私密\n---\n${SENTINELS.lifeSecret}\n`,
  '归档/旧账单.md': `---\ntitle: 归档\n---\n${SENTINELS.archiveSecret}\n`,
  '.obsidian/app.json': JSON.stringify({secret: SENTINELS.obsidianSecret}),
  '.git/HEAD': `${SENTINELS.gitSecret}\n`,
  '.trash/deleted.md': `${SENTINELS.trashSecret}\n`,
  '目标/年度研究目标.md': [
    '---', 'planned: 10', 'due: 2026-12-31', '---', '年度目标说明。', '',
  ].join('\n'),
  '想法/想法一.md': [
    '---', 'stage: seed', 'source: "[[原始来源不可改]]"', '---', '想法一正文。', '',
  ].join('\n'),
  '想法/想法二.md': [
    '---', 'stage: growing', 'source: "[[保持原样]]"', '---', '想法二正文。', '',
  ].join('\n'),
  '文献/普通文献.md': [
    '---', '# 文献注释保留', 'stage: skimmed', 'projects:', '  - "[[实验设计]]"', '  - "[[不存在的项目]]"', '---', '普通文献结论。', '',
  ].join('\r\n'),
  '文献/文献二.md': [
    '---', 'stage: inbox', 'projects:', '  - "[[保留外部项目]]"', '---', '文献二结论。', '',
  ].join('\n'),
  'Zotero/smith2024.md': [
    '---', 'title: "Deep Sea Navigation"', 'citekey: smith2024', 'stage: inbox', 'projects:', '  - "[[保留未知项目]]"', '---', 'Zotero literature body.',
    '',
  ].join('\n'),
  '项目/实验设计.md': [
    '---', '# 项目顶部注释保留', 'status: active', "due: '2026-12-01'", 'goals:', '  - "[[年度研究目标]]"', 'people:', '  - "[[张三]]"', 'ideas:', '  - "[[想法一]]"',
    '  - "[[已删掉的想法]]"', '  - 纯文本想法备忘', 'literature:', '  - "[[普通文献]]"', '  - "[[未解析文献]]"', '  - 纯文本书目', 'milestones:', '  - title: 立项',
    '    state: done', "    date: '2026-10-01'", '    note: 手写备注', '  - title: 写初稿', '    state: in_progress', '    note: 保留额外字段', '---',
    '实验设计项目说明第一段。', '',
  ].join('\r\n'),
  '任务/主任务.md': [
    '---', '# 任务顶部注释保留', 'status: open', "scheduled: '2026-10-29'", 'focus: 1', 'priority: high', "project: '[[实验设计]]'", 'list: 研究', 'people:',
    '  - "[[张三]]"', 'tags:', '  - 核心', '---', '主任务说明段落。', '', '- [x] 已完成步骤', '- [ ] 待完成步骤', '',
  ].join('\r\n'),
  '任务/子任务A.md': [
    '---', 'status: open', 'parent: "[[主任务]]"', 'priority: medium', '---', '子任务说明。', '',
  ].join('\n'),
  '任务/逾期任务.md': [
    '---', 'status: open', 'scheduled: 2026-10-25', 'priority: highest', 'list: 工作', '---', '逾期任务说明。', '',
  ].join('\n'),
  '任务/重复任务.md': [
    '---', 'status: open', 'scheduled: 2026-10-29', 'repeat: 每天', 'priority: medium', 'people:', '  - "[[张三]]"', '---', '- [x] 检查仪器', '- [ ] 记录日志',
    '',
  ].join('\n'),
};
export function createRichTempVault(prefix = 'tideline-mcp-test-') {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const [vaultDir, undoDir, outsideDir] = ['vault', 'undo', 'outside'].map(x => path.join(sandbox, x));
  for (const dir of [vaultDir, undoDir, outsideDir]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(outsideDir, 'external-secret.md'), 'OUTSIDE_VAULT_SECRET_DATA\n', 'utf8');
  for (const [rel, content] of Object.entries(VAULT)) writeVaultFile(vaultDir, rel, content);
  return {sandbox, vaultDir, undoDir, outsideDir, cleanup: () => fs.rmSync(sandbox, {recursive: true, force: true})};
}

export function runtime(env, extraArgs = [], hooks = {}) {
  const vault = new VaultManager(parseCliArgs(['--vault', env.vaultDir, ...extraArgs], {}).options, hooks);
  return {vault, service: new TidelineService(vault)};
}
export const makeService = (env, extraArgs = [], hooks = {}) => runtime(env, ['--undo-dir', env.undoDir, ...extraArgs], hooks).service;

/** Every file under dir → sha256 (relative POSIX paths). */
export const snapshotTree = dir => Object.fromEntries(fs.readdirSync(dir, {recursive: true, withFileTypes: true}).filter(e => e.isFile()).map(e => {
  const file = path.join(e.parentPath, e.name);
  return [path.relative(dir, file).split(path.sep).join('/'), sha256File(file)];
}));
export const findTmpFiles = dir => Object.keys(snapshotTree(dir)).filter(f => /\.tmp(\.|$)/i.test(f));

/** Lines of `after` that are not in `before` and vice versa (as multisets), for "only these lines changed" checks. */
export function lineDiff(before, after) {
  const count = arr => arr.reduce((m, l) => m.set(l, (m.get(l) || 0) + 1), new Map());
  const a = count(before.split('\n'));
  const b = count(after.split('\n'));
  const removed = [];
  const added = [];
  for (const [l, n] of a) for (let i = 0; i < n - (b.get(l) || 0); i++) removed.push(l);
  for (const [l, n] of b) for (let i = 0; i < n - (a.get(l) || 0); i++) added.push(l);
  return {removed, added};
}

/** Restores every undo snapshot (oldest first per file wins) and removes files created by the calls. */
export function restoreFromUndo(env, createdPaths = []) {
  const metas = fs.readdirSync(env.undoDir).filter(f => f.endsWith('.meta.json')).sort();
  const restored = new Set();
  for (const m of metas) {
    const meta = JSON.parse(fs.readFileSync(path.join(env.undoDir, m), 'utf8'));
    if (restored.has(meta.originalPath)) continue; // the first snapshot holds the original bytes
    restored.add(meta.originalPath);
    const buf = fs.readFileSync(path.join(env.undoDir, meta.snapshotFile));
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), meta.sha256, `snapshot hash for ${meta.originalPath}`);
    fs.writeFileSync(path.join(env.vaultDir, ...meta.originalPath.split('/')), buf);
  }
  for (const rel of createdPaths) fs.rmSync(path.join(env.vaultDir, ...rel.split('/')), {force: true});
  return [...restored];
}

/** Replaces the ai block of 潮线/配置.md (askRead / noWrite lists). */
export function setPolicy(env, {askRead, noWrite}) {
  const rel = '潮线/配置.md';
  const text = readVaultFile(env.vaultDir, rel);
  const lines = text.split('\n');
  const start = lines.indexOf('ai:');
  const end = lines.indexOf('---', start);
  const block = ['ai:', '  askRead:', ...askRead.map(x => `    - ${x}`), '  noWrite:', ...noWrite.map(x => `    - ${x}`), '  autoWrite: []'];
  lines.splice(start, end - start, ...block);
  writeVaultFile(env.vaultDir, rel, lines.join('\n'));
}

export const DEFAULT_ASK_READ = ['日记/', '人物/', '笔记与生活/', '归档/'];
export const DEFAULT_NO_WRITE = ['.obsidian/', '潮线/配置.md'];

/** `what` is a promise or a function that starts the call. */
export async function expectCode(what, code, label = '') {
  let err = null;
  try {
    await (typeof what === 'function' ? what() : what);
  } catch (e) {
    err = e;
  }
  assert.ok(err, `${label} expected ${code}, but the call succeeded`);
  assert.equal(err.code, code, `${label} expected ${code}, got ${err.code}: ${err.message}`);
  return err;
}

/** check(label, async env => …) gives each check its own vault and removes it afterwards. */
export function suite(name) {
  let passed = 0;
  let failed = 0;
  const check = async (label, fn) => {
    const env = fn.length ? createRichTempVault() : null;
    try {
      await fn(env);
      passed++;
      console.log(`✓ ${label}`);
    } catch (e) {
      failed++;
      console.error(`✗ ${label}\n${e?.stack || e}`);
    } finally {
      env?.cleanup();
    }
  };
  const done = () => {
    console.log(`${name}: passed=${passed}, failed=${failed}`);
    process.exitCode = failed ? 1 : 0;
  };
  return {check, done};
}
