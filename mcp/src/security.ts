import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {defaultLists, locate} from '../../src/ai/policy.ts';
import {FOLDERS} from '../../src/data/index.ts';
import type {PolicyLists} from '../../src/data/types.ts';
import {isSameOrInside, TidelineMcpError} from './config.ts';
import type {McpOptions} from './config.ts';
import {splitRawFrontmatter} from './yaml-io.ts';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const HAS_CTRL = /[\x00-\x1f\x7f]/;
const DRIVE_REL = /^[a-zA-Z]:(?![\\/])/;

export function assertSafeKeyName(key: string, fieldName = 'key'): void {
  if (FORBIDDEN_KEYS.has(key)) {
    throw new TidelineMcpError(
      'PROTOTYPE_POLLUTION_DENIED',
      `Forbidden key name "${key}" in ${fieldName}.`,
      {field: fieldName, key},
    );
  }
}

export function assertNoProtoPollution(value: unknown, trail = ''): void {
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoProtoPollution(value[i], `${trail}[${i}]`);
    }
    return;
  }
  const rec = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(rec)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new TidelineMcpError(
        'PROTOTYPE_POLLUTION_DENIED',
        `Forbidden prototype key "${key}" detected${trail ? ` at ${trail}` : ''}.`,
        {key, path: trail},
      );
    }
    assertNoProtoPollution(rec[key], trail ? `${trail}.${key}` : key);
  }
}

export function systemDirSet(configDir: string): Set<string> {
  return new Set([configDir.normalize('NFC').toLowerCase(), '.obsidian', '.git', '.trash']);
}

export function isSystemPath(rel: string, configDir: string): boolean {
  const norm = rel.normalize('NFC').replace(/\\/g, '/').replace(/^\.?\//, '');
  if (!norm) return false;
  const first = norm.split('/')[0].toLowerCase();
  return systemDirSet(configDir).has(first);
}

export interface SafeVaultPath {
  rel: string;
  abs: string;
}

/**
 * Lexical + physical path containment check:
 * 1. Rejects control chars, .., UNC, drive-relative, Windows ADS (:), trailing dot/space.
 * 2. Reuses Tideline's locate() from src/ai/policy.ts.
 * 3. Permanently blocks .obsidian / configDir / .git / .trash.
 * 4. Walks every segment with fs.lstatSync to reject symlinks & NTFS Junctions.
 * 5. Verifies fs.realpathSync of deepest existing ancestor stays inside vaultRealpath.
 */
export function resolveSafeVaultPath(
  inputPath: string,
  vaultRealpath: string,
  configDir: string,
  opts: {allowRoot?: boolean} = {},
): SafeVaultPath {
  if (typeof inputPath !== 'string' || HAS_CTRL.test(inputPath)) {
    throw new TidelineMcpError('PATH_ESCAPE_DENIED', 'Invalid or control-character path.');
  }
  const raw = inputPath;
  if (!raw.trim() && !opts.allowRoot) {
    throw new TidelineMcpError('PATH_ESCAPE_DENIED', 'Empty path is not allowed.');
  }
  const slashed = raw.replace(/\\/g, '/');
  if (
    slashed.startsWith('//') ||
    DRIVE_REL.test(raw) ||
    slashed.split('/').some(seg => seg === '..' || (seg !== '' && seg !== '.' && /[. ]$/.test(seg))) ||
    /:/.test(slashed.replace(/^[a-zA-Z]:\//, ''))
  ) {
    throw new TidelineMcpError('PATH_ESCAPE_DENIED', `Path rejected by lexical safety check: ${inputPath}`, {
      path: inputPath,
    });
  }

  const loc = locate(raw, vaultRealpath);
  if (!loc || loc.rel === null) {
    throw new TidelineMcpError('PATH_ESCAPE_DENIED', `Path escapes vault root: ${inputPath}`, {path: inputPath});
  }
  if (!opts.allowRoot && loc.rel === '') {
    throw new TidelineMcpError('PATH_ESCAPE_DENIED', 'Vault root path is not a valid note path.');
  }
  if (loc.rel && isSystemPath(loc.rel, configDir)) {
    throw new TidelineMcpError(
      'SYSTEM_DIR_DENIED',
      `Access to system directory is permanently denied: ${loc.rel}`,
      {path: loc.rel},
    );
  }

  // Physical containment check: walk every segment with lstatSync (rejects symlinks & Windows NTFS junctions)
  const segments = loc.rel ? loc.rel.split('/') : [];
  let cur = vaultRealpath;
  let deepestExisting = vaultRealpath;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') break;
      if (code === 'ENOTDIR') {
        throw new TidelineMcpError('PATH_ESCAPE_DENIED', `Invalid path component: ${loc.rel}`);
      }
      throw e;
    }
    if (st.isSymbolicLink()) {
      throw new TidelineMcpError(
        'SYMLINK_DENIED',
        `Symbolic link or junction is not allowed inside vault: ${loc.rel}`,
        {path: loc.rel},
      );
    }
    deepestExisting = cur;
  }

  const realDeepest = fs.realpathSync(deepestExisting);
  if (!isSameOrInside(realDeepest, vaultRealpath)) {
    throw new TidelineMcpError(
      'SYMLINK_DENIED',
      `Resolved physical path escapes vault root: ${loc.rel}`,
      {path: loc.rel},
    );
  }

  const abs = segments.length ? path.join(vaultRealpath, ...segments) : vaultRealpath;
  return {rel: loc.rel, abs};
}

/** A list entry or a path in the form both are compared in: forward slashes, no leading ./ or /, composed characters (NFC). */
export function normalizePolicyEntry(entry: string): string {
  let s = entry.normalize('NFC').replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  while (s.startsWith('./') || s.startsWith('/')) {
    s = s.startsWith('./') ? s.slice(2) : s.slice(1);
    s = s.replace(/\/{2,}/g, '/');
  }
  return s;
}

export function matchesPolicyEntry(rel: string, entry: string): boolean {
  const normEntry = normalizePolicyEntry(entry);
  if (!normEntry) return false;
  const a = normalizePolicyEntry(rel).toLowerCase();
  const b = normEntry.toLowerCase();
  if (b.endsWith('/')) {
    return a === b.slice(0, -1) || a.startsWith(b);
  }
  return a === b;
}

export interface LivePolicy {
  lists: PolicyLists;
  degraded: boolean;
  warning?: string;
}

function parseStringList(v: unknown): string[] | null {
  if (v === undefined) return null;
  if (typeof v === 'string') return v.trim() ? [v.trim()] : [];
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== 'string') return null;
    const t = item.trim();
    if (t) out.push(t);
  }
  return out;
}

