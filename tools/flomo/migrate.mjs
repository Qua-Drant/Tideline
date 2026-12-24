// flomo 迁移：报告、导入、撤销、快照。命令行入口是 tools/flomo-import.mjs；约定见 docs/笔记格式.md“从 flomo 导入的想法”。
// 仓库里只有三处会写：想法/flomo/、潮线/配置.md 的 ai.askRead 里加一项、写入时临时用的 .tideline-flomo-tmp/（用完删掉）。
// 批次记录、确认码、隔离的笔记都放在仓库外的状态目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {FLOMO_DIR} from '../../src/data/ideas.ts';
import {splitFm} from '../../src/data/frontmatter.ts';
import {Index} from '../../src/data/index.ts';
import {ATTACHMENT_DIR} from '../../src/import/attachments.ts';
import {draftMemo, exportError, FINGERPRINT, noteDir, noteStem, parseExport, renderNote} from '../../src/import/flomo.ts';
import {askReadEffective, CONFIG, planAskRead, removeAskRead} from './ask-read.mjs';
import {clearTmp, ensureDir, isInside, lstat, moveFile, openExport, realTarget, replaceFile, sha, stop, throughLink, TMP, walkFiles, writeNew} from './files.mjs';

export const TEST_MARKER = '.tideline-test-vault';
/** 整条路径的上限（字符）：留出余量，Windows 默认的 260 之内 */
const MAX_PATH = 240;
const abs = (root, rel) => path.join(root, ...rel.split('/'));
const TEXT = /\.(md|canvas|base)$/i;
const tally = list => { const m = new Map(); for (const k of list) m.set(k, (m.get(k) || 0) + 1); return m; };
const headOf = text => YAML.parse(splitFm(text).fm.replace(/^---.*\r?\n/, '').replace(/---[ \t]*\r?\n?$/, '')) || {};

// —— 仓库 ——
export function openVault(dir, {configDir = '.obsidian', state} = {}){
  if (!lstat(path.resolve(dir))) stop('找不到仓库文件夹'); const root = fs.realpathSync.native(dir); if (!fs.statSync(root).isDirectory()) stop('仓库不是文件夹');
  const stateDir = realTarget(state ?? path.join(os.homedir(), '.tideline-flomo', sha(root.normalize('NFC').toLowerCase()).slice(0, 12)));
  if (isInside(stateDir, root) || isInside(root, stateDir)) stop('状态目录必须在仓库外面');
  return {root, configDir, stateDir};
}
/** 不许放在仓库里的位置（明细、快照、导出包） */
export function outside(vault, target, what){ const p = realTarget(target); if (isInside(p, vault.root)) stop(`${what}必须在仓库外面`); return p; }

function scan(root){
  const files = new Map(), notes = [];
  for (const f of walkFiles(root)) { if (f.type === 'dir') continue; const x = {rel: f.rel, abs: f.abs, type: f.type}; files.set(f.rel, x); if (f.type !== 'file') continue;
    const s = fs.statSync(f.abs); if (!TEXT.test(f.rel)) { x.stamp = `${s.size} ${s.mtimeMs}`; continue; }
    const data = fs.readFileSync(f.abs); x.sha = sha(data); if (!/\.md$/i.test(f.rel)) continue; const {fm} = splitFm(data.toString('utf8')); if (!/^flomo[ \t]*:/m.test(fm)) continue;
    let y = null; try { y = headOf(data.toString('utf8')); } catch { /* 属性块坏了：只当成普通文件 */ }
    if (typeof y?.flomo === 'string' && FINGERPRINT.test(y.flomo)) notes.push({rel: f.rel, sha: x.sha, fp: y.flomo, time: String(y.created ?? '')}); }
  return {files, notes, digest: sha([...files.values()].map(x => `${x.rel}\0${x.sha ?? x.stamp ?? x.type}`).join('\n'))};
}

