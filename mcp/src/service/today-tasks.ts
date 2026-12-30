// Today, manual events, tasks and diary check-in tools.
import {isMap} from 'yaml';
import type {YAMLMap} from 'yaml';
import {completeTask as completeModelTask} from '../../../src/data/complete.ts';
import {dayView} from '../../../src/data/day.ts';
import {FOLDERS, linkName} from '../../../src/data/index.ts';
import {buildModel} from '../../../src/data/model.ts';
import {createPersist, mergeLinks, setBody} from '../../../src/data/persist.ts';
import type {Frontmatter, IndexEvent, IndexTask} from '../../../src/data/types.ts';
import {todayActions} from '../../../src/data/write.ts';
import {addDays, parseTask} from '../../../src/ui/task-parse.ts';
import {TidelineMcpError} from '../config.ts';
import {appendDiarySectionBullet, applyDiaryCheckinFm, extractSafeDiary, safeIndexDayView} from '../diary.ts';
import type {AllowedDiarySection} from '../diary.ts';
import {assertCanRead, assertCanWrite, assertNoProtoPollution, assertSafeKeyName, canReadByPolicy, resolveSafeVaultPath} from '../security.ts';
import {ensureFmTrailingEol, parseFrontmatterObject, updateFrontmatterAst, updateFrontmatterSeqAst} from '../yaml-io.ts';
import {
  assertValidDate,
  assertValidTime,
  collectMetaFromOutcomes,
  countChecklist,
  DATE_RE,
  GROUP_RANK,
  indexWithVirtualPeople,
  isClosedTask,
  localClock,
  PRIORITY_RANK,
  summarizeTask,
  toWikiLink,
  VALID_REMINDERS,
} from './shared.ts';
import {linkValue, visibleLink} from './links.ts';
import type {ServiceBase} from './shared.ts';