function withPermanentNoWrite(list: string[], configDir: string): string[] {
  const permanent = [`${configDir}/`, '.obsidian/', '.git/', '.trash/', FOLDERS.config];
  const merged = [...list];
  for (const item of permanent) {
    if (!merged.some(x => normalizePolicyEntry(x).toLowerCase() === normalizePolicyEntry(item).toLowerCase())) {
      merged.push(item);
    }
  }
  return merged;
}

/**
 * Loads Tideline's live protection policy from 潮线/配置.md.
 * If missing, unreadable, or malformed YAML, falls back to the strictest defaultLists(configDir).
 */
export function loadLivePolicy(vaultRealpath: string, configDir: string): LivePolicy {
  const defaults = defaultLists(configDir);
  const strictFallback = (warning: string): LivePolicy => ({
    lists: {
      askRead: [...defaults.askRead],
      noWrite: withPermanentNoWrite(defaults.noWrite, configDir),
      autoWrite: [],
    },
    degraded: true,
    warning,
  });

  let safe: SafeVaultPath;
  try {
    safe = resolveSafeVaultPath(FOLDERS.config, vaultRealpath, configDir);
  } catch (e) {
    return strictFallback(`Config path failed safety check: ${(e as Error).message}`);
  }

  let raw: string;
  try {
    raw = fs.readFileSync(safe.abs, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return {
        lists: {
          askRead: [...defaults.askRead],
          noWrite: withPermanentNoWrite(defaults.noWrite, configDir),
          autoWrite: [],
        },
        degraded: false,
      };
    }
    return strictFallback(`Failed to read ${FOLDERS.config}: ${(e as Error).message}`);
  }

  const split = splitRawFrontmatter(raw);
  if (!split.hasFm) {
    return strictFallback(`${FOLDERS.config} has no valid YAML frontmatter; using strict defaults.`);
  }

  const doc = YAML.parseDocument(split.rawYaml);
  if (doc.errors.length > 0) {
    return strictFallback(`${FOLDERS.config} contains invalid YAML; using strict defaults.`);
  }

  const parsed = doc.toJS() as unknown;
  if (parsed !== null && parsed !== undefined && (typeof parsed !== 'object' || Array.isArray(parsed))) {
    return strictFallback(`${FOLDERS.config} frontmatter is not a mapping; using strict defaults.`);
  }

  const fm = (parsed || {}) as Record<string, unknown>;
  try {
    assertNoProtoPollution(fm, 'config.frontmatter');
  } catch {
    return strictFallback(`${FOLDERS.config} contains forbidden prototype keys; using strict defaults.`);
  }

  const ai = fm.ai;
  if (ai === undefined || ai === null) {
    return {
      lists: {
        askRead: [...defaults.askRead],
        noWrite: withPermanentNoWrite(defaults.noWrite, configDir),
        autoWrite: [],
      },
      degraded: false,
    };
  }
  if (typeof ai !== 'object' || Array.isArray(ai)) {
    return strictFallback(`${FOLDERS.config} ai field is malformed; using strict defaults.`);
  }

  const aiObj = ai as Record<string, unknown>;
  const askReadParsed = aiObj.askRead === undefined ? [...defaults.askRead] : parseStringList(aiObj.askRead);
  const noWriteParsed = aiObj.noWrite === undefined ? [...defaults.noWrite] : parseStringList(aiObj.noWrite);
  const autoWriteParsed = aiObj.autoWrite === undefined ? [] : parseStringList(aiObj.autoWrite);

  if (askReadParsed === null || noWriteParsed === null || autoWriteParsed === null) {
    return strictFallback(`${FOLDERS.config} ai lists are malformed; using strict defaults.`);
  }

  return {
    lists: {
      askRead: askReadParsed,
      noWrite: withPermanentNoWrite(noWriteParsed, configDir),
      autoWrite: autoWriteParsed,
    },
    degraded: false,
  };
}

