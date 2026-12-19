// Diary field-level minimal exposure guard:
// Even when --allow-ask-read-paths allows 日记/, MCP ONLY reads/writes:
//   - Frontmatter keys: effort, habits, scores, highlight, quote
//   - Body list sections: ## 随手记, ## 成就, ## 感恩
// Uses a dedicated splitFm + CommonMark fenced-code-block-aware parser so:
//   - Frontmatter comments (even "## 随手记") are NEVER treated as body headings
//   - Fenced code blocks (``` / ~~~) are skipped completely
//   - Any ATX heading (# .. ######) outside code blocks terminates the active section
//   - Freeform prose, custom headings, unrelated keys/comments, and CRLF/LF are preserved byte-for-byte
import {bodyOf, splitFm} from '../../src/data/frontmatter.ts';
import type {Frontmatter, IndexDay, JournalEntry} from '../../src/data/types.ts';
import {TidelineMcpError} from './config.ts';
import {assertSafeKeyName} from './security.ts';
import {detectEol, parseFrontmatterObject, stripBom} from './yaml-io.ts';

export type AllowedDiarySection = '随手记' | '成就' | '感恩';
export const ALLOWED_DIARY_SECTIONS: readonly AllowedDiarySection[] = ['随手记', '成就', '感恩'];

const ATX_HEADING_RE = /^#{1,6}(?:\s|$)/;
const OPEN_BACKTICK_FENCE_RE = /^ {0,3}(`{3,})([^`]*)$/;
const OPEN_TILDE_FENCE_RE = /^ {0,3}(~{3,})(.*)$/;

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

interface FenceState {
  char: '`' | '~';
  len: number;
}

function updateFenceState(line: string, fence: FenceState | null): {fence: FenceState | null; isFenceLine: boolean} {
  if (fence) {
    const closeRe = fence.char === '`' ? /^ {0,3}(`{3,})[ \t]*$/ : /^ {0,3}(~{3,})[ \t]*$/;
    const m = closeRe.exec(line);
    if (m && m[1].length >= fence.len) {
      return {fence: null, isFenceLine: true};
    }
    return {fence, isFenceLine: false};
  }
  const bt = OPEN_BACKTICK_FENCE_RE.exec(line);
  if (bt) {
    return {fence: {char: '`', len: bt[1].length}, isFenceLine: true};
  }
  const tl = OPEN_TILDE_FENCE_RE.exec(line);
  if (tl) {
    return {fence: {char: '~', len: tl[1].length}, isFenceLine: true};
  }
  return {fence: null, isFenceLine: false};
}

/**
 * Finds the exact line span [headingLine, endLineExclusive) of a real top-level H2 section
 * in the Markdown body (outside frontmatter and outside CommonMark fenced code blocks),
 * ending at the next non-fenced ATX heading of ANY level (# .. ######).
 */
function findBodySectionRange(bodyLines: string[], heading: AllowedDiarySection): {at: number; end: number} | null {
  const targetRe = new RegExp(`^##\\s+${heading}\\s*$`);
  let fence: FenceState | null = null;
  let at = -1;

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const next = updateFenceState(line, fence);
    const inFence = fence !== null || next.isFenceLine;
    fence = next.fence;
    if (inFence) continue;

    if (at < 0) {
      if (targetRe.test(line)) at = i;
    } else if (ATX_HEADING_RE.test(line)) {
      return {at, end: i};
    }
  }
  return at >= 0 ? {at, end: bodyLines.length} : null;
}

/**
 * Extracts ONLY list bullet items ("- ...") directly inside a real body H2 section,
 * skipping frontmatter, fenced code blocks, and stopping immediately at ANY heading (# .. ######).
 */
export function extractDiarySectionItems(rawText: string, heading: AllowedDiarySection): string[] {
  const body = bodyOf(stripBom(rawText));
  const lines = body.split('\n');
  const range = findBodySectionRange(lines, heading);
  if (!range) return [];

  const out: string[] = [];
  let fence: FenceState | null = null;
  for (let i = range.at + 1; i < range.end; i++) {
    const line = lines[i];
    const next = updateFenceState(line, fence);
    const inFence = fence !== null || next.isFenceLine;
    fence = next.fence;
    if (inFence) continue;
    if (/^\s*-\s+/.test(line)) {
      const text = line.replace(/^\s*-\s+/, '').trim();
      if (text) out.push(text);
    }
  }
  return out;
}

export interface SafeDiaryData {
  date: string;
  path: string;
  effort: Record<string, number>;
  habits: Record<string, boolean>;
  scores: Record<string, number>;
  highlight: string;
  quote: string;
  journal: JournalEntry[];
  achievements: string[];
  gratitude: string[];
}