// —— 批次记录 ——
const readJson = (file, none) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : none;
function writeJson(file, value){ fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 1)); fs.renameSync(file + '.tmp', file); }
function readState(vault){
  const file = path.join(vault.stateDir, 'state.json'), state = readJson(file, {vault: vault.root, askRead: null, report: null}), dir = path.join(vault.stateDir, 'batches'), batches = [];
  for (const id of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) { const plan = readJson(path.join(dir, id, 'plan.json'), null); if (!plan) continue;
    const log = path.join(dir, id, 'journal.jsonl'), events = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').flatMap(l => { try { return l ? [JSON.parse(l)] : []; } catch { return []; /* 断电时写了一半的最后一行 */ } }) : [];
    const of = t => new Set(events.filter(e => e.t === t).map(e => e.p)), undone = new Set(); for (const e of events) if (e.t === 'undone') undone.add(e.p); else if (e.t === 'note' || e.t === 'file') undone.delete(e.p);
    // 撤销停在“移走了、还没记下”的笔记：从没记过撤销，仓库里没有，隔离目录里有，内容也对得上。算已经撤销，下次写记录时补记
    const box = boxOf(vault, id), logged = of('undone'), moved = lstat(box) ? plan.notes.filter(n => !logged.has(n.path) && inBox(vault, box, n.path, n.sha)).map(n => n.path) : []; for (const p of moved) undone.add(p);
    batches.push({...plan, dir: path.join(dir, id), written: of('note'), files: of('file'), dirs: of('dir'), undone, moved, complete: events.some(e => e.t === 'complete'), reverted: events.some(e => e.t === 'reverted')}); }
  return {...state, batches, save(patch) { Object.assign(state, patch); writeJson(file, state); Object.assign(this, patch); }};
}
const boxOf = (vault, id) => path.join(vault.stateDir, 'quarantine', id);
const inBox = (vault, box, rel, want) => !lstat(abs(vault.root, rel)) && !!lstat(abs(box, rel))?.isFile() && sha(fs.readFileSync(abs(box, rel))) === want;
const record = batch => { const fd = fs.openSync(path.join(batch.dir, 'journal.jsonl'), 'a'); if (fs.fstatSync(fd).size) fs.writeSync(fd, '\n'); return {add(t, p) { fs.writeSync(fd, JSON.stringify({t, p}) + '\n'); }, close() { fs.fsyncSync(fd); fs.closeSync(fd); }}; };
/** 同一个仓库同时只跑一个会写东西的命令。锁里写着进程号：那个进程不在了，或者锁是空的、写的不是进程号，都算失效 */
async function locked(vault, fn){
  const file = path.join(vault.stateDir, 'lock'), mine = `${file}-${process.pid}`, busy = () => stop('另一个迁移命令正在处理这个仓库'); fs.mkdirSync(vault.stateDir, {recursive: true});
  if (fs.existsSync(file)) { const text = fs.readFileSync(file, 'utf8').trim(), pid = /^[1-9]\d{0,9}$/.test(text) ? Number(text) : 0; let alive = pid > 0 && pid !== process.pid; if (alive) try { process.kill(pid, 0); } catch (e) { alive = e.code === 'EPERM'; } if (alive) busy(); fs.rmSync(file); }
  // 先写好再放到位，正在跑的命令就不会留下一个空的锁；不支持硬链接的盘直接写
  fs.writeFileSync(mine, String(process.pid)); try { fs.linkSync(mine, file); } catch (e) { if (e.code === 'EEXIST') busy(); fs.writeFileSync(file, String(process.pid), {flag: 'wx'}); } finally { fs.rmSync(mine, {force: true}); }
  try { return await fn(); } finally { fs.rmSync(file, {force: true}); }
}

// —— 读导出包 ——
/** expect：使用者在 flomo 页面上看到的总条数 */
export function readExport(input, vault = null, {expect} = {}){
  const source = openExport(input);
  try {
    if (vault && (isInside(source.root, vault.root) || isInside(vault.root, source.root))) stop('导出包必须在仓库外面');
    const hashes = new Map(); for (const [rel, f] of [...source.files].sort(([a], [b]) => a < b ? -1 : 1)) hashes.set(rel, sha(f.read()));
    // 附件目录 file/ 里的网页是附件，不是笔记
    const pages = [...source.files.keys()].filter(r => /\.html?$/i.test(r) && !/(^|\/)file\//.test(r)); if (!pages.length) stop('导出包里没有网页文件（.html），不是认得的 flomo 导出');
    const out = {source, digest: sha([...hashes].map(x => x.join('\0')).join('\n')), drafts: [], declared: 0, said: null, blocks: [], outside: new Map(), empty: 0, files: [...source.files.keys()].filter(r => !pages.includes(r)), used: new Set()};
    for (const page of pages) {
      let html; try { html = new TextDecoder('utf-8', {fatal: true}).decode(source.files.get(page).read()); } catch (e) { if (e instanceof TypeError) stop('网页文件不是 UTF-8 编码，没有导入'); throw e; }
      const doc = parseExport(html), base = page.includes('/') ? page.slice(0, page.lastIndexOf('/') + 1) : ''; if (!doc.declared && pages.length > 1) { out.empty++; continue; } const bad = exportError(doc); if (bad) stop(`没有导入：${bad}`); if (doc.said !== null) out.said = (out.said ?? 0) + doc.said;
      const lookup = paths => { for (const p of paths) { const rel = (base + p).normalize('NFC'); if (hashes.has(rel)) { out.used.add(rel); return {path: rel, sha: hashes.get(rel)}; } } return null; };
      out.declared += doc.declared; for (const [k, n] of doc.outside) out.outside.set(k, (out.outside.get(k) || 0) + n); for (const m of doc.memos) out.drafts.push(draftMemo(m, lookup));
    }
    if (!out.declared) stop('没有找到任何笔记（div.memo）：这不是认得的 flomo 导出文件');
    if (out.said !== null && out.said !== out.declared) out.blocks.push(`导出文件自己写着 ${out.said} 条，实际有 ${out.declared} 条`); if (expect !== undefined && expect !== out.declared) out.blocks.push(`你填的条数是 ${expect}，导出文件里有 ${out.declared} 条`);
    out.drafts.sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : a.index - b.index); return out;
  } catch (e) { source.close(); throw e; }
}

