// Idea tools: list_ideas (read), upsert_idea and convert_idea (write). Semantics follow the thought page
// (src/pages/thought.ts: capture, tags, source, convert to task / project) and persist.ts's ideas spec.
import {ideaTitle} from '../../../src/data/ideas.ts';
import {FOLDERS, linkName} from '../../../src/data/index.ts';
import {buildModel} from '../../../src/data/model.ts';
import type {Frontmatter, IndexIdea} from '../../../src/data/types.ts';
import {TidelineMcpError} from '../config.ts';
import {appendBodyText, replaceBodyText} from '../markdown-sections.ts';
import {assertCanRead, assertCanWrite, assertNoProtoPollution, canReadByPolicy} from '../security.ts';
import {ensureFmTrailingEol, splitRawFrontmatter, updateFrontmatterAst} from '../yaml-io.ts';
import {
  assertEnum,
  assertKnownKeys,
  assertValidDate,
  assertValidStamp,
  cleanTag,
  collectMetaFromOutcomes,
  graphemePrefix,
  indexWithVirtualPeople,
  localClock,
  summarizeProject,
  summarizeTask,
  toWikiLink,
} from './shared.ts';
import {isHiddenSource, redactedCounts, visibleSource} from './links.ts';
import type {ServiceBase} from './shared.ts';

export const IDEA_STAGES = ['seed', 'growing', 'ready', 'adopted', 'parked'] as const;
export type IdeaStage = (typeof IDEA_STAGES)[number];
export type BodyMode = 'keep' | 'append' | 'replace';

/** Characters (grapheme clusters) of body shown per idea in list mode. */
export const IDEA_SUMMARY_LENGTH = 160;

const baseName = (p: string) => p.split('/').pop()!.replace(/\.md$/, '');

/** Idea id → paths of projects whose `ideas` list links to it (same resolution as the plugin's model). */
function ideaProjectIds(ctx: ServiceBase): Map<string, string[]> {
  const clock = localClock();
  const model = buildModel(indexWithVirtualPeople(ctx.vault.index), clock, null);
  return new Map(model.ideas.map(i => [i.id, [...i.projectIds]]));
}

function ideaMeta(ctx: ServiceBase, i: IndexIdea, projectIds: string[]) {
  const source = visibleSource(ctx, i.path, i.source);
  return {
    id: i.id,
    title: i.title,
    // No title of its own: `title` is just the file name, the first sentence of the body stands in for it
    ...(i.untitled ? {untitled: true as const} : {}),
    path: i.path,
    stage: i.stage,
    review: i.review,
    tags: [...i.tags],
    source: source.name || null,
    created: i.created || null,
    projectIds: [...projectIds],
    bodyLength: [...i.body].length,
    ...redactedCounts({source: source.hidden}),
  };
}

function ideaListItem(ctx: ServiceBase, i: IndexIdea, projectIds: string[]) {
  const flat = i.body.replace(/\s+/g, ' ').trim();
  const cut = graphemePrefix(flat, IDEA_SUMMARY_LENGTH);
  return {...ideaMeta(ctx, i, projectIds), summary: cut.text, summaryTruncated: cut.truncated};
}

// =========================================================================
// list_ideas
// =========================================================================

export interface ListIdeasParams {
  id?: string;
  stage?: IdeaStage;
  review?: boolean;
  tag?: string;
  source?: string;
  project?: string;
  query?: string;
  limit?: number;
}

const LIST_IDEAS_KEYS = ['id', 'stage', 'review', 'tag', 'source', 'project', 'query', 'limit'];

