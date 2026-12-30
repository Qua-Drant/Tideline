import YAML, {isCollection, isMap, isNode, isPair, isScalar, isSeq, Scalar, YAMLMap, YAMLSeq} from 'yaml';
import type {Frontmatter} from '../../src/data/types.ts';
import {TidelineMcpError} from './config.ts';

const FM_RE = /^---[ \t]*(\r?\n)(?:---|([\s\S]*?)\r?\n---)[ \t]*(\r?\n|$)/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface SplitRawFm {
  hasFm: boolean;
  rawYaml: string;
  body: string;
  eol: '\r\n' | '\n';
}

export function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function splitRawFrontmatter(rawText: string): SplitRawFm {
  const text = stripBom(String(rawText ?? ''));
  const eol = detectEol(text);
  const m = FM_RE.exec(text);
  if (!m) {
    return {hasFm: false, rawYaml: '', body: text, eol};
  }
  const rawYaml = (m[2] ?? '').replace(/\r\n/g, '\n');
  const body = text.slice(m[0].length);
  return {hasFm: true, rawYaml, body, eol};
}

/**
 * Ensures that if a note has a valid YAML frontmatter block whose closing "---" lacks a
 * trailing line break (e.g. "---\r\nkey: val\r\n---" or "---\n---"), a matching EOL is
 * appended to the frontmatter block so body edits never concatenate onto the closing "---".
 */
export function ensureFmTrailingEol(rawText: string): string {
  const text = stripBom(String(rawText ?? ''));
  const split = splitRawFrontmatter(text);
  if (!split.hasFm) return text;
  const fmPrefix = text.slice(0, text.length - split.body.length);
  if (fmPrefix && !/\r?\n$/.test(fmPrefix)) {
    return fmPrefix + split.eol + split.body;
  }
  return text;
}

export function parseFrontmatterObject(rawText: string): Frontmatter {
  const split = splitRawFrontmatter(rawText);
  if (!split.hasFm || !split.rawYaml.trim()) return {};
  const doc = YAML.parseDocument(split.rawYaml);
  if (doc.errors.length > 0) {
    throw new TidelineMcpError('INVALID_YAML', `Invalid YAML frontmatter: ${doc.errors[0].message}`);
  }
  const val = doc.toJS() as unknown;
  if (val === null || val === undefined) return {};
  if (typeof val !== 'object' || Array.isArray(val)) {
    throw new TidelineMcpError('INVALID_YAML', 'YAML frontmatter must be a mapping object.');
  }
  return val as Frontmatter;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function deepCloneJson<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function eqJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function assertCleanKeys(obj: unknown): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) assertCleanKeys(item);
    return;
  }
  for (const k of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(k)) {
      throw new TidelineMcpError('PROTOTYPE_POLLUTION_DENIED', `Forbidden key "${k}" in frontmatter.`);
    }
    assertCleanKeys((obj as Record<string, unknown>)[k]);
  }
}

/** Where the line after a value starts, behind its last scalar or flow list: a # line inside a text block or quotes is not a comment. */
function lineAfter(yaml: string, value: unknown): number {
  const last = isCollection(value) && !value.flow ? value.items.at(-1) : undefined;
  if (last) return lineAfter(yaml, isPair(last) ? last.value ?? last.key : last);
  const end = (isNode(value) && value.range?.[1]) || 0;
  if (!end || yaml[end - 1] === '\n') return end;
  return yaml.indexOf('\n', end) + 1 || yaml.length;
}

// Comment lines below are as the library keeps them: without the #, '' for a blank line

/** Takes the comment lines right below a value, which the library may count as part of it. `yaml` is the source it was parsed from. */
function takeBelow(yaml: string, value: unknown): string[] {
  if (!isNode(value) || !value.range) return [];
  const start = lineAfter(yaml, value);
  const text = yaml.slice(start, value.range[2]).replace(/(^|\n)[ \t]*$/, '');
  value.range[2] = Math.min(start, value.range[2]);
  return text ? text.split('\n').map(l => l.trimStart().slice(1) || (l.trim() && ' ')) : [];
}

