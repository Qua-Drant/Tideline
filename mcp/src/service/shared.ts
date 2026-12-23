// Shared validation, summaries, path resolution and the ServiceBase context used by every domain module.
// Moved verbatim from the former single-file service.ts (behaviour unchanged).
import {FOLDERS, linkName} from '../../../src/data/index.ts';
import type {IndexGoal, IndexIdea, IndexLike, IndexPerson, IndexProject, IndexTask, Model, ModelLibraryItem} from '../../../src/data/types.ts';
import {TidelineMcpError} from '../config.ts';
import type {FileWriteOutcome, UndoSnapshotInfo, VaultManager} from '../fs-vault.ts';
import {assertAllowedBusinessPath, assertCanRead, resolveSafeVaultPath} from '../security.ts';
import {redactedCounts, visibleLink, visibleLinks} from './links.ts';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^\d{2}:\d{2}$/;
export const PRIORITY_RANK: Record<string, number> = {highest: 0, high: 1, medium: 2, low: 3, lowest: 4};
export const GROUP_RANK: Record<string, number> = {pinned: 0, overdue: 1, today: 2, later: 3, none: 4, done: 5};
export const VALID_REMINDERS = new Set(['0', '5m', '30m', '1h', '1d']);

const pad = (n: number) => String(n).padStart(2, '0');

export function localClock(): {date: string; time: string} {
  const now = new Date();
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
  };
}

export function assertValidDate(date: string, field = 'date'): string {
  if (!DATE_RE.test(date)) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', `Invalid ${field} "${date}": expected YYYY-MM-DD.`);
  }
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', `Invalid calendar ${field}: "${date}".`);
  }
  return date;
}

export function assertValidTime(time: string, field = 'time'): string {
  if (!TIME_RE.test(time)) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', `Invalid ${field} "${time}": expected HH:MM.`);
  }
  const [h, m] = time.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', `Out-of-range ${field}: "${time}".`);
  }
  return time;
}

const WIN_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
export const HAS_CTRL_RE = /[\x00-\x1f\x7f]/;

export const cleanFilename = (s: string): string => {
  let out = String(s)
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim()
    .replace(/[. ]+$/, '');
  if (!out) return '未命名';
  if (WIN_RESERVED_DEVICE_RE.test(out)) {
    out = `${out} note`.slice(0, 80).trim();
  }
  return out || '未命名';
};

export const toWikiLink = (name: string): string => {
  const bare = linkName(name) || name.trim();
  return `[[${bare}]]`;
};

export const isClosedTask = (t: Pick<IndexTask, 'status'>): boolean => t.status === 'done' || t.status === 'cancelled';

export function countChecklist(md: string): {total: number; done: number; open: number} {
  let total = 0;
  let done = 0;
  for (const line of String(md || '').split(/\r?\n/)) {
    const m = /^\s*[-*]\s+\[([ xX])\]/.exec(line);
    if (m) {
      total++;
      if (m[1].toLowerCase() === 'x') done++;
    }
  }
  return {total, done, open: total - done};
}

export function summarizeTask(ctx: ServiceBase, t: IndexTask) {
  const project = visibleLink(ctx, t.path, 'project', t.project, 'projects');
  const parent = visibleLink(ctx, t.path, 'parent', t.parent, 'tasks');
  return {
    id: t.id,
    path: t.path,
    title: t.title,
    status: t.status,
    scheduled: t.date,
    completed: t.completed,
    focus: t.focus || null,
    priority: t.priority,
    project: project.name,
    list: t.list,
    people: [...t.people],
    tags: [...t.tags],
    repeat: t.repeat,
    parent: parent.name,
    pinned: t.pinned,
    order: t.order,
    time: t.time,
    remind: t.remind,
    mode: t.mode,
    discuss: t.discuss,
    commentsCount: t.comments.length,
    description: t.description,
    ...redactedCounts({project: project.hidden, parent: parent.hidden}),
  };
}

