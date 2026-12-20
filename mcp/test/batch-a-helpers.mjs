// Shared helpers for the Batch A suites (goals, ideas, reviews, stdio). Fixtures are fictional.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {parseCliArgs} from '../src/config.ts';
import {VaultManager} from '../src/fs-vault.ts';
import {TidelineService} from '../src/service.ts';
import {createRichTempVault, readVaultFile, writeVaultFile} from './helpers.mjs';

export {createRichTempVault, readVaultFile, writeVaultFile};

export function makeService(env, extraArgs = [], hooks = {}) {
  const parsed = parseCliArgs(['--vault', env.vaultDir, '--undo-dir', env.undoDir, ...extraArgs], {});
  const vault = new VaultManager(parsed.options, hooks);
  return new TidelineService(vault);
}

/** Every file under dir → sha256 (relative POSIX paths). */
export function snapshotTree(dir) {
  const out = {};
  const walk = (cur, rel) => {
    for (const e of fs.readdirSync(cur, {withFileTypes: true})) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) walk(full, r);
      else out[r] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(dir, '');
  return out;
}

export function readBytes(vaultDir, rel) {
  return fs.readFileSync(path.join(vaultDir, ...rel.split('/')));
}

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

export function clearUndo(env) {
  for (const f of fs.readdirSync(env.undoDir)) fs.rmSync(path.join(env.undoDir, f), {force: true});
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

export async function expectCode(promise, code, label) {
  let err = null;
  try {
    await promise;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `${label}: expected ${code}, but the call succeeded`);
  assert.equal(err.code, code, `${label}: expected ${code}, got ${err.code}: ${err.message}`);
  return err;
}

export function suite(name) {
  let passed = 0;
  let failed = 0;
  const check = async (label, fn) => {
    try {
      await fn();
      passed++;
      console.log(`✓ ${label}`);
    } catch (e) {
      failed++;
      console.error(`✗ ${label}\n${e?.stack || e}`);
    }
  };
  const done = () => {
    console.log(`${name}: passed=${passed}, failed=${failed}`);
    process.exitCode = failed ? 1 : 0;
  };
  return {check, done};
}
