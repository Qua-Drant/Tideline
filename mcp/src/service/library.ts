// Library tools: list_library and get_library_item (read), update_library_item (write) for 文献/, the Zotero folders and 书籍/.
// A book can be tens of thousands of characters long, so no call returns more than READ_LIMIT characters of a note, and a write
// touches only the reading properties, the project links, the opening conclusion and ## 笔记. There is no way to replace a body
// or to create a note here. What Zotero Integration's template wrote (properties and text) is never changed.
import {bodyOf, splitFm} from '../../../src/data/frontmatter.ts';
import {base, FOLDERS, linkName} from '../../../src/data/index.ts';
import type {Frontmatter, IndexLibraryItem, IndexProject} from '../../../src/data/types.ts';
import {zoteroFields} from '../../../src/data/zotero.ts';
import {TidelineMcpError} from '../config.ts';
import {firstParagraph, insertBlock, listHeadings} from '../markdown-sections.ts';
import type {Heading} from '../markdown-sections.ts';
import {assertAllowedBusinessPath, assertCanRead, assertCanWrite, assertNoProtoPollution, canReadByPolicy, resolveSafeVaultPath} from '../security.ts';
import {detectEol, keepUntouchedKeys, parseFrontmatterObject, updateFrontmatterAst, updateFrontmatterLinkListAst} from '../yaml-io.ts';
import {isHiddenLink, redactedCounts, visibleLinks} from './links.ts';
import {assertEnum, assertKnownKeys, assertValidDate, collectMetaFromOutcomes, graphemePrefix, localClock} from './shared.ts';
import type {ServiceBase} from './shared.ts';

export const LITERATURE_STAGES = ['inbox', 'skimmed', 'to-deep', 'deep-done', 'dropped'] as const;
export const BOOK_STAGES = ['want', 'reading', 'done'] as const;
export const LIBRARY_STAGES = [...LITERATURE_STAGES, ...BOOK_STAGES] as const;
export type LibraryStage = (typeof LIBRARY_STAGES)[number];
export type LibraryKind = IndexLibraryItem['kind'];
const KINDS = ['literature', 'book'] as const;

/** The most characters (Unicode code points) of a note one call returns. */
export const READ_LIMIT = 8000;
/**
 * The most each part of the default view takes. The whole answer, field names and indentation included, stays within READ_LIMIT, so
 * parts are measured as they are sent: a line break or a quote counts as two characters, a list entry has a line of its own.
 */
const PART = {title: 200, authors: 300, type: 80, citekey: 100, keywords: 600, projects: 600, conclusion: 900, notes: 4000, outline: 3500};
const LIST_MAX = 50;
/** What the outline leaves for ## 笔记 when both are long. */
const NOTES_FIRST = 2000;
const SUMMARY_LENGTH = 160;
export const CONCLUSION_MAX = 2000;
export const NOTES_MAX = 20_000;
const NOTES_TITLE = '笔记';

const countChars = (s: string): number => s.length - (s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);
const sentLength = (s: string): number => JSON.stringify(s).length - 2;
/** The longest start of `s` that takes at most `max` characters when sent. */
function clip(s: string, max: number): string {
  if (sentLength(s) <= max) return s;
  let out = '';
  let left = max;
  for (const c of s) {
    if ((left -= sentLength(c)) < 0) break;
    out += c;
  }
  return out;
}
/** Leading entries that fit in `max` characters together with 8 for the indentation, quotes and comma of each. */
function clipList(list: readonly string[], max: number): string[] {
  let left = max;
  return list.slice(0, LIST_MAX).map(x => clip(x, 120)).filter(x => (left -= sentLength(x) + 8) >= 0);
}
const invalid = (message: string, details?: Record<string, unknown>) => new TidelineMcpError('INVALID_ARGUMENTS', message, details);

// =========================================================================
// Reading a note: conclusion, ## 笔记, outline
// =========================================================================