const above = (key: unknown): string[] => (isNode(key) ? [...(key.spaceBefore ? [''] : []), ...(key.commentBefore?.split('\n') ?? [])] : []);

/** The node that holds the comment lines above an entry. */
function headOf(list: YAMLMap | YAMLSeq, i: number): unknown {
  const item: unknown = list.items[i];
  return isPair(item) ? item.key : item;
}

/** Puts comment lines above the entry at `i`, or at the end when there is none. */
function putAbove(doc: YAML.Document, list: YAMLMap | YAMLSeq, i: number, lines: string[]): void {
  if (!lines.some(Boolean)) return;
  const next = headOf(list, i);
  if (isNode(next)) {
    next.commentBefore = [...lines, ...above(next)].join('\n').replace(/^\n+/, '');
    next.spaceBefore = !lines[0];
    return;
  }
  const holder = list === doc.contents ? doc : list;
  const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join('\n').replace(/^\n+|\n+$/g, '');
  if (list.items.length) holder.comment = join(lines.join('\n'), holder.comment);
  else holder.commentBefore = join(holder.commentBefore, lines.join('\n'));
}

const indexOfKey = (map: YAMLMap, key: string): number => map.items.findIndex(p => isScalar(p.key) && p.key.value === key);

/** Deletes a key but keeps the comment lines above it and right below its value: they move above the next key, or to the end. */
function deleteKey(doc: YAML.Document, map: YAMLMap, key: string, yaml: string): void {
  const i = indexOfKey(map, key);
  if (i < 0) return;
  const [gone] = map.items.splice(i, 1);
  putAbove(doc, map, i, [...above(gone.key), ...takeBelow(yaml, gone.value)]);
}

/** Sets a key to a new node; the comment lines right below the old value stay, above the next key or at the end. */
function setKey(doc: YAML.Document, map: YAMLMap, key: string, value: unknown, yaml: string): void {
  const i = indexOfKey(map, key);
  const lines = i < 0 ? [] : takeBelow(yaml, map.items[i].value);
  map.set(key, value);
  putAbove(doc, map, i + 1, lines);
}

/**
 * Parses a frontmatter to edit. The library would write comment lines it counts as part of a value, such as those below an empty one,
 * behind that value on the same line, where the next change of the value drops them: they move above the next entry, or to the end.
 */
function parseToEdit({rawYaml: yaml}: SplitRawFm): YAML.Document {
  const doc: YAML.Document = YAML.parseDocument(yaml);
  if (doc.errors.length > 0) {
    throw new TidelineMcpError('INVALID_YAML', `Cannot edit malformed YAML frontmatter: ${doc.errors[0].message}`);
  }
  YAML.visit(doc, {
    Collection(_, list) {
      if (list.flow) return;
      list.items.forEach((item: unknown, i) => {
        const value = isPair(item) ? item.value : item;
        if (!isNode(value) || !value.comment || !value.range || (isCollection(value) && !value.flow)) return;
        const [, from, to] = value.range;
        const lines = takeBelow(yaml, value);
        if (!lines.length) return;
        value.comment = /#(.*)/.exec(yaml.slice(from, value.range[2]))?.[1];
        if (isPair(item) && !lines[0]) value.spaceBefore = false;
        // The library also takes the line break behind such a comment for a blank line
        const next = headOf(list, i + 1);
        if (isNode(next) && /^.\n(?![ \t]*\n)/.test(yaml.slice(to - 1))) next.spaceBefore = false;
        putAbove(doc, list, i + 1, lines);
      });
    },
  });
  return doc;
}

/** The YAML of a frontmatter that has no key left: its comments. */
function commentsOnly(doc: YAML.Document): string {
  (doc.contents as YAMLMap).items = [];
  return doc.toString({lineWidth: 0}).replace(/\n*^\{\} *\n*/m, '\n\n').replace(/^\n+|\n+$/g, '');
}