export async function getToday(ctx: ServiceBase, params: {date?: string} = {}) {
  assertNoProtoPollution(params, 'get_today');
  await ctx.vault.refresh();
  const clock = localClock();
  const date = params.date ? assertValidDate(params.date) : clock.date;
  const diaryPath = `${FOLDERS.journal}/${date}.md`;
  const diaryAllowed = canReadByPolicy(diaryPath, ctx.vault.policy, ctx.vault.options);
  const eventsAllowed = canReadByPolicy(FOLDERS.calendar, ctx.vault.policy, ctx.vault.options);

  const view = dayView(ctx.vault.index, date, clock.time);
  const overdue = view.other.filter(t => t.date && t.date < date).map(t => summarizeTask(ctx, t));
  const other = view.other.filter(t => t.date === date).map(t => summarizeTask(ctx, t));
  const events = eventsAllowed
    ? ctx.vault.index.noteEvents
        .filter(e => e.date === date)
        .sort((a, b) => a.time.localeCompare(b.time))
        .map(e => ({date: e.date, time: e.time, title: e.title, description: e.description}))
    : [];

  if (!diaryAllowed) {
    return {
      date,
      focus: view.focus.map(t => summarizeTask(ctx, t)),
      overdue,
      other,
      trail: view.trail.map(t => summarizeTask(ctx, t)),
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

  const day = ctx.vault.index.days.get(date);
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
    focus: view.focus.map(t => summarizeTask(ctx, t)),
    overdue,
    other,
    trail: view.trail.map(t => summarizeTask(ctx, t)),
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

export async function setTodayFocus(ctx: ServiceBase, params: {id: string; focus: 1 | 2 | 3 | null; schedule_today?: boolean; date?: string}) {
  assertNoProtoPollution(params, 'set_today_focus');
  await ctx.vault.refresh();
  const task = ctx.resolveTask(params.id);
  const date = params.date ? assertValidDate(params.date) : localClock().date;
  const scheduleToday = params.schedule_today ?? true;
  const before = summarizeTask(ctx, task);

  const outcome = await ctx.vault.modifyFile(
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

  const afterTask = ctx.vault.index.tasks.get(task.path)!;
  return {
    changed: outcome.changed,
    path: task.path,
    before,
    after: summarizeTask(ctx, afterTask),
    ...collectMetaFromOutcomes([outcome]),
  };
}

export async function logTodayEffort(ctx: ServiceBase, params: {name: string; hours: number; date?: string}) {
  assertNoProtoPollution(params, 'log_today_effort');
  await ctx.vault.refresh();
  const date = params.date ? assertValidDate(params.date) : localClock().date;
  assertSafeKeyName(params.name.trim(), 'name');

  const diaryPath = `${FOLDERS.journal}/${date}.md`;
  resolveSafeVaultPath(diaryPath, ctx.vault.options.vaultRealpath, ctx.vault.options.configDir);
  assertCanWrite(diaryPath, ctx.vault.policy, ctx.vault.options);

  const beforeRaw = ctx.vault.readRawNote(diaryPath);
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

  const tx = ctx.vault.createTransactionWriter('log_today_effort');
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

  const afterRaw = ctx.vault.readRawNote(diaryPath);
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

export async function updateTodayCheckin(ctx: ServiceBase, params: {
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

  await ctx.vault.refresh();
  const clock = localClock();
  const date = params.date ? assertValidDate(params.date) : clock.date;
  const diaryPath = `${FOLDERS.journal}/${date}.md`;
  resolveSafeVaultPath(diaryPath, ctx.vault.options.vaultRealpath, ctx.vault.options.configDir);
  assertCanWrite(diaryPath, ctx.vault.policy, ctx.vault.options);

  const beforeRaw = ctx.vault.readRawNote(diaryPath);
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

  const outcome = await ctx.vault.modifyFile(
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

  const afterRaw = ctx.vault.readRawNote(diaryPath);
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

export async function listEvents(ctx: ServiceBase, params: {from?: string; to?: string} = {}) {
  assertNoProtoPollution(params, 'list_events');
  await ctx.vault.refresh();
  assertCanRead(FOLDERS.calendar, ctx.vault.policy, ctx.vault.options);
  const from = params.from ? assertValidDate(params.from, 'from') : null;
  const to = params.to ? assertValidDate(params.to, 'to') : null;
  const events = ctx.vault.index.noteEvents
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

export async function upsertEvent(ctx: ServiceBase, params: {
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

  await ctx.vault.refresh();
  const calPath = FOLDERS.calendar;
  const matchTitle = (params.match_title ?? title).trim();

  let beforeEvent: IndexEvent | null = null;
  let afterEvent: {date: string; time: string; title: string; description: string} = {
    date,
    time,
    title,
    description: params.description ?? '',
  };

  const outcome = await ctx.vault.modifyFile(
    calPath,
    (cur, existed) => {
      const base = existed ? cur : '---\nevents: []\n---\n';
      // Mutate YAMLSeq in-place so untouched event items preserve single quotes, key order, and comments
      const res = updateFrontmatterSeqAst(base, 'events', ({doc, seq, items, deleteKey}) => {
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
              else deleteKey(map, 'time');
            }
            if (params.description !== undefined) {
              if (nextDesc) map.set('description', nextDesc);
              else deleteKey(map, 'description');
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

export async function listTasks(ctx: ServiceBase, params: {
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
  await ctx.vault.refresh();
  const today = params.date ? assertValidDate(params.date) : localClock().date;
  const from = params.scheduled_from ? assertValidDate(params.scheduled_from, 'scheduled_from') : null;
  const to = params.scheduled_to ? assertValidDate(params.scheduled_to, 'scheduled_to') : null;
  const next7 = addDays(today, 7);
  const q = params.query?.trim().toLowerCase() || '';
  const projectFilter = params.project ? (linkName(params.project) || params.project.trim()) : null;
  const personFilter = params.person ? (linkName(params.person) || params.person.trim()) : null;
  const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);

  const all = [...ctx.vault.index.tasks.values()];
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
      const hay = `${t.title}\n${t.description}\n${t.tags.join(' ')}\n${visibleLink(ctx, t.path, 'project', 'projects').name || ''}`.toLowerCase();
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
    tasks: filtered.slice(0, limit).map(t => summarizeTask(ctx, t)),
  };
}

export async function getTask(ctx: ServiceBase, params: {id: string}) {
  assertNoProtoPollution(params, 'get_task');
  await ctx.vault.refresh();
  const task = ctx.resolveTask(params.id);
  const subtasks = [...ctx.vault.index.tasks.values()]
    .filter(t => t.parent === task.title && t.id !== task.id)
    .map(t => summarizeTask(ctx, t));
  return {
    ...summarizeTask(ctx, task),
    comments: [...task.comments],
    markdown: task.markdown,
    checklist: countChecklist(task.markdown),
    subtasks,
  };
}

export async function createTask(ctx: ServiceBase, params: {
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

  await ctx.vault.refresh();
  const today = params.date ? assertValidDate(params.date) : localClock().date;

  // Parse quick_input via src/ui/task-parse.ts without reading 人物/ files
  const parseData = {
    lists: ctx.vault.index.config.lists.map(l => ({id: l.title, title: l.title, archived: l.archived})),
    projects: [...ctx.vault.index.projects.values()].map(p => ({id: p.id, title: p.title, status: p.status})),
    people: [] as {id: string; name: string}[],
  };
  const parsed = params.quick_input ? parseTask(params.quick_input, parseData, today) : null;

  const finalTitle = (params.title?.trim() || parsed?.title || '').trim();
  if (!finalTitle) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'Resolved task title is empty.');
  }

  const onConflict = params.on_conflict ?? 'suffix';
  const {path: targetPath, existed} = ctx.uniquePath(FOLDERS.tasks, finalTitle, onConflict);

  if (existed) {
    const existing = ctx.vault.index.tasks.get(targetPath);
    const summary = existing ? summarizeTask(ctx, existing) : {id: targetPath, path: targetPath, title: finalTitle};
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
  const parsedProjectTitle = parsed?.projectId ? ctx.vault.index.projects.get(parsed.projectId)?.title ?? null : null;
  const project = params.project !== undefined ? (linkName(params.project) || params.project.trim()) : parsedProjectTitle;
  const list = params.list ?? parsed?.listId ?? null;
  const people = (params.people || []).map(p => toWikiLink(p));
  const tags = [...new Set([...(parsed?.tags || []), ...(params.tags || [])])];
  const repeat = params.repeat ?? parsed?.repeat ?? null;
  const parent = params.parent ? toWikiLink(params.parent) : null;
  const bodyMd = params.markdown ?? '';

  const outcome = await ctx.vault.modifyFile(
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

  const created = ctx.vault.index.tasks.get(targetPath)!;
  return {
    changed: outcome.changed,
    path: targetPath,
    before: null,
    after: summarizeTask(ctx, created),
    ...(parsed ? {parsed_tokens: parsed.tokens} : {}),
    ...collectMetaFromOutcomes([outcome]),
  };
}

export async function updateTask(ctx: ServiceBase, params: {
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

  await ctx.vault.refresh();
  const clock = localClock();
  const today = params.date ? assertValidDate(params.date) : clock.date;
  const task = ctx.resolveTask(params.id);
  const before = summarizeTask(ctx, task);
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

  const outcome = await ctx.vault.modifyFile(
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
            // A value the result shows as null (protected, or not a plain link) is not cleared by sending null back
            if (params.project?.trim()) fm.project = toWikiLink(params.project);
            else if (linkValue(ctx, fm.project, 'projects').name) delete fm.project;
          }
          if (params.list !== undefined) {
            if (params.list === null || params.list.trim() === '') delete fm.list;
            else fm.list = params.list;
          }
          if (params.people !== undefined) {
            // Only the difference is written: other spellings of the same link and entries that are not plain links stay
            const had = (Array.isArray(fm.people) ? (fm.people as unknown[]) : [fm.people]).map(linkName).filter(Boolean).map(n => `[[${n}]]`);
            const next = mergeLinks(fm.people, params.people.map(p => toWikiLink(p)), had);
            if (next?.length) fm.people = next;
            else if (next) delete fm.people;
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

  const afterTask = ctx.vault.index.tasks.get(task.path)!;
  return {
    changed: outcome.changed,
    path: task.path,
    before,
    after: summarizeTask(ctx, afterTask),
    ...collectMetaFromOutcomes([outcome]),
  };
}

export async function completeTask(ctx: ServiceBase, params: {id: string; date?: string}) {
  assertNoProtoPollution(params, 'complete_task');
  const clock = localClock();
  const date = params.date ? assertValidDate(params.date) : clock.date;

  const {result, outcomes} = await ctx.vault.runOptimisticTransaction('complete_task', async (writer, errors) => {
    const task = ctx.resolveTask(params.id);
    assertCanWrite(task.path, ctx.vault.policy, ctx.vault.options);
    const before = summarizeTask(ctx, task);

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

    const virtualIndex = indexWithVirtualPeople(ctx.vault.index);
    const model = buildModel(virtualIndex, {date, time: clock.time}, null);
    const persist = createPersist(writer);
    persist.reset(model);

    const modelTask = model.tasks.find(t => t.id === task.id);
    if (!modelTask) throw new TidelineMcpError('NOT_FOUND', `Task not found in model: ${task.id}`);

    const comp = completeModelTask(model, modelTask);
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

  await ctx.vault.refresh();
  const afterTask = ctx.vault.index.tasks.get(result.taskPath)!;
  const recordTask = result.recordPath ? ctx.vault.index.tasks.get(result.recordPath) : null;

  return {
    changed: outcomes.some(o => o.changed),
    path: result.taskPath,
    before: result.before,
    after: summarizeTask(ctx, afterTask),
    recurring: !!result.next,
    nextScheduled: result.next,
    completionRecord: recordTask ? summarizeTask(ctx, recordTask) : null,
    completedSubtasks: result.familyIds,
    ...collectMetaFromOutcomes(outcomes),
  };
}
