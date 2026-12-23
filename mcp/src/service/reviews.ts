// get_review: read-only weekly and quarterly review. There is deliberately no quarter write tool.
// Week: tasks, 12-week trend and goal plans come from the plugin's model; diary fields are read per day
// only where ai.askRead allows that day's note, and only the sanitized fields (never freeform diary text).
// Quarter: 潮线/季度/YYYY-Qn.md, converted like the review page, plus the fenced-code-aware lead paragraph.
import {weekEnd, weekStart} from '../../../src/data/dates.ts';
import {FOLDERS} from '../../../src/data/index.ts';
import {buildModel} from '../../../src/data/model.ts';
import type {Frontmatter} from '../../../src/data/types.ts';
import {addDays} from '../../../src/ui/task-parse.ts';
import {TidelineMcpError} from '../config.ts';
import {safeIndexDayView} from '../diary.ts';
import {extractLead} from '../markdown-sections.ts';
import {assertCanRead, assertNoProtoPollution, canReadByPolicy} from '../security.ts';
import {parseFrontmatterObject} from '../yaml-io.ts';
import {assertKnownKeys, assertValidDate, indexWithVirtualPeople, localClock} from './shared.ts';
import {redactedCounts, visibleLink} from './links.ts';
import type {ServiceBase} from './shared.ts';

export interface GetReviewParams {
  period: 'week' | 'quarter';
  date?: string;
  quarter?: string;
}

