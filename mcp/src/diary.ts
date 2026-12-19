// Diary field-level minimal exposure guard:
// Even when --allow-ask-read-paths allows 日记/, MCP ONLY reads/writes:
//   - Frontmatter keys: effort, habits, scores, highlight, quote
//   - Body list sections: ## 随手记, ## 成就, ## 感恩
// Any freeform body paragraphs, other headings, and unrelated frontmatter keys/comments/EOL
// are NEVER returned in any tool/resource output and are preserved byte-for-byte on write.
import {bodyOf, keepEol} from '../../src/data/frontmatter.ts';
import {section} from '../../src/data/index.ts';
import type {Frontmatter, IndexDay, JournalEntry} from '../../src/data/types.ts';
import {assertSafeKeyName} from './security.ts';
import {parseFrontmatterObject} from './yaml-io.ts';

export type AllowedDiarySection = '随手记' | '成就' | '感恩';
export const ALLOWED_DIARY_SECTIONS: readonly AllowedDiarySection[] = ['随手记', '成就', '感恩'];

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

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
 * Freeform prose, custom headings, and unrelated frontmatter keys are discarded immediately.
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

  const journal = section(rawText, '随手记').map((l, i) => {
    const m = /^(\d{1,2}:\d{2})\s+(.*)$/.exec(l);
    return {id: `${date}:${i}`, time: m ? m[1].padStart(5, '0') : '', text: m ? m[2] : l};
  });
  const achievements = section(rawText, '成就');
  const gratitude = section(rawText, '感恩');

  return {date, path: relPath, effort, habits, scores, highlight, quote, journal, achievements, gratitude};
}

/**
 * Builds a sanitized virtual markdown representation for Tideline's Index so freeform diary
 * paragraphs NEVER enter Index memory or any downstream consumer.
 */
export function buildSanitizedDiaryForIndex(rawText: string): {fm: Frontmatter; bodyText: string} {
  const parsed = parseFrontmatterObject(rawText);
  const safeFm: Frontmatter = {};
  if (isPlain(parsed.effort)) safeFm.effort = {...parsed.effort};
  if (isPlain(parsed.habits)) safeFm.habits = {...parsed.habits};
  if (isPlain(parsed.scores)) safeFm.scores = {...parsed.scores};
  if (typeof parsed.highlight === 'string') safeFm.highlight = parsed.highlight;
  if (typeof parsed.quote === 'string') safeFm.quote = parsed.quote;

  const chunks: string[] = [];
  for (const heading of ALLOWED_DIARY_SECTIONS) {
    const items = section(rawText, heading);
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
 * Appends a single bullet line to ## 随手记 / ## 成就 / ## 感恩 while preserving EVERY byte of
 * frontmatter, freeform body paragraphs, other headings, and original CRLF/LF line endings.
 * Includes duplicate protection if the exact same bullet already exists in that section.
 */
export function appendDiarySectionBullet(
  originalText: string,
  heading: AllowedDiarySection,
  bulletText: string,
  time?: string,
): {text: string; appended: boolean; line: string} {
  const cleanText = bulletText.replace(/\r?\n+/g, ' ').trim();
  const formattedLine = heading === '随手记' && time ? `- ${time} ${cleanText}` : `- ${cleanText}`;

  // Duplicate check within this section (exact bullet match or exact text match for 随手记 with same text)
  const existing = section(originalText, heading);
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

  const nextText = keepEol(originalText, s => {
    const lines = s.split('\n');
    const headingRe = new RegExp(`^##\\s+${heading}\\s*$`);
    const at = lines.findIndex(l => headingRe.test(l));
    if (at < 0) {
      const trimmedEnd = s.replace(/\n*$/, '');
      const sep = trimmedEnd.trim() ? '\n\n' : trimmedEnd ? '\n' : '';
      return `${trimmedEnd}${sep}## ${heading}\n${formattedLine}\n`;
    }
    let end = at + 1;
    while (end < lines.length && !/^#{1,6}\s/.test(lines[end])) end++;
    let last = end;
    while (last > at + 1 && !lines[last - 1].trim()) last--;
    lines.splice(last, 0, formattedLine);
    return lines.join('\n');
  });

  return {text: nextText, appended: nextText !== originalText, line: formattedLine};
}

/**
 * Mutates only allowed structured check-in frontmatter fields (habits, scores, highlight, quote).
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
      throw new Error('Diary habits field is not a mapping object.');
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
      throw new Error('Diary scores field is not a mapping object.');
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