export async function listIdeas(ctx: ServiceBase, params: ListIdeasParams = {}) {
  assertNoProtoPollution(params, 'list_ideas');
  assertKnownKeys(params, LIST_IDEAS_KEYS, 'list_ideas');
  assertEnum(params.stage, IDEA_STAGES, 'stage');
  await ctx.vault.refresh();
  const links = ideaProjectIds(ctx);

  // Detail mode: one idea with its full body (askRead-protected notes are refused, never listed)
  if (params.id !== undefined) {
    const idea = ctx.resolveIdea(params.id);
    return {mode: 'detail' as const, ...ideaMeta(ctx, idea, links.get(idea.id) ?? []), body: idea.body};
  }

  const tag = params.tag !== undefined ? cleanTag(params.tag) : null;
  const source = params.source !== undefined ? (linkName(params.source) || params.source.trim()) : null;
  // Project filter: a path (项目/x.md) matches exactly; a title or [[link]] matches the project's file name
  const projectRaw = params.project?.trim() ?? null;
  const projectMatch = (pid: string): boolean => {
    if (projectRaw === null) return true;
    if (projectRaw.includes('/') && !projectRaw.startsWith('[[')) return pid === projectRaw || pid === `${projectRaw}.md`;
    return baseName(pid) === (linkName(projectRaw) || projectRaw).replace(/\.md$/, '');
  };
  const q = params.query?.trim().toLowerCase() || '';
  const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);

  const all = [...ctx.vault.index.ideas.values()].filter(i => canReadByPolicy(i.path, ctx.vault.policy, ctx.vault.options));
  const filtered = all.filter(i => {
    if (params.stage !== undefined && i.stage !== params.stage) return false;
    if (params.review !== undefined && i.review !== params.review) return false;
    if (tag !== null && !i.tags.map(cleanTag).includes(tag)) return false;
    if (source !== null && i.source !== source) return false;
    if (projectRaw !== null && !(links.get(i.id) ?? []).some(projectMatch)) return false;
    if (q) {
      const hay = `${i.title}\n${i.body}\n${i.tags.join(' ')}\n${visibleSource(ctx, i.path, i.source).name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  // Same order as the thought page: ideas marked for review first, then newest first
  filtered.sort(
    (a, b) => Number(b.review) - Number(a.review) || b.created.localeCompare(a.created) || a.title.localeCompare(b.title, 'zh'),
  );
  return {
    mode: 'list' as const,
    total: filtered.length,
    returned: Math.min(filtered.length, limit),
    ideas: filtered.slice(0, limit).map(i => ideaListItem(ctx, i, links.get(i.id) ?? [])),
  };
}

// =========================================================================
// upsert_idea
// =========================================================================

export interface UpsertIdeaParams {
  id?: string;
  title?: string;
  on_conflict?: 'suffix' | 'return_existing';
  stage?: IdeaStage;
  review?: boolean;
  tags?: string[];
  source?: string | null;
  created?: string;
  body?: string;
  body_mode?: BodyMode;
  date?: string;
}

const UPSERT_IDEA_KEYS = ['id', 'title', 'on_conflict', 'stage', 'review', 'tags', 'source', 'created', 'body', 'body_mode', 'date'];

/** source: an existing [[link]] is kept as written; a project or goal name becomes [[name]]; other text stays plain. */
function sourceValue(ctx: ServiceBase, raw: string): string {
  const s = raw.trim();
  if (/^\[\[[^\]]+\]\]$/.test(s)) return s;
  const known = [...ctx.vault.index.projects.values(), ...ctx.vault.index.goals.values()].some(x => x.title === s);
  return known ? `[[${s}]]` : s;
}

export async function upsertIdea(ctx: ServiceBase, params: UpsertIdeaParams) {
  assertNoProtoPollution(params, 'upsert_idea');
  assertKnownKeys(params, UPSERT_IDEA_KEYS, 'upsert_idea');
  assertEnum(params.stage, IDEA_STAGES, 'stage');
  assertEnum(params.on_conflict, ['suffix', 'return_existing'], 'on_conflict');
  assertEnum(params.body_mode, ['keep', 'append', 'replace'], 'body_mode');
  const hasId = params.id !== undefined;
  const hasTitle = params.title !== undefined;
  if (hasId === hasTitle) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'Pass exactly one of id (update an existing idea) or title (create an idea).');
  }
  if (hasTitle && !params.title!.trim()) throw new TidelineMcpError('INVALID_ARGUMENTS', 'Idea title cannot be empty.');
  if (hasId && params.on_conflict !== undefined) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'on_conflict only applies when creating an idea by title.');
  }
  const bodyMode: BodyMode = params.body_mode ?? 'keep';
  if (params.body !== undefined && bodyMode === 'keep') {
    throw new TidelineMcpError(
      'INVALID_ARGUMENTS',
      'body was given but body_mode is "keep" (the default), so it would be ignored. Pass body_mode "replace" or "append" to write the body.',
    );
  }
  if (bodyMode !== 'keep' && params.body === undefined) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', `body_mode "${bodyMode}" needs a body.`);
  }
  if (bodyMode === 'append' && !params.body!.trim()) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'body_mode "append" needs a non-blank body.');
  }
  if (params.created !== undefined) assertValidStamp(params.created, 'created');
  const today = params.date ? assertValidDate(params.date) : localClock().date;
  const tags = params.tags !== undefined ? [...new Set(params.tags.map(cleanTag).filter(Boolean))] : undefined;

  await ctx.vault.refresh();
  let path: string;
  let isNew = false;
  let before: ReturnType<typeof ideaListItem> | null = null;
  const links = ideaProjectIds(ctx);
  if (hasId) {
    const idea = ctx.resolveIdea(params.id!);
    path = idea.path;
    before = ideaListItem(ctx, idea, links.get(idea.id) ?? []);
  } else {
    const target = ctx.uniquePath(FOLDERS.ideas, params.title!, params.on_conflict ?? 'suffix');
    path = target.path;
    if (target.existed) {
      assertCanRead(path, ctx.vault.policy, ctx.vault.options);
      const existing = ctx.vault.index.ideas.get(path);
      const summary = existing ? ideaListItem(ctx, existing, links.get(existing.id) ?? []) : {id: path, path, title: baseName(path)};
      return {changed: false, existed: true, path, before: summary, after: summary};
    }
    isNew = true;
  }
  assertCanWrite(path, ctx.vault.policy, ctx.vault.options);
  const source = params.source === undefined ? undefined : params.source === null || !params.source.trim() ? null : sourceValue(ctx, params.source);

  const hasFmPatch =
    isNew ||
    params.stage !== undefined ||
    params.review !== undefined ||
    tags !== undefined ||
    source !== undefined ||
    params.created !== undefined;

  const outcome = await ctx.vault.modifyFile(
    path,
    (cur, existed) => {
      if (isNew && existed) {
        throw new TidelineMcpError('CONFLICT_RETRY', `Idea note appeared concurrently: ${path}`, {path});
      }
      const start = existed ? cur : '---\n---\n';
      let working = start;
      if (hasFmPatch) {
        const res = updateFrontmatterAst(working, fm => {
          const apply = (k: string, v: unknown) => {
            if (v === undefined) return;
            if (v === null || (Array.isArray(v) && v.length === 0)) delete fm[k];
            else fm[k] = v;
          };
          if (isNew) {
            // Same keys and order as a note created on the thought page (persist.ts ideas spec)
            const out: Frontmatter = {stage: params.stage ?? 'seed'};
            if (params.review) out.review = true;
            if (tags?.length) out.tags = tags;
            if (source) out.source = source;
            out.created = params.created ?? today;
            Object.assign(fm, out);
            return;
          }
          apply('stage', params.stage);
          if (params.review !== undefined) apply('review', params.review ? true : null);
          apply('tags', tags);
          // A source the result left out is not cleared by sending null back; a new value replaces it
          if (source !== null || !isHiddenSource(ctx, fm.source)) apply('source', source);
          apply('created', params.created);
        });
        working = res.text;
      }
      if (bodyMode === 'append') working = appendBodyText(working, params.body!);
      else if (bodyMode === 'replace') working = replaceBodyText(working, params.body!);
      else if (existed && splitRawFrontmatter(ensureFmTrailingEol(start)).body !== splitRawFrontmatter(ensureFmTrailingEol(working)).body) {
        throw new TidelineMcpError('INVALID_OPERATION', `Refusing to change the body of "${path}" with body_mode "keep".`, {path});
      }
      return {nextText: working, changed: working !== cur || !existed};
    },
    {operation: 'upsert_idea', preserveFrontmatter: !hasFmPatch},
  );

  await ctx.vault.refresh();
  const after = ctx.vault.index.ideas.get(path);
  const linksAfter = ideaProjectIds(ctx);
  return {
    changed: outcome.changed,
    created: isNew,
    path,
    body_mode: bodyMode,
    before,
    after: after ? ideaListItem(ctx, after, linksAfter.get(after.id) ?? []) : null,
    ...collectMetaFromOutcomes([outcome]),
  };
}

// =========================================================================
// convert_idea
// =========================================================================

export interface ConvertIdeaParams {
  id: string;
  target: 'task' | 'project';
  scheduled?: string;
  project?: string;
  list?: string;
  priority?: 'highest' | 'high' | 'medium' | 'low' | 'lowest';
  description?: string;
}

const CONVERT_IDEA_KEYS = ['id', 'target', 'scheduled', 'project', 'list', 'priority', 'description'];

export async function convertIdea(ctx: ServiceBase, params: ConvertIdeaParams) {
  assertNoProtoPollution(params, 'convert_idea');
  assertKnownKeys(params, CONVERT_IDEA_KEYS, 'convert_idea');
  if (params.target !== 'task' && params.target !== 'project') {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'target must be "task" or "project".');
  }
  const taskOnly = (['scheduled', 'project', 'list', 'priority'] as const).filter(k => params[k] !== undefined);
  if (params.target === 'project' && taskOnly.length) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', `${taskOnly.join(', ')} only apply when target is "task".`);
  }
  if (params.target === 'task' && params.description !== undefined) {
    throw new TidelineMcpError('INVALID_ARGUMENTS', 'description only applies when target is "project" (a task gets the idea body).');
  }
  if (params.scheduled) assertValidDate(params.scheduled, 'scheduled');

  const {result, outcomes} = await ctx.vault.runOptimisticTransaction('convert_idea', async (_writer, _errors, stage) => {
    const idea = ctx.resolveIdea(params.id);
    if (idea.stage === 'adopted') {
      throw new TidelineMcpError(
        'INVALID_OPERATION',
        `Idea "${idea.title}" is already adopted (converted); converting it again would create a duplicate.`,
        {path: idea.path},
      );
    }
    assertCanWrite(idea.path, ctx.vault.policy, ctx.vault.options);
    const folder = params.target === 'task' ? FOLDERS.tasks : FOLDERS.projects;
    const {path: newPath} = ctx.uniquePath(folder, ideaTitle(idea), 'suffix');
    assertCanWrite(newPath, ctx.vault.policy, ctx.vault.options);

    let text: string;
    if (params.target === 'task') {
      // Inbox task by default, body = idea body, no link back to the idea (thought.ts convert → task)
      // Same name rule as the list_ideas project filter: a path-style value drops its folder and .md suffix
      const project = params.project !== undefined ? (linkName(params.project) || params.project.trim()).replace(/\.md$/, '') : '';
      const fmRes = updateFrontmatterAst('---\n---\n', fm => {
        fm.status = 'open';
        if (params.scheduled) fm.scheduled = params.scheduled;
        if (project) fm.project = toWikiLink(project);
        if (params.list?.trim()) fm.list = params.list.trim();
        fm.priority = params.priority ?? 'medium';
      });
      text = idea.body ? replaceBodyText(fmRes.text, idea.body) : fmRes.text;
    } else {
      // Planned project linking the idea (phase2.ts newProject), empty body unless a description is given
      const fmRes = updateFrontmatterAst('---\n---\n', fm => {
        fm.status = 'planned';
        fm.ideas = [`[[${idea.title}]]`];
      });
      const desc = params.description?.trim() ?? '';
      text = desc ? replaceBodyText(fmRes.text, desc) : fmRes.text;
    }

    // New note first, then the idea's stage; both are preflighted together before anything is written
    await stage.text(newPath, (cur, existed) => {
      if (existed) throw new TidelineMcpError('CONFLICT_RETRY', `Target note appeared concurrently: ${newPath}`, {path: newPath});
      return text;
    }, '');
    await stage.text(idea.path, cur => {
      const res = updateFrontmatterAst(cur, fm => {
        fm.stage = 'adopted';
      });
      if (splitRawFrontmatter(ensureFmTrailingEol(cur)).body !== splitRawFrontmatter(res.text).body) {
        throw new TidelineMcpError('INVALID_OPERATION', `Refusing to change the body of idea "${idea.path}".`, {path: idea.path});
      }
      return res.text;
    });
    return {ideaPath: idea.path, newPath, beforeStage: idea.stage};
  });

  await ctx.vault.refresh();
  const created =
    params.target === 'task'
      ? (() => {
          const t = ctx.vault.index.tasks.get(result.newPath);
          return t ? summarizeTask(ctx, t) : {id: result.newPath, path: result.newPath};
        })()
      : (() => {
          const p = ctx.vault.index.projects.get(result.newPath);
          return p ? summarizeProject(ctx, p) : {id: result.newPath, path: result.newPath};
        })();
  const ideaAfter = ctx.vault.index.ideas.get(result.ideaPath);
  return {
    changed: outcomes.some(o => o.changed),
    target: params.target,
    path: result.newPath,
    created,
    idea: {path: result.ideaPath, stage_before: result.beforeStage, stage_after: ideaAfter?.stage ?? 'adopted'},
    affectedPaths: [...new Set(outcomes.filter(o => o.changed).map(o => o.path))],
    ...collectMetaFromOutcomes(outcomes),
  };
}
