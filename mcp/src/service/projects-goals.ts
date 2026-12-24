// Project and goal tools (list_projects, get_project, create_project, update_project, list_goals, upsert_goal).
import {weekEnd, weekStart} from '../../../src/data/dates.ts';
import {FOLDERS, linkName} from '../../../src/data/index.ts';
import {buildModel} from '../../../src/data/model.ts';
import {createPersist, setBody} from '../../../src/data/persist.ts';
import type {Frontmatter, IndexGoal, Milestone, ModelStation} from '../../../src/data/types.ts';
import {addDays} from '../../../src/ui/task-parse.ts';
import {TidelineMcpError} from '../config.ts';
import {assertCanRead, assertCanWrite, assertNoProtoPollution, canReadByPolicy} from '../security.ts';
import {ensureFmTrailingEol, splitRawFrontmatter, updateFrontmatterAst, updateFrontmatterLinkListAst} from '../yaml-io.ts';
import {
  assertEnum,
  assertKnownKeys,
  assertValidDate,
  collectMetaFromOutcomes,
  indexWithVirtualPeople,
  localClock,
  summarizeProject,
  summarizeTask,
  toWikiLink,
} from './shared.ts';
import {dropHiddenLinks, isHiddenLink, visibleLinks} from './links.ts';
import type {LinkPatchInput, MilestoneOp, ServiceBase} from './shared.ts';

export async function listProjects(ctx: ServiceBase, params: {status?: string; goal?: string; query?: string} = {}) {
  assertNoProtoPollution(params, 'list_projects');
  await ctx.vault.refresh();
  const goalFilter = params.goal ? (linkName(params.goal) || params.goal.trim()) : null;
  const q = params.query?.trim().toLowerCase() || '';

  const projects = [...ctx.vault.index.projects.values()]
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
    .map(p => summarizeProject(ctx, p));

  return {count: projects.length, projects};
}

export async function getProject(ctx: ServiceBase, params: {id: string}) {
  assertNoProtoPollution(params, 'get_project');
  await ctx.vault.refresh();
  const project = ctx.resolveProject(params.id);
  const linkedTasks = [...ctx.vault.index.tasks.values()]
    .filter(t => t.project === project.title)
    .map(t => summarizeTask(ctx, t));

  return {
    ...summarizeProject(ctx, project),
    milestones: project.milestones.map(m => ({
      title: m.title,
      state: m.state,
      ...(m.extra ? {extra: m.extra} : {}),
    })),
    tasks: linkedTasks,
  };
}

