import {isMap, YAMLMap} from 'yaml';
import {completeTask} from '../../src/data/complete.ts';
import {weekEnd, weekStart} from '../../src/data/dates.ts';
import {dayView} from '../../src/data/day.ts';
import {FOLDERS, linkName} from '../../src/data/index.ts';
import {buildModel} from '../../src/data/model.ts';
import {createPersist, setBody} from '../../src/data/persist.ts';
import type {
  Frontmatter,
  IndexEvent,
  IndexLike,
  IndexPerson,
  IndexProject,
  IndexTask,
  Milestone,
  Model,
  ModelLibraryItem,
  ModelStation,
} from '../../src/data/types.ts';
import {todayActions} from '../../src/data/write.ts';
import {addDays, parseTask} from '../../src/ui/task-parse.ts';
import {TidelineMcpError} from './config.ts';
import {
  appendDiarySectionBullet,
  applyDiaryCheckinFm,
  extractSafeDiary,
  safeIndexDayView,
} from './diary.ts';
import type {AllowedDiarySection} from './diary.ts';
import type {FileWriteOutcome, UndoSnapshotInfo, VaultManager} from './fs-vault.ts';
import {
  assertAllowedBusinessPath,
  assertCanRead,
  assertCanWrite,
  assertNoProtoPollution,
  assertSafeKeyName,
  canReadByPolicy,
  resolveSafeVaultPath,
} from './security.ts';
import {ensureFmTrailingEol, parseFrontmatterObject, updateFrontmatterAst, updateFrontmatterSeqAst} from './yaml-io.ts';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const PRIORITY_RANK: Record<string, number> = {highest: 0, high: 1, medium: 2, low: 3, lowest: 4};
const GROUP_RANK: Record<string, number> = {pinned: 0, overdue: 1, today: 2, later: 3, none: 4, done: 5};
const VALID_REMINDERS = new Set(['0', '5m', '30m', '1h', '1d']);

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
const HAS_CTRL_RE = /[\x00-\x1f\x7f]/;

