// Link names in tool results. A note may link to another note that ai.askRead protects; a file name is content
// too, so such names are left out of the result and only counted. Notes on disk are never changed here.
import fs from 'node:fs';
import path from 'node:path';
import {FOLDERS, linkName} from '../../../src/data/index.ts';
import type {IndexLike, IndexTable} from '../../../src/data/types.ts';
import {isExplicitlyAllowedAskRead, matchesPolicyEntry, normalizePolicyEntry, resolveSafeVaultPath} from '../security.ts';
import type {LivePolicy} from '../security.ts';
import type {ServiceBase} from './shared.ts';

const key = (s: string): string => s.normalize('NFC').toLowerCase();
const stem = (p: string): string => key(p.split('/').pop()!.replace(/\.md$/i, ''));

/** Files ai.askRead protects: names only, never opened, and never from the two folders below. The policy object is replaced on every refresh, so is this. */
interface ProtectedFiles {
  paths: string[];
  stems: Set<string>;
}
/** 人物/ and 书籍/ are never touched on disk, not even listed: a bare link to a note there is treated like a link to no note. */
const NEVER_LISTED: readonly string[] = [FOLDERS.people, FOLDERS.books].map(key);
const protectedFiles = new WeakMap<LivePolicy, ProtectedFiles>();
/** Names of the notes in each index table, rebuilt when the index changes. */
const readableNames = new WeakMap<IndexLike, {version: number; byTable: Map<IndexTable, Set<string>>}>();

function needsAsk(ctx: ServiceBase, rel: string): boolean {
  const {policy, options} = ctx.vault;
  return policy.lists.askRead.some(entry => matchesPolicyEntry(rel, entry)) && !isExplicitlyAllowedAskRead(rel, options);
}

function listProtected(ctx: ServiceBase): ProtectedFiles {
  const known = protectedFiles.get(ctx.vault.policy);
  if (known) return known;
  const {vaultRealpath, configDir} = ctx.vault.options;
  const out: string[] = [];
  const walk = (abs: string, rel: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs, {withFileTypes: true});
    } catch {
      return; // Missing or unreadable folder: nothing to list
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const childRel = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(path.join(abs, e.name), childRel);
      else if (needsAsk(ctx, childRel)) out.push(key(childRel));
    }
  };
  for (const entry of ctx.vault.policy.lists.askRead) {
    const rel = normalizePolicyEntry(entry);
    if (!rel) continue;
    if (!rel.endsWith('/')) {
      if (needsAsk(ctx, rel)) out.push(key(rel));
      continue;
    }
    if (NEVER_LISTED.includes(key(rel.split('/')[0]))) continue;
    try {
      const safe = resolveSafeVaultPath(rel.replace(/\/+$/, ''), vaultRealpath, configDir);
      walk(safe.abs, safe.rel);
    } catch {
      // System folder or a path outside the vault: never listed
    }
  }
  const found = {paths: out, stems: new Set(out.map(stem))};
  protectedFiles.set(ctx.vault.policy, found);
  return found;
}

function hasReadableNote(ctx: ServiceBase, name: string, table: IndexTable): boolean {
  const index: IndexLike = ctx.vault.index;
  let cached = readableNames.get(index);
  if (cached?.version !== index.version) readableNames.set(index, (cached = {version: index.version, byTable: new Map()}));
  let names = cached.byTable.get(table);
  if (!names) {
    names = new Set([...index[table].keys()].map(stem));
    // Literature is also linked by Zotero title or citekey
    if (table === 'literature') for (const n of index.literature.values()) for (const x of [n.title, n.citekey]) if (x) names.add(key(x));
    cached.byTable.set(table, names);
  }
  return names.has(name);
}

/** Whether a link value points at a protected note. `tables` are the folders this field links into. */
function pointsAtProtected(ctx: ServiceBase, raw: string, tables: readonly IndexTable[]): boolean {
  if (!ctx.vault.policy.lists.askRead.length) return false;
  const target = raw.replace(/^\[\[|\]\]$/g, '').split('|')[0].split('#')[0].trim().replace(/\\/g, '/');
  if (target.includes('/')) {
    const rel = path.posix.normalize(normalizePolicyEntry(target)).replace(/^(\.\.\/)+/, '');
    const note = /\.md$/i.test(rel) ? rel : `${rel}.md`;
    if (needsAsk(ctx, rel) || needsAsk(ctx, note)) return true;
    // Obsidian also resolves the tail of a path ([[folder/note]] for a/folder/note.md)
    const tails = [key(`/${rel}`), key(`/${note}`)];
    if (listProtected(ctx).paths.some(p => tails.some(t => `/${p}`.endsWith(t)))) return true;
  }
  const name = stem(target);
  if (!name || tables.some(t => hasReadableNote(ctx, name, t))) return false;
  if (listProtected(ctx).stems.has(name)) return true;
  // No such note anywhere: the name still belongs to a protected folder when that is where the field links to
  const folders = tables.flatMap(t => (t === 'literature' ? [FOLDERS.literature, ...ctx.vault.options.zoteroFolders] : [FOLDERS[t]]));
  return tables.length === 1 && folders.some(f => needsAsk(ctx, `${f}/${name}.md`));
}

const rawField = (ctx: ServiceBase, notePath: string, field: string): unknown => ctx.vault.index.source.frontmatter(notePath)?.[field];

/** A link list as the index reads it, without the names of protected notes; `hidden` counts what was left out. */
export function visibleLinks(ctx: ServiceBase, notePath: string, field: string, table: IndexTable): {names: string[]; hidden: number} {
  const v = rawField(ctx, notePath, field);
  const all = (Array.isArray(v) ? (v as unknown[]) : v ? [v] : []).filter((x): x is string => !!linkName(x));
  const shown = all.filter(x => !pointsAtProtected(ctx, x, [table]));
  return {names: shown.map(x => linkName(x)!), hidden: all.length - shown.length};
}

/** A single link field: `value` as indexed, or null when it names a protected note. */
export function visibleLink(ctx: ServiceBase, notePath: string, field: string, value: string | null, table: IndexTable): {name: string | null; hidden: number} {
  const raw = rawField(ctx, notePath, field);
  const hide = !!value && typeof raw === 'string' && pointsAtProtected(ctx, raw, [table]);
  return hide ? {name: null, hidden: 1} : {name: value, hidden: 0};
}

const ANY_TABLE: readonly IndexTable[] = ['tasks', 'projects', 'goals', 'ideas', 'literature'];

/** Idea source: free text stays as written; a link or a path to a protected note becomes ''. */
export function visibleSource(ctx: ServiceBase, notePath: string, value: string): {name: string; hidden: number} {
  const raw = rawField(ctx, notePath, 'source');
  const hide = !!value && typeof raw === 'string' && /\[\[|[\\/]/.test(raw) && pointsAtProtected(ctx, raw, ANY_TABLE);
  return hide ? {name: '', hidden: 1} : {name: value, hidden: 0};
}

/** `{<field>_redacted_count: n}` for each field that left something out; empty when nothing was. */
export function redactedCounts(hidden: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(hidden).filter(([, n]) => n > 0).map(([f, n]) => [`${f}_redacted_count`, n]));
}