function applyMapDiff(
  doc: YAML.Document,
  mapNode: YAMLMap,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  yaml: string,
): boolean {
  let mutated = false;

  // Delete removed keys
  for (const k of Object.keys(before)) {
    if (!Object.prototype.hasOwnProperty.call(after, k) || after[k] === undefined) {
      deleteKey(doc, mapNode, k, yaml);
      mutated = true;
    }
  }

  // Add or update changed keys
  for (const k of Object.keys(after)) {
    if (FORBIDDEN_KEYS.has(k)) {
      throw new TidelineMcpError('PROTOTYPE_POLLUTION_DENIED', `Forbidden key "${k}" in frontmatter.`);
    }
    const nextVal = after[k];
    if (nextVal === undefined) {
      if (mapNode.has(k)) {
        deleteKey(doc, mapNode, k, yaml);
        mutated = true;
      }
      continue;
    }
    const hadKey = Object.prototype.hasOwnProperty.call(before, k);
    const prevVal = before[k];
    if (hadKey && eqJson(prevVal, nextVal)) {
      continue;
    }

    // Preserve nested map comments/order/quotes when both before and after are plain objects
    const existingNode = mapNode.get(k, true);
    if (hadKey && isPlainRecord(prevVal) && isPlainRecord(nextVal) && isMap(existingNode)) {
      if (applyMapDiff(doc, existingNode, prevVal, nextVal, yaml)) {
        mutated = true;
      }
      continue;
    }

    setKey(doc, mapNode, k, doc.createNode(nextVal), yaml);
    mutated = true;
  }

  return mutated;
}

export interface FmUpdateResult {
  text: string;
  changed: boolean;
}

/**
 * Updates YAML frontmatter in-place using YAML.parseDocument() AST:
 * - Preserves comments (also those above a deleted key and below a deleted or replaced value), key order, quote styles, untouched keys,
 *   body verbatim, and CRLF/LF EOL.
 * - Never writes UTF-8 BOM.
 * - Round-trip validates generated YAML in memory before returning.
 * - Returns changed=false when no semantic or byte change occurred.
 */
export function updateFrontmatterAst(
  originalText: string,
  mutate: (fm: Frontmatter) => void,
): FmUpdateResult {
  const cleanOriginal = stripBom(originalText);
  const split = splitRawFrontmatter(cleanOriginal);
  const eol = split.eol;

  const doc = parseToEdit(split);

  const rawBefore = doc.toJS() as unknown;
  if (rawBefore !== null && rawBefore !== undefined && !isPlainRecord(rawBefore)) {
    throw new TidelineMcpError('INVALID_YAML', 'YAML frontmatter root must be a key-value mapping.');
  }
  const beforeObj: Frontmatter = rawBefore ? deepCloneJson(rawBefore) : {};
  const workingObj: Frontmatter = deepCloneJson(beforeObj);

  mutate(workingObj);
  assertCleanKeys(workingObj);

  // Strip undefined entries for comparison
  const normalizedAfter: Frontmatter = {};
  for (const [k, v] of Object.entries(workingObj)) {
    if (v !== undefined) normalizedAfter[k] = v;
  }

  if (split.hasFm && eqJson(beforeObj, normalizedAfter)) {
    return {text: cleanOriginal, changed: false};
  }

  if (!doc.contents || !isMap(doc.contents)) {
    doc.contents = doc.createNode({}) as YAMLMap;
  }
  const mutated = applyMapDiff(doc, doc.contents as YAMLMap, beforeObj, normalizedAfter, split.rawYaml);
  if (split.hasFm && !mutated) {
    return {text: cleanOriginal, changed: false};
  }

  let yamlBody = Object.keys(normalizedAfter).length > 0 ? doc.toString({lineWidth: 0}) : commentsOnly(doc);
  if (yamlBody && !yamlBody.endsWith('\n')) yamlBody += '\n';

  // In-memory YAML roundtrip validation before writing to disk
  if (yamlBody) {
    const checkDoc = YAML.parseDocument(yamlBody);
    if (checkDoc.errors.length > 0) {
      throw new TidelineMcpError('INVALID_YAML', `Serialized YAML failed validation: ${checkDoc.errors[0].message}`);
    }
  }

  const fmBlock = (`---\n${yamlBody}---\n`).replace(/\n/g, eol);
  const nextText = fmBlock + split.body;

  if (nextText === cleanOriginal) {
    return {text: cleanOriginal, changed: false};
  }
  return {text: nextText, changed: true};
}