export async function createProject(ctx: ServiceBase, params: {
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

  await ctx.vault.refresh();
  const today = params.date ? assertValidDate(params.date) : localClock().date;
  const onConflict = params.on_conflict ?? 'suffix';
  const {path: targetPath, existed} = ctx.uniquePath(FOLDERS.projects, title, onConflict);

  if (existed) {
    const existing = ctx.vault.index.projects.get(targetPath);
    const summary = existing ? summarizeProject(ctx, existing) : {id: targetPath, path: targetPath, title};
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

  const outcome = await ctx.vault.modifyFile(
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

  const created = ctx.vault.index.projects.get(targetPath)!;
  return {
    changed: outcome.changed,
    path: targetPath,
    before: null,
    after: {
      ...summarizeProject(ctx, created),
      milestones: created.milestones,
    },
    ...collectMetaFromOutcomes([outcome]),
  };
}

export async function updateProject(ctx: ServiceBase, params: {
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

  const {result, outcomes} = await ctx.vault.runOptimisticTransaction('update_project', async (writer, errors) => {
    const project = ctx.resolveProject(params.id);
    assertCanWrite(project.path, ctx.vault.policy, ctx.vault.options);
    const before = {
      ...summarizeProject(ctx, project),
      milestones: project.milestones.map(m => ({title: m.title, state: m.state, ...(m.extra ? {extra: m.extra} : {})})),
    };

    // Inject virtual name-only stubs for people so 人物/ is never read/written
    const virtualIndex = indexWithVirtualPeople(ctx.vault.index, params.people || []);
    const model = buildModel(virtualIndex, {date: today, time: clock.time}, null);
    dropHiddenLinks(ctx, model);
    const persist = createPersist(writer, {keep: (_path, field, raw) => isHiddenLink(ctx, field, raw)});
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

    // A whole list may repeat names it was given for links without a note; they stay in the note as they are
    const withNote = (field: 'goals' | 'ideas' | 'literature', refs: string[], known: (name: string) => boolean): string[] => {
      const {names} = visibleLinks(ctx, project.path, field);
      return refs.filter(r => {
        const name = linkName(r) || r.trim();
        return known(name) || !names.includes(name);
      });
    };

    // Goals & people
    if (params.goals !== undefined) {
      const refs = withNote('goals', params.goals, n => model.goals.some(g => g.title === n));
      mp.goalIds = [...new Set(refs.map(g => ctx.resolveGoalId(model, g)))];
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
        const refs = withNote('ideas', params.ideas, n => model.ideas.some(i => i.title === n));
        mp.ideaIds = [...new Set(refs.map(r => ctx.resolveIdeaId(model, r)))];
      } else {
        const next = new Set(mp.ideaIds);
        for (const r of params.ideas.add || []) next.add(ctx.resolveIdeaId(model, r));
        for (const r of params.ideas.remove || []) next.delete(ctx.resolveIdeaId(model, r));
        mp.ideaIds = [...next];
      }
    }

    // Literature: BIDIRECTIONAL project <-> literature delta sync via createPersist
    // Preserves unresolved links, plain text, Zotero [[citekey]], and never renames Zotero files.
    if (params.literature !== undefined) {
      const prevLitIds = new Set(mp.literatureIds);
      let nextLitIds: Set<string>;
      if (Array.isArray(params.literature)) {
        const refs = withNote('literature', params.literature, n => model.literature.some(l => [l.title, l.citekey, l.id.split('/').pop()!.replace(/\.md$/, '')].includes(n)));
        nextLitIds = new Set(refs.map(r => ctx.resolveLiteratureItem(model, r).id));
      } else {
        nextLitIds = new Set(mp.literatureIds);
        for (const r of params.literature.add || []) nextLitIds.add(ctx.resolveLiteratureItem(model, r).id);
        for (const r of params.literature.remove || []) nextLitIds.delete(ctx.resolveLiteratureItem(model, r).id);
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

  await ctx.vault.refresh();

  const afterProject = ctx.vault.index.projects.get(result.projectPath)!;
  const after = {
    ...summarizeProject(ctx, afterProject),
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

export async function listGoals(
  ctx: ServiceBase,
  params: {date?: string; id?: string; status?: 'active' | 'paused' | 'done'} = {},
) {
  assertNoProtoPollution(params, 'list_goals');
  assertEnum(params.status, GOAL_STATUSES, 'status');
  await ctx.vault.refresh();
  const clock = localClock();
  const date = params.date ? assertValidDate(params.date) : clock.date;
  // Optional filters (Batch A). Without them the result is exactly the previous output.
  const onlyId = params.id !== undefined ? ctx.resolveGoal(params.id).path : null;
  const ws = weekStart(date);
  const we = weekEnd(date);
  const weekDates = Array.from({length: 7}, (_, i) => addDays(ws, i));
  const readableDays = weekDates.filter(d => canReadByPolicy(`${FOLDERS.journal}/${d}.md`, ctx.vault.policy, ctx.vault.options));
  const anyDiaryAllowed = readableDays.length > 0;
  const allDiaryAllowed = readableDays.length === 7;

  const virtualIndex = indexWithVirtualPeople(ctx.vault.index);
  const model = buildModel(virtualIndex, {date, time: clock.time}, null);

  const selected = model.goals.filter(
    g => (onlyId === null || g.id === onlyId) && (params.status === undefined || g.status === params.status),
  );
  const goals = selected.map(g => {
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

// =========================================================================
// GOAL WRITE TOOL: upsert_goal
// =========================================================================

export const GOAL_STATUSES = ['active', 'paused', 'done'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];
const ON_CONFLICT = ['suffix', 'return_existing'] as const;

export interface UpsertGoalParams {
  id?: string;
  title?: string;
  on_conflict?: 'suffix' | 'return_existing';
  planned?: number;
  status?: GoalStatus;
  resume?: string | null;
  due?: string | null;
  completed?: string | null;
  projects?: {add?: string[]; remove?: string[]};
  date?: string;
}

const UPSERT_GOAL_KEYS = ['id', 'title', 'on_conflict', 'planned', 'status', 'resume', 'due', 'completed', 'projects', 'date'];
const PLANNED_MAX = 168;

/** Status as the index reads it: an old note with only `resume` (and not done) counts as paused. */
const goalStatusOf = (fm: Frontmatter): GoalStatus =>
  fm.status === 'done' ? 'done' : fm.status === 'paused' || fm.resume ? 'paused' : 'active';

const hasDate = (v: unknown): boolean =>
  v instanceof Date || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v));

/**
 * Applies the five goal keys (planned, status, resume, due, completed) with the same status coupling as the
 * goal paper on the thought page (src/ui/goals.ts setStatus + persist.ts goals spec). Other keys are untouched.
 */
function applyGoalPatch(fm: Frontmatter, p: UpsertGoalParams, today: string, isNew: boolean): void {
  const current = goalStatusOf(fm);
  const next: GoalStatus = p.status ?? current;
  if (p.resume != null && next !== 'paused') {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'resume only applies to a paused goal; pass status "paused" as well.');
  }
  if (p.completed != null && next !== 'done') {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'completed only applies to a done goal; pass status "done" as well.');
  }
  if (p.completed === null && next === 'done') {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'A done goal keeps a completed date; pass a date or change the status.');
  }

  if (p.planned !== undefined) fm.planned = p.planned;
  else if (isNew) fm.planned = 0;
  if (p.due !== undefined) {
    if (p.due === null) delete fm.due;
    else fm.due = p.due;
  }

  if (p.status !== undefined) {
    if (next === 'active') {
      delete fm.status;
      delete fm.resume;
      delete fm.completed;
    } else if (next === 'paused') {
      fm.status = 'paused';
      delete fm.completed;
    } else {
      fm.status = 'done';
      delete fm.resume;
      if (p.completed === undefined && !hasDate(fm.completed)) fm.completed = today;
    }
  }
  if (p.resume !== undefined) {
    if (p.resume === null) {
      delete fm.resume;
      // An old note paused only by its resume date stays paused once the date is cleared: the status is
      // written explicitly, as the plugin does for any paused goal (persist.ts goals spec)
      if (next === 'paused') fm.status = 'paused';
    } else fm.resume = p.resume;
  }
  if (p.completed !== undefined) {
    if (p.completed === null) delete fm.completed;
    else fm.completed = p.completed;
  }
  if (isNew) {
    // New notes get the key order the plugin writes (persist.ts goals spec)
    const ordered: Frontmatter = {};
    for (const k of ['planned', 'status', 'due', 'resume', 'completed']) if (fm[k] !== undefined) ordered[k] = fm[k];
    for (const k of Object.keys(fm)) delete fm[k];
    Object.assign(fm, ordered);
  }
}

function summarizeGoalNote(ctx: ServiceBase, goal: IndexGoal) {
  const projects = [...ctx.vault.index.projects.values()]
    .filter(p => p.goals.includes(goal.title))
    .sort((a, b) => a.title.localeCompare(b.title, 'zh'))
    .map(p => ({id: p.id, title: p.title}));
  return {
    id: goal.id,
    path: goal.path,
    title: goal.title,
    status: goal.status,
    planned: goal.planned,
    due: goal.due,
    resume: goal.resume,
    completed: goal.completed,
    projects,
  };
}

export async function upsertGoal(ctx: ServiceBase, params: UpsertGoalParams) {
  assertNoProtoPollution(params, 'upsert_goal');
  assertKnownKeys(params, UPSERT_GOAL_KEYS, 'upsert_goal (goal note bodies are never written; body/markdown are not accepted)');
  assertEnum(params.status, GOAL_STATUSES, 'status');
  assertEnum(params.on_conflict, ON_CONFLICT, 'on_conflict');
  const hasId = params.id !== undefined;
  const hasTitle = params.title !== undefined;
  if (hasId === hasTitle) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'Pass exactly one of id (update an existing goal) or title (create a goal).');
  }
  if (hasTitle && !params.title!.trim()) throw new TidelineMcpError('INVALID_ARGUMENTS', 'Goal title cannot be empty.');
  if (hasId && params.on_conflict !== undefined) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'on_conflict only applies when creating a goal by title.');
  }
  let planned: number | undefined;
  if (params.planned !== undefined) {
    if (typeof params.planned !== 'number' || !Number.isFinite(params.planned) || params.planned < 0 || params.planned > PLANNED_MAX) {
      throw new TidelineMcpError('INVALID_ARGUMENTS', `planned must be a number of weekly hours from 0 to ${PLANNED_MAX}.`);
    }
    planned = Math.round(params.planned * 100) / 100;
  }
  if (params.resume) assertValidDate(params.resume, 'resume');
  if (params.due) assertValidDate(params.due, 'due');
  if (params.completed) assertValidDate(params.completed, 'completed');
  const clock = localClock();
  const today = params.date ? assertValidDate(params.date) : clock.date;
  const addRefs = params.projects?.add ?? [];
  const removeRefs = params.projects?.remove ?? [];
  const patch: UpsertGoalParams = {...params, planned};

  const {result, outcomes} = await ctx.vault.runOptimisticTransaction('upsert_goal', async (_writer, _errors, stage) => {
    let goalPath: string;
    let isNew = false;
    let before: ReturnType<typeof summarizeGoalNote> | null = null;
    if (hasId) {
      const goal = ctx.resolveGoal(params.id!);
      goalPath = goal.path;
      before = summarizeGoalNote(ctx, goal);
    } else {
      const target = ctx.uniquePath(FOLDERS.goals, params.title!, params.on_conflict ?? 'suffix');
      goalPath = target.path;
      if (target.existed) {
        assertCanRead(goalPath, ctx.vault.policy, ctx.vault.options);
        return {returnedExisting: true as const, goalPath, before: null, projects: null};
      }
      isNew = true;
    }
    const goalTitle = goalPath.split('/').pop()!.replace(/\.md$/, '');

    // Resolve every project before staging anything (NOT_FOUND / askRead abort the whole call)
    const resolveAll = (refs: string[]) => [...new Map(refs.map(r => {
      const p = ctx.resolveProject(r);
      return [p.path, p] as const;
    })).values()];
    const addProjects = resolveAll(addRefs);
    const removeProjects = resolveAll(removeRefs);
    const clash = addProjects.find(p => removeProjects.some(q => q.path === p.path));
    if (clash) throw new TidelineMcpError('INVALID_ARGUMENTS', `Project "${clash.title}" is in both projects.add and projects.remove.`);

    // 1) Goal note first: only the five goal keys change; the body is kept byte-for-byte
    await stage.text(goalPath, (cur, existed) => {
      if (isNew && existed) {
        throw new TidelineMcpError('CONFLICT_RETRY', `Goal note appeared concurrently: ${goalPath}`, {path: goalPath});
      }
      const base = existed ? cur : '---\n---\n';
      const res = updateFrontmatterAst(base, fm => applyGoalPatch(fm, patch, today, isNew));
      if (splitRawFrontmatter(ensureFmTrailingEol(base)).body !== splitRawFrontmatter(res.text).body) {
        throw new TidelineMcpError('INVALID_OPERATION', `Refusing to change the body of goal note "${goalPath}".`, {path: goalPath});
      }
      return res.changed || !existed ? res.text : cur;
    }, '');

    // 2) Links live only in the projects' goals lists (never a projects key on the goal note)
    const linkChanges: {path: string; added: boolean; removed: boolean}[] = [];
    for (const [list, op] of [[addProjects, 'add'], [removeProjects, 'remove']] as const) {
      for (const p of list) {
        await stage.text(p.path, cur => {
          const res = updateFrontmatterLinkListAst(cur, 'goals', op === 'add' ? {add: [goalTitle]} : {remove: [goalTitle]}, v => (isHiddenLink(ctx, 'goals', v) ? null : linkName(v)));
          linkChanges.push({path: p.path, added: res.added.length > 0, removed: res.removed.length > 0});
          return res.text;
        });
      }
    }
    return {
      returnedExisting: false as const,
      goalPath,
      before,
      projects: {
        added: linkChanges.filter(x => x.added).map(x => x.path),
        removed: linkChanges.filter(x => x.removed).map(x => x.path),
        unchanged: linkChanges.filter(x => !x.added && !x.removed).map(x => x.path),
      },
      isNew,
    };
  });

  await ctx.vault.refresh();
  const goalNow = ctx.vault.index.goals.get(result.goalPath);
  const summary = goalNow ? summarizeGoalNote(ctx, goalNow) : {id: result.goalPath, path: result.goalPath};
  if (result.returnedExisting) {
    return {changed: false, existed: true, path: result.goalPath, before: summary, after: summary};
  }
  return {
    changed: outcomes.some(o => o.changed),
    created: result.isNew,
    path: result.goalPath,
    before: result.before,
    after: summary,
    projects: result.projects,
    affectedPaths: [...new Set(outcomes.filter(o => o.changed).map(o => o.path))],
    ...collectMetaFromOutcomes(outcomes),
  };
}