// —— 每条笔记怎么处理 ——
/** 已导入 / 已删除 / 重复 / 疑似改过 / 缺附件 / 新的 */
export const KINDS = {new: '新导入', present: '已经导入过', deleted: '导入后被你删掉（不再加回）', duplicate: '导出里完全相同的重复', edited: '同一时刻的原笔记不在新导出里，可能在 flomo 改过（不导入）', missing: '附件缺失或地址不安全（不导入）'};
const nameOf = kind => KINDS[kind].replace(/（.*/, '');
/** 每条都归进一类，加起来就是导出的条数 */
export const balance = items => `导出 ${items.length} 条 = ${[...tally(items.map(x => x.kind))].map(([k, n]) => `${nameOf(k)} ${n}`).join(' + ')}`;
/** 仓库里同一条导入笔记有不止一份（如同步留下的冲突副本）：只提醒 */
function copies(notes){ const more = [...tally(notes.map(n => n.fp))].filter(([, n]) => n > 1); return more.length ? [`提醒：仓库里有 ${more.length} 条导入的笔记不止一份，可能是复制出来的或同步的冲突副本（不影响导入）`, ...more.map(([fp, n]) => `  ${notes.find(x => x.fp === fp).time}  ${short(fp)}：${n} 份`)] : []; }
function classify(drafts, vaultNotes, batches, allowMissing){
  const present = new Map(vaultNotes.map(n => [n.fp, n])), recorded = new Map(); for (const b of batches) for (const n of b.notes) if (b.written.has(n.path) && !b.undone.has(n.path)) recorded.set(n.fp, n);
  const exported = new Set(drafts.map(d => d.fingerprint)), gone = new Set([...vaultNotes, ...recorded.values()].filter(n => !exported.has(n.fp)).map(n => n.time)), seen = new Set();
  return drafts.map(d => { const fp = d.fingerprint; let kind = 'new';
    if (seen.has(fp)) kind = 'duplicate'; else if (present.has(fp)) kind = 'present'; else if (recorded.has(fp)) kind = 'deleted'; else if (gone.has(d.time)) kind = 'edited'; else if (!allowMissing && (d.missing.length || d.unsafe.length)) kind = 'missing';
    seen.add(fp); return {kind, d}; });
}
/** 给新笔记定下位置：不和已有的、这一批里别的重名（不分大小写），整条路径不超过上限 */
function place(root, items, files){
  const taken = new Set([...files.keys()].map(r => r.normalize('NFC').toLowerCase())), room = MAX_PATH - root.length - 1;
  return items.map(({d}) => { for (let short = 16; short >= 0; short--) for (let n = 1; ; n++) {
    const rel = `${noteDir(d.time)}${short ? noteStem(d.time, d.body, short) : noteStem(d.time, '')}${n > 1 ? ' ' + n : ''}.md`; if (rel.length > room) { if (short) break; stop('仓库所在的路径太长，放不下笔记的文件名'); }
    const key = rel.toLowerCase(); if (taken.has(key)) continue; taken.add(key); return {fp: d.fingerprint, time: d.time, path: rel, sha: sha(renderNote(d)), attachments: d.attachments.map(a => a.to)}; } });
}
const unfinished = batches => batches.find(b => !b.complete);

/** 只读：算出报告和导入计划 */
export function plan(vault, data, {allowMissing = false} = {}){
  const now = scan(vault.root), state = readState(vault), half = unfinished(state.batches), known = new Set(state.batches.flatMap(b => b.notes.map(n => n.fp))), blocks = [...data.blocks];
  // 上次写到一半：已经写好的算导入过，没写完的由 run 接着写
  const written = half ? {...half, written: new Set([...half.written, ...half.notes.filter(n => now.notes.some(v => v.fp === n.fp)).map(n => n.path)])} : null;
  const items = classify(data.drafts, now.notes, half ? state.batches.map(b => b === half ? written : b) : state.batches, allowMissing);
  if (now.notes.some(n => !known.has(n.fp))) blocks.push('仓库里有带导入指纹、但这台电脑没有导入记录的笔记。请用当初的状态目录（--state）');
  if (half && half.exportDigest !== data.digest) blocks.push('上一次导入没有完成，而且用的是另一份导出包。请先用那一份重新运行，或撤销那一批');
  if (half && half.allowMissing !== allowMissing) blocks.push('上一次导入没有完成，--allow-missing 要和那次一样');
  for (const dir of [FLOMO_DIR, ATTACHMENT_DIR, path.posix.dirname(CONFIG), TMP]) ensureDir(vault.root, dir, true);
  const fresh = items.filter(x => x.kind === 'new'), left = half ? fresh.filter(x => half.notes.some(n => n.fp === x.d.fingerprint)) : fresh, notes = half ? half.notes : place(vault.root, fresh, now.files);
  if (half) for (const x of fresh) if (!left.includes(x)) blocks.push('没有完成的那一批和现在的计划对不上');
  let config = null, asked = false; if (!lstat(abs(vault.root, CONFIG))?.isFile()) blocks.push(`仓库里没有“${CONFIG}”，没法把“${FLOMO_DIR}”加进“读取前先问”`);
  else { config = fs.readFileSync(abs(vault.root, CONFIG)); const text = config.toString('utf8'); if (!Buffer.from(text).equals(config)) blocks.push(`“${CONFIG}”不是 UTF-8 编码`); else try { asked = askReadEffective(vault.root, text, vault.configDir); if (!asked) planAskRead(text, vault.configDir); } catch (e) { blocks.push(e.message); } }
  const code = sha(JSON.stringify([data.digest, now.digest, allowMissing, half?.id ?? '', notes.map(n => [n.path, n.sha])])).slice(0, 12);
  return {items, notes, left: left.length, half, now, state, blocks: [...new Set(blocks)], asked, code, allowMissing};
}