/**
 * Extracts ONLY allowed structured diary fields & sections.
 * Freeform prose, fenced code blocks, subheadings, other headings, and unrelated frontmatter keys are discarded immediately.
 */
export function extractSafeDiary(date: string, relPath: string, rawText: string): SafeDiaryData {
  const fm = parseFrontmatterObject(rawText);
  const effort: Record<string, number> = {};
  if (isPlain(fm.effort)) {
    for (const [k, v] of Object.entries(fm.effort)) {
      if (typeof v === 'number' && Number.isFinite(v)) effort[k] = v;
      else if (v !== null && v !== undefined && Number.isFinite(Number(v))) effort[k] = Number(v);
    }
  }
  const habits: Record<string, boolean> = {};
  if (isPlain(fm.habits)) {
    for (const [k, v] of Object.entries(fm.habits)) {
      if (v !== null && v !== undefined) habits[k] = Boolean(v);
    }
  }
  const scores: Record<string, number> = {};
  if (isPlain(fm.scores)) {
    for (const [k, v] of Object.entries(fm.scores)) {
      const n = Number(v);
      if (v !== null && v !== undefined && Number.isFinite(n)) scores[k] = n;
    }
  }
  const highlight = typeof fm.highlight === 'string' ? fm.highlight : '';
  const quote = typeof fm.quote === 'string' ? fm.quote : '';

  const journal = extractDiarySectionItems(rawText, '随手记').map((l, i) => {
    const m = /^(\d{1,2}:\d{2})\s+(.*)$/.exec(l);
    return {id: `${date}:${i}`, time: m ? m[1].padStart(5, '0') : '', text: m ? m[2] : l};
  });
  const achievements = extractDiarySectionItems(rawText, '成就');
  const gratitude = extractDiarySectionItems(rawText, '感恩');

  return {date, path: relPath, effort, habits, scores, highlight, quote, journal, achievements, gratitude};
}

/**
 * Builds a sanitized virtual markdown representation for Tideline's Index so freeform diary
 * paragraphs, fenced code blocks, and subheadings NEVER enter Index memory or any downstream consumer.
 */
export function buildSanitizedDiaryForIndex(rawText: string): {fm: Frontmatter; bodyText: string} {
  let parsed: Frontmatter = {};
  try {
    parsed = parseFrontmatterObject(rawText);
  } catch {
    parsed = {};
  }
  const safeFm: Frontmatter = {};
  if (isPlain(parsed.effort)) safeFm.effort = {...parsed.effort};
  if (isPlain(parsed.habits)) safeFm.habits = {...parsed.habits};
  if (isPlain(parsed.scores)) safeFm.scores = {...parsed.scores};
  if (typeof parsed.highlight === 'string') safeFm.highlight = parsed.highlight;
  if (typeof parsed.quote === 'string') safeFm.quote = parsed.quote;

  const chunks: string[] = [];
  for (const heading of ALLOWED_DIARY_SECTIONS) {
    const items = extractDiarySectionItems(rawText, heading);
    if (items.length) {
      chunks.push(`## ${heading}\n${items.map(i => `- ${i}`).join('\n')}`);
    }
  }
  return {fm: safeFm, bodyText: chunks.length ? `---\n---\n${chunks.join('\n\n')}\n` : '---\n---\n'};
}

export function safeIndexDayView(day: IndexDay | undefined): Omit<SafeDiaryData, 'date' | 'path'> | null {
  if (!day) return null;
  const effort: Record<string, number> = {};
  for (const [k, v] of Object.entries(day.effort || {})) {
    const n = Number(v);
    if (Number.isFinite(n)) effort[k] = n;
  }
  const habits: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(day.habits || {})) {
    if (v !== null && v !== undefined) habits[k] = Boolean(v);
  }
  const scores: Record<string, number> = {};
  for (const [k, v] of Object.entries(day.scores || {})) {
    const n = Number(v);
    if (Number.isFinite(n)) scores[k] = n;
  }
  return {
    effort,
    habits,
    scores,
    highlight: day.highlight || '',
    quote: day.quote || '',
    journal: (day.journal || []).map(j => ({id: j.id, time: j.time, text: j.text})),
    achievements: [...(day.achievements || [])],
    gratitude: [...(day.gratitude || [])],
  };
}

/**
 * Appends a single bullet line to ## 随手记 / ## 成就 / ## 感恩 strictly inside the Markdown body
 * (NEVER scanning or touching frontmatter, NEVER matching inside fenced code blocks, and stopping
 * before ANY ATX heading # .. ######). Preserves every byte of frontmatter, freeform prose,
 * trailing-newline semantics, and original CRLF/LF line endings.
 */
