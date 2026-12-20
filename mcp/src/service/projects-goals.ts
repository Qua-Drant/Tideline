// Project and goal tools.
import {weekEnd, weekStart} from '../../../src/data/dates.ts';
import {FOLDERS, linkName} from '../../../src/data/index.ts';
import {buildModel} from '../../../src/data/model.ts';
import {createPersist, setBody} from '../../../src/data/persist.ts';
import type {Milestone, ModelStation} from '../../../src/data/types.ts';
import {addDays} from '../../../src/ui/task-parse.ts';
import {TidelineMcpError} from '../config.ts';
import {assertCanWrite, assertNoProtoPollution, canReadByPolicy} from '../security.ts';
import {updateFrontmatterAst} from '../yaml-io.ts';
import {
  assertValidDate,
  collectMetaFromOutcomes,
  indexWithVirtualPeople,
  localClock,
  summarizeProject,
  summarizeTask,
  toWikiLink,
} from './shared.ts';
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
    .map(p => summarizeProject(p, ctx.vault.index.tasks.values()));

  return {count: projects.length, projects};
}

export async function getProject(ctx: ServiceBase, params: {id: string}) {
  assertNoProtoPollution(params, 'get_project');
  await ctx.vault.refresh();
  const project = ctx.resolveProject(params.id);
  const linkedTasks = [...ctx.vault.index.tasks.values()]
    .filter(t => t.project === project.title)
    .map(summarizeTask);

  return {
    ...summarizeProject(project, ctx.vault.index.tasks.values()),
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
    const summary = existing ? summarizeProject(existing, ctx.vault.index.tasks.values()) : {id: targetPath, path: targetPath, title};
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
      ...summarizeProject(created, ctx.vault.index.tasks.values()),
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
      ...summarizeProject(project, ctx.vault.index.tasks.values()),
      milestones: project.milestones.map(m => ({title: m.title, state: m.state, ...(m.extra ? {extra: m.extra} : {})})),
    };

    // Inject virtual name-only stubs for people so 人物/ is never read/written
    const virtualIndex = indexWithVirtualPeople(ctx.vault.index, params.people || []);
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
      mp.goalIds = params.goals.map(g => ctx.resolveGoalId(model, g));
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
        mp.ideaIds = [...new Set(params.ideas.map(r => ctx.resolveIdeaId(model, r)))];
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
        nextLitIds = new Set(params.literature.map(r => ctx.resolveLiteratureItem(model, r).id));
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
    ...summarizeProject(afterProject, ctx.vault.index.tasks.values()),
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

export async function listGoals(ctx: ServiceBase, params: {date?: string} = {}) {
  assertNoProtoPollution(params, 'list_goals');
  await ctx.vault.refresh();
  const clock = localClock();
  const date = params.date ? assertValidDate(params.date) : clock.date;
  const ws = weekStart(date);
  const we = weekEnd(date);
  const weekDates = Array.from({length: 7}, (_, i) => addDays(ws, i));
  const readableDays = weekDates.filter(d => canReadByPolicy(`${FOLDERS.journal}/${d}.md`, ctx.vault.policy, ctx.vault.options));
  const anyDiaryAllowed = readableDays.length > 0;
  const allDiaryAllowed = readableDays.length === 7;

  const virtualIndex = indexWithVirtualPeople(ctx.vault.index);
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