// —— 导入 ——
/** 导入前的快照：和仓库逐个文件比对（点开头的文件夹不比，Obsidian 开着就会改它们）。返回不同的条数 */
export function snapshotDiff(vault, dir, half = null){
  const snap = outside(vault, dir, '快照'); if (!lstat(snap)?.isDirectory()) stop('找不到快照文件夹'); const list = root => new Map(walkFiles(root).filter(f => f.type !== 'dir').map(f => [f.rel, f])), a = list(vault.root), b = list(snap);
  // 上次写到一半：那一批已经写好的不算差别，配置里加的那一项也不算
  if (half) for (const p of [...half.notes.map(n => n.path), ...half.attachments.map(x => x.to)]) if (!b.has(p)) a.delete(p);
  let diff = 0; for (const [rel, f] of a) { const g = b.get(rel); if (!g || g.type !== f.type) { diff++; continue; } if (f.type !== 'file') continue; const x = fs.readFileSync(f.abs), y = fs.readFileSync(g.abs); if (x.equals(y)) continue; if (half?.config && rel === CONFIG && sha(y) === half.config.before && sha(x) === half.config.after) continue; diff++; }
  for (const rel of b.keys()) if (!a.has(rel)) diff++; return {diff, files: b.size};
}
export function makeSnapshot(vault, dir){
  const to = outside(vault, dir, '快照'); if (isInside(vault.root, to)) stop('快照不能放在包含仓库的文件夹里'); if (lstat(to) && fs.readdirSync(to).length) stop('快照文件夹不是空的，请换一个');
  if (walkFiles(vault.root, {skipDots: false}).some(f => f.type === 'link' || f.type === 'other')) stop('仓库里有符号链接或特殊文件，请自己做快照');
  fs.cpSync(vault.root, to, {recursive: true, preserveTimestamps: true}); const r = snapshotDiff(vault, to); if (r.diff) stop('快照做完后和仓库对不上，可能有别的程序正在改仓库'); return r;
}