/**
 * Updates an array-of-mappings key (e.g. events in 潮线/日程.md) in-place on the YAMLSeq AST,
 * preserving quote styles, key order, and comments on all untouched items; `deleteKey` keeps the comments around a key it deletes.
 */
export function updateFrontmatterSeqAst(
  originalText: string,
  seqKey: string,
  mutate: (ctx: {
    doc: YAML.Document;
    seq: YAMLSeq;
    items: Record<string, unknown>[];
    deleteKey: (map: YAMLMap, key: string) => void;
  }) => boolean,
): FmUpdateResult {
  const cleanOriginal = stripBom(originalText);
  const split = splitRawFrontmatter(cleanOriginal);
  const eol = split.eol;

  const doc = parseToEdit(split);
  if (!doc.contents || !isMap(doc.contents)) {
    doc.contents = doc.createNode({}) as YAMLMap;
  }
  const rootMap = doc.contents as YAMLMap;
  const rawSeq = rootMap.get(seqKey, true);
  let seqNode: YAMLSeq;
  if (isSeq(rawSeq)) {
    seqNode = rawSeq;
  } else {
    seqNode = doc.createNode([]) as YAMLSeq;
    setKey(doc, rootMap, seqKey, seqNode, split.rawYaml);
  }
  const rawList = seqNode.toJSON() as unknown;
  const items = Array.isArray(rawList)
    ? rawList.map(x => (isPlainRecord(x) ? deepCloneJson(x) : {}))
    : [];

  const mutated = mutate({doc, seq: seqNode, items, deleteKey: (map, key) => deleteKey(doc, map, key, split.rawYaml)});
  if (split.hasFm && !mutated) {
    return {text: cleanOriginal, changed: false};
  }

  let yamlBody = doc.toString({lineWidth: 0});
  if (yamlBody.trim() === '{}') yamlBody = '';
  else if (yamlBody && !yamlBody.endsWith('\n')) yamlBody += '\n';

  if (yamlBody) {
    const checkDoc = YAML.parseDocument(yamlBody);
    if (checkDoc.errors.length > 0) {
      throw new TidelineMcpError('INVALID_YAML', `Serialized YAML failed validation: ${checkDoc.errors[0].message}`);
    }
  }

  const fmBlock = (`---\n${yamlBody}---\n`).replace(/\n/g, eol);
  const nextText = fmBlock + split.body;
  if (nextText === cleanOriginal) {
    return {text: cleanOriginal, changed: false};
  }
  return {text: nextText, changed: true};
}

export interface LinkListUpdateResult extends FmUpdateResult {
  added: string[];
  removed: string[];
}

/**
 * Delta-edits a wikilink list key (e.g. a project's goals) on the YAML AST, extending updateFrontmatterSeqAst for
 * scalar items:
 * - an item matches a name when linkName(item) equals it (aliases, anchors and path forms count as the same link);
 * - removes every matching item and appends "[[name]]" for names not yet present, using the quote style of the
 *   first existing string item;
 * - unrelated items (unresolved links, plain text, non-string entries), their order, quotes and comments are kept;
 * - a single string value becomes a list only when something is added; the key is dropped when no item is left.
 */
