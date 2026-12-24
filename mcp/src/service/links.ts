// Link names in tool results. A note may link to another note that ai.askRead protects; a file name is content
// too, so such names are left out of the result and only counted. Notes on disk are never changed here; the write
// tools ask the same questions to keep what a result leaves out.
import fs from 'node:fs';
import path from 'node:path';
import {FOLDERS, linkName} from '../../../src/data/index.ts';
import type {IndexLike, IndexTable, Model} from '../../../src/data/types.ts';
import {isExplicitlyAllowedAskRead, isSystemPath, matchesPolicyEntry, normalizePolicyEntry} from '../security.ts';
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
  const list = (abs: string): fs.Dirent[] => {
    try {
      return fs.readdirSync(abs, {withFileTypes: true}).filter(e => !e.isSymbolicLink());
    } catch {
      return []; // Missing or unreadable folder: nothing to list
    }
  };
  const walk = (abs: string, rel: string): void => {
    for (const e of list(abs)) {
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
    const segments = rel.split('/').filter(x => x && x !== '.');
    if (!segments.length || NEVER_LISTED.includes(key(segments[0])) || isSystemPath(rel, configDir)) continue;
    // The folder on disk may be written with other case or decomposed characters than the entry, so it is looked up by name
    let folders = [{abs: vaultRealpath, rel: ''}];
    for (const seg of segments) {
      folders = folders.flatMap(d => list(d.abs)
        .filter(e => e.isDirectory() && key(e.name) === key(seg))
        .map(e => ({abs: path.join(d.abs, e.name), rel: d.rel ? `${d.rel}/${e.name}` : e.name})));
    }
    for (const d of folders) walk(d.abs, d.rel);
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

/** %E6%9A%97 → the characters it stands for; a sequence that is not UTF-8 stays as written. */
const decoded = (s: string): string => s.replace(/(?:%[0-9a-f]{2})+/gi, x => {
  try {
    return decodeURIComponent(x);
  } catch {
    return x;
  }
});
/** The texts in a raw value. YAML reads an unquoted [[a]] as nested lists, and [[a, b]] or [[a: b]] as more than one text. */
function textsOf(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (raw instanceof Date) return [raw.toISOString().slice(0, 10)];
  if (typeof raw !== 'object') return [String(raw as string | number | boolean)];
  const items = Array.isArray(raw)
    ? (raw as unknown[]).map(textsOf)
    : Object.entries(raw).map(([k, v]) => [k, ...textsOf(v), ...textsOf(v).map(x => `${k}: ${x}`)]);
  return [...items.flat(), ...(items.length > 1 ? [',', ', '].map(sep => items.map(x => x.at(-1) ?? '').join(sep)) : [])];
}
const MD_LINK = /\]\(\s*(<[^>]*>|(?:[^()]|\([^()]*\))*)/g;

/**
 * Every note a raw value may point at, as names or paths: the text as a whole, each [[link]] in it, each Markdown link,
 * and the parts of a list written in one string or of an app URI.
 */
function targetsOf(raw: unknown): string[] {
  const found = new Set<string>();
  for (const text of textsOf(raw)) {
    const parts = [text];
    for (const m of text.matchAll(/\[\[([^\]]*(?:\](?!\])[^\]]*)*)\]\]/g)) parts.push(m[1]);
    for (const m of text.matchAll(MD_LINK)) parts.push(m[1], m[1].replace(/\s+["'(][^"')]*["')]?\s*$/, ''));
    parts.push(...text.replace(/\\?\|[^\]]*(?=\]\])/g, '').split(/[[\]()<>"'?&=,，、;；\n]+/));
    for (const part of parts) {
      for (const form of new Set([part, decoded(part)])) {
        const target = form.trim().replace(/^!?\[\[|\]\]$/g, '').replace(/^<|>$/g, '').split(/\\?\|/)[0].split('#')[0].replace(/\\/g, '/').trim();
        if (target) found.add(target);
      }
    }
  }
  return [...found];
}