/** Text the plugin does not show as the conclusion of a Zotero note (src/data/index.ts), because templates start like this. */
const NOT_A_CONCLUSION = /^(?:abstract|annotations|highlights|[#>])/i;

function conclusionOf(item: IndexLibraryItem, body: string): string {
  const p = firstParagraph(body);
  const text = p ? body.slice(p.start, p.end).trim() : '';
  return item.source === 'zotero' && NOT_A_CONCLUSION.test(text) ? '' : text;
}

/** Heading names zoteroFields() reads the abstract and the annotations from, at any level. */
const TEMPLATE_HEADINGS = new Set(['abstract', '摘要', 'summary', 'annotations', 'highlights', 'notes', '摘录', '标注', '批注']);
const isTemplateHeading = (h: Heading): boolean => TEMPLATE_HEADINGS.has(h.title.replace(/[*_`]|#+$/g, '').trim().toLowerCase());

/**
 * The text under the first "## 笔记", up to the next heading of level 1 or 2. In a Zotero note it also ends before anything the
 * template owns: a heading such as "### Annotations" or a %% … %% line (persist markers, import date).
 */
function notesRegion(body: string, zotero: boolean): {from: number; to: number} | null {
  const {headings} = listHeadings(body);
  const at = headings.findIndex(h => h.level === 2 && h.title === NOTES_TITLE);
  if (at < 0) return null;
  let from = headings[at].end;
  let to = headings.slice(at + 1).find(h => h.level <= 2 || (zotero && isTemplateHeading(h)))?.start ?? body.length;
  if (zotero) {
    const begin = /^\s*%%[ \t]*begin\b[^\r\n]*%%[ \t]*(?:\r?\n|$)/i.exec(body.slice(from, to));
    if (begin) from += begin[0].length;
    const marker = body.slice(from, to).search(/^[ \t]*%%[^\r\n]*%%[ \t]*\r?$/m);
    if (marker >= 0) to = from + marker;
  }
  return {from, to};
}

const notesOf = (item: IndexLibraryItem, body: string): string | null => {
  const r = notesRegion(body, item.source === 'zotero');
  return r && body.slice(r.from, r.to).trim();
};

/** Metadata of one item: links to protected projects are left out and counted, over-long values are cut and named in clipped_fields. */
function itemMeta(ctx: ServiceBase, item: IndexLibraryItem, body: string) {
  const projects = visibleLinks(ctx, item.path, 'projects');
  const full = {title: item.title, authors: item.authors, type: item.type, citekey: item.citekey ?? '', keywords: item.keywords.filter(k => k.trim()), projects: projects.names};
  const cut = {
    title: clip(full.title, PART.title),
    authors: clip(full.authors, PART.authors),
    type: clip(full.type, PART.type),
    citekey: clip(full.citekey, PART.citekey),
    keywords: clipList(full.keywords, PART.keywords),
    projects: clipList(full.projects, PART.projects),
  };
  const clipped = (Object.keys(cut) as (keyof typeof cut)[]).filter(k => JSON.stringify(cut[k]) !== JSON.stringify(full[k]));
  return {
    id: item.id,
    kind: item.kind,
    path: item.path,
    title: cut.title,
    ...(item.source === 'zotero' ? {source: 'zotero' as const, citekey: cut.citekey || null} : {}),
    stage: clip(item.stage, 40),
    authors: cut.authors,
    year: Number.isFinite(item.year) ? item.year : null,
    type: cut.type,
    added: item.added,
    started: item.started,
    read: item.read,
    favorite: item.favorite,
    progress: item.progress,
    keywords: cut.keywords,
    projects: cut.projects,
    ...redactedCounts({projects: projects.hidden}),
    ...(clipped.length ? {clipped_fields: clipped} : {}),
    total_chars: countChars(body),
  };
}

function listEntry(ctx: ServiceBase, item: IndexLibraryItem, body: string) {
  const conclusion = conclusionOf(item, body).replace(/\s+/g, ' ');
  const {text} = graphemePrefix(clip(conclusion, PART.conclusion), SUMMARY_LENGTH);
  return {...itemMeta(ctx, item, body), conclusion: text, conclusion_truncated: text !== conclusion};
}

const readBody = async (ctx: ServiceBase, item: IndexLibraryItem): Promise<string> => bodyOf(await ctx.vault.index.source.read(item.path));

async function refreshLibrary(ctx: ServiceBase): Promise<void> {
  ctx.vault.includeBooks();
  await ctx.vault.refresh();
}

function readableItems(ctx: ServiceBase, kind?: LibraryKind): IndexLibraryItem[] {
  const {literature, books} = ctx.vault.index;
  return [...(kind === 'book' ? [] : literature.values()), ...(kind === 'literature' ? [] : books.values())]
    .filter(x => canReadByPolicy(x.path, ctx.vault.policy, ctx.vault.options));
}

/** Finds an item by path, file name, title or citekey. A file name wins over the title of another note, as in Obsidian links. */
function resolveItem(ctx: ServiceBase, ref: string, kind?: LibraryKind): IndexLibraryItem {
  if (typeof ref !== 'string' || !ref.trim()) throw invalid('Library item id is required.');
  const items = readableItems(ctx, kind);
  const raw = ref.trim();
  const name = /^\[\[[^\]]+\]\]$/.test(raw) ? linkName(raw)! : raw;
  const ways: ((x: IndexLibraryItem) => boolean)[] = [x => x.path === raw, x => base(x.path) === name || `${base(x.path)}.md` === name, x => x.title === name || x.citekey === name];
  for (const way of ways) {
    const hits = items.filter(way);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) throw invalid(`Ambiguous library item "${raw}"; pass its relative path instead.`, {matches: hits.slice(0, LIST_MAX).map(x => x.path)});
  }
  const {policy, options} = ctx.vault;
  // Not found. Say so the way the other tools do: unsafe, foreign and protected paths each have their own error
  if (/[\\/]|\.\.|[\x00-\x1f\x7f]/.test(ref)) {
    const {rel} = resolveSafeVaultPath(ref, options.vaultRealpath, options.configDir);
    assertAllowedBusinessPath(rel, [FOLDERS.literature, FOLDERS.books, ...options.zoteroFolders]);
    assertCanRead(rel, policy, options);
    const found = items.find(x => x.path === rel || x.path === `${rel}.md`);
    if (found) return found;
  } else {
    const folders = [...(kind === 'book' ? [] : [FOLDERS.literature, ...options.zoteroFolders]), ...(kind === 'literature' ? [] : [FOLDERS.books])];
    for (const f of folders) assertCanRead(`${f}/${name.replace(/\.md$/, '')}.md`, policy, options);
  }
  throw new TidelineMcpError('NOT_FOUND', `Library item not found: ${ref}`, {id: ref});
}

// =========================================================================
// list_library
// =========================================================================

export interface ListLibraryParams {
  kind?: LibraryKind | 'all';
  stage?: LibraryStage;
  project?: string;
  keyword?: string;
  favorite?: boolean;
  query?: string;
  limit?: number;
}

const LIST_KEYS = ['kind', 'stage', 'project', 'keyword', 'favorite', 'query', 'limit'];

export async function listLibrary(ctx: ServiceBase, params: ListLibraryParams = {}) {
  assertNoProtoPollution(params, 'list_library');
  assertKnownKeys(params, LIST_KEYS, 'list_library');
  assertEnum(params.kind, [...KINDS, 'all'], 'kind');
  assertEnum(params.stage, LIBRARY_STAGES, 'stage');
  await refreshLibrary(ctx);
  const project = params.project !== undefined ? (linkName(params.project.trim()) || params.project.trim()).replace(/\.md$/, '') : null;
  const keyword = params.keyword?.trim().replace(/^#/, '').toLowerCase();
  const q = params.query?.trim().toLowerCase() || '';
  const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);

  const found: {item: IndexLibraryItem; body: string}[] = [];
  for (const item of readableItems(ctx, params.kind === 'all' ? undefined : params.kind)) {
    if (params.stage !== undefined && item.stage !== params.stage) continue;
    if (params.favorite !== undefined && item.favorite !== params.favorite) continue;
    if (project !== null && !visibleLinks(ctx, item.path, 'projects').names.includes(project)) continue;
    if (keyword !== undefined && !item.keywords.some(k => k.toLowerCase() === keyword)) continue;
    const body = await readBody(ctx, item);
    // The same fields as the search box of the library page, plus the citekey. Body text is neither searched nor returned
    if (q && ![item.title, conclusionOf(item, body), item.authors, item.citekey ?? '', ...item.keywords].some(x => x.toLowerCase().includes(q))) continue;
    found.push({item, body});
  }
  found.sort((a, b) => (b.item.added ?? '').localeCompare(a.item.added ?? '') || a.item.title.localeCompare(b.item.title, 'zh'));
  return {
    total: found.length,
    returned: Math.min(found.length, limit),
    items: found.slice(0, limit).map(x => listEntry(ctx, x.item, x.body)),
  };
}

// =========================================================================
// get_library_item
// =========================================================================

export interface GetLibraryItemParams {
  id: string;
  kind?: LibraryKind;
  section?: string;
  offset?: number;
  limit?: number;
}

const GET_KEYS = ['id', 'kind', 'section', 'offset', 'limit'];

/** Second-level headings that have a title, as many as fit in `max` characters; a note without any lists its highest level instead. Offsets count characters of the body. */
function outlineOf(body: string, max: number) {
  const {headings} = listHeadings(body);
  const titled = headings.filter(h => h.title);
  const level = titled.some(h => h.level === 2) ? 2 : titled.reduce((m, h) => Math.min(m, h.level), 6);
  const own = titled.filter(h => h.level === level);
  let left = max;
  let pos = 0;
  let chars = 0;
  const shown: {title: string; offset: number; chars: number}[] = [];
  for (const h of own.slice(0, LIST_MAX)) {
    chars += countChars(body.slice(pos, h.start));
    pos = h.start;
    const entry = {title: clip(h.title, 80), offset: chars, chars: countChars(sectionText(body, headings, h))};
    if ((left -= JSON.stringify(entry, null, 2).length + 22) < 0) break; // 22: five lines indented by four more, a comma and a line break
    shown.push(entry);
  }
  return {outline_level: own.length ? level : null, outline_total: own.length, outline: shown};
}

/** Text under a heading up to the next one of the same or a higher level, without blank lines at either end. */
function sectionText(body: string, headings: readonly Heading[], h: Heading): string {
  const next = headings.find(x => x.start > h.start && x.level <= h.level);
  return body.slice(h.end, next?.start ?? body.length).replace(/^(?:[ \t]*\n)+|\s+$/g, '');
}

function findSection(item: IndexLibraryItem, body: string, section: string): {text: string; matches: number} {
  const {headings} = listHeadings(body);
  const want = section.trim().replace(/^#+\s*/, '');
  const named = headings.filter(h => h.title === want);
  const hits = named.some(h => h.level === 2) ? named.filter(h => h.level === 2) : named;
  if (hits.length) return {text: sectionText(body, headings, hits[0]), matches: hits.length};
  // Zotero keeps the abstract in a property, or under a heading of its own language
  if (want === '摘要' && item.abstract) return {text: item.abstract, matches: 1};
  throw new TidelineMcpError('NOT_FOUND', `No section "${clip(want, 80)}" in "${item.path}".`, {
    path: item.path,
    sections: outlineOf(body, PART.outline).outline.map(x => x.title),
  });
}

export async function getLibraryItem(ctx: ServiceBase, params: GetLibraryItemParams) {
  assertNoProtoPollution(params, 'get_library_item');
  assertKnownKeys(params, GET_KEYS, 'get_library_item');
  assertEnum(params.kind, KINDS, 'kind');
  for (const k of ['offset', 'limit'] as const) {
    const v = params[k];
    if (v !== undefined && (!Number.isInteger(v) || v < (k === 'limit' ? 1 : 0))) throw invalid(`Invalid ${k}: ${v}.`);
  }
  if (params.section !== undefined && !params.section.trim()) throw invalid('section must not be blank.');
  await refreshLibrary(ctx);
  const item = resolveItem(ctx, params.id, params.kind);
  const body = await readBody(ctx, item);

  if (params.section !== undefined || params.offset !== undefined || params.limit !== undefined) {
    const {text, matches} = params.section !== undefined ? findSection(item, body, params.section) : {text: body, matches: 1};
    const chars = [...text];
    const offset = params.offset ?? 0;
    if (offset > chars.length) throw invalid(`offset ${offset} is past the end (total_chars ${chars.length}).`, {total_chars: chars.length});
    const end = Math.min(chars.length, offset + Math.min(params.limit ?? READ_LIMIT, READ_LIMIT));
    return {
      mode: 'text' as const,
      id: item.id,
      kind: item.kind,
      path: item.path,
      section: params.section ?? null,
      ...(matches > 1 ? {section_matches: matches} : {}),
      offset,
      returned_chars: end - offset,
      total_chars: chars.length,
      truncated: end < chars.length,
      next_offset: end < chars.length ? end : null,
      text: chars.slice(offset, end).join(''),
    };
  }

  const conclusion = conclusionOf(item, body);
  const notes = notesOf(item, body);
  const meta = itemMeta(ctx, item, body);
  const view = (c: string, n: string | null, outline: ReturnType<typeof outlineOf>) => {
    const cut = {conclusion: c !== conclusion, notes: n !== notes, outline: outline.outline.length < outline.outline_total};
    return {
      mode: 'overview' as const,
      ...meta,
      truncated: cut.conclusion || cut.notes || cut.outline,
      conclusion: c,
      conclusion_truncated: cut.conclusion,
      notes: n,
      notes_total_chars: notes === null ? 0 : countChars(notes),
      notes_truncated: cut.notes,
      ...outline,
      outline_truncated: cut.outline,
    };
  };
  // The conclusion first, then the outline, and the notes get what is left (10 are kept back: a flag may turn from true to false)
  const c = clip(conclusion, PART.conclusion);
  const room = (outline: ReturnType<typeof outlineOf>) => READ_LIMIT - 10 - JSON.stringify(view(c, '', outline), null, 2).length;
  const outline = outlineOf(body, Math.min(PART.outline, room(outlineOf(body, 0)) - Math.min(sentLength(notes ?? ''), NOTES_FIRST)));
  return view(c, notes === null ? null : clip(notes, Math.min(PART.notes, room(outline))), outline);
}

// =========================================================================
// update_library_item
// =========================================================================

export type WriteMode = 'append' | 'replace';

export interface UpdateLibraryItemParams {
  id: string;
  kind?: LibraryKind;
  stage?: LibraryStage;
  read?: string | null;
  started?: string | null;
  favorite?: boolean;
  progress?: number | null;
  keywords?: string[];
  projects?: {add?: string[]; remove?: string[]};
  conclusion?: string;
  conclusion_mode?: WriteMode;
  notes?: string;
  notes_mode?: WriteMode;
  date?: string;
}

const PROPERTY_KEYS = ['stage', 'read', 'started', 'favorite', 'progress', 'keywords'] as const;
const CHANGE_KEYS = [...PROPERTY_KEYS, 'projects', 'conclusion', 'notes'] as const;
const UPDATE_KEYS = ['id', 'kind', ...CHANGE_KEYS, 'conclusion_mode', 'notes_mode', 'date'];
const FINISHED: readonly string[] = ['deep-done', 'done'];

function checkText(value: string, name: string, max: number): string {
  const text = value.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+|\s+$/g, '');
  if (!text) throw invalid(`${name} must not be blank.`);
  if (countChars(text) > max) throw invalid(`${name} is longer than ${max} characters.`);
  const {headings, openFence} = listHeadings(text);
  if (openFence) throw invalid(`${name} has a code block that is not closed.`);
  const highest = name === 'notes' ? 3 : 7;
  if (headings.some(h => h.level < highest)) {
    throw invalid(name === 'notes' ? 'notes may only use headings of level 3 or lower (###); # and ## would end the section.' : `${name} must not contain headings.`);
  }
  return text;
}

function checkConclusion(value: string): string {
  const text = checkText(value, 'conclusion', CONCLUSION_MAX);
  if (/\n[ \t]*\n/.test(text)) throw invalid('conclusion is one paragraph; put longer text in notes.');
  if (/^[ \t]*(?:-{3,}|={3,})[ \t]*$/m.test(text)) throw invalid('conclusion must not contain a --- or === line.');
  return text;
}

/**
 * Whether the first paragraph of a Zotero note may come from the import template: it starts like one, or has a zotero:// link, a %%
 * comment, an inline field, a bold label (other than one for a conclusion), an embed, a code block, a list, a table or HTML, or reads
 * like a citation or the abstract of this item.
 */
function maybeTemplateText(paragraph: string, z: ReturnType<typeof zoteroFields>): boolean {
  const text = paragraph.trim();
  if (NOT_A_CONCLUSION.test(text) || /zotero:\/\/|%%|::/.test(text) || /^(?:[-*+]\s|\||<)/.test(text) || /^[ \t]*(?:`{3}|~{3}|!\[)/m.test(text)) return true;
  if (/^\s*(?:\*\*|__)(?![^*_\n]*(?:结论|conclusion))[^*_\n]{1,40}(?:[:：](?:\*\*|__)|(?:\*\*|__)\s*[:：])/im.test(text)) return true;
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
  const t = flat(text);
  if (z.title && t.includes(flat(z.title)) && ((z.year && t.includes(String(z.year))) || (z.citekey && t.includes(z.citekey)))) return true;
  const abstract = flat(z.abstract);
  return !!abstract && (abstract.startsWith(t) || t.includes(abstract.slice(0, 60)));
}

type Placement = 'inserted' | 'appended' | 'replaced';

/** Text longer than a call may write is not replaced: a book kept in one paragraph, or all under ## 笔记, would be gone. */
function assertReplaceable(old: string, max: number, part: 'conclusion' | 'notes'): void {
  const n = countChars(old);
  if (n > max) throw new TidelineMcpError('INVALID_OPERATION', `The present ${part} text is ${n} characters long and is only replaced up to ${max}; use ${part}_mode "append", or divide it in Obsidian first.`);
}

/** Writes the conclusion: the first paragraph, or a new one before it when the first paragraph may belong to the Zotero template. */
function writeConclusion(body: string, text: string, eol: string, mode: WriteMode, keepFirst: (paragraph: string) => boolean): {body: string; how: Placement} {
  const p = firstParagraph(body);
  if (!p || keepFirst(body.slice(p.start, p.end))) return {body: insertBlock(body, p?.start ?? 0, text, eol), how: 'inserted'};
  const block = text.replace(/\n/g, eol);
  if (mode === 'append') return {body: body.slice(0, p.end) + eol + block + body.slice(p.end), how: 'appended'};
  assertReplaceable(body.slice(p.start, p.end), CONCLUSION_MAX, 'conclusion');
  return {body: body.slice(0, p.start) + block + body.slice(p.end), how: 'replaced'};
}

/** Writes under ## 笔记, adding the section when the note has none. */
function writeNotes(body: string, text: string, eol: string, mode: WriteMode, zotero: boolean): {body: string; how: Placement} {
  const region = notesRegion(body, zotero);
  if (!region) {
    // Under an open "# Annotations" a new ## 笔记 would be read as one more annotation, so it goes before that heading (and its persist marker)
    const lastTop = zotero ? listHeadings(body).headings.filter(h => h.level === 1).at(-1) : undefined;
    let at = body.length;
    if (lastTop && isTemplateHeading(lastTop)) {
      at = lastTop.start;
      at = /(?<=^|\n)[ \t]*%%[ \t]*begin\b[^\r\n]*%%[ \t]*\r?\n(?:[ \t]*\r?\n)*$/i.exec(body.slice(0, at))?.index ?? at;
    }
    return {body: insertBlock(body, at, `## ${NOTES_TITLE}\n${text}`, eol), how: 'inserted'};
  }
  const old = body.slice(region.from, region.to);
  const end = region.from + old.trimEnd().length;
  if (!old.trim()) return {body: insertBlock(body, region.from, text, eol, true), how: 'inserted'};
  const block = text.replace(/\n/g, eol);
  if (mode === 'append') return {body: body.slice(0, end) + eol + eol + block + body.slice(end), how: 'appended'};
  if (zotero && /zotero:\/\/|%%/.test(old)) {
    throw new TidelineMcpError('INVALID_OPERATION', `"## ${NOTES_TITLE}" holds zotero:// links or %% comments, which may come from the import template; use notes_mode "append".`);
  }
  assertReplaceable(old, NOTES_MAX, 'notes');
  const start = region.from + /^(?:[ \t]*\r?\n)*/.exec(old)![0].length;
  return {body: body.slice(0, start) + block + body.slice(end), how: 'replaced'};
}

function applyProperties(fm: Frontmatter, p: UpdateLibraryItemParams, today: string): void {
  const put = (k: string, v: unknown) => {
    if (v === undefined) return;
    if (v === null || v === false || (Array.isArray(v) && !v.length)) delete fm[k];
    else fm[k] = v;
  };
  for (const k of PROPERTY_KEYS) put(k, p[k]);
  // The library page dates an item when it is moved to its last stage; a date already there is kept
  if (p.stage && FINISHED.includes(p.stage) && p.read === undefined && !/^\d{4}-\d{2}-\d{2}/.test(String(fm.read ?? ''))) fm.read = today;
}

/** Last check before anything is written: only the keys this tool owns differ, the body only if it was asked for, and nothing zoteroFields() reads. */
function assertOnlyOwnParts(path: string, before: string, after: string, zotero: boolean, bodyAsked: boolean): void {
  const [a, b] = [parseFrontmatterObject(before), parseFrontmatterObject(after)];
  const own: readonly string[] = [...PROPERTY_KEYS, 'projects'];
  const foreign = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !own.includes(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  const native = (fm: Frontmatter, text: string) => JSON.stringify(zoteroFields(fm, text, bodyOf(text)));
  if (foreign.length || (!bodyAsked && splitFm(before).body !== splitFm(after).body) || (zotero && native(a, before) !== native(b, after))) {
    throw new TidelineMcpError('INVALID_OPERATION', `Refusing to change more than was asked for in "${path}"${zotero ? ' (Zotero fields, abstract and annotations are kept as imported)' : ''}.`, {path});
  }
}

export async function updateLibraryItem(ctx: ServiceBase, params: UpdateLibraryItemParams) {
  assertNoProtoPollution(params, 'update_library_item');
  assertKnownKeys(params, UPDATE_KEYS, 'update_library_item (existing notes only; it never replaces a whole body and never renames)');
  assertEnum(params.kind, KINDS, 'kind');
  assertEnum(params.stage, LIBRARY_STAGES, 'stage');
  for (const part of ['conclusion', 'notes'] as const) {
    const mode = params[`${part}_mode`];
    assertEnum(mode, ['append', 'replace'], `${part}_mode`);
    if (mode !== undefined && params[part] === undefined) throw invalid(`${part}_mode needs ${part}.`);
  }
  if (params.read) assertValidDate(params.read, 'read');
  if (params.started) assertValidDate(params.started, 'started');
  if (params.progress !== undefined && params.progress !== null && !(Number.isFinite(params.progress) && params.progress >= 0 && params.progress <= 100)) {
    throw invalid('progress must be a number from 0 to 100.');
  }
  if (CHANGE_KEYS.every(k => params[k] === undefined)) throw invalid(`Nothing to update: pass at least one of ${CHANGE_KEYS.join(', ')}.`);
  const today = params.date ? assertValidDate(params.date) : localClock().date;
  const conclusion = params.conclusion !== undefined ? checkConclusion(params.conclusion) : null;
  const notes = params.notes !== undefined ? checkText(params.notes, 'notes', NOTES_MAX) : null;
  const patch: UpdateLibraryItemParams = {
    ...params,
    ...(params.progress != null ? {progress: Math.round(params.progress)} : {}),
    ...(params.keywords ? {keywords: [...new Set(params.keywords.map(k => k.replace(/\s+/g, ' ').trim()).filter(Boolean))]} : {}),
  };

  ctx.vault.includeBooks();
  const {result, outcomes} = await ctx.vault.runOptimisticTransaction('update_library_item', async (writer, _errors, stage) => {
    const item = resolveItem(ctx, params.id, params.kind);
    const {path} = item;
    assertCanWrite(path, ctx.vault.policy, ctx.vault.options);
    const stages: readonly string[] = item.kind === 'book' ? BOOK_STAGES : LITERATURE_STAGES;
    if (params.stage !== undefined && !stages.includes(params.stage)) {
      throw invalid(`Stage "${params.stage}" does not apply to a ${item.kind} note: expected one of ${stages.join(', ')}.`);
    }
    const zotero = item.source === 'zotero';
    if (zotero && conclusion !== null && NOT_A_CONCLUSION.test(conclusion)) {
      throw invalid('In a Zotero note a paragraph that starts with >, Abstract, Annotations or Highlights is read as template text; word the conclusion differently.');
    }
    if (zotero && notes !== null && listHeadings(notes).headings.some(isTemplateHeading)) {
      throw invalid(`In a Zotero note the headings ${[...TEMPLATE_HEADINGS].join(', ')} belong to the import template; use another heading in notes.`);
    }
    if (zotero && [conclusion, notes].some(t => t?.includes('%%'))) throw invalid('%% marks the parts the Zotero template manages; leave it out.');
    const before = listEntry(ctx, item, await readBody(ctx, item));

    // Every project is found before anything is staged, so one bad name stops the whole call
    const resolveAll = (refs: string[] = []): IndexProject[] => [...new Map(refs.map(r => ctx.resolveProject(r)).map(p => [p.path, p])).values()];
    const add = resolveAll(params.projects?.add);
    const remove = resolveAll(params.projects?.remove);
    const both = add.find(p => remove.includes(p));
    if (both) throw invalid(`Project "${both.title}" is in both projects.add and projects.remove.`);

    // Only notes that exist are edited (one just deleted elsewhere is not created again), and untouched properties keep their exact source
    const edit = (rel: string, fn: (text: string) => string) => stage.text(rel, (cur, existed) => {
      if (!existed) throw new TidelineMcpError('NOT_FOUND', `Note was removed while it was being updated: ${rel}`, {path: rel});
      return keepUntouchedKeys(cur, fn(cur));
    });
    let original = '';
    await edit(path, cur => (original = cur));
    if (PROPERTY_KEYS.some(k => params[k] !== undefined)) {
      await edit(path, cur => updateFrontmatterAst(cur, fm => applyProperties(fm, patch, today)).text);
    }

    // Links are written with actual file names (for a Zotero note that is its citekey), one entry at a time
    const linked: Record<'added' | 'removed' | 'unchanged', string[]> = {added: [], removed: [], unchanged: []};
    const file = base(path);
    const sameFile = [...ctx.vault.index.literature.values()].some(x => x !== item && base(x.path) === item.title);
    const namesItem = (v: unknown): string | null => {
      if (isHiddenLink(ctx, 'literature', v)) return null;
      const n = linkName(v);
      // A Zotero note may also be linked by its title, unless that is another note's file name
      return zotero && n === item.title && !sameFile ? file : n;
    };
    for (const [list, op] of [[add, 'add'], [remove, 'remove']] as const) {
      for (const p of list) {
        let changed = false;
        const link = (rel: string, key: string, name: string, nameOf: (v: unknown) => string | null) => edit(rel, cur => {
          const res = updateFrontmatterLinkListAst(cur, key, {[op]: [name]}, nameOf);
          changed ||= res.changed;
          return res.text;
        });
        await link(path, 'projects', base(p.path), v => (isHiddenLink(ctx, 'projects', v) ? null : linkName(v)));
        // Literature is linked from both sides; a book only from its own note (projects have no books key)
        if (item.kind === 'literature') await link(p.path, 'literature', file, namesItem);
        linked[changed ? (op === 'add' ? 'added' : 'removed') : 'unchanged'].push(p.path);
      }
    }

    const written: {conclusion?: Placement; notes?: Placement} = {};
    const editBody = (fn: (body: string, eol: string) => {body: string; how: Placement}, part: 'conclusion' | 'notes') => writer.body(path, text => {
      const {fm, body} = splitFm(text);
      // Such a block runs to the end of the note, so the first paragraph and ## 笔记 would too
      if (listHeadings(body).openFence) throw new TidelineMcpError('INVALID_OPERATION', 'The note has a code block that is not closed; close it in Obsidian first.', {path});
      const res = fn(body, detectEol(text));
      written[part] = res.how;
      return fm + res.body;
    });
    if (conclusion !== null) {
      const fields = zotero ? zoteroFields(parseFrontmatterObject(original), original, bodyOf(original)) : null;
      await editBody((body, eol) => writeConclusion(body, conclusion, eol, params.conclusion_mode ?? 'append', p => !!fields && maybeTemplateText(p, fields)), 'conclusion');
    }
    if (notes !== null) await editBody((body, eol) => writeNotes(body, notes, eol, params.notes_mode ?? 'append', zotero), 'notes');

    await edit(path, cur => {
      assertOnlyOwnParts(path, original, cur, zotero, conclusion !== null || notes !== null);
      return cur;
    });
    return {path, before, written, projects: params.projects ? linked : undefined};
  });

  await ctx.vault.refresh();
  const after = readableItems(ctx).find(x => x.path === result.path);
  return {
    changed: outcomes.some(o => o.changed),
    path: result.path,
    before: result.before,
    after: after ? listEntry(ctx, after, await readBody(ctx, after)) : null,
    written: result.written,
    ...(result.projects ? {projects: result.projects} : {}),
    affectedPaths: outcomes.filter(o => o.changed).map(o => o.path),
    ...collectMetaFromOutcomes(outcomes),
  };
}
