// Read-only resources: tideline://config and tideline://projects/active.
import {summarizeProject} from './shared.ts';
import type {ServiceBase} from './shared.ts';

export async function getConfigResource(ctx: ServiceBase, ) {
  await ctx.vault.refresh();
  const cfg = ctx.vault.index.config;
  return {
    lists: cfg.lists.map(l => ({title: l.title, archived: l.archived})),
    habits: cfg.habits.map(h => ({id: h.id, name: h.name})),
    questions: cfg.questions.map(q => ({id: q.id, title: q.title})),
    effortScaleHours: cfg.effortScaleHours,
    areas: cfg.areas.map(a => ({id: a.id, title: a.title})),
    ideaTags: [...cfg.ideaTags],
    runtime: {
      readOnly: ctx.vault.options.readOnly,
      undoEnabled: !!ctx.vault.options.undoDir,
      zoteroFoldersCount: ctx.vault.options.zoteroFolders.length,
    },
    policy: {
      askRead: [...ctx.vault.policy.lists.askRead],
      noWrite: [...ctx.vault.policy.lists.noWrite],
      autoWrite: [...ctx.vault.policy.lists.autoWrite],
      allowAskReadPaths: [...ctx.vault.options.allowAskReadPaths],
      degraded: ctx.vault.policy.degraded,
    },
  };
}

export async function getActiveProjectsResource(ctx: ServiceBase, ) {
  await ctx.vault.refresh();
  const activeStatuses = new Set(['active', 'planned', 'paused']);
  const projects = [...ctx.vault.index.projects.values()]
    .filter(p => activeStatuses.has(p.status))
    .sort((a, b) => a.status.localeCompare(b.status) || a.title.localeCompare(b.title, 'zh'))
    .map(p => ({
      ...summarizeProject(p, ctx.vault.index.tasks.values()),
      milestones: p.milestones.map(m => ({title: m.title, state: m.state, ...(m.extra ? {extra: m.extra} : {})})),
    }));
  return {count: projects.length, projects};
}
