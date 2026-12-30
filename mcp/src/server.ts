import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {TidelineMcpError} from './config.ts';
import type {McpOptions} from './config.ts';
import type {FsHooks} from './fs-vault.ts';
import {VaultManager} from './fs-vault.ts';
import {TidelineService} from './service.ts';
import {CONCLUSION_MAX, LIBRARY_STAGES, NOTES_MAX, READ_LIMIT} from './service/library.ts';

const DATE_SCHEMA = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const TIME_SCHEMA = z.string().regex(/^\d{2}:\d{2}$/, 'Expected HH:MM');
const SHORT_STR = z.string().min(1).max(200);
const BODY_STR = z.string().max(100_000);
const PRIORITY_ENUM = z.enum(['highest', 'high', 'medium', 'low', 'lowest']);
const REMIND_ENUM = z.enum(['0', '5m', '30m', '1h', '1d']);
const PROJECT_STATUS_ENUM = z.enum(['active', 'planned', 'paused', 'completed', 'archived']);
const MILESTONE_STATE_ENUM = z.enum(['open', 'in_progress', 'done']);
const GOAL_STATUS_ENUM = z.enum(['active', 'paused', 'done']);
const IDEA_STAGE_ENUM = z.enum(['seed', 'growing', 'ready', 'adopted', 'parked']);
const LIBRARY_KIND_ENUM = z.enum(['literature', 'book']);
const LIBRARY_STAGE_ENUM = z.enum(LIBRARY_STAGES);
const LIBRARY_ID = SHORT_STR.describe('Relative path (文献/示例.md, 书籍/示例.md), file name, exact title or citekey.');
const ON_CONFLICT_ENUM = z.enum(['suffix', 'return_existing']);
const STAMP_SCHEMA = z.string().regex(/^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?$/, 'Expected YYYY-MM-DD, YYYY-MM-DD HH:MM or YYYY-MM-DD HH:MM:SS');
const QUARTER_SCHEMA = z.string().regex(/^\d{4}-Q[1-4]$/, 'Expected YYYY-Q1 .. YYYY-Q4');

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_IDEMPOTENT_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_NON_IDEMPOTENT_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

function jsonResult(payload: unknown) {
  return {
    content: [{type: 'text' as const, text: JSON.stringify(payload, null, 2)}],
  };
}

function errorResult(err: unknown) {
  const payload =
    err instanceof TidelineMcpError
      ? {
          error: true,
          code: err.code,
          message: err.message,
          ...(err.details ? {details: err.details} : {}),
        }
      : {
          error: true,
          code: 'IO_ERROR',
          message: err instanceof Error ? err.message : String(err),
        };
  return {
    isError: true,
    content: [{type: 'text' as const, text: JSON.stringify(payload, null, 2)}],
  };
}

async function runTool<T>(fn: () => Promise<T>) {
  try {
    return jsonResult(await fn());
  } catch (err) {
    return errorResult(err);
  }
}

const LINK_PATCH_SCHEMA = z.union([
  z.array(SHORT_STR).max(200),
  z.object({
    add: z.array(SHORT_STR).max(100).optional(),
    remove: z.array(SHORT_STR).max(100).optional(),
  }),
]);

const MILESTONE_INPUT_SCHEMA = z.object({
  title: z.string().min(1).max(200),
  state: MILESTONE_STATE_ENUM.optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

const MILESTONE_OP_SCHEMA = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add'),
    title: z.string().min(1).max(200),
    state: MILESTONE_STATE_ENUM.optional(),
    extra: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    op: z.literal('set_state'),
    title: z.string().min(1).max(200).optional(),
    index: z.number().int().min(0).max(500).optional(),
    state: MILESTONE_STATE_ENUM,
  }),
  z.object({
    op: z.literal('rename'),
    title: z.string().min(1).max(200).optional(),
    index: z.number().int().min(0).max(500).optional(),
    new_title: z.string().min(1).max(200),
  }),
  z.object({
    op: z.literal('remove'),
    title: z.string().min(1).max(200).optional(),
    index: z.number().int().min(0).max(500).optional(),
  }),
]);