export function appendDiarySectionBullet(
  originalText: string,
  heading: AllowedDiarySection,
  bulletText: string,
  time?: string,
): {text: string; appended: boolean; line: string} {
  const cleanText = String(bulletText ?? '').replace(/\r?\n+/g, ' ').trim();
  if (!cleanText) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'append_note.text must not be empty or whitespace-only.');
  }
  const formattedLine = heading === '随手记' && time ? `- ${time} ${cleanText}` : `- ${cleanText}`;

  // Duplicate protection against strictly extracted real section items
  const existing = extractDiarySectionItems(originalText, heading);
  const existingBodies = existing.map(item => {
    if (heading === '随手记') {
      const m = /^(\d{1,2}:\d{2})\s+(.*)$/.exec(item);
      return m ? m[2] : item;
    }
    return item;
  });
  if (
    existing.some(item => `- ${item}` === formattedLine) ||
    (heading === '随手记' && existing.length > 0 && existingBodies[existingBodies.length - 1] === cleanText)
  ) {
    return {text: originalText, appended: false, line: formattedLine};
  }

  const cleanOrig = stripBom(originalText);
  const eol = detectEol(cleanOrig);
  const {fm, body} = splitFm(cleanOrig);
  const safeFm = fm && !/\r?\n$/.test(fm) ? fm + eol : fm;
  const bodyLf = body.replace(/\r\n/g, '\n');
  const lines = bodyLf.split('\n');
  const range = findBodySectionRange(lines, heading);

  let nextBody: string;
  if (range) {
    let last = range.end;
    while (last > range.at + 1 && !lines[last - 1].trim()) last--;
    lines.splice(last, 0, formattedLine);
    nextBody = lines.join('\n').replace(/\n/g, eol);
  } else {
    // No real H2 heading exists in body outside fenced code blocks: append a new section cleanly at the end
    if (!body.trim()) {
      nextBody = `## ${heading}${eol}${formattedLine}${eol}`;
    } else if (body.endsWith(`${eol}${eol}`)) {
      nextBody = `${body}## ${heading}${eol}${formattedLine}${eol}`;
    } else if (body.endsWith(eol)) {
      nextBody = `${body}${eol}## ${heading}${eol}${formattedLine}${eol}`;
    } else {
      nextBody = `${body}${eol}${eol}## ${heading}${eol}${formattedLine}${eol}`;
    }
  }

  const nextText = safeFm + nextBody;
  return {text: nextText, appended: nextText !== cleanOrig, line: formattedLine};
}

/**
 * Mutates only allowed structured check-in frontmatter fields (habits, scores, highlight, quote).
 * Throws TidelineMcpError('INVALID_YAML') if existing habits/scores field is not a plain mapping.
 */
export function applyDiaryCheckinFm(
  fm: Frontmatter,
  patch: {
    habit?: {id: string; value: boolean | null};
    score?: {id: string; value: number | null};
    highlight?: string | null;
    quote?: string | null;
  },
): void {
  if (patch.habit) {
    assertSafeKeyName(patch.habit.id, 'habit.id');
    if (fm.habits !== undefined && !isPlain(fm.habits)) {
      throw new TidelineMcpError('INVALID_YAML', 'Diary habits field is not a mapping object.');
    }
    const map = (fm.habits ? {...fm.habits} : {}) as Record<string, unknown>;
    if (patch.habit.value === null) {
      delete map[patch.habit.id];
    } else {
      map[patch.habit.id] = patch.habit.value;
    }
    if (Object.keys(map).length === 0) delete fm.habits;
    else fm.habits = map;
  }

  if (patch.score) {
    assertSafeKeyName(patch.score.id, 'score.id');
    if (fm.scores !== undefined && !isPlain(fm.scores)) {
      throw new TidelineMcpError('INVALID_YAML', 'Diary scores field is not a mapping object.');
    }
    const map = (fm.scores ? {...fm.scores} : {}) as Record<string, unknown>;
    if (patch.score.value === null) {
      delete map[patch.score.id];
    } else {
      map[patch.score.id] = patch.score.value;
    }
    if (Object.keys(map).length === 0) delete fm.scores;
    else fm.scores = map;
  }

  if (patch.highlight !== undefined) {
    if (patch.highlight === null || patch.highlight.trim() === '') delete fm.highlight;
    else fm.highlight = patch.highlight;
  }

  if (patch.quote !== undefined) {
    if (patch.quote === null || patch.quote.trim() === '') delete fm.quote;
    else fm.quote = patch.quote;
  }
}

export function hasDiaryContent(rawText: string): boolean {
  return bodyOf(rawText).trim().length > 0;
}
