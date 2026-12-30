// Thin facade over the domain modules in ./service/. Keeps the public TidelineService API
// (method names, parameters, return shapes) and the module exports stable for server.ts and tests.
import type {Frontmatter} from '../../src/data/types.ts';
import {getActiveProjectsResource, getConfigResource} from './service/resources.ts';
import {convertIdea, listIdeas, upsertIdea} from './service/ideas.ts';
import {getLibraryItem, listLibrary, updateLibraryItem} from './service/library.ts';
import {createProject, getProject, listGoals, listProjects, updateProject, upsertGoal} from './service/projects-goals.ts';
import {getReview} from './service/reviews.ts';
import {ServiceBase} from './service/shared.ts';
import {
  completeTask,
  createTask,
  getTask,
  getToday,
  listEvents,
  listTasks,
  logTodayEffort,
  setTodayFocus,
  updateTask,
  updateTodayCheckin,
  upsertEvent,
} from './service/today-tasks.ts';
import {parseFrontmatterObject} from './yaml-io.ts';

export {assertValidDate, assertValidTime, localClock} from './service/shared.ts';
export type {LinkPatchInput, MilestoneOp} from './service/shared.ts';

/** Parameters of a domain function after its leading `ctx` argument. */
type Rest<F> = F extends (ctx: ServiceBase, ...args: infer A) => unknown ? A : never;

export class TidelineService extends ServiceBase {
  // Resources
  getConfigResource() { return getConfigResource(this); }
  getActiveProjectsResource() { return getActiveProjectsResource(this); }

  // Today & events
  getToday(...args: Rest<typeof getToday>) { return getToday(this, ...args); }
  setTodayFocus(...args: Rest<typeof setTodayFocus>) { return setTodayFocus(this, ...args); }
  logTodayEffort(...args: Rest<typeof logTodayEffort>) { return logTodayEffort(this, ...args); }
  updateTodayCheckin(...args: Rest<typeof updateTodayCheckin>) { return updateTodayCheckin(this, ...args); }
  listEvents(...args: Rest<typeof listEvents>) { return listEvents(this, ...args); }
  upsertEvent(...args: Rest<typeof upsertEvent>) { return upsertEvent(this, ...args); }

  // Tasks
  listTasks(...args: Rest<typeof listTasks>) { return listTasks(this, ...args); }
  getTask(...args: Rest<typeof getTask>) { return getTask(this, ...args); }
  createTask(...args: Rest<typeof createTask>) { return createTask(this, ...args); }
  updateTask(...args: Rest<typeof updateTask>) { return updateTask(this, ...args); }
  completeTask(...args: Rest<typeof completeTask>) { return completeTask(this, ...args); }

  // Projects & goals
  listProjects(...args: Rest<typeof listProjects>) { return listProjects(this, ...args); }
  getProject(...args: Rest<typeof getProject>) { return getProject(this, ...args); }
  createProject(...args: Rest<typeof createProject>) { return createProject(this, ...args); }
  updateProject(...args: Rest<typeof updateProject>) { return updateProject(this, ...args); }
  listGoals(...args: Rest<typeof listGoals>) { return listGoals(this, ...args); }
  upsertGoal(...args: Rest<typeof upsertGoal>) { return upsertGoal(this, ...args); }

  // Ideas
  listIdeas(...args: Rest<typeof listIdeas>) { return listIdeas(this, ...args); }
  upsertIdea(...args: Rest<typeof upsertIdea>) { return upsertIdea(this, ...args); }
  convertIdea(...args: Rest<typeof convertIdea>) { return convertIdea(this, ...args); }

  // Literature & books
  listLibrary(...args: Rest<typeof listLibrary>) { return listLibrary(this, ...args); }
  getLibraryItem(...args: Rest<typeof getLibraryItem>) { return getLibraryItem(this, ...args); }
  updateLibraryItem(...args: Rest<typeof updateLibraryItem>) { return updateLibraryItem(this, ...args); }

  // Reviews (read-only)
  getReview(...args: Rest<typeof getReview>) { return getReview(this, ...args); }
}

export function extractFrontmatterSafe(raw: string): Frontmatter {
  return parseFrontmatterObject(raw);
}