const GET_REVIEW_KEYS = ['period', 'date', 'quarter'];
const QUARTER_RE = /^(\d{4})-Q([1-4])$/;
const quarterOf = (d: string) => `${d.slice(0, 4)}-Q${Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

export async function getReview(ctx: ServiceBase, params: GetReviewParams) {
  assertNoProtoPollution(params, 'get_review');
  assertKnownKeys(params, GET_REVIEW_KEYS, 'get_review');
  if (params.period !== 'week' && params.period !== 'quarter') {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'period must be "week" or "quarter".');
  }
  if (params.period === 'week' && params.quarter !== undefined) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'quarter only applies when period is "quarter".');
  }
  if (params.quarter !== undefined && !QUARTER_RE.test(params.quarter)) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', `Invalid quarter "${params.quarter}": expected YYYY-Q1 .. YYYY-Q4.`);
  }
  const clock = localClock();
  const date = params.date ? assertValidDate(params.date) : clock.date;
  await ctx.vault.refresh();
  return params.period === 'week' ? weekReview(ctx, date, clock.time) : quarterReview(ctx, params.quarter ?? quarterOf(date));
}

function weekReview(ctx: ServiceBase, date: string, time: string) {
  const index = ctx.vault.index;
  const policy = ctx.vault.policy;
  const options = ctx.vault.options;
  const model = buildModel(indexWithVirtualPeople(index), {date, time}, null);
  const review = model.review;
  const ws = weekStart(date);
  const weekDates = review.weekDates;
  const habitsCfg = index.config.habits;
  const examples: Set<string | undefined> = index.examples || new Set();

  // Per-day policy gate: a day's diary values are used only when its own note path is readable
  const readable = new Map(weekDates.map(d => [d, canReadByPolicy(`${FOLDERS.journal}/${d}.md`, policy, options)]));
  const safeDay = (d: string) => (readable.get(d) ? safeIndexDayView(index.days.get(d)) : null);

  const doneOn = (d: string) =>
    [...index.tasks.values()]
      .filter(t => !examples.has(t.path) && t.status === 'done' && (t.completed || t.date) === d)
      .sort((a, b) => a.title.localeCompare(b.title, 'zh'))
      .map(t => {
        const project = visibleLink(ctx, t.path, 'project', t.project, 'projects');
        return {id: t.id, title: t.title, project: project.name, ...redactedCounts({project: project.hidden})};
      });

  const days = weekDates.map(d => {
    const tasksDone = doneOn(d);
    if (!readable.get(d)) {
      return {
        date: d,
        tasks_completed: tasksDone,
        redacted_by_policy: true,
        has_diary: null,
        habits: null,
        scores_avg: null,
        effort_total: null,
        effort: null,
        achievements: null,
        gratitude: null,
        quote: null,
      };
    }
    const day = index.days.get(d);
    const safe = safeDay(d);
    const scores = safe ? Object.values(safe.scores) : [];
    const effort = safe && !examples.has(day?.path) ? safe.effort : {};
    return {
      date: d,
      tasks_completed: tasksDone,
      redacted_by_policy: false,
      has_diary: !!day,
      habits: habitsCfg.map(h => ({id: h.id, name: h.name, value: safe && h.id in safe.habits ? safe.habits[h.id] : null})),
      scores_avg: scores.length ? round2(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
      effort_total: round2(Object.values(effort).reduce((a, b) => a + b, 0)),
      effort,
      achievements: safe ? safe.achievements : [],
      gratitude: safe ? safe.gratitude : [],
      quote: safe ? safe.quote : '',
    };
  });

  const readableDays = weekDates.filter(d => readable.get(d)).length;
  // Goal hours are summed here only from readable days (no value from a refused day can reach the totals)
  const weekEffort: Record<string, number> = {};
  for (const d of weekDates) {
    const day = index.days.get(d);
    const safe = safeDay(d);
    if (!safe || examples.has(day?.path)) continue;
    for (const [k, h] of Object.entries(safe.effort)) weekEffort[k] = (weekEffort[k] || 0) + h;
  }
  const goals = model.goals.map(g => {
    const projects = model.projects.filter(p => p.goalIds.includes(g.id));
    const byProject = projects.map(p => ({id: p.id, title: p.title, hours: readableDays ? round2(weekEffort[p.title] || 0) : null}));
    return {
      id: g.id,
      title: g.title,
      status: g.status,
      planned: g.planned,
      spent: readableDays ? round2(byProject.reduce((n, x) => n + (x.hours || 0), 0)) : null,
      spent_redacted_by_policy: readableDays < 7,
      projects: byProject,
    };
  });

  return {
    period: 'week' as const,
    date,
    weekStart: ws,
    weekEnd: weekEnd(date),
    weekDates,
    diary_redacted_by_policy: readableDays < 7,
    readable_diary_days: readableDays,
    total_diary_days: 7,
    days,
    totals: {
      tasks_completed: days.reduce((n, d) => n + d.tasks_completed.length, 0),
      effort_total: readableDays ? round2(Object.values(weekEffort).reduce((a, b) => a + b, 0)) : null,
    },
    trend: review.trend.map((done, i) => ({weekStart: addDays(ws, (i - 11) * 7), done})),
    goals,
  };
}

function quarterReview(ctx: ServiceBase, quarter: string) {
  const path = `${FOLDERS.quarters}/${quarter}.md`;
  assertCanRead(path, ctx.vault.policy, ctx.vault.options);
  const raw = ctx.vault.readRawNote(path);
  if (!raw.existed) {
    return {period: 'quarter' as const, quarter, path, exists: false};
  }
  const fm = parseFrontmatterObject(raw.text);
  const areas = ctx.vault.index.config.areas;
  // Same conversions as the plugin's model (src/data/model.ts, review.quarter), as named fields
  const wheel = fm.wheel && typeof fm.wheel === 'object' && !Array.isArray(fm.wheel) ? (fm.wheel as Record<string, unknown>) : undefined;
  const rows = (v: unknown) => (Array.isArray(v) ? v : []).filter((x): x is Frontmatter => !!x && typeof x === 'object' && !Array.isArray(x));
  const nums = (v: unknown) => (Array.isArray(v) ? v : []).map(Number);
  const lead = extractLead(raw.text);
  return {
    period: 'quarter' as const,
    quarter,
    path,
    exists: true,
    wheel: areas.map(a => ({id: a.id, title: a.title, value: wheel?.[a.id] != null ? Number(wheel[a.id]) : null})),
    harvest: rows(fm.harvest).map(h => ({title: h.title != null ? String(h.title) : '', done: !!h.done})),
    directions: rows(fm.directions).map(x => ({icon: x.icon ?? null, title: x.title ?? null, progress: Number(x.progress) || 0})),
    experiments: rows(fm.experiments).map(x => ({title: x.title ?? null, done: !!x.done, trend: nums(x.trend)})),
    metrics: rows(fm.metrics).map(m => ({icon: m.icon ?? null, title: m.title ?? null, value: m.value != null ? String(m.value) : '', unit: m.unit || '', change: m.change || ''})),
    tasks: nums(fm.tasks),
    hours: nums(fm.hours),
    time: rows(fm.time).map(x => ({title: x.title ?? null, share: Number(x.share) || 0})),
    lead,
    text: lead,
  };
}