/** Whether a raw link value points at a protected note, however it is written. `tables` are the folders this field links into. */
function pointsAtProtected(ctx: ServiceBase, raw: unknown, tables: readonly IndexTable[]): boolean {
  return ctx.vault.policy.lists.askRead.length > 0 && targetsOf(raw).some(target => isProtected(ctx, target, tables));
}

function isProtected(ctx: ServiceBase, target: string, tables: readonly IndexTable[]): boolean {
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

/** The link lists of a project note and of a literature note, and the folder each links into. People are returned as written. */
const LIST_TABLES: Record<string, IndexTable> = {goals: 'goals', ideas: 'ideas', literature: 'literature', projects: 'projects'};
/** Whether one entry of a link list is left out of results. Writes keep such an entry in the note as it is. */
export function isHiddenLink(ctx: ServiceBase, field: string, raw: unknown): boolean {
  return !!LIST_TABLES[field] && pointsAtProtected(ctx, raw, [LIST_TABLES[field]]);
}

/** A link list as the index reads it, without the names of protected notes; `hidden` counts what was left out. */
export function visibleLinks(ctx: ServiceBase, notePath: string, field: string): {names: string[]; hidden: number} {
  const v = rawField(ctx, notePath, field);
  const all = Array.isArray(v) ? (v as unknown[]) : v ? [v] : [];
  const shown = all.filter(x => !isHiddenLink(ctx, field, x));
  return {names: shown.map(linkName).filter((x): x is string => !!x), hidden: all.length - shown.length};
}

/** The name a single link field returns, or null when it is empty, not a plain link, or names a protected note (`hidden`: 1). */
export function linkValue(ctx: ServiceBase, raw: unknown, table: IndexTable): {name: string | null; hidden: number} {
  return pointsAtProtected(ctx, raw, [table]) ? {name: null, hidden: 1} : {name: linkName(raw), hidden: 0};
}
export const visibleLink = (ctx: ServiceBase, notePath: string, field: string, table: IndexTable): {name: string | null; hidden: number} =>
  linkValue(ctx, rawField(ctx, notePath, field), table);

const ANY_TABLE: readonly IndexTable[] = ['tasks', 'projects', 'goals', 'ideas', 'literature'];

/** Idea source: free text stays as written, unless it links to a protected note or a part of it is exactly such a note's name. */
export const isHiddenSource = (ctx: ServiceBase, raw: unknown): boolean => pointsAtProtected(ctx, raw, ANY_TABLE);
export function visibleSource(ctx: ServiceBase, notePath: string, value: string): {name: string; hidden: number} {
  return isHiddenSource(ctx, rawField(ctx, notePath, 'source')) ? {name: '', hidden: 1} : {name: value, hidden: 0};
}

/**
 * Drops links from the model that only a hidden entry stands for (a protected note may have the name of a readable one),
 * so an update compares against the same lists the client was given.
 */
export function dropHiddenLinks(ctx: ServiceBase, model: Model): void {
  const seen = (notePath: string, field: string, ids: string[], notes: readonly {id: string; title: string; citekey?: string}[]): string[] => {
    const {names, hidden} = visibleLinks(ctx, notePath, field);
    if (!hidden) return ids;
    const shown = new Set(names);
    return ids.filter(id => {
      const n = notes.find(x => x.id === id);
      return [n?.title, n?.citekey, id.split('/').pop()!.replace(/\.md$/, '')].some(x => !!x && shown.has(x));
    });
  };
  for (const p of model.projects) {
    p.goalIds = seen(p.id, 'goals', p.goalIds, model.goals);
    p.ideaIds = seen(p.id, 'ideas', p.ideaIds, model.ideas);
    p.literatureIds = seen(p.id, 'literature', p.literatureIds, model.literature);
  }
  for (const l of model.literature) l.projectIds = seen(l.id, 'projects', l.projectIds, model.projects);
}

/** `{<field>_redacted_count: n}` for each field that left something out; empty when nothing was. */
export function redactedCounts(hidden: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(hidden).filter(([, n]) => n > 0).map(([f, n]) => [`${f}_redacted_count`, n]));
}