const cleanFilename = (s: string): string => {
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

const toWikiLink = (name: string): string => {
  const bare = linkName(name) || name.trim();
  return `[[${bare}]]`;
};

const isClosedTask = (t: Pick<IndexTask, 'status'>): boolean => t.status === 'done' || t.status === 'cancelled';

function countChecklist(md: string): {total: number; done: number; open: number} {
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

function summarizeTask(t: IndexTask) {
  return {
    id: t.id,
    path: t.path,
    title: t.title,
    status: t.status,
    scheduled: t.date,
    completed: t.completed,
    focus: t.focus || null,
    priority: t.priority,
    project: t.project,
    list: t.list,
    people: [...t.people],
    tags: [...t.tags],
    repeat: t.repeat,
    parent: t.parent,
    pinned: t.pinned,
    order: t.order,
    time: t.time,
    remind: t.remind,
    mode: t.mode,
    discuss: t.discuss,
    commentsCount: t.comments.length,
    description: t.description,
  };
}

function summarizeProject(p: IndexProject, tasks: Iterable<IndexTask>) {
  let openTasks = 0;
  let doneTasks = 0;
  for (const t of tasks) {
    if (t.project !== p.title) continue;
    if (isClosedTask(t)) doneTasks++;
    else openTasks++;
  }
  const doneM = p.milestones.filter(m => m.state === 'done').length;
  const inProgressM = p.milestones.filter(m => m.state === 'in_progress').length;
  const openM = p.milestones.length - doneM - inProgressM;
  return {
    id: p.id,
    path: p.path,
    title: p.title,
    status: p.status,
    due: p.due,
    resume: p.resume,
    completed: p.completed,
    goals: [...p.goals],
    people: [...p.people],
    ideas: [...p.ideas],
    literature: [...p.literature],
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
  };
}

function collectMetaFromOutcomes(outcomes: FileWriteOutcome[]): {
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
function indexWithVirtualPeople(base: IndexLike, extraPeople: string[] = []): IndexLike {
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

export class TidelineService {
  declare readonly vault: VaultManager;

  constructor(vault: VaultManager) {
    this.vault = vault;
  }

  private isRawPathInput(raw: string): boolean {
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

  private resolveTask(idOrTitle: string): IndexTask {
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

  private resolveProject(idOrTitle: string): IndexProject {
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

  private uniquePath(folder: string, title: string, onConflict: 'suffix' | 'return_existing'): {path: string; existed: boolean} {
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

  // =========================================================================
  // RESOURCES (3)
  // =========================================================================

  async getConfigResource() {
    await this.vault.refresh();
    const cfg = this.vault.index.config;
    return {
      lists: cfg.lists.map(l => ({title: l.title, archived: l.archived})),
      habits: cfg.habits.map(h => ({id: h.id, name: h.name})),
      questions: cfg.questions.map(q => ({id: q.id, title: q.title})),
      effortScaleHours: cfg.effortScaleHours,
      areas: cfg.areas.map(a => ({id: a.id, title: a.title})),
      ideaTags: [...cfg.ideaTags],
      runtime: {
        readOnly: this.vault.options.readOnly,
        undoEnabled: !!this.vault.options.undoDir,
        zoteroFoldersCount: this.vault.options.zoteroFolders.length,
      },
      policy: {
        askRead: [...this.vault.policy.lists.askRead],
        noWrite: [...this.vault.policy.lists.noWrite],
        autoWrite: [...this.vault.policy.lists.autoWrite],
        allowAskReadPaths: [...this.vault.options.allowAskReadPaths],
        degraded: this.vault.policy.degraded,
      },
    };
  }

  async getActiveProjectsResource() {
    await this.vault.refresh();
    const activeStatuses = new Set(['active', 'planned', 'paused']);
    const projects = [...this.vault.index.projects.values()]
      .filter(p => activeStatuses.has(p.status))
      .sort((a, b) => a.status.localeCompare(b.status) || a.title.localeCompare(b.title, 'zh'))
      .map(p => ({
        ...summarizeProject(p, this.vault.index.tasks.values()),
        milestones: p.milestones.map(m => ({title: m.title, state: m.state, ...(m.extra ? {extra: m.extra} : {})})),
      }));
    return {count: projects.length, projects};
  }

  // =========================================================================
  // TODAY TOOLS (6)
  // =========================================================================

  async getToday(params: {date?: string} = {}) {
    assertNoProtoPollution(params, 'get_today');
    await this.vault.refresh();
    const clock = localClock();
    const date = params.date ? assertValidDate(params.date) : clock.date;
    const diaryPath = `${FOLDERS.journal}/${date}.md`;
    const diaryAllowed = canReadByPolicy(diaryPath, this.vault.policy, this.vault.options);
    const eventsAllowed = canReadByPolicy(FOLDERS.calendar, this.vault.policy, this.vault.options);

    const view = dayView(this.vault.index, date, clock.time);
    const overdue = view.other.filter(t => t.date && t.date < date).map(summarizeTask);
    const other = view.other.filter(t => t.date === date).map(summarizeTask);
    const events = eventsAllowed
      ? this.vault.index.noteEvents
          .filter(e => e.date === date)
          .sort((a, b) => a.time.localeCompare(b.time))
          .map(e => ({date: e.date, time: e.time, title: e.title, description: e.description}))
      : [];

    if (!diaryAllowed) {
      return {
        date,
        focus: view.focus.map(summarizeTask),
        overdue,
        other,
        trail: view.trail.map(summarizeTask),
        events,
        events_redacted_by_policy: !eventsAllowed,
        diary_redacted_by_policy: true,
        diary: null,
        stats: {
          done: view.stats.done,
          total: view.stats.total,
          hours: null,
          hours_redacted_by_policy: true,
          habits: null,
          habitTotal: view.stats.habitTotal,
          habits_redacted_by_policy: true,
        },
      };
    }

    const day = this.vault.index.days.get(date);
    const safeDiary = safeIndexDayView(day) ?? {
      effort: {},
      habits: {},
      scores: {},
      highlight: '',
      quote: '',
      journal: [],
      achievements: [],
      gratitude: [],
    };
    return {
      date,
      focus: view.focus.map(summarizeTask),
      overdue,
      other,
      trail: view.trail.map(summarizeTask),
      events,
      events_redacted_by_policy: !eventsAllowed,
      diary_redacted_by_policy: false,
      diary: safeDiary,
      stats: {
        done: view.stats.done,
        total: view.stats.total,
        hours: view.stats.hours,
        habits: view.stats.habits,
        habitTotal: view.stats.habitTotal,
      },
    };
  }

  async setTodayFocus(params: {id: string; focus: 1 | 2 | 3 | null; schedule_today?: boolean; date?: string}) {
    assertNoProtoPollution(params, 'set_today_focus');
    await this.vault.refresh();
    const task = this.resolveTask(params.id);
    const date = params.date ? assertValidDate(params.date) : localClock().date;
    const scheduleToday = params.schedule_today ?? true;
    const before = summarizeTask(task);

    const outcome = await this.vault.modifyFile(
      task.path,
      cur => {
        const res = updateFrontmatterAst(cur, fm => {
          if (params.focus === null) {
            delete fm.focus;
          } else {
            fm.focus = params.focus;
            if (scheduleToday) fm.scheduled = date;
          }
        });
        return {nextText: res.text, changed: res.changed};
      },
      {operation: 'set_today_focus'},
    );

    const afterTask = this.vault.index.tasks.get(task.path)!;
    return {
      changed: outcome.changed,
      path: task.path,
      before,
      after: summarizeTask(afterTask),
      ...collectMetaFromOutcomes([outcome]),
    };
  }

  async logTodayEffort(params: {name: string; hours: number; date?: string}) {
    assertNoProtoPollution(params, 'log_today_effort');
    await this.vault.refresh();
    const date = params.date ? assertValidDate(params.date) : localClock().date;
    assertSafeKeyName(params.name.trim(), 'name');

    const diaryPath = `${FOLDERS.journal}/${date}.md`;
    resolveSafeVaultPath(diaryPath, this.vault.options.vaultRealpath, this.vault.options.configDir);
    assertCanWrite(diaryPath, this.vault.policy, this.vault.options);

    const beforeRaw = this.vault.readRawNote(diaryPath);
    if (beforeRaw.existed) {
      const fm = parseFrontmatterObject(beforeRaw.text);
      const eff = fm.effort;
      const isPlainObj =
        eff !== null &&
        typeof eff === 'object' &&
        !Array.isArray(eff) &&
        (Object.getPrototypeOf(eff) === Object.prototype || Object.getPrototypeOf(eff) === null);
      if (eff !== undefined && !isPlainObj) {
        throw new TidelineMcpError('INVALID_YAML', 'Diary effort field is not a mapping object; write aborted.');
      }
    }
    const beforeEffort = beforeRaw.existed ? extractSafeDiary(date, diaryPath, beforeRaw.text).effort : {};

    const tx = this.vault.createTransactionWriter('log_today_effort');
    const actions = todayActions(tx.writer, () => ({date, time: localClock().time}));
    try {
      await actions.setEffort(date, params.name, params.hours);
    } catch (e) {
      if (e instanceof TidelineMcpError) throw e;
      if (tx.errors.length > 0) throw tx.errors[0];
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('effort')) {
        throw new TidelineMcpError('INVALID_YAML', msg);
      }
      throw new TidelineMcpError('INVALID_ARGUMENTS', msg);
    }

    const afterRaw = this.vault.readRawNote(diaryPath);
    const afterEffort = afterRaw.existed ? extractSafeDiary(date, diaryPath, afterRaw.text).effort : {};
    const changed = tx.outcomes.some(o => o.changed);

    return {
      changed,
      path: diaryPath,
      date,
      before: {effort: beforeEffort},
      after: {effort: afterEffort},
      ...collectMetaFromOutcomes(tx.outcomes),
    };
  }

  async updateTodayCheckin(params: {
    date?: string;
    habit?: {id: string; value: boolean | null};
    score?: {id: string; value: number | null};
    highlight?: string | null;
    quote?: string | null;
    append_note?: {section: AllowedDiarySection; text: string; time?: string};
  }) {
    assertNoProtoPollution(params, 'update_today_checkin');
    if (
      params.habit === undefined &&
      params.score === undefined &&
      params.highlight === undefined &&
      params.quote === undefined &&
      params.append_note === undefined
    ) {
      throw new TidelineMcpError(
        'INVALID_ARGUMENTS',
        'At least one of habit, score, highlight, quote, or append_note must be provided.',
      );
    }
    if (params.habit) assertSafeKeyName(params.habit.id, 'habit.id');
    if (params.score) assertSafeKeyName(params.score.id, 'score.id');
    if (params.append_note?.time) assertValidTime(params.append_note.time, 'append_note.time');

    await this.vault.refresh();
    const clock = localClock();
    const date = params.date ? assertValidDate(params.date) : clock.date;
    const diaryPath = `${FOLDERS.journal}/${date}.md`;
    resolveSafeVaultPath(diaryPath, this.vault.options.vaultRealpath, this.vault.options.configDir);
    assertCanWrite(diaryPath, this.vault.policy, this.vault.options);

    const beforeRaw = this.vault.readRawNote(diaryPath);
    const beforeSafe = beforeRaw.existed
      ? extractSafeDiary(date, diaryPath, beforeRaw.text)
      : {
          date,
          path: diaryPath,
          effort: {},
          habits: {},
          scores: {},
          highlight: '',
          quote: '',
          journal: [],
          achievements: [],
          gratitude: [],
        };

    let appendedInfo: {section: AllowedDiarySection; appended: boolean; line: string} | undefined;
    const hasFmChange =
      params.habit !== undefined ||
      params.score !== undefined ||
      params.highlight !== undefined ||
      params.quote !== undefined;

    const outcome = await this.vault.modifyFile(
      diaryPath,
      (cur, existed) => {
        let working = existed ? cur : '---\n---\n';
        let changed = false;
        if (hasFmChange) {
          const fmRes = updateFrontmatterAst(working, fm => {
            applyDiaryCheckinFm(fm, {
              habit: params.habit,
              score: params.score,
              highlight: params.highlight,
              quote: params.quote,
            });
          });
          working = fmRes.text;
          if (fmRes.changed) changed = true;
        }
        if (params.append_note) {
          const noteTime =
            params.append_note.section === '随手记' ? (params.append_note.time ?? clock.time) : undefined;
          const appRes = appendDiarySectionBullet(
            working,
            params.append_note.section,
            params.append_note.text,
            noteTime,
          );
          working = appRes.text;
          appendedInfo = {section: params.append_note.section, appended: appRes.appended, line: appRes.line};
          if (appRes.appended) changed = true;
        }
        return {nextText: working, changed: changed || !existed};
      },
      {operation: 'update_today_checkin', initText: '---\n---\n', preserveFrontmatter: !hasFmChange},
    );

    const afterRaw = this.vault.readRawNote(diaryPath);
    const afterSafe = extractSafeDiary(date, diaryPath, afterRaw.text);

    return {
      changed: outcome.changed,
      path: diaryPath,
      date,
      before: {
        habits: beforeSafe.habits,
        scores: beforeSafe.scores,
        highlight: beforeSafe.highlight,
        quote: beforeSafe.quote,
        journal: beforeSafe.journal,
        achievements: beforeSafe.achievements,
        gratitude: beforeSafe.gratitude,
      },
      after: {
        habits: afterSafe.habits,
        scores: afterSafe.scores,
        highlight: afterSafe.highlight,
        quote: afterSafe.quote,
        journal: afterSafe.journal,
        achievements: afterSafe.achievements,
        gratitude: afterSafe.gratitude,
      },
      ...(appendedInfo ? {append_note: appendedInfo} : {}),
      ...collectMetaFromOutcomes([outcome]),
    };
  }

  async listEvents(params: {from?: string; to?: string} = {}) {
    assertNoProtoPollution(params, 'list_events');
    await this.vault.refresh();
    assertCanRead(FOLDERS.calendar, this.vault.policy, this.vault.options);
    const from = params.from ? assertValidDate(params.from, 'from') : null;
    const to = params.to ? assertValidDate(params.to, 'to') : null;
    const events = this.vault.index.noteEvents
      .filter(e => {
        if (!e.date) return false;
        if (from && e.date < from) return false;
        if (to && e.date > to) return false;
        return true;
      })
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.time.localeCompare(b.time))
      .map(e => ({date: e.date, time: e.time, title: e.title, description: e.description}));
    return {count: events.length, events};
  }

  async upsertEvent(params: {
    date: string;
    title: string;
    time?: string;
    description?: string;
    match_title?: string;
  }) {
    assertNoProtoPollution(params, 'upsert_event');
    const date = assertValidDate(params.date);
    const time = params.time ? assertValidTime(params.time) : '';
    const title = params.title.trim();
    if (!title) throw new TidelineMcpError('INVALID_ARGUMENTS', 'Event title cannot be empty.');

    await this.vault.refresh();
    const calPath = FOLDERS.calendar;
    const matchTitle = (params.match_title ?? title).trim();

    let beforeEvent: IndexEvent | null = null;
    let afterEvent: {date: string; time: string; title: string; description: string} = {
      date,
      time,
      title,
      description: params.description ?? '',
    };

    const outcome = await this.vault.modifyFile(
      calPath,
      (cur, existed) => {
        const base = existed ? cur : '---\nevents: []\n---\n';
        // Mutate YAMLSeq in-place so untouched event items preserve single quotes, key order, and comments
        const res = updateFrontmatterSeqAst(base, 'events', ({doc, seq, items}) => {
          const idx = items.findIndex(e => {
            const d = e.date instanceof Date ? e.date.toISOString().slice(0, 10) : String(e.date ?? '').slice(0, 10);
            const t = String(e.title ?? '').trim();
            return d === date && t === matchTitle;
          });
          if (idx >= 0) {
            const old = items[idx];
            beforeEvent = {
              id: `e${idx}`,
              date,
              time: String(old.time ?? ''),
              title: String(old.title ?? ''),
              description: String(old.description ?? ''),
            };
            const itemNode = seq.items[idx];
            const nextTime = params.time !== undefined ? time : String(old.time ?? '');
            const nextDesc = params.description !== undefined ? params.description : String(old.description ?? '');
            if (isMap(itemNode)) {
              const map = itemNode as YAMLMap;
              if (String(old.date ?? '').slice(0, 10) !== date) map.set('date', date);
              if (String(old.title ?? '') !== title) map.set('title', title);
              if (params.time !== undefined) {
                if (nextTime) map.set('time', nextTime);
                else map.delete('time');
              }
              if (params.description !== undefined) {
                if (nextDesc) map.set('description', nextDesc);
                else map.delete('description');
              }
            } else {
              const updated: Frontmatter = {...old, date, title};
              if (nextTime) updated.time = nextTime;
              else delete updated.time;
              if (nextDesc) updated.description = nextDesc;
              else delete updated.description;
              seq.items[idx] = doc.createNode(updated);
            }
            afterEvent = {date, time: nextTime, title, description: nextDesc};
            return true;
          }
          const created: Frontmatter = {date, title};
          if (time) created.time = time;
          if (params.description) created.description = params.description;
          seq.items.push(doc.createNode(created));
          afterEvent = {date, time, title, description: params.description ?? ''};
          return true;
        });
        return {nextText: res.text, changed: res.changed || !existed};
      },
      {operation: 'upsert_event', initText: '---\nevents: []\n---\n'},
    );

    return {
      changed: outcome.changed,
      path: calPath,
      before: beforeEvent,
      after: afterEvent,
      ...collectMetaFromOutcomes([outcome]),
    };
  }

  // =========================================================================
  // TASK TOOLS (5)
  // =========================================================================

  async listTasks(params: {
    view?: 'today' | 'overdue' | 'inbox' | 'next_7d' | 'all' | 'done';
    status?: string;
    project?: string;
    list?: string;
    tag?: string;
    person?: string;
    priority?: string;
    scheduled_from?: string;
    scheduled_to?: string;
    query?: string;
    limit?: number;
    date?: string;
  } = {}) {
    assertNoProtoPollution(params, 'list_tasks');
    await this.vault.refresh();
    const today = params.date ? assertValidDate(params.date) : localClock().date;
    const from = params.scheduled_from ? assertValidDate(params.scheduled_from, 'scheduled_from') : null;
    const to = params.scheduled_to ? assertValidDate(params.scheduled_to, 'scheduled_to') : null;
    const next7 = addDays(today, 7);
    const q = params.query?.trim().toLowerCase() || '';
    const projectFilter = params.project ? (linkName(params.project) || params.project.trim()) : null;
    const personFilter = params.person ? (linkName(params.person) || params.person.trim()) : null;
    const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);

    const all = [...this.vault.index.tasks.values()];
    const filtered = all.filter(t => {
      if (params.view === 'today') {
        if (isClosedTask(t) || t.date !== today) return false;
      } else if (params.view === 'overdue') {
        if (isClosedTask(t) || !t.date || t.date >= today) return false;
      } else if (params.view === 'inbox') {
        if (isClosedTask(t) || t.date || t.project || t.list) return false;
      } else if (params.view === 'next_7d') {
        if (isClosedTask(t) || !t.date || t.date < today || t.date > next7) return false;
      } else if (params.view === 'done') {
        if (!isClosedTask(t)) return false;
      }
      if (params.status && t.status !== params.status) return false;
      if (projectFilter && t.project !== projectFilter) return false;
      if (params.list && t.list !== params.list) return false;
      if (params.tag && !t.tags.includes(params.tag)) return false;
      if (personFilter && !t.people.includes(personFilter)) return false;
      if (params.priority && t.priority !== params.priority) return false;
      if (from && (!t.date || t.date < from)) return false;
      if (to && (!t.date || t.date > to)) return false;
      if (q) {
        const hay = `${t.title}\n${t.description}\n${t.tags.join(' ')}\n${t.project || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const groupOf = (t: IndexTask): string => {
      if (isClosedTask(t)) return 'done';
      if (t.pinned) return 'pinned';
      if (!t.date) return 'none';
      return t.date < today ? 'overdue' : t.date === today ? 'today' : 'later';
    };

    filtered.sort((a, b) => {
      const ga = groupOf(a);
      const gb = groupOf(b);
      if (GROUP_RANK[ga] !== GROUP_RANK[gb]) return GROUP_RANK[ga] - GROUP_RANK[gb];
      if (ga === 'done') {
        const cmp = (b.completed || '').localeCompare(a.completed || '');
        if (cmp !== 0) return cmp;
      } else {
        const cmp = (a.date || '9999').localeCompare(b.date || '9999');
        if (cmp !== 0) return cmp;
      }
      const oa = a.order ?? 1e9;
      const ob = b.order ?? 1e9;
      if (oa !== ob) return oa - ob;
      const pa = PRIORITY_RANK[a.priority] ?? 2;
      const pb = PRIORITY_RANK[b.priority] ?? 2;
      if (pa !== pb) return pa - pb;
      return a.title.localeCompare(b.title, 'zh');
    });

    return {
      date: today,
      total: filtered.length,
      returned: Math.min(filtered.length, limit),
      tasks: filtered.slice(0, limit).map(summarizeTask),
    };
  }

  async getTask(params: {id: string}) {
    assertNoProtoPollution(params, 'get_task');
    await this.vault.refresh();
    const task = this.resolveTask(params.id);
    const subtasks = [...this.vault.index.tasks.values()]
      .filter(t => t.parent === task.title && t.id !== task.id)
      .map(summarizeTask);
    return {
      ...summarizeTask(task),
      comments: [...task.comments],
      markdown: task.markdown,
      checklist: countChecklist(task.markdown),
      subtasks,
    };
  }

  async createTask(params: {
    title?: string;
    quick_input?: string;
    scheduled?: string;
    time?: string;
    remind?: string;
    priority?: 'highest' | 'high' | 'medium' | 'low' | 'lowest';
    project?: string;
    list?: string;
    people?: string[];
    tags?: string[];
    repeat?: string;
    parent?: string;
    focus?: 1 | 2 | 3;
    pinned?: boolean;
    order?: number;
    markdown?: string;
    on_conflict?: 'suffix' | 'return_existing';
    date?: string;
  }) {
    assertNoProtoPollution(params, 'create_task');
    if (!params.title?.trim() && !params.quick_input?.trim()) {
      throw new TidelineMcpError('INVALID_ARGUMENTS', 'Either title or quick_input must be provided.');
    }
    if (params.scheduled) assertValidDate(params.scheduled, 'scheduled');
    if (params.time) assertValidTime(params.time, 'time');
    if (params.remind && !VALID_REMINDERS.has(params.remind)) {
      throw new TidelineMcpError('INVALID_ARGUMENTS', `Invalid remind value: "${params.remind}".`);
    }

    await this.vault.refresh();
    const today = params.date ? assertValidDate(params.date) : localClock().date;

    // Parse quick_input via src/ui/task-parse.ts without reading 人物/ files
    const parseData = {
      lists: this.vault.index.config.lists.map(l => ({id: l.title, title: l.title, archived: l.archived})),
      projects: [...this.vault.index.projects.values()].map(p => ({id: p.id, title: p.title, status: p.status})),
      people: [] as {id: string; name: string}[],
    };
    const parsed = params.quick_input ? parseTask(params.quick_input, parseData, today) : null;

    const finalTitle = (params.title?.trim() || parsed?.title || '').trim();
    if (!finalTitle) {
      throw new TidelineMcpError('INVALID_ARGUMENTS', 'Resolved task title is empty.');
    }

    const onConflict = params.on_conflict ?? 'suffix';
    const {path: targetPath, existed} = this.uniquePath(FOLDERS.tasks, finalTitle, onConflict);

    if (existed) {
      const existing = this.vault.index.tasks.get(targetPath);
      const summary = existing ? summarizeTask(existing) : {id: targetPath, path: targetPath, title: finalTitle};
      return {
        changed: false,
        existed: true,
        path: targetPath,
        before: summary,
        after: summary,
      };
    }

    const scheduled = params.scheduled ?? parsed?.date ?? null;
    const time = params.time ?? parsed?.time ?? null;
    const remind = time && params.remind ? params.remind : null;
    const priority = params.priority ?? parsed?.priority ?? 'medium';
    const parsedProjectTitle = parsed?.projectId ? this.vault.index.projects.get(parsed.projectId)?.title ?? null : null;
    const project = params.project !== undefined ? (linkName(params.project) || params.project.trim()) : parsedProjectTitle;
    const list = params.list ?? parsed?.listId ?? null;
    const people = (params.people || []).map(p => toWikiLink(p));
    const tags = [...new Set([...(parsed?.tags || []), ...(params.tags || [])])];
    const repeat = params.repeat ?? parsed?.repeat ?? null;
    const parent = params.parent ? toWikiLink(params.parent) : null;
    const bodyMd = params.markdown ?? '';

    const outcome = await this.vault.modifyFile(
      targetPath,
      () => {
        const res = updateFrontmatterAst('---\n---\n', fm => {
          fm.status = 'open';
          if (scheduled) fm.scheduled = scheduled;
          if (project) fm.project = toWikiLink(project);
          if (list) fm.list = list;
          if (people.length) fm.people = people;
          fm.priority = priority;
          if (repeat) fm.repeat = repeat;
          if (params.focus) fm.focus = params.focus;
          if (params.order !== undefined) fm.order = params.order;
          if (parent) fm.parent = parent;
          if (params.pinned) fm.pinned = true;
          if (tags.length) fm.tags = tags;
          if (time) fm.time = time;
          if (remind) fm.remind = remind;
        });
        const full = bodyMd ? setBody(res.text, bodyMd) : res.text;
        return {nextText: full, changed: true};
      },
      {operation: 'create_task'},
    );

    const created = this.vault.index.tasks.get(targetPath)!;
    return {
      changed: outcome.changed,
      path: targetPath,
      before: null,
      after: summarizeTask(created),
      ...(parsed ? {parsed_tokens: parsed.tokens} : {}),
      ...collectMetaFromOutcomes([outcome]),
    };
  }

  async updateTask(params: {
    id: string;
    scheduled?: string | null;
    defer_days?: number;
    status?: 'open' | 'in_progress' | 'cancelled' | 'done';
    priority?: 'highest' | 'high' | 'medium' | 'low' | 'lowest';
    focus?: 1 | 2 | 3 | null;
    pinned?: boolean;
    order?: number | null;
    project?: string | null;
    list?: string | null;
    people?: string[];
    tags?: string[];
    repeat?: string | null;
    time?: string | null;
    remind?: string | null;
    markdown?: string;
    add_comment?: string;
    date?: string;
  }) {
    assertNoProtoPollution(params, 'update_task');
    if (params.status === 'done') {
      throw new TidelineMcpError(
        'INVALID_OPERATION',
        'Do not set status="done" via update_task; use complete_task instead so recurring tasks and subtasks are processed properly.',
      );
    }
    if (params.scheduled) assertValidDate(params.scheduled, 'scheduled');
    if (params.time) assertValidTime(params.time, 'time');
    if (params.remind && !VALID_REMINDERS.has(params.remind)) {
      throw new TidelineMcpError('INVALID_ARGUMENTS', `Invalid remind value: "${params.remind}".`);
    }

    await this.vault.refresh();
    const clock = localClock();
    const today = params.date ? assertValidDate(params.date) : clock.date;
    const task = this.resolveTask(params.id);
    const before = summarizeTask(task);
    const hasFmPatch =
      params.scheduled !== undefined ||
      params.defer_days !== undefined ||
      params.status !== undefined ||
      params.priority !== undefined ||
      params.focus !== undefined ||
      params.pinned !== undefined ||
      params.order !== undefined ||
      params.project !== undefined ||
      params.list !== undefined ||
      params.people !== undefined ||
      params.tags !== undefined ||
      params.repeat !== undefined ||
      params.time !== undefined ||
      params.remind !== undefined ||
      params.add_comment !== undefined;

    const outcome = await this.vault.modifyFile(
      task.path,
      cur => {
        let working = cur;
        let changed = false;
        if (hasFmPatch) {
          const fmRes = updateFrontmatterAst(working, fm => {
            if (params.scheduled !== undefined) {
              if (params.scheduled === null) delete fm.scheduled;
              else fm.scheduled = params.scheduled;
            } else if (params.defer_days !== undefined) {
              const baseDate =
                typeof fm.scheduled === 'string' && DATE_RE.test(fm.scheduled)
                  ? fm.scheduled
                  : fm.scheduled instanceof Date
                    ? fm.scheduled.toISOString().slice(0, 10)
                    : today;
              fm.scheduled = addDays(baseDate, params.defer_days);
            }
            if (params.status !== undefined) {
              fm.status = params.status;
              if (params.status === 'open' || params.status === 'in_progress') {
                delete fm.completed;
              }
            }
            if (params.priority !== undefined) fm.priority = params.priority;
            if (params.focus !== undefined) {
              if (params.focus === null) delete fm.focus;
              else fm.focus = params.focus;
            }
            if (params.pinned !== undefined) {
              if (params.pinned) fm.pinned = true;
              else delete fm.pinned;
            }
            if (params.order !== undefined) {
              if (params.order === null) delete fm.order;
              else fm.order = params.order;
            }
            if (params.project !== undefined) {
              if (params.project === null || params.project.trim() === '') delete fm.project;
              else fm.project = toWikiLink(params.project);
            }
            if (params.list !== undefined) {
              if (params.list === null || params.list.trim() === '') delete fm.list;
              else fm.list = params.list;
            }
            if (params.people !== undefined) {
              if (params.people.length === 0) delete fm.people;
              else fm.people = params.people.map(p => toWikiLink(p));
            }
            if (params.tags !== undefined) {
              if (params.tags.length === 0) delete fm.tags;
              else fm.tags = [...new Set(params.tags)];
            }
            if (params.repeat !== undefined) {
              if (params.repeat === null || params.repeat.trim() === '') delete fm.repeat;
              else fm.repeat = params.repeat;
            }
            if (params.time !== undefined) {
              if (params.time === null) {
                delete fm.time;
                delete fm.remind;
              } else {
                fm.time = params.time;
              }
            }
            if (params.remind !== undefined) {
              if (params.remind === null || !fm.time) delete fm.remind;
              else fm.remind = params.remind;
            }
            if (params.add_comment !== undefined) {
              const text = params.add_comment.replace(/\r?\n+/g, ' ').trim();
              if (text) {
                const entry = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+/.test(text) ? text : `${today} ${clock.time} ${text}`;
                const existing = Array.isArray(fm.comments) ? [...(fm.comments as unknown[])].map(String) : [];
                existing.push(entry);
                fm.comments = existing;
              }
            }
          });
          working = fmRes.text;
          if (fmRes.changed) changed = true;
        }

        if (params.markdown !== undefined) {
          const safeBase = params.markdown ? ensureFmTrailingEol(working) : working;
          const withBody = setBody(safeBase, params.markdown);
          if (withBody !== working) {
            working = withBody;
            changed = true;
          }
        }
        return {nextText: working, changed};
      },
      {operation: 'update_task', preserveFrontmatter: !hasFmPatch},
    );

    const afterTask = this.vault.index.tasks.get(task.path)!;
    return {
      changed: outcome.changed,
      path: task.path,
      before,
      after: summarizeTask(afterTask),
      ...collectMetaFromOutcomes([outcome]),
    };
  }

  async completeTask(params: {id: string; date?: string}) {
    assertNoProtoPollution(params, 'complete_task');
    const clock = localClock();
    const date = params.date ? assertValidDate(params.date) : clock.date;

    const {result, outcomes} = await this.vault.runOptimisticTransaction('complete_task', async (writer, errors) => {
      const task = this.resolveTask(params.id);
      assertCanWrite(task.path, this.vault.policy, this.vault.options);
      const before = summarizeTask(task);

      // Idempotent no-op for already completed non-recurring task
      if (task.status === 'done' && !task.repeat) {
        return {
          alreadyCompleted: true as const,
          taskPath: task.path,
          before,
          next: null as string | null,
          recordPath: null as string | null,
          familyIds: [] as string[],
        };
      }

      const virtualIndex = indexWithVirtualPeople(this.vault.index);
      const model = buildModel(virtualIndex, {date, time: clock.time}, null);
      const persist = createPersist(writer);
      persist.reset(model);

      const modelTask = model.tasks.find(t => t.id === task.id);
      if (!modelTask) throw new TidelineMcpError('NOT_FOUND', `Task not found in model: ${task.id}`);

      const comp = completeTask(model, modelTask);
      try {
        await persist.commit(model);
      } catch (e) {
        if (errors.length > 0) throw errors[0];
        throw e;
      }

      const recordPath = comp.record?.id && comp.record.id.includes('/') ? comp.record.id : null;
      return {
        alreadyCompleted: false as const,
        taskPath: task.path,
        before,
        next: comp.next,
        recordPath,
        familyIds: comp.family.map(f => f.id),
      };
    });

    if (result.alreadyCompleted) {
      return {
        changed: false,
        alreadyCompleted: true,
        path: result.taskPath,
        before: result.before,
        after: result.before,
      };
    }

    await this.vault.refresh();
    const afterTask = this.vault.index.tasks.get(result.taskPath)!;
    const recordTask = result.recordPath ? this.vault.index.tasks.get(result.recordPath) : null;

    return {
      changed: outcomes.some(o => o.changed),
      path: result.taskPath,
      before: result.before,
      after: summarizeTask(afterTask),
      recurring: !!result.next,
      nextScheduled: result.next,
      completionRecord: recordTask ? summarizeTask(recordTask) : null,
      completedSubtasks: result.familyIds,
      ...collectMetaFromOutcomes(outcomes),
    };
  }

  // =========================================================================
  // PROJECT TOOLS (4)
  // =========================================================================

  async listProjects(params: {status?: string; goal?: string; query?: string} = {}) {
    assertNoProtoPollution(params, 'list_projects');
    await this.vault.refresh();
    const goalFilter = params.goal ? (linkName(params.goal) || params.goal.trim()) : null;
    const q = params.query?.trim().toLowerCase() || '';

    const projects = [...this.vault.index.projects.values()]
      .filter(p => {
        if (params.status && p.status !== params.status) return false;
        if (goalFilter && !p.goals.includes(goalFilter)) return false;
        if (q) {
          const hay = `${p.title}\n${p.description}\n${p.milestones.map(m => m.title).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => a.title.localeCompare(b.title, 'zh'))
      .map(p => summarizeProject(p, this.vault.index.tasks.values()));

    return {count: projects.length, projects};
  }

  async getProject(params: {id: string}) {
    assertNoProtoPollution(params, 'get_project');
    await this.vault.refresh();
    const project = this.resolveProject(params.id);
    const linkedTasks = [...this.vault.index.tasks.values()]
      .filter(t => t.project === project.title)
      .map(summarizeTask);

    return {
      ...summarizeProject(project, this.vault.index.tasks.values()),
      milestones: project.milestones.map(m => ({
        title: m.title,
        state: m.state,
        ...(m.extra ? {extra: m.extra} : {}),
      })),
      tasks: linkedTasks,
    };
  }

  async createProject(params: {
    title: string;
    status?: 'active' | 'planned' | 'paused' | 'completed' | 'archived';
    due?: string;
    resume?: string;
    description?: string;
    goals?: string[];
    people?: string[];
    milestones?: Array<{title: string; state?: 'open' | 'in_progress' | 'done'; extra?: Record<string, unknown>}>;
    on_conflict?: 'suffix' | 'return_existing';
    date?: string;
  }) {
    assertNoProtoPollution(params, 'create_project');
    const title = params.title.trim();
    if (!title) throw new TidelineMcpError('INVALID_ARGUMENTS', 'Project title cannot be empty.');
    if (params.due) assertValidDate(params.due, 'due');
    if (params.resume) assertValidDate(params.resume, 'resume');

    await this.vault.refresh();
    const today = params.date ? assertValidDate(params.date) : localClock().date;
    const onConflict = params.on_conflict ?? 'suffix';
    const {path: targetPath, existed} = this.uniquePath(FOLDERS.projects, title, onConflict);

    if (existed) {
      const existing = this.vault.index.projects.get(targetPath);
      const summary = existing ? summarizeProject(existing, this.vault.index.tasks.values()) : {id: targetPath, path: targetPath, title};
      return {
        changed: false,
        existed: true,
        path: targetPath,
        before: summary,
        after: summary,
      };
    }

    const status = params.status ?? 'active';
    const milestonesOut = (params.milestones || []).map(m => ({
      title: m.title.trim(),
      state: m.state ?? 'open',
      ...(m.extra || {}),
    }));

    const outcome = await this.vault.modifyFile(
      targetPath,
      () => {
        const res = updateFrontmatterAst('---\n---\n', fm => {
          fm.status = status;
          if (params.due) fm.due = params.due;
          if (params.resume) fm.resume = params.resume;
          if (status === 'completed') fm.completed = today;
          if (params.goals?.length) fm.goals = params.goals.map(toWikiLink);
          if (params.people?.length) fm.people = params.people.map(toWikiLink);
          if (milestonesOut.length) fm.milestones = milestonesOut;
        });
        const full = params.description?.trim() ? setBody(res.text, params.description.trim()) : res.text;
        return {nextText: full, changed: true};
      },
      {operation: 'create_project'},
    );

    const created = this.vault.index.projects.get(targetPath)!;
    return {
      changed: outcome.changed,
      path: targetPath,
      before: null,
      after: {
        ...summarizeProject(created, this.vault.index.tasks.values()),
        milestones: created.milestones,
      },
      ...collectMetaFromOutcomes([outcome]),
    };
  }

  private resolveIdeaId(d: Model, ref: string): string {
    const bare = linkName(ref) || ref.trim();
    const found = d.ideas.find(
      i => i.id === ref || i.title === bare || i.id.split('/').pop()!.replace(/\.md$/, '') === bare,
    );
    if (!found) {
      throw new TidelineMcpError('NOT_FOUND', `Idea not found: "${ref}".`, {idea: ref});
    }
    return found.id;
  }

  private resolveLiteratureItem(d: Model, ref: string): ModelLibraryItem {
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

  private resolveGoalId(d: Model, ref: string): string {
    const bare = linkName(ref) || ref.trim();
    const found = d.goals.find(
      g => g.id === ref || g.title === bare || g.id.split('/').pop()!.replace(/\.md$/, '') === bare,
    );
    if (!found) {
      throw new TidelineMcpError('NOT_FOUND', `Goal not found: "${ref}".`, {goal: ref});
    }
    return found.id;
  }

  async updateProject(params: {
    id: string;
    status?: 'active' | 'planned' | 'paused' | 'completed' | 'archived';
    due?: string | null;
    resume?: string | null;
    completed?: string | null;
    description?: string;
    milestones?: Array<{title: string; state?: 'open' | 'in_progress' | 'done'; extra?: Record<string, unknown>}>;
    milestones_ops?: MilestoneOp[];
    goals?: string[];
    people?: string[];
    ideas?: LinkPatchInput;
    literature?: LinkPatchInput;
    date?: string;
  }) {
    assertNoProtoPollution(params, 'update_project');
    if (params.due) assertValidDate(params.due, 'due');
    if (params.resume) assertValidDate(params.resume, 'resume');
    if (params.completed) assertValidDate(params.completed, 'completed');

    const clock = localClock();
    const today = params.date ? assertValidDate(params.date) : clock.date;

    const {result, outcomes} = await this.vault.runOptimisticTransaction('update_project', async (writer, errors) => {
      const project = this.resolveProject(params.id);
      assertCanWrite(project.path, this.vault.policy, this.vault.options);
      const before = {
        ...summarizeProject(project, this.vault.index.tasks.values()),
        milestones: project.milestones.map(m => ({title: m.title, state: m.state, ...(m.extra ? {extra: m.extra} : {})})),
      };

      // Inject virtual name-only stubs for people so 人物/ is never read/written
      const virtualIndex = indexWithVirtualPeople(this.vault.index, params.people || []);
      const model = buildModel(virtualIndex, {date: today, time: clock.time}, null);
      const persist = createPersist(writer);
      persist.reset(model);

      const mp = model.projects.find(p => p.id === project.id);
      if (!mp) throw new TidelineMcpError('NOT_FOUND', `Project not found in model: ${project.id}`);

      // Status & date fields
      if (params.status !== undefined) {
        mp.status = params.status;
        if (params.status === 'completed' && !mp.completed && params.completed === undefined) {
          mp.completed = today;
        }
      }
      if (params.due !== undefined) mp.due = params.due ?? undefined;
      if (params.resume !== undefined) mp.resume = params.resume ?? undefined;
      if (params.completed !== undefined) mp.completed = params.completed ?? undefined;
      if (params.description !== undefined) mp.description = params.description;

      // Milestones replacement (preserving extra if matched by title and extra omitted)
      if (params.milestones !== undefined) {
        const oldByTitle = new Map(mp.stations.map(s => [s.title, s]));
        mp.stations = params.milestones.map((m, i): ModelStation => {
          const prev = oldByTitle.get(m.title);
          const extra = m.extra !== undefined ? m.extra : prev?.extra;
          return {
            id: `s${i}`,
            title: m.title.trim(),
            state: m.state ?? 'open',
            ...(extra && Object.keys(extra).length ? {extra} : {}),
          };
        });
      }

      // Incremental milestone ops (always preserving extra)
      if (params.milestones_ops?.length) {
        const findIdx = (op: {title?: string; index?: number}): number => {
          if (op.index !== undefined) {
            if (!Number.isInteger(op.index) || op.index < 0 || op.index >= mp.stations.length) {
              throw new TidelineMcpError('NOT_FOUND', `Milestone index out of range: ${op.index}`);
            }
            return op.index;
          }
          if (op.title !== undefined) {
            const idx = mp.stations.findIndex(s => s.title === op.title);
            if (idx < 0) throw new TidelineMcpError('NOT_FOUND', `Milestone not found: "${op.title}"`);
            return idx;
          }
          throw new TidelineMcpError('INVALID_ARGUMENTS', 'Milestone op requires title or index.');
        };

        for (const op of params.milestones_ops) {
          if (op.op === 'add') {
            mp.stations.push({
              id: `s${mp.stations.length}`,
              title: op.title.trim(),
              state: op.state ?? 'open',
              ...(op.extra && Object.keys(op.extra).length ? {extra: op.extra} : {}),
            });
          } else if (op.op === 'set_state') {
            const idx = findIdx(op);
            mp.stations[idx].state = op.state;
          } else if (op.op === 'rename') {
            const idx = findIdx(op);
            mp.stations[idx].title = op.new_title.trim();
          } else if (op.op === 'remove') {
            const idx = findIdx(op);
            mp.stations.splice(idx, 1);
          }
        }
      }

      // Goals & people
      if (params.goals !== undefined) {
        mp.goalIds = params.goals.map(g => this.resolveGoalId(model, g));
      }
      if (params.people !== undefined) {
        mp.peopleIds = params.people
          .map(raw => {
            const bare = linkName(raw) || raw.trim();
            return model.people.find(p => p.name === bare)?.id || null;
          })
          .filter((x): x is string => !!x);
      }

      // Ideas: ONE-WAY project -> ideas delta sync via createPersist (NEVER writes 想法/ notes)
      if (params.ideas !== undefined) {
        if (Array.isArray(params.ideas)) {
          mp.ideaIds = [...new Set(params.ideas.map(r => this.resolveIdeaId(model, r)))];
        } else {
          const next = new Set(mp.ideaIds);
          for (const r of params.ideas.add || []) next.add(this.resolveIdeaId(model, r));
          for (const r of params.ideas.remove || []) next.delete(this.resolveIdeaId(model, r));
          mp.ideaIds = [...next];
        }
      }

      // Literature: BIDIRECTIONAL project <-> literature delta sync via createPersist
      // Preserves unresolved links, plain text, Zotero [[citekey]], and never renames Zotero files.
      if (params.literature !== undefined) {
        const prevLitIds = new Set(mp.literatureIds);
        let nextLitIds: Set<string>;
        if (Array.isArray(params.literature)) {
          nextLitIds = new Set(params.literature.map(r => this.resolveLiteratureItem(model, r).id));
        } else {
          nextLitIds = new Set(mp.literatureIds);
          for (const r of params.literature.add || []) nextLitIds.add(this.resolveLiteratureItem(model, r).id);
          for (const r of params.literature.remove || []) nextLitIds.delete(this.resolveLiteratureItem(model, r).id);
        }
        mp.literatureIds = [...nextLitIds];

        // Mirror bidirectional change onto affected literature items
        for (const litId of nextLitIds) {
          if (!prevLitIds.has(litId)) {
            const lit = model.literature.find(l => l.id === litId);
            if (lit && !lit.projectIds.includes(mp.id)) {
              lit.projectIds = [...lit.projectIds, mp.id];
            }
          }
        }
        for (const litId of prevLitIds) {
          if (!nextLitIds.has(litId)) {
            const lit = model.literature.find(l => l.id === litId);
            if (lit && lit.projectIds.includes(mp.id)) {
              lit.projectIds = lit.projectIds.filter(pid => pid !== mp.id);
            }
          }
        }
      }

      try {
        await persist.commit(model);
      } catch (e) {
        if (errors.length > 0) throw errors[0];
        throw e;
      }

      return {projectPath: project.path, before};
    });

    await this.vault.refresh();

    const afterProject = this.vault.index.projects.get(result.projectPath)!;
    const after = {
      ...summarizeProject(afterProject, this.vault.index.tasks.values()),
      milestones: afterProject.milestones.map((m: Milestone) => ({
        title: m.title,
        state: m.state,
        ...(m.extra ? {extra: m.extra} : {}),
      })),
    };
    const affectedPaths = [...new Set(outcomes.filter(o => o.changed).map(o => o.path))];

    return {
      changed: outcomes.some(o => o.changed),
      path: result.projectPath,
      affectedPaths,
      before: result.before,
      after,
      ...collectMetaFromOutcomes(outcomes),
    };
  }

  // =========================================================================
  // GOAL TOOL (1, Read-Only)
  // =========================================================================

  async listGoals(params: {date?: string} = {}) {
    assertNoProtoPollution(params, 'list_goals');
    await this.vault.refresh();
    const clock = localClock();
    const date = params.date ? assertValidDate(params.date) : clock.date;
    const ws = weekStart(date);
    const we = weekEnd(date);
    const weekDates = Array.from({length: 7}, (_, i) => addDays(ws, i));
    const readableDays = weekDates.filter(d => canReadByPolicy(`${FOLDERS.journal}/${d}.md`, this.vault.policy, this.vault.options));
    const anyDiaryAllowed = readableDays.length > 0;
    const allDiaryAllowed = readableDays.length === 7;

    const virtualIndex = indexWithVirtualPeople(this.vault.index);
    const model = buildModel(virtualIndex, {date, time: clock.time}, null);

    const goals = model.goals.map(g => {
      if (!anyDiaryAllowed) {
        return {
          id: g.id,
          title: g.title,
          status: g.status,
          planned: g.planned,
          spent: null,
          spent_redacted_by_policy: true,
          due: g.due,
          resume: g.resumeDate,
          completed: g.completed,
          projects: g.byProject.map(bp => ({id: bp.id, title: bp.title, hours: null})),
        };
      }
      return {
        id: g.id,
        title: g.title,
        status: g.status,
        planned: g.planned,
        spent: g.spent,
        spent_redacted_by_policy: !allDiaryAllowed,
        due: g.due,
        resume: g.resumeDate,
        completed: g.completed,
        projects: g.byProject.map(bp => ({id: bp.id, title: bp.title, hours: bp.hours})),
      };
    });

    return {
      date,
      weekStart: ws,
      weekEnd: we,
      diary_redacted_by_policy: !allDiaryAllowed,
      count: goals.length,
      goals,
    };
  }
}

export function extractFrontmatterSafe(raw: string): Frontmatter {
  return parseFrontmatterObject(raw);
}