export function createTidelineMcpServer(options: McpOptions, hooks: FsHooks = {}) {
  const vault = new VaultManager(options, hooks);
  const service = new TidelineService(vault);

  const server = new McpServer({
    name: 'tideline-mcp',
    version: '0.1.0',
  });

  // =========================================================================
  // 3 READ-ONLY RESOURCES
  // =========================================================================

  server.registerResource(
    'today',
    'tideline://today',
    {
      title: 'Today Overview',
      description: 'Structured summary of today in Tideline (focus, overdue, tasks, manual events, and policy-filtered diary fields).',
      mimeType: 'application/json',
    },
    async uri => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(await service.getToday(), null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    'config',
    'tideline://config',
    {
      title: 'Tideline Configuration & Policy',
      description: 'Lists, habits, daily questions, areas, idea tags, and active read/write policy summary from 潮线/配置.md.',
      mimeType: 'application/json',
    },
    async uri => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(await service.getConfigResource(), null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    'active-projects',
    'tideline://projects/active',
    {
      title: 'Active Projects Summary',
      description: 'Active, planned, and paused projects with milestone progress and task counts (never reads 人物/).',
      mimeType: 'application/json',
    },
    async uri => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(await service.getActiveProjectsResource(), null, 2),
        },
      ],
    }),
  );

  // =========================================================================
  // 11 READ-ONLY TOOLS (always registered)
  // =========================================================================

  server.registerTool(
    'get_today',
    {
      title: 'Get Today Overview',
      description:
        'Return today focus, overdue tasks, other tasks scheduled for the date, completed trail, manual events from 潮线/日程.md, and structured diary fields if 日记/ is explicitly allowed (never returns freeform diary prose).',
      inputSchema: {
        date: DATE_SCHEMA.optional().describe('Target date (YYYY-MM-DD); defaults to today.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.getToday(args)),
  );

  server.registerTool(
    'list_events',
    {
      title: 'List Manual Events',
      description: 'List manual calendar events stored in 潮线/日程.md within an optional date range.',
      inputSchema: {
        from: DATE_SCHEMA.optional().describe('Start date inclusive (YYYY-MM-DD).'),
        to: DATE_SCHEMA.optional().describe('End date inclusive (YYYY-MM-DD).'),
      },
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.listEvents(args)),
  );

  server.registerTool(
    'list_tasks',
    {
      title: 'List Tasks',
      description: 'Query and filter tasks in 任务/ with Tideline-consistent grouping and sorting.',
      inputSchema: {
        view: z.enum(['today', 'overdue', 'inbox', 'next_7d', 'all', 'done']).optional(),
        status: z.enum(['open', 'in_progress', 'done', 'cancelled']).optional(),
        project: SHORT_STR.optional(),
        list: SHORT_STR.optional(),
        tag: SHORT_STR.optional(),
        person: SHORT_STR.optional(),
        priority: PRIORITY_ENUM.optional(),
        scheduled_from: DATE_SCHEMA.optional(),
        scheduled_to: DATE_SCHEMA.optional(),
        query: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(500).optional(),
        date: DATE_SCHEMA.optional().describe('Reference date for relative views (defaults to today).'),
      },
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.listTasks(args)),
  );

  server.registerTool(
    'get_task',
    {
      title: 'Get Task Detail',
      description: 'Get full frontmatter, subtasks, checklist statistics, and Markdown body of a single task.',
      inputSchema: {
        id: SHORT_STR.describe('Task relative path (e.g. 任务/示例.md) or exact title.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.getTask(args)),
  );

  server.registerTool(
    'list_projects',
    {
      title: 'List Projects',
      description: 'List projects in 项目/ with milestone progress and task counts (never reads 人物/).',
      inputSchema: {
        status: PROJECT_STATUS_ENUM.optional(),
        goal: SHORT_STR.optional(),
        query: z.string().max(200).optional(),
      },
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.listProjects(args)),
  );

  server.registerTool(
    'get_project',
    {
      title: 'Get Project Detail',
      description: 'Get full attributes, milestones, task counts, and description of a project (never reads 人物/).',
      inputSchema: {
        id: SHORT_STR.describe('Project relative path (e.g. 项目/示例.md) or exact title.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.getProject(args)),
  );

  server.registerTool(
    'list_goals',
    {
      title: 'List Goals',
      description:
        'List goals in 目标/ with weekly planned hours and spent hours aggregated from this week diary effort entries (redacted if 日记/ is not allowed).',
      inputSchema: {
        date: DATE_SCHEMA.optional().describe('Reference date (YYYY-MM-DD) used to determine the Monday-Sunday week.'),
        id: SHORT_STR.optional().describe('Only this goal (relative path such as 目标/示例.md, file name or exact title).'),
        status: GOAL_STATUS_ENUM.optional().describe('Only goals with this status.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.listGoals(args)),
  );

  server.registerTool(
    'list_ideas',
    {
      title: 'List Ideas',
      description:
        'List ideas in 想法/ with metadata and a 160-character body summary (never the full body), filtered by stage, review flag, tag, source, linked project or text query. Pass id to get one idea with its full body. Notes protected by ai.askRead are never listed and are refused by id.',
      inputSchema: z
        .object({
          id: SHORT_STR.optional().describe('Return this idea in full (relative path, file name or exact title); other filters are ignored.'),
          stage: IDEA_STAGE_ENUM.optional(),
          review: z.boolean().optional(),
          tag: SHORT_STR.optional().describe('Tag with or without a leading #.'),
          source: SHORT_STR.optional().describe('Source name (a [[link]] or plain text).'),
          project: SHORT_STR.optional().describe('Only ideas linked from this project (title or path).'),
          query: z.string().max(200).optional(),
          limit: z.number().int().min(1).max(500).optional(),
        })
        .strict(),
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.listIdeas(args)),
  );

  server.registerTool(
    'list_library',
    {
      title: 'List Literature and Books',
      description:
        'List literature (文献/ and the Zotero folders) and books (书籍/), newest first: metadata, linked projects, length of the note (total_chars) and up to 160 characters of its opening conclusion. Never returns body text; use get_library_item to read. Notes protected by ai.askRead are not listed.',
      inputSchema: z
        .object({
          kind: z.enum(['literature', 'book', 'all']).optional().describe('Defaults to all.'),
          stage: LIBRARY_STAGE_ENUM.optional().describe('Literature: inbox, skimmed, to-deep, deep-done, dropped. Books: want, reading, done.'),
          project: SHORT_STR.optional().describe('Only items linked to this project (file name or path).'),
          keyword: SHORT_STR.optional().describe('Exact keyword, case-insensitive.'),
          favorite: z.boolean().optional(),
          query: z.string().max(200).optional().describe('Text to find in title, authors, keywords, citekey or conclusion.'),
          limit: z.number().int().min(1).max(500).optional().describe('Defaults to 100.'),
        })
        .strict(),
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.listLibrary(args)),
  );

  server.registerTool(
    'get_library_item',
    {
      title: 'Read a Literature or Book Note',
      description:
        `Read one literature or book note, at most ${READ_LIMIT} characters per call. By default: metadata, the opening conclusion, ## 笔记 (shortened when long) and an outline of the second-level headings with their offset and length. To read text such as ## 摘要, ## 要点, ## 摘录 or a chapter, pass section (heading text) and/or offset and limit; without section, offset counts from the start of the body. When truncated is true, continue from next_offset.`,
      inputSchema: z
        .object({
          id: LIBRARY_ID,
          kind: LIBRARY_KIND_ENUM.optional().describe('Only needed when a book and a literature note share a name.'),
          section: SHORT_STR.optional().describe('Heading text without the #s, e.g. 摘要.'),
          offset: z.number().int().min(0).optional().describe('Characters to skip.'),
          limit: z.number().int().min(1).max(READ_LIMIT).optional().describe(`Defaults to ${READ_LIMIT}, which is also the maximum.`),
        })
        .strict(),
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.getLibraryItem(args)),
  );

  server.registerTool(
    'get_review',
    {
      title: 'Get Weekly or Quarterly Review',
      description:
        'Read-only review. period "week": Monday-Sunday tasks completed, 12-week completion trend, goal weekly plans, and per-day diary fields (habits, score average, effort, achievements, gratitude, quote) only for days whose 日记/ note ai.askRead allows; refused days are marked redacted_by_policy and never contribute to totals. period "quarter": 潮线/季度/YYYY-Qn.md (wheel, harvest, directions, experiments, metrics, tasks, hours, time and the lead text); exists=false when the note is missing. There is no tool that writes quarter reviews.',
      inputSchema: z
        .object({
          period: z.enum(['week', 'quarter']),
          date: DATE_SCHEMA.optional().describe('Reference date (YYYY-MM-DD); defaults to today. For quarter it picks the quarter when quarter is omitted.'),
          quarter: QUARTER_SCHEMA.optional().describe('Quarter (YYYY-Qn); only with period "quarter".'),
        })
        .strict(),
      annotations: READ_ANNOTATIONS,
    },
    args => runTool(() => service.getReview(args)),
  );

  // =========================================================================
  // 13 WRITE TOOLS (registered only when --read-only is false)
  // =========================================================================

  if (!options.readOnly) {
    server.registerTool(
      'set_today_focus',
      {
        title: 'Set Today Focus',
        description: 'Set or clear a task focus slot (1, 2, 3, or null), optionally scheduling it for today.',
        inputSchema: {
          id: SHORT_STR.describe('Task relative path or exact title.'),
          focus: z.union([z.literal(1), z.literal(2), z.literal(3), z.null()]),
          schedule_today: z.boolean().optional().describe('When setting focus 1-3, also set scheduled to today (default true).'),
          date: DATE_SCHEMA.optional().describe('Reference date for schedule_today (defaults to today).'),
        },
        annotations: WRITE_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.setTodayFocus(args)),
    );

    server.registerTool(
      'log_today_effort',
      {
        title: 'Log Today Effort',
        description:
          'Log effort hours (0-24; 0 removes entry) into 日记/YYYY-MM-DD.md frontmatter effort map. Requires 日记/ allowed and not in ai.noWrite; preserves freeform diary prose verbatim.',
        inputSchema: {
          name: z.string().min(1).max(80),
          hours: z.number().min(0).max(24),
          date: DATE_SCHEMA.optional(),
        },
        annotations: WRITE_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.logTodayEffort(args)),
    );

    server.registerTool(
      'update_today_checkin',
      {
        title: 'Update Today Check-in',
        description:
          'Update structured diary fields (habits, scores, highlight, quote) or append a bullet to ## 随手记 / ## 成就 / ## 感恩 in 日记/YYYY-MM-DD.md. Preserves freeform diary prose verbatim.',
        inputSchema: {
          date: DATE_SCHEMA.optional(),
          habit: z
            .object({
              id: z.string().min(1).max(80),
              value: z.boolean().nullable(),
            })
            .optional(),
          score: z
            .object({
              id: z.string().min(1).max(80),
              value: z.number().min(1).max(10).nullable(),
            })
            .optional(),
          highlight: z.string().max(500).nullable().optional(),
          quote: z.string().max(500).nullable().optional(),
          append_note: z
            .object({
              section: z.enum(['随手记', '成就', '感恩']),
              text: z.string().max(2000).refine(s => s.trim().length > 0, 'Note text must not be blank'),
              time: TIME_SCHEMA.optional(),
            })
            .optional(),
        },
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.updateTodayCheckin(args)),
    );

    server.registerTool(
      'upsert_event',
      {
        title: 'Upsert Manual Event',
        description: 'Insert or update a manual calendar event in 潮线/日程.md while preserving YAML formatting.',
        inputSchema: {
          date: DATE_SCHEMA,
          title: SHORT_STR,
          time: TIME_SCHEMA.optional(),
          description: z.string().max(2000).optional(),
          match_title: SHORT_STR.optional().describe('Existing event title on that date to update.'),
        },
        annotations: WRITE_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.upsertEvent(args)),
    );

    server.registerTool(
      'create_task',
      {
        title: 'Create Task',
        description: 'Create a new task note in 任务/ with optional Tideline quick_input parsing and conflict policy.',
        inputSchema: {
          title: SHORT_STR.optional(),
          quick_input: z.string().min(1).max(500).optional(),
          scheduled: DATE_SCHEMA.optional(),
          time: TIME_SCHEMA.optional(),
          remind: REMIND_ENUM.optional(),
          priority: PRIORITY_ENUM.optional(),
          project: SHORT_STR.optional(),
          list: SHORT_STR.optional(),
          people: z.array(SHORT_STR).max(50).optional(),
          tags: z.array(SHORT_STR).max(50).optional(),
          repeat: z.string().min(1).max(80).optional(),
          parent: SHORT_STR.optional(),
          focus: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
          pinned: z.boolean().optional(),
          order: z.number().finite().optional(),
          markdown: BODY_STR.optional(),
          on_conflict: z.enum(['suffix', 'return_existing']).optional(),
          date: DATE_SCHEMA.optional(),
        },
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.createTask(args)),
    );

    server.registerTool(
      'update_task',
      {
        title: 'Update Task',
        description:
          'Apply an incremental patch to a task in 任务/ without renaming the file. Use complete_task to mark a task done.',
        inputSchema: {
          id: SHORT_STR,
          scheduled: DATE_SCHEMA.nullable().optional(),
          defer_days: z.number().int().min(-365).max(365).optional(),
          status: z.enum(['open', 'in_progress', 'cancelled', 'done']).optional(),
          priority: PRIORITY_ENUM.optional(),
          focus: z.union([z.literal(1), z.literal(2), z.literal(3), z.null()]).optional(),
          pinned: z.boolean().optional(),
          order: z.number().finite().nullable().optional(),
          project: SHORT_STR.nullable().optional(),
          list: SHORT_STR.nullable().optional(),
          people: z.array(SHORT_STR).max(50).optional(),
          tags: z.array(SHORT_STR).max(50).optional(),
          repeat: z.string().min(1).max(80).nullable().optional(),
          time: TIME_SCHEMA.nullable().optional(),
          remind: REMIND_ENUM.nullable().optional(),
          markdown: BODY_STR.optional(),
          add_comment: z.string().min(1).max(2000).optional(),
          date: DATE_SCHEMA.optional(),
        },
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.updateTask(args)),
    );

    server.registerTool(
      'complete_task',
      {
        title: 'Complete Task',
        description:
          'Complete a task using Tideline semantics: recurring tasks create a completion record and advance scheduled date while clearing checkboxes; normal tasks mark done and complete open subtasks.',
        inputSchema: {
          id: SHORT_STR,
          date: DATE_SCHEMA.optional().describe('Completion date (YYYY-MM-DD); defaults to today.'),
        },
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.completeTask(args)),
    );

    server.registerTool(
      'create_project',
      {
        title: 'Create Project',
        description: 'Create a new project note in 项目/ with milestones and optional conflict handling.',
        inputSchema: {
          title: SHORT_STR,
          status: PROJECT_STATUS_ENUM.optional(),
          due: DATE_SCHEMA.optional(),
          resume: DATE_SCHEMA.optional(),
          description: BODY_STR.optional(),
          goals: z.array(SHORT_STR).max(50).optional(),
          people: z.array(SHORT_STR).max(50).optional(),
          milestones: z.array(MILESTONE_INPUT_SCHEMA).max(200).optional(),
          on_conflict: z.enum(['suffix', 'return_existing']).optional(),
          date: DATE_SCHEMA.optional(),
        },
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.createProject(args)),
    );

    server.registerTool(
      'update_project',
      {
        title: 'Update Project',
        description:
          'Update a project in 项目/ without renaming its file, preserving milestone extra fields, unresolved links, Zotero [[citekey]] links, bidirectional literature links, and one-way idea links.',
        inputSchema: {
          id: SHORT_STR,
          status: PROJECT_STATUS_ENUM.optional(),
          due: DATE_SCHEMA.nullable().optional(),
          resume: DATE_SCHEMA.nullable().optional(),
          completed: DATE_SCHEMA.nullable().optional(),
          description: BODY_STR.optional(),
          milestones: z.array(MILESTONE_INPUT_SCHEMA).max(200).optional(),
          milestones_ops: z.array(MILESTONE_OP_SCHEMA).max(100).optional(),
          goals: z.array(SHORT_STR).max(50).optional(),
          people: z.array(SHORT_STR).max(50).optional(),
          ideas: LINK_PATCH_SCHEMA.optional(),
          literature: LINK_PATCH_SCHEMA.optional(),
          date: DATE_SCHEMA.optional(),
        },
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.updateProject(args)),
    );

    server.registerTool(
      'upsert_goal',
      {
        title: 'Create or Update Goal',
        description:
          'Create a goal in 目标/ (title) or update one (id). Writes only planned (0-168 weekly hours, 2 decimals), status (active / paused / done), resume, due and completed, with the plugin\'s status rules: active clears status, resume and completed; paused clears completed; done clears resume and fills completed with today when empty. Other frontmatter keys and the note body are never changed (body/markdown are rejected). projects.add / projects.remove edit only the goals list of the named 项目/ notes, keeping other links as written; all files are checked before any is written.',
        inputSchema: z
          .object({
            id: SHORT_STR.optional().describe('Existing goal: relative path, file name or exact title.'),
            title: SHORT_STR.optional().describe('New goal title (file name).'),
            on_conflict: ON_CONFLICT_ENUM.optional().describe('When creating and the file exists: suffix (default, adds " 2") or return_existing.'),
            planned: z.number().min(0).max(168).optional(),
            status: GOAL_STATUS_ENUM.optional(),
            resume: DATE_SCHEMA.nullable().optional(),
            due: DATE_SCHEMA.nullable().optional(),
            completed: DATE_SCHEMA.nullable().optional(),
            projects: z
              .object({
                add: z.array(SHORT_STR).max(50).optional(),
                remove: z.array(SHORT_STR).max(50).optional(),
              })
              .strict()
              .optional(),
            date: DATE_SCHEMA.optional().describe('Reference date for an automatic completed date (defaults to today).'),
          })
          .strict(),
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.upsertGoal(args)),
    );

    server.registerTool(
      'upsert_idea',
      {
        title: 'Create or Update Idea',
        description:
          'Create an idea in 想法/ (title) or update one (id): stage, review (false removes it), tags (leading # removed, de-duplicated), source (a project or goal name becomes [[name]]; null removes it; omitted keeps it as written), created. The body is only written with body_mode "replace" or "append" (default "keep" leaves it byte-for-byte); passing body while body_mode is "keep" is an error. To create an idea with text, pass body with body_mode "replace".',
        inputSchema: z
          .object({
            id: SHORT_STR.optional().describe('Existing idea: relative path, file name or exact title.'),
            title: SHORT_STR.optional().describe('New idea title (file name).'),
            on_conflict: ON_CONFLICT_ENUM.optional(),
            stage: IDEA_STAGE_ENUM.optional().describe('Defaults to seed for a new idea.'),
            review: z.boolean().optional(),
            tags: z.array(SHORT_STR).max(50).optional(),
            source: z.string().max(500).nullable().optional(),
            created: STAMP_SCHEMA.optional().describe('Defaults to today for a new idea.'),
            body: BODY_STR.optional(),
            body_mode: z.enum(['keep', 'append', 'replace']).optional(),
            date: DATE_SCHEMA.optional().describe('Reference date for a default created value (defaults to today).'),
          })
          .strict(),
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.upsertIdea(args)),
    );

    server.registerTool(
      'convert_idea',
      {
        title: 'Convert Idea to Task or Project',
        description:
          'Turn an idea into a task (任务/, status open, priority medium, inbox unless scheduled/project/list are given, body = idea body, no back link) or a project (项目/, status planned, ideas: [[idea]], empty body unless description is given), and set only the idea\'s stage to adopted. Both files are checked before either is written. An idea that is already adopted is refused.',
        inputSchema: z
          .object({
            id: SHORT_STR.describe('Idea: relative path, file name or exact title.'),
            target: z.enum(['task', 'project']),
            scheduled: DATE_SCHEMA.optional(),
            project: SHORT_STR.optional(),
            list: SHORT_STR.optional(),
            priority: PRIORITY_ENUM.optional(),
            description: BODY_STR.optional(),
          })
          .strict(),
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.convertIdea(args)),
    );

    server.registerTool(
      'update_library_item',
      {
        title: 'Update a Literature or Book Note',
        description:
          'Update parts of an existing literature or book note; it cannot create, rename or rewrite a whole note. Properties: stage, read, started, favorite, progress, keywords (whole list); moving to deep-done or done fills an empty read date. projects.add / projects.remove edit single links: literature is linked in both notes, a book only in its own note. conclusion is the first paragraph of the note and notes is the text under ## 笔记; both are appended to by default, pass conclusion_mode / notes_mode "replace" to overwrite. In a Zotero note the imported properties, abstract, annotations and other template text are never changed. All files are checked before any is written.',
        inputSchema: z
          .object({
            id: LIBRARY_ID,
            kind: LIBRARY_KIND_ENUM.optional().describe('Only needed when a book and a literature note share a name.'),
            stage: LIBRARY_STAGE_ENUM.optional().describe('Literature: inbox, skimmed, to-deep, deep-done, dropped. Books: want, reading, done.'),
            read: DATE_SCHEMA.nullable().optional().describe('Date it was finished; null clears it.'),
            started: DATE_SCHEMA.nullable().optional(),
            favorite: z.boolean().optional(),
            progress: z.number().min(0).max(100).nullable().optional(),
            keywords: z.array(SHORT_STR).max(50).optional(),
            projects: z
              .object({
                add: z.array(SHORT_STR).max(50).optional(),
                remove: z.array(SHORT_STR).max(50).optional(),
              })
              .strict()
              .optional(),
            conclusion: z.string().min(1).max(CONCLUSION_MAX).optional().describe('One paragraph, no headings.'),
            conclusion_mode: z.enum(['append', 'replace']).optional().describe('append (default) adds a line to the existing conclusion.'),
            notes: z.string().min(1).max(NOTES_MAX).optional().describe('Markdown for ## 笔记; headings must be ### or lower.'),
            notes_mode: z.enum(['append', 'replace']).optional().describe('append (default) adds a paragraph at the end of the section.'),
            date: DATE_SCHEMA.optional().describe('Reference date for an automatic read date (defaults to today).'),
          })
          .strict(),
        annotations: WRITE_NON_IDEMPOTENT_ANNOTATIONS,
      },
      args => runTool(() => service.updateLibraryItem(args)),
    );
  }

  return {server, vault, service};
}