export function summarizeProject(ctx: ServiceBase, p: IndexProject) {
  let openTasks = 0;
  let doneTasks = 0;
  for (const t of ctx.vault.index.tasks.values()) {
    if (t.project !== p.title) continue;
    if (isClosedTask(t)) doneTasks++;
    else openTasks++;
  }
  const doneM = p.milestones.filter(m => m.state === 'done').length;
  const inProgressM = p.milestones.filter(m => m.state === 'in_progress').length;
  const openM = p.milestones.length - doneM - inProgressM;
  const goals = visibleLinks(ctx, p.path, 'goals', 'goals');
  const ideas = visibleLinks(ctx, p.path, 'ideas', 'ideas');
  const literature = visibleLinks(ctx, p.path, 'literature', 'literature');
  return {
    id: p.id,
    path: p.path,
    title: p.title,
    status: p.status,
    due: p.due,
    resume: p.resume,
    completed: p.completed,
    goals: goals.names,
    people: [...p.people],
    ideas: ideas.names,
    literature: literature.names,
    description: p.description,
    milestonesProgress: {
      total: p.milestones.length,
      done: doneM,
      in_progress: inProgressM,
      open: openM,
    },
    taskCounts: {
      open: openTasks,
      done: doneTasks,
      total: openTasks + doneTasks,
    },
    ...redactedCounts({goals: goals.hidden, ideas: ideas.hidden, literature: literature.hidden}),
  };
}

export function collectMetaFromOutcomes(outcomes: FileWriteOutcome[]): {
  undoSnapshot?: UndoSnapshotInfo;
  undoSnapshots?: UndoSnapshotInfo[];
  warnings?: string[];
} {
  const snaps = outcomes.map(o => o.undoSnapshot).filter((s): s is UndoSnapshotInfo => !!s);
  const warnings = [...new Set(outcomes.flatMap(o => o.warnings))];
  return {
    ...(snaps.length === 1 ? {undoSnapshot: snaps[0]} : {}),
    ...(snaps.length > 0 ? {undoSnapshots: snaps} : {}),
    ...(warnings.length > 0 ? {warnings} : {}),
  };
}

/**
 * Builds a virtual IndexLike proxy that injects name-only person stubs without ever touching 人物/ on disk,
 * so buildModel() and createPersist() preserve people wikilinks on tasks & projects cleanly.
 */
export function indexWithVirtualPeople(base: IndexLike, extraPeople: string[] = []): IndexLike {
  const names = new Set<string>();
  for (const t of base.tasks.values()) for (const n of t.people) if (n) names.add(n);
  for (const p of base.projects.values()) for (const n of p.people) if (n) names.add(n);
  for (const n of extraPeople) {
    const bare = linkName(n) || n.trim();
    if (bare) names.add(bare);
  }
  const virtualPeople = new Map<string, IndexPerson>();
  for (const name of names) {
    const id = `__virtual_person__/${name}`;
    virtualPeople.set(id, {path: id, id, name, initial: name.slice(0, 1), cadence: 0, history: []});
  }
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'people') return virtualPeople;
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
}

export type MilestoneOp =
  | {op: 'add'; title: string; state?: 'open' | 'in_progress' | 'done'; extra?: Record<string, unknown>}
  | {op: 'set_state'; title?: string; index?: number; state: 'open' | 'in_progress' | 'done'}
  | {op: 'rename'; title?: string; index?: number; new_title: string}
  | {op: 'remove'; title?: string; index?: number};

export type LinkPatchInput = string[] | {add?: string[]; remove?: string[]};

/** Rejects parameters outside a tool's contract (defence in depth behind the strict Zod input schemas). */
export function assertKnownKeys(params: object, allowed: readonly string[], tool: string): void {
  const extra = Object.keys(params).filter(k => !allowed.includes(k) && (params as Record<string, unknown>)[k] !== undefined);
  if (extra.length) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', `Unknown parameter(s) for ${tool}: ${extra.join(', ')}.`, {unknown: extra});
  }
}

/** Enum guard for direct service calls (the MCP layer already checks with its schemas): unknown values are refused. */
export function assertEnum(value: unknown, allowed: readonly string[], name: string): void {
  if (value === undefined) return;
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', `Invalid ${name} ${JSON.stringify(value)}: expected one of ${allowed.join(', ')}.`);
  }
}