export function updateFrontmatterLinkListAst(
  originalText: string,
  key: string,
  patch: {add?: readonly string[]; remove?: readonly string[]},
  linkNameOf: (v: unknown) => string | null,
): LinkListUpdateResult {
  if (FORBIDDEN_KEYS.has(key)) {
    throw new TidelineMcpError('PROTOTYPE_POLLUTION_DENIED', `Forbidden key "${key}" in frontmatter.`);
  }
  const cleanOriginal = stripBom(originalText);
  const split = splitRawFrontmatter(cleanOriginal);
  const eol = split.eol;
  const doc = parseToEdit(split);
  const rawRoot = doc.toJS() as unknown;
  if (rawRoot !== null && rawRoot !== undefined && !isPlainRecord(rawRoot)) {
    throw new TidelineMcpError('INVALID_YAML', 'YAML frontmatter root must be a key-value mapping.');
  }
  if (!doc.contents || !isMap(doc.contents)) {
    doc.contents = doc.createNode({}) as YAMLMap;
  }
  const rootMap = doc.contents as YAMLMap;
  const current = rootMap.get(key, true);
  const unchanged = (): LinkListUpdateResult => ({text: cleanOriginal, changed: false, added: [], removed: []});

  let items: unknown[];
  let seqNode: YAMLSeq | null = null;
  if (isSeq(current)) {
    seqNode = current;
    items = [...current.items];
  } else if (current === undefined || current === null || (isScalar(current) && (current.value === null || current.value === ''))) {
    items = [];
  } else if (isScalar(current)) {
    items = [current];
  } else {
    throw new TidelineMcpError('INVALID_YAML', `Frontmatter key "${key}" is not a list of links; write aborted.`);
  }

  const nameOfItem = (item: unknown): string | null => {
    const v = isScalar(item) ? item.value : item;
    return typeof v === 'string' ? linkNameOf(v) : null;
  };
  const removeSet = new Set((patch.remove || []).filter(Boolean));
  const removed: string[] = [];
  let kept = items.filter(item => {
    const n = nameOfItem(item);
    if (n !== null && removeSet.has(n)) {
      if (!removed.includes(n)) removed.push(n);
      return false;
    }
    return true;
  });
  const added: string[] = [];
  const styleSource = items.find(item => isScalar(item) && typeof item.value === 'string') as Scalar | undefined;
  for (const name of patch.add || []) {
    if (!name || added.includes(name) || kept.some(item => nameOfItem(item) === name)) continue;
    const node = doc.createNode(`[[${name}]]`) as Scalar;
    if (styleSource?.type === 'QUOTE_SINGLE' || styleSource?.type === 'QUOTE_DOUBLE') node.type = styleSource.type;
    kept = [...kept, node];
    added.push(name);
  }
  if (!added.length && !removed.length) return unchanged();

  if (!kept.length) {
    deleteKey(doc, rootMap, key, split.rawYaml);
  } else if (seqNode) {
    seqNode.items = kept;
  } else {
    const seq = doc.createNode([]) as YAMLSeq;
    seq.items = kept;
    setKey(doc, rootMap, key, seq, split.rawYaml);
  }

  let yamlBody = rootMap.items.length ? doc.toString({lineWidth: 0}) : commentsOnly(doc);
  if (yamlBody && !yamlBody.endsWith('\n')) yamlBody += '\n';
  if (yamlBody) {
    const checkDoc = YAML.parseDocument(yamlBody);
    if (checkDoc.errors.length > 0) {
      throw new TidelineMcpError('INVALID_YAML', `Serialized YAML failed validation: ${checkDoc.errors[0].message}`);
    }
  }
  const nextText = (`---\n${yamlBody}---\n`).replace(/\n/g, eol) + split.body;
  if (nextText === cleanOriginal) return unchanged();
  return {text: nextText, changed: true, added, removed};
}