export function isExplicitlyAllowedAskRead(rel: string, options: McpOptions): boolean {
  if (isSystemPath(rel, options.configDir)) return false;
  return options.allowAskReadPaths.some(entry => {
    if (isSystemPath(entry, options.configDir)) return false;
    return matchesPolicyEntry(rel, entry);
  });
}

export function canReadByPolicy(rel: string, policy: LivePolicy, options: McpOptions): boolean {
  if (isSystemPath(rel, options.configDir)) return false;
  const hitsAsk = policy.lists.askRead.some(entry => matchesPolicyEntry(rel, entry));
  if (!hitsAsk) return true;
  return isExplicitlyAllowedAskRead(rel, options);
}

export function assertCanRead(rel: string, policy: LivePolicy, options: McpOptions): void {
  if (isSystemPath(rel, options.configDir)) {
    throw new TidelineMcpError('SYSTEM_DIR_DENIED', `Reading system directory is permanently denied: ${rel}`, {
      path: rel,
    });
  }
  if (!canReadByPolicy(rel, policy, options)) {
    throw new TidelineMcpError(
      'POLICY_ASK_READ_DENIED',
      `Read denied by ai.askRead policy for "${rel}". Pass --allow-ask-read-paths to explicitly allow this directory.`,
      {path: rel},
    );
  }
}

export function assertCanWrite(rel: string, policy: LivePolicy, options: McpOptions): void {
  if (options.readOnly) {
    throw new TidelineMcpError('READ_ONLY_DENIED', 'Server is running in --read-only mode; write operations are denied.', {
      path: rel,
    });
  }
  if (isSystemPath(rel, options.configDir)) {
    throw new TidelineMcpError('SYSTEM_DIR_DENIED', `Writing system directory is permanently denied: ${rel}`, {
      path: rel,
    });
  }
  if (matchesPolicyEntry(rel, FOLDERS.config)) {
    throw new TidelineMcpError('POLICY_NO_WRITE_DENIED', `Modifying ${FOLDERS.config} via MCP is permanently denied.`, {
      path: rel,
    });
  }
  const blocked = policy.lists.noWrite.find(entry => matchesPolicyEntry(rel, entry));
  if (blocked) {
    throw new TidelineMcpError(
      'POLICY_NO_WRITE_DENIED',
      `Write denied by ai.noWrite policy ("${blocked}") for "${rel}".`,
      {path: rel, rule: blocked},
    );
  }
  // If path is also protected by ai.askRead (e.g. 日记/), require explicit allow-ask-read-paths
  if (!canReadByPolicy(rel, policy, options)) {
    throw new TidelineMcpError(
      'POLICY_ASK_READ_DENIED',
      `Write requires read access denied by ai.askRead policy for "${rel}".`,
      {path: rel},
    );
  }
}

export function assertAllowedBusinessPath(
  rel: string,
  allowedPrefixes: readonly string[],
  exactPaths: readonly string[] = [],
): void {
  const norm = rel.replace(/\\/g, '/');
  if (exactPaths.includes(norm)) return;
  if (allowedPrefixes.some(p => norm.startsWith(p.endsWith('/') ? p : `${p}/`))) return;
  throw new TidelineMcpError(
    'DIRECTORY_NOT_ALLOWED',
    `Path "${rel}" is outside the allowed Tideline business directories.`,
    {path: rel},
  );
}
