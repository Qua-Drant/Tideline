// Shared Markdown body helpers for MCP writes and reads.
// - CommonMark fenced-code-aware line scanning (``` / ~~~ fences; headings inside fences are ignored),
//   moved here unchanged from diary.ts so diary sections, quarter leads and idea bodies use one parser.
// - Frontmatter-safe body edits: the frontmatter block is kept byte-for-byte (a missing line break after
//   its closing "---" is added first via ensureFmTrailingEol), CRLF/LF style is kept, BOM is handled as in yaml-io.
// Does not use persist.ts setLead / setSection / editLogLF.
import {bodyOf, splitFm} from '../../src/data/frontmatter.ts';
import {setBody} from '../../src/data/persist.ts';
import {detectEol, ensureFmTrailingEol, stripBom} from './yaml-io.ts';

export const ATX_HEADING_RE = /^#{1,6}(?:\s|$)/;
const OPEN_BACKTICK_FENCE_RE = /^ {0,3}(`{3,})([^`]*)$/;
const OPEN_TILDE_FENCE_RE = /^ {0,3}(~{3,})(.*)$/;

export interface FenceState {
  char: '`' | '~';
  len: number;
}

export function updateFenceState(line: string, fence: FenceState | null): {fence: FenceState | null; isFenceLine: boolean} {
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

/** Index of the first ATX heading line (# .. ######) outside fenced code blocks, or -1. Lines are LF-split. */
export function findFirstHeadingLine(lines: readonly string[]): number {
  let fence: FenceState | null = null;
  for (let i = 0; i < lines.length; i++) {
    const next = updateFenceState(lines[i], fence);
    const inFence = fence !== null || next.isFenceLine;
    fence = next.fence;
    if (inFence) continue;
    if (ATX_HEADING_RE.test(lines[i])) return i;
  }
  return -1;
}

/**
 * The note's lead: body text before the first real heading, trimmed (LF line endings).
 * Same idea as the index's lead text, but a "## …" line inside a fenced code block does not end it.
 */
export function extractLead(rawText: string): string {
  const body = bodyOf(stripBom(String(rawText ?? ''))).trim();
  const lines = body.split('\n');
  const at = findFirstHeadingLine(lines);
  return (at < 0 ? body : lines.slice(0, at).join('\n')).trim();
}

/**
 * Appends a Markdown chunk after the existing body, separated by one blank line.
 * Every existing byte stays as a prefix of the result (apart from the line break added after a frontmatter
 * closing "---" that had none), and the file's CRLF/LF style is used for the new lines.
 */
export function appendBodyText(rawText: string, chunk: string): string {
  const base = ensureFmTrailingEol(stripBom(String(rawText ?? '')));
  const eol = detectEol(base);
  const {fm, body} = splitFm(base);
  const add = String(chunk ?? '').replace(/\r\n/g, '\n').replace(/\n+$/, '').replace(/\n/g, eol);
  if (!add.trim()) return base;
  let nextBody: string;
  if (!body) nextBody = `${add}${eol}`;
  else if (body.endsWith(`${eol}${eol}`) || !body.trim()) nextBody = `${body}${add}${eol}`;
  else if (body.endsWith(eol)) nextBody = `${body}${eol}${add}${eol}`;
  else nextBody = `${body}${eol}${eol}${add}${eol}`;
  return fm + nextBody;
}

/** Replaces the whole body, keeping the frontmatter block and the file's CRLF/LF style. */
export function replaceBodyText(rawText: string, body: string): string {
  return setBody(ensureFmTrailingEol(stripBom(String(rawText ?? ''))), body);
}