/** 写入。mode：'test' 只写带标记的测试库；'formal' 要确认码和快照。hooks.step 在每次写之前调用（测试用来模拟中途失败） */
export const run = (vault, data, options) => locked(vault, () => write(vault, data, options));
async function write(vault, data, {mode, allowMissing = false, confirm, snapshot, hooks = {}}){
  if (mode === 'test') { if (!lstat(path.join(vault.root, TEST_MARKER))?.isFile()) stop(`这不是测试库：根目录里没有“${TEST_MARKER}”文件`); } else if (mode !== 'formal') stop('没有指明导入方式');
  const p = plan(vault, data, {allowMissing}), {state} = p; if (p.blocks.length) stop(p.blocks.join('；'));
  if (mode === 'formal') {
    if (!confirm) stop('正式导入要带上最近一次报告给出的确认码（--confirm）'); if (confirm !== p.code || state.report?.code !== confirm) stop('确认码不对：导出包、仓库或选项在报告之后变过，或者这不是最近一次报告。请重新运行报告');
    if (!snapshot) stop('正式导入要指明导入前的快照（--snapshot）'); const {diff} = snapshotDiff(vault, snapshot, p.half); if (diff) stop(`快照和现在的仓库有 ${diff} 处不同，不能证明导入前的内容都有备份。请重新做快照`);
  }
  const byFp = new Map(data.drafts.map(d => [d.fingerprint, d])), byTo = new Map(data.drafts.flatMap(d => d.attachments).map(a => [a.to, a])); let batch = p.half;
  if (!batch) {
    if (!p.notes.length) return {batch: null, wrote: 0, items: p.items, ...await reconcile(vault, data, p.items, null)};
    // 先记下全部计划，再动仓库
    const id = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, ''), used = new Set(p.notes.flatMap(n => n.attachments)); let n = 1, name = id; while (fs.existsSync(path.join(vault.stateDir, 'batches', name))) name = `${id}-${++n}`;
    let config = null; if (!p.asked) { const text = fs.readFileSync(abs(vault.root, CONFIG), 'utf8'), edit = planAskRead(text, vault.configDir); config = {at: edit.at, insert: edit.insert, before: sha(text), after: sha(edit.next)}; }
    const plan = {id: name, mode, exportDigest: data.digest, allowMissing, config, notes: p.notes, attachments: [...used].map(to => ({to, sha: byTo.get(to).sha}))};
    batch = {...plan, dir: path.join(vault.stateDir, 'batches', name), written: new Set(), files: new Set(), dirs: new Set(), undone: new Set(), moved: []}; writeJson(path.join(batch.dir, 'plan.json'), plan); if (config) state.save({askRead: config});
  }
  const log = record(batch), step = what => hooks.step?.(what); let wrote = 0;
  try {
    clearTmp(vault.root); for (const p of batch.moved) log.add('undone', p);
    // 1. 名单先加好并确认两边都认，之后才写第一个文件
    if (!askReadEffective(vault.root, fs.readFileSync(abs(vault.root, CONFIG), 'utf8'), vault.configDir)) {
      const text = fs.readFileSync(abs(vault.root, CONFIG), 'utf8'), edit = planAskRead(text, vault.configDir); if (!askReadEffectiveText(vault, edit.next)) stop(`加进“读取前先问”以后没有生效，没有导入。请检查“${CONFIG}”`);
      state.save({askRead: {at: edit.at, insert: edit.insert, before: sha(text), after: sha(edit.next)}}); step('config'); replaceFile(vault.root, CONFIG, edit.next);
    }
    if (!askReadEffective(vault.root, fs.readFileSync(abs(vault.root, CONFIG), 'utf8'), vault.configDir)) stop('“读取前先问”没有生效，没有导入任何笔记');
    const dir = rel => { for (const d of ensureDir(vault.root, rel)) log.add('dir', d); };
    // 2. 附件，再写笔记；已经在位、内容一致的跳过
    const put = (kind, rel, want, make) => { const to = abs(vault.root, rel); if (lstat(to)) { if (lstat(to).isFile() && sha(fs.readFileSync(to)) === want) return false; stop('要写的位置已经有别的文件，没有覆盖'); }
      step(kind); const data = make(); if (sha(data) !== want) stop('写之前核对不上，导出包可能变了'); dir(rel.slice(0, rel.lastIndexOf('/'))); writeNew(vault.root, rel, data); step('written'); log.add(kind, rel); return true; };
    for (const a of batch.attachments) put('file', a.to, a.sha, () => data.source.files.get(byTo.get(a.to).from).read());
    const inVault = new Set(p.now.notes.map(n => n.fp));
    for (const n of batch.notes) { if (batch.written.has(n.path) && !batch.undone.has(n.path)) continue; if (inVault.has(n.fp)) { log.add('note', n.path); continue; } /* 写好了但没来得及记下的，或你已经挪走的 */ if (put('note', n.path, n.sha, () => Buffer.from(renderNote(byFp.get(n.fp))))) wrote++; }
    clearTmp(vault.root); const r = await reconcile(vault, data, p.items, batch); if (r.check.every(c => c.ok)) log.add('complete', ''); return {batch: batch.id, wrote, items: p.items, ...r};
  } finally { log.close(); }
}
function askReadEffectiveText(vault, text){ const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tideline-flomo-')); try { fs.mkdirSync(path.join(tmp, path.dirname(CONFIG))); fs.writeFileSync(path.join(tmp, CONFIG), text); return askReadEffective(fs.realpathSync.native(tmp), text, vault.configDir); } finally { fs.rmSync(tmp, {recursive: true, force: true}); } }

const same = (a, b) => a.size === b.size && [...a].every(([k, n]) => b.get(k) === n);
const total = m => [...m.values()].reduce((a, b) => a + b, 0);
/** 导入后重新从磁盘读一遍，和导出对账。check：逐项结果；notice：不影响结果的提醒 */
async function reconcile(vault, data, items, batch){
  const byFp = new Map(data.drafts.map(d => [d.fingerprint, d])), now = scan(vault.root), have = new Set(now.notes.map(n => n.fp)), want = items.filter(x => x.kind === 'new' || x.kind === 'present'), checks = [], done = {check: checks, notice: copies(now.notes)};
  const add = (name, a, b, ok = a === b) => checks.push({name, want: a, got: b, ok}); add('导出的每一条都有归类', data.declared, items.length); add('应在仓库里的笔记', want.length, want.filter(x => have.has(x.d.fingerprint)).length); if (!batch) return done;
  // 这一批的笔记按插件的读法（Index）读回来，逐月、逐标签比；导入途中被挪走的只在上面那一项里算
  const mine = now.notes.filter(n => batch.notes.some(x => x.path === n.rel)), files = new Map(mine.map(n => [n.rel, fs.readFileSync(abs(vault.root, n.rel), 'utf8')]));
  const index = new Index({files: () => [...files.keys()].map(p => ({path: p})), frontmatter: p => headOf(files.get(p)), read: async p => files.get(p), onChange: () => () => {}}); await index.loadAll();
  const read = [...index.ideas.values()], wanted = batch.notes.filter(n => files.has(n.path)).map(n => byFp.get(n.fp));
  add('这一批的笔记', wanted.length, read.length); add('内容逐字节一致', mine.length, mine.filter(n => batch.notes.find(x => x.path === n.rel).sha === n.sha).length);
  const months = [tally(wanted.map(d => d.time.slice(0, 7))), tally(read.map(i => i.created.slice(0, 7)))], tags = [tally(wanted.flatMap(d => d.tags)), tally(read.flatMap(i => i.tags))];
  add('每月条数', months[0].size, months[1].size, same(...months)); add('标签（个数，次数逐个相同）', tags[0].size, tags[1].size, same(...tags)); add('标签用了几次', total(tags[0]), total(tags[1]));
  const ok = batch.attachments.filter(a => { const f = lstat(abs(vault.root, a.to)); return f?.isFile() && sha(fs.readFileSync(abs(vault.root, a.to))) === a.sha; }); add('附件（内容散列一致）', batch.attachments.length, ok.length); return done;
}

// —— 撤销 ——
const STEM = /(\d{4}-\d{2}-\d{2})(?:%20| )(\d{6})(?!\d)/g;
/** 只读：这一批里哪些能撤，哪些留下、为什么 */
export function planUndo(vault, id){
  const state = readState(vault), batch = id ? state.batches.find(b => b.id === id) : state.batches.filter(b => !b.reverted).at(-1); if (!batch) stop(id ? '没有这一批的记录' : '没有可以撤销的导入');
  const {files, notes} = scan(vault.root), fps = new Set(notes.map(n => n.fp)), keep = [], move = new Map();
  for (const n of batch.notes) { if (batch.undone.has(n.path)) continue; const f = files.get(n.path);
    if (!f) { const why = fps.has(n.fp) ? '已经挪到别处或改了名' : throughLink(vault.root, n.path) ? '所在的文件夹换成了符号链接或联接点' : ''; if (why) keep.push({path: n.path, time: n.time, fp: n.fp, why}); continue; } // 从没写过的、已经删掉的不用管
    if (f.sha !== n.sha) keep.push({path: n.path, time: n.time, fp: n.fp, why: '导入后改过（包括转成任务或项目）'}); else move.set(n.path, n); }
  // 别的文件里提到这条笔记的时间编号（链接、关联、画布都写文件名）就算被链接；留下的笔记也算“别的文件”，所以反复算到不再变化
  const text = new Map([...files.values()].filter(f => TEXT.test(f.rel) && f.type === 'file').map(f => [f.rel, fs.readFileSync(f.abs, 'utf8')])), ids = new Map([...text].map(([rel, t]) => [rel, new Set([...t.matchAll(STEM)].map(m => `${m[1]} ${m[2]}`))]));
  for (let again = true; again;) { again = false; const used = new Set(); for (const [rel, set] of ids) if (!move.has(rel)) for (const x of set) used.add(x);
    for (const [rel, n] of move) if (used.has(n.time.replace(/:/g, ''))) { move.delete(rel); keep.push({path: rel, time: n.time, fp: n.fp, why: '别的笔记里提到了它'}); again = true; } }
  // 附件：不再有留下的笔记引用的才移走。以前几批写进来、当时因为还有人用而留下的也一起算
  const rest = [...text].filter(([rel]) => !move.has(rel)).map(([, t]) => t), attachments = new Map();
  for (const b of state.batches) for (const a of b.attachments) if (!b.undone.has(a.to) && (b === batch || b.reverted)) attachments.set(a.to, {...a, batch: b});
  // settled：上次撤销已经移走、没来得及记下的附件
  let kept = 0; const settled = [], box = boxOf(vault, batch.id); for (const [to, a] of attachments) { const name = to.slice(to.lastIndexOf('/') + 1); if (files.get(to)?.type !== 'file') { attachments.delete(to); if (inBox(vault, box, to, a.sha)) settled.push(a); continue; } if (rest.some(t => t.includes(name)) || sha(fs.readFileSync(abs(vault.root, to))) !== a.sha) { attachments.delete(to); kept++; } }
  return {state, batch, box, move: [...move.values()], keep, attachments: [...attachments.values()], kept, settled};
}
/** 想法/flomo/ 里还有几个文件（点开头的也算；链接算一个，不进去数） */
function leftIn(root){ if (throughLink(root, FLOMO_DIR)) return 1; const dir = abs(root, FLOMO_DIR.slice(0, -1)); return lstat(dir)?.isDirectory() ? walkFiles(dir, {skipDots: false}).filter(f => f.type !== 'dir').length : 0; }
/** 从配置里去掉脚本加的那一项，返回结果说明。写之前确认配置和临时文件夹都不经过链接 */
function dropAskRead(vault, state){
  if (throughLink(vault.root, CONFIG) || throughLink(vault.root, TMP)) return `没有动：“${CONFIG}”或“${TMP}”经过符号链接或联接点，请自己去掉`;
  const file = abs(vault.root, CONFIG), raw = lstat(file)?.isFile() ? fs.readFileSync(file) : Buffer.alloc(0), text = raw.toString('utf8');
  if (sha(raw) !== state.askRead.before) { const next = Buffer.from(text).equals(raw) ? removeAskRead(text, state.askRead) : null; if (next === null) return '配置改过，认不准，请自己去掉'; if (next !== text) { replaceFile(vault.root, CONFIG, next); clearTmp(vault.root); } }
  state.save({askRead: null}); return '已经去掉';
}
export const undo = (vault, {id, hooks = {}} = {}) => locked(vault, () => {
  const p = planUndo(vault, id), {batch, state, box} = p, logs = new Map(), log = b => { if (!logs.has(b)) logs.set(b, record(b)); return logs.get(b); };
  const step = what => hooks.step?.(what);
  try {
    for (const x of batch.moved) log(batch).add('undone', x); for (const a of p.settled) log(a.batch).add('undone', a.to);
    for (const n of p.move) { step('note'); moveFile(vault.root, box, n.path); step('moved'); log(batch).add('undone', n.path); }
    for (const a of p.attachments) { step('file'); moveFile(vault.root, box, a.to); step('moved'); log(a.batch).add('undone', a.to); }
    step('clean'); clearTmp(vault.root);
    // 建过的空文件夹；路上有链接的不碰
    for (const d of new Set(state.batches.flatMap(b => [...b.dirs]).sort((a, b) => b.length - a.length))) { const at = abs(vault.root, d); if (throughLink(vault.root, d) || !lstat(at)?.isDirectory() || fs.readdirSync(at).length) continue; step('dir'); fs.rmdirSync(at); }
    // 名单最后去掉，而且只在 想法/flomo/ 里一个文件也不剩、并且那一项是脚本加的时候
    const left = leftIn(vault.root); let list = '不是脚本加的，没有动'; if (state.askRead) { step('config'); list = left ? `留着：“${FLOMO_DIR}”里还有 ${left} 个文件，清空后可以自己去掉` : dropAskRead(vault, state); }
    step('done'); if (!batch.complete) log(batch).add('complete', ''); log(batch).add('reverted', ''); return {...p, box, list, left};
  } finally { for (const l of logs.values()) l.close(); }
});

// —— 报告（不含正文、标题、标签名和文件名） ——
const short = fp => fp.slice(3, 11);
export const NOTICE = '注意：Codex、CodeBuddy、Antigravity、DeepSeek 和自定义代理自己读文件时，“读取前先问”不一定拦得住。';
export function report(data, p = null){
  const L = [], ds = data.drafts, sum = f => ds.reduce((n, d) => n + f(d), 0), months = tally(ds.map(d => d.time.slice(0, 7))), tags = new Set(ds.flatMap(d => d.tags)), atts = new Map(ds.flatMap(d => d.attachments).map(a => [a.to, a])), kind = k => [...atts.values()].filter(a => a.kind === k).length;
  const twice = data.declared - new Set(ds.map(d => d.fingerprint)).size, years = tally(ds.map(d => d.time.slice(0, 4))), times = tally(ds.map(d => d.time)), texts = tally(ds.filter(d => d.stats.chars).map(d => d.body)), more = m => [...m.values()].filter(n => n > 1).reduce((a, n) => a + n, 0), has = k => ds.filter(d => d.stats[k]).length;
  const middle = k => { const x = ds.map(d => d.stats[k]).sort((a, b) => a - b), i = x.length >> 1; return x.length % 2 ? x[i] : (x[i - 1] + x[i]) / 2; }, most = k => ds.reduce((n, d) => Math.max(n, d.stats[k]), 0), over = k => ds.filter(d => d.stats[k] > 1000).length;
  L.push(`导出包（内容散列）：${data.digest.slice(0, 12)}`, `笔记：${data.declared} 条，全部解析出来；导出文件自己写的条数：${data.said ?? '没有读到'}`, `其中完全相同的重复 ${twice} 条，只导入一次，所以不同的笔记是 ${data.declared - twice} 条`, `时间：${ds[0].time} 到 ${ds.at(-1).time}；和别的笔记同一秒的 ${more(times)} 条`, '每年条数：', ...[...years].sort().map(([y, n]) => `  ${y}  ${n}`), '每月条数：', ...[...months].sort().map(([m, n]) => `  ${m}  ${n}`));
  L.push(`正文字数（不算空白 / 算上空白）：中位 ${middle('chars')} / ${middle('spaced')}，最长 ${most('chars')} / ${most('spaced')}，超过 1000 字的 ${over('chars')} / ${over('spaced')} 条；没有文字的 ${ds.filter(d => !d.stats.chars).length} 条，其中附件也没有的 ${sum(d => d.counts.empty)} 条；正文和别的笔记相同的 ${more(texts)} 条`);
  L.push(`有列表的 ${has('list')} 条，有加粗的 ${has('bold')} 条，有高亮的 ${has('highlight')} 条，有网址的 ${has('url')} 条`);
  L.push(`标签：${tags.size} 个，带标签的 ${ds.filter(d => d.tags.length).length} 条，用了 ${sum(d => d.tags.length)} 次；其中换了写法的 ${sum(d => d.counts.tagsConverted)} 次；正文里像标签、没有当成标签的 ${sum(d => d.counts.tagsSuspect)} 处`);
  const formats = [...tally([...atts.values()].filter(a => a.kind === 'image').map(a => a.to.slice(a.to.lastIndexOf('.') + 1)))].map(([k, n]) => `${k} ${n}`).join('，');
  L.push(`附件：图片 ${kind('image')}${formats ? `（${formats}）` : ''}，音频 ${kind('audio')}，其他 ${kind('other')}；缺失 ${sum(d => d.missing.length)}，地址不安全 ${sum(d => d.unsafe.length)}，远程（只留链接，不下载）${sum(d => d.remote.length)}；导出包里没有笔记用到的文件 ${data.files.filter(f => !data.used.has(f)).length}`);
  const splits = ds.filter(d => d.counts.splits).sort((a, b) => a.index - b.index); L.push(`段落没有关、自动断开（写得太乱分不清、当文字留下的也算）：${sum(d => d.counts.splits)} 处${splits.length ? '。原文里如果真写着 <p> 这几个字符，断开后可能就没有了，请核对这几条' : ''}`, ...splits.map(d => `  第 ${d.index} 条（${d.time}）：${d.counts.splits} 处`));
  L.push(`指向别的 flomo 笔记的链接：${sum(d => d.counts.refs)} 处（照原样留着）`, `只留了文字的特殊链接：${sum(d => d.counts.droppedLinks)} 处`);
  const unknown = new Map(); for (const d of ds) for (const [k, n] of d.unknown) unknown.set(k, (unknown.get(k) || 0) + n); const list = m => [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} × ${n}`).join('，') || '没有';
  L.push(`笔记里不认识的结构（文字都留下了）：${list(unknown)}`, `笔记之外的结构：${list(data.outside)}`); if (data.empty) L.push(`没有笔记的网页文件：${data.empty} 个`);
  if (p) { const by = tally(p.items.map(x => x.kind)); L.push('', '和仓库对照：', `  ${balance(p.items)}`, ...Object.entries(KINDS).map(([k, name]) => `  ${name}：${by.get(k) || 0}`)); for (const x of p.items) if (['deleted', 'edited', 'missing', 'duplicate'].includes(x.kind)) L.push(`  ${nameOf(x.kind)}：${x.d.time}  ${short(x.d.fingerprint)}`);
    L.push(...copies(p.now.notes)); if (p.half) L.push(`上一次导入没有完成：还差 ${p.left} 条，重新运行会接着写`); L.push(p.asked ? `“${FLOMO_DIR}”已经在“读取前先问”名单里` : `导入前会先把“${FLOMO_DIR}”加进“读取前先问”名单`); }
  return L;
}
/** 明细：带文件名（含首句），只在使用者指定目录时写，目录必须在仓库外 */
export function writeDetails(vault, dir, data, p){
  const to = vault ? outside(vault, dir, '明细目录') : realTarget(dir); fs.mkdirSync(to, {recursive: true}); const file = path.join(to, `flomo-明细-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}.md`), where = new Map(p ? p.notes.map(n => [n.fp, n.path]) : []), had = new Map(p ? p.now.notes.map(n => [n.fp, n.rel]) : []);
  const row = d => `- ${d.time} ${short(d.fingerprint)} ${where.get(d.fingerprint) ?? had.get(d.fingerprint) ?? d.stem}`, L = ['# flomo 迁移明细', '', '这份明细带有笔记首句，请自己保管。', '', ...report(data, p)];
  const items = p ? p.items : data.drafts.map(d => ({kind: 'new', d})); for (const [k, name] of Object.entries(KINDS)) { const xs = items.filter(x => x.kind === k); if (xs.length) L.push('', `## ${name}`, '', ...xs.map(x => row(x.d))); }
  const notes = [['缺失的附件', d => d.missing], ['地址不安全的附件', d => d.unsafe], ['远程附件', d => d.remote], ['不认识的结构', d => [...d.unknown.keys()]], ['换了写法的标签', d => d.counts.tagsConverted ? d.tags : []]]; for (const [name, f] of notes) { const xs = data.drafts.filter(d => f(d).length); if (xs.length) L.push('', `## ${name}`, '', ...xs.map(d => `${row(d)}：${f(d).join('，')}`)); }
  fs.writeFileSync(file, L.join('\n') + '\n', {flag: 'wx'}); return file;
}
export const saveReport = (vault, p) => readState(vault).save({report: {code: p.code, at: new Date().toISOString()}});