/** Top-level keys in order: the blank and comment lines right above each, and its own source; then what follows the last key. Null for a mapping not written one key per line. */
function keySources(yaml: string): {keys: Map<string, {above: string; source: string}>; tail: string} | null {
  const root = YAML.parseDocument(yaml).contents;
  if (!root) return {keys: new Map(), tail: yaml};
  if (!isMap(root)) return null;
  const found: {key: string; at: number; above: number}[] = [];
  let end = 0;
  for (const {key, value} of root.items) {
    const at = isScalar(key) ? key.range?.[0] : undefined;
    if (at === undefined || (at > 0 && yaml[at - 1] !== '\n')) return null;
    found.push({key: String((key as Scalar).value), at, above: end});
    end = lineAfter(yaml, value ?? key);
  }
  return {keys: new Map(found.map((x, i) => [x.key, {above: yaml.slice(x.above, x.at), source: yaml.slice(x.at, found[i + 1]?.above ?? end)}])), tail: yaml.slice(end)};
}

/**
 * The AST writers above keep the meaning of untouched keys, but may lay them out anew ([a] becomes [ a ], lists are indented), and
 * move comments. This puts back the original source of every key whose value is unchanged and all comment lines between keys. When that
 * is not possible without changing a value, `after` is returned as it is.
 */
export function keepUntouchedKeys(before: string, after: string): string {
  const [a, b] = [splitRawFrontmatter(before), splitRawFrontmatter(after)];
  if (before === after || !a.hasFm || !b.hasFm) return after;
  const [old, next] = [keySources(`${a.rawYaml}\n`), keySources(`${b.rawYaml}\n`)];
  if (!old?.keys.size || !next) return after;
  const [was, now] = [parseFrontmatterObject(before), parseFrontmatterObject(after)];
  // Comments below a deleted key lose their indent: right after a text block they would be read as its text
  let deleted = false;
  const lines = (s: string) => (deleted ? s.replace(/^[ \t]+(?=#)/gm, '') : s);
  const kept = [...old.keys].map(([k, {above, source}]) => {
    const comments = lines(above);
    const changed = next.keys.get(k);
    deleted = !changed;
    if (!changed) return above.includes('#') ? comments : '';
    return comments + (eqJson(was[k], now[k]) ? source : changed.source);
  });
  const added = [...next.keys].filter(([k]) => !old.keys.has(k)).map(([, x]) => x.source);
  const text = `---\n${kept.join('')}${added.join('')}${lines(old.tail)}---\n`.replace(/\n/g, b.eol) + b.body;
  try {
    return eqJson(parseFrontmatterObject(text), now) && splitRawFrontmatter(text).body === b.body ? text : after;
  } catch {
    return after;
  }
}

/**
 * Deterministic pre-write frontmatter integrity guard:
 * 1. Serialized frontmatter (if any) must be valid YAML mapping.
 * 2. If the existing file on disk had a valid frontmatter block, the new text MUST retain a valid
 *    frontmatter block (catches glued closing delimiters like "---## 随手记" or dropped FM).
 * 3. When preserveFrontmatter=true (body-only edits), parsed frontmatter keys/values must stay
 *    deeply equal to the pre-write frontmatter.
 */
export function assertFrontmatterIntegrity(
  relPath: string,
  beforeText: string,
  beforeExisted: boolean,
  nextText: string,
  opts: {preserveFrontmatter?: boolean} = {},
): void {
  const cleanNext = stripBom(nextText);
  const afterFm = parseFrontmatterObject(cleanNext);
  if (!beforeExisted) return;

  const cleanBefore = stripBom(beforeText);
  const beforeSplit = splitRawFrontmatter(cleanBefore);
  if (!beforeSplit.hasFm) return;

  const nextSplit = splitRawFrontmatter(cleanNext);
  if (!nextSplit.hasFm) {
    throw new TidelineMcpError(
      'INVALID_YAML',
      `Write would corrupt or drop existing YAML frontmatter delimiter in "${relPath}".`,
      {path: relPath},
    );
  }

  if (opts.preserveFrontmatter) {
    const beforeFm = parseFrontmatterObject(cleanBefore);
    if (!eqJson(beforeFm, afterFm)) {
      throw new TidelineMcpError(
        'INVALID_YAML',
        `Body-only write unexpectedly modified existing YAML frontmatter in "${relPath}".`,
        {path: relPath},
      );
    }
  }
}