/** Idea tag cleanup, same as the thought page: NFKC, trim, drop leading "#", collapse spaces. */
export const cleanTag = (v: string | null | undefined): string =>
  String(v || '').normalize('NFKC').trim().replace(/^#+/, '').trim().replace(/\s+/g, ' ');

/** First `max` user-perceived characters (grapheme clusters), never splitting surrogate pairs or emoji sequences. */
export function graphemePrefix(text: string, max: number): {text: string; truncated: boolean} {
  const seg = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
  let out = '';
  let n = 0;
  for (const {segment} of seg.segment(text)) {
    if (n === max) return {text: out, truncated: true};
    out += segment;
    n++;
  }
  return {text: out, truncated: false};
}

/** Accepts YYYY-MM-DD or YYYY-MM-DD HH:MM (idea "created"). */
export function assertValidStamp(value: string, field: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?$/.exec(value);
  if (!m) throw new TidelineMcpError('INVALID_ARGUMENTS', `Invalid ${field} "${value}": expected YYYY-MM-DD or YYYY-MM-DD HH:MM.`);
  assertValidDate(m[1], field);
  if (m[2]) assertValidTime(m[2], field);
  return value;
}

/**
 * Shared service context: the vault plus note resolvers. Every domain module receives it as `ctx`.
 */
export class ServiceBase {
  declare readonly vault: VaultManager;

  constructor(vault: VaultManager) {
    this.vault = vault;
  }

  isRawPathInput(raw: string): boolean {
    return (
      raw !== raw.trim() ||
      raw.includes('/') ||
      raw.includes('\\') ||
      raw.includes('..') ||
      raw.includes(':') ||
      HAS_CTRL_RE.test(raw) ||
      /[. ]$/.test(raw)
    );
  }

  resolveTask(idOrTitle: string): IndexTask {
    if (!idOrTitle || !idOrTitle.trim()) {
      throw new TidelineMcpError('INVALID_ARGUMENTS', 'Task id is required.');
    }
    if (this.isRawPathInput(idOrTitle)) {
      const safe = resolveSafeVaultPath(idOrTitle, this.vault.options.vaultRealpath, this.vault.options.configDir);
      assertAllowedBusinessPath(safe.rel, [FOLDERS.tasks]);
      assertCanRead(safe.rel, this.vault.policy, this.vault.options);
      const found = this.vault.index.tasks.get(safe.rel);
      if (!found) throw new TidelineMcpError('NOT_FOUND', `Task not found: ${safe.rel}`, {id: idOrTitle});
      return found;
    }
    const raw = idOrTitle;
    const directRel = `${FOLDERS.tasks}/${raw.endsWith('.md') ? raw : `${raw}.md`}`;
    assertCanRead(directRel, this.vault.policy, this.vault.options);
    const direct = this.vault.index.tasks.get(directRel);
    if (direct) return direct;
    const matches = [...this.vault.index.tasks.values()].filter(t => t.title === raw);
    if (matches.length === 1) {
      assertCanRead(matches[0].path, this.vault.policy, this.vault.options);
      return matches[0];
    }
    if (matches.length > 1) {
      throw new TidelineMcpError(
        'INVALID_ARGUMENTS',
        `Ambiguous task title "${raw}"; specify relative path instead.`,
        {matches: matches.map(m => m.path)},
      );
    }
    throw new TidelineMcpError('NOT_FOUND', `Task not found: ${idOrTitle}`, {id: idOrTitle});
  }

  resolveProject(idOrTitle: string): IndexProject {
    if (!idOrTitle || !idOrTitle.trim()) {
      throw new TidelineMcpError('INVALID_ARGUMENTS', 'Project id is required.');
    }
    if (this.isRawPathInput(idOrTitle)) {
      const safe = resolveSafeVaultPath(idOrTitle, this.vault.options.vaultRealpath, this.vault.options.configDir);
      assertAllowedBusinessPath(safe.rel, [FOLDERS.projects]);
      assertCanRead(safe.rel, this.vault.policy, this.vault.options);
      const found = this.vault.index.projects.get(safe.rel);
      if (!found) throw new TidelineMcpError('NOT_FOUND', `Project not found: ${safe.rel}`, {id: idOrTitle});
      return found;
    }
    const raw = idOrTitle;
    const directRel = `${FOLDERS.projects}/${raw.endsWith('.md') ? raw : `${raw}.md`}`;
    assertCanRead(directRel, this.vault.policy, this.vault.options);
    const direct = this.vault.index.projects.get(directRel);
    if (direct) return direct;
    const matches = [...this.vault.index.projects.values()].filter(p => p.title === raw);
    if (matches.length === 1) {
      assertCanRead(matches[0].path, this.vault.policy, this.vault.options);
      return matches[0];
    }
    if (matches.length > 1) {
      throw new TidelineMcpError(
        'INVALID_ARGUMENTS',
        `Ambiguous project title "${raw}"; specify relative path instead.`,
        {matches: matches.map(m => m.path)},
      );
    }
    throw new TidelineMcpError('NOT_FOUND', `Project not found: ${idOrTitle}`, {id: idOrTitle});
  }

  uniquePath(folder: string, title: string, onConflict: 'suffix' | 'return_existing'): {path: string; existed: boolean} {
    const stem = cleanFilename(title);
    const first = `${folder}/${stem}.md`;
    resolveSafeVaultPath(first, this.vault.options.vaultRealpath, this.vault.options.configDir);
    if (!this.vault.existsSafe(first)) {
      return {path: first, existed: false};
    }
    if (onConflict === 'return_existing') {
      return {path: first, existed: true};
    }
    for (let n = 2; n < 1000; n++) {
      const candidate = `${folder}/${stem} ${n}.md`;
      if (!this.vault.existsSafe(candidate)) {
        return {path: candidate, existed: false};
      }
    }
    throw new TidelineMcpError('IO_ERROR', `Too many conflicting files for "${stem}" in ${folder}/.`);
  }

  /**
   * Resolves a note in one business folder by relative path, file name or exact title
   * (same rules and policy checks as resolveTask / resolveProject).
   */
  resolveNoteIn<T extends {path: string; title: string}>(
    map: Map<string, T>,
    folder: string,
    idOrTitle: string,
    label: string,
  ): T {
    const lower = label.toLowerCase();
    if (!idOrTitle || !idOrTitle.trim()) {
      throw new TidelineMcpError('INVALID_ARGUMENTS', `${label} id is required.`);
    }
    if (this.isRawPathInput(idOrTitle)) {
      const safe = resolveSafeVaultPath(idOrTitle, this.vault.options.vaultRealpath, this.vault.options.configDir);
      assertAllowedBusinessPath(safe.rel, [folder]);
      assertCanRead(safe.rel, this.vault.policy, this.vault.options);
      const found = map.get(safe.rel);
      if (!found) throw new TidelineMcpError('NOT_FOUND', `${label} not found: ${safe.rel}`, {id: idOrTitle});
      return found;
    }
    const raw = linkName(idOrTitle) || idOrTitle;
    const directRel = `${folder}/${raw.endsWith('.md') ? raw : `${raw}.md`}`;
    assertCanRead(directRel, this.vault.policy, this.vault.options);
    const direct = map.get(directRel);
    if (direct) return direct;
    const matches = [...map.values()].filter(x => x.title === raw);
    if (matches.length === 1) {
      assertCanRead(matches[0].path, this.vault.policy, this.vault.options);
      return matches[0];
    }
    if (matches.length > 1) {
      throw new TidelineMcpError(
        'INVALID_ARGUMENTS',
        `Ambiguous ${lower} title "${raw}"; specify relative path instead.`,
        {matches: matches.map(m => m.path)},
      );
    }
    throw new TidelineMcpError('NOT_FOUND', `${label} not found: ${idOrTitle}`, {id: idOrTitle});
  }

  resolveGoal(idOrTitle: string): IndexGoal {
    return this.resolveNoteIn(this.vault.index.goals, FOLDERS.goals, idOrTitle, 'Goal');
  }

  resolveIdea(idOrTitle: string): IndexIdea {
    return this.resolveNoteIn(this.vault.index.ideas, FOLDERS.ideas, idOrTitle, 'Idea');
  }

  resolveIdeaId(d: Model, ref: string): string {
    const bare = linkName(ref) || ref.trim();
    const found = d.ideas.find(
      i => i.id === ref || i.title === bare || i.id.split('/').pop()!.replace(/\.md$/, '') === bare,
    );
    if (!found) {
      throw new TidelineMcpError('NOT_FOUND', `Idea not found: "${ref}".`, {idea: ref});
    }
    return found.id;
  }

  resolveLiteratureItem(d: Model, ref: string): ModelLibraryItem {
    const bare = linkName(ref) || ref.trim();
    const found = d.literature.find(
      l =>
        l.id === ref ||
        l.title === bare ||
        l.citekey === bare ||
        l.id.split('/').pop()!.replace(/\.md$/, '') === bare,
    );
    if (!found) {
      throw new TidelineMcpError('NOT_FOUND', `Literature note not found: "${ref}".`, {literature: ref});
    }
    return found;
  }

  resolveGoalId(d: Model, ref: string): string {
    const bare = linkName(ref) || ref.trim();
    const found = d.goals.find(
      g => g.id === ref || g.title === bare || g.id.split('/').pop()!.replace(/\.md$/, '') === bare,
    );
    if (!found) {
      throw new TidelineMcpError('NOT_FOUND', `Goal not found: "${ref}".`, {goal: ref});
    }
    return found.id;
  }
}
