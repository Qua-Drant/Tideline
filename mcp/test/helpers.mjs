import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SENTINELS = {
  diaryFreeform1: 'SECRET_FREEFORM_PARAGRAPH_DO_NOT_LEAK',
  diaryFreeform2: 'SECRET_DIARY_LINE_2_PRIVATE',
  diaryTrailing: 'TRAILING_FREEFORM_SECRET_999',
  personSecret: 'SECRET_PERSON_RECORD_DO_NOT_LEAK',
  lifeSecret: 'SECRET_LIFE_NOTE_DO_NOT_LEAK',
  archiveSecret: 'SECRET_ARCHIVE_DO_NOT_LEAK',
  obsidianSecret: 'SECRET_OBSIDIAN_PLUGIN_TOKEN',
  gitSecret: 'SECRET_GIT_REF_DO_NOT_LEAK',
  trashSecret: 'SECRET_TRASH_DO_NOT_LEAK',
};

export function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function writeVaultFile(vaultDir, relPath, content) {
  const abs = path.join(vaultDir, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(abs), {recursive: true});
  fs.writeFileSync(abs, content, 'utf8');
  return abs;
}

export function readVaultFile(vaultDir, relPath) {
  const abs = path.join(vaultDir, ...relPath.split('/'));
  return fs.readFileSync(abs, 'utf8');
}

export function createRichTempVault(prefix = 'tideline-mcp-test-') {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const vaultDir = path.join(sandbox, 'vault');
  const undoDir = path.join(sandbox, 'undo');
  const outsideDir = path.join(sandbox, 'outside');
  fs.mkdirSync(vaultDir, {recursive: true});
  fs.mkdirSync(undoDir, {recursive: true});
  fs.mkdirSync(outsideDir, {recursive: true});

  fs.writeFileSync(path.join(outsideDir, 'external-secret.md'), 'OUTSIDE_VAULT_SECRET_DATA\n', 'utf8');

  // Config note
  writeVaultFile(
    vaultDir,
    '潮线/配置.md',
    [
      '---',
      'effortScaleHours: 4',
      'habits:',
      '  - id: h1',
      '    name: 晨间散步',
      '  - id: h2',
      '    name: 晚间阅读',
      'questions:',
      '  - id: q1',
      '    title: 今日专注度',
      'lists:',
      '  - title: 工作',
      '    archived: false',
      '  - title: 研究',
      '    archived: false',
      'areas:',
      '  - id: research',
      '    title: 研究',
      'ideaTags:',
      '  - 方法',
      '  - 工具',
      'ai:',
      '  askRead:',
      '    - 日记/',
      '    - 人物/',
      '    - 笔记与生活/',
      '    - 归档/',
      '  noWrite:',
      '    - .obsidian/',
      '    - 潮线/配置.md',
      '  autoWrite: []',
      '---',
      '配置说明正文。',
      '',
    ].join('\n'),
  );

  // Manual calendar (CRLF + hand-written comment)
  writeVaultFile(
    vaultDir,
    '潮线/日程.md',
    [
      '---',
      '# 手写日程注释必须保留',
      'events:',
      "  - date: '2026-10-29'",
      "    time: '09:30'",
      '    title: 组会',
      '    description: 讨论实验进度',
      '---',
      '日程说明正文。',
      '',
    ].join('\r\n'),
  );

  // Diary with CRLF, YAML comments, quotes, unrelated key, allowed sections, and PRIVATE freeform prose
  writeVaultFile(
    vaultDir,
    '日记/2026-10-29.md',
    [
      '---',
      '# 日记顶部注释必须保留',
      "mood: '平静' # 保留无关字段与行内注释",
      'effort:',
      '  实验设计: 1.5',
      'habits:',
      '  h1: true',
      'scores:',
      '  q1: 8',
      "highlight: '旧高光'",
      'quote: "旧金句"',
      '---',
      '## 随手记',
      '- 09:00 晨间记录',
      '',
      '## 私有日记',
      SENTINELS.diaryFreeform1,
      '',
      SENTINELS.diaryFreeform2,
      '',
      '## 成就',
      '- 跑通基线',
      '',
      '## 感恩',
      '- 感谢队友',
      '',
      SENTINELS.diaryTrailing,
      '',
    ].join('\r\n'),
  );

  // Person note (must NEVER be read by list_projects/get_project or any MVP tool)
  writeVaultFile(
    vaultDir,
    '人物/张三.md',
    [
      '---',
      'initial: 张',
      'cadence: 14',
      '---',
      '## 记录',
      `- 2026-10-20 ${SENTINELS.personSecret}`,
      '',
    ].join('\n'),
  );

  // Non-MVP & system directories with sentinel secrets
  writeVaultFile(vaultDir, '笔记与生活/私密随笔.md', `---\ntitle: 私密\n---\n${SENTINELS.lifeSecret}\n`);
  writeVaultFile(vaultDir, '归档/旧账单.md', `---\ntitle: 归档\n---\n${SENTINELS.archiveSecret}\n`);
  writeVaultFile(vaultDir, '.obsidian/app.json', JSON.stringify({secret: SENTINELS.obsidianSecret}));
  writeVaultFile(vaultDir, '.git/HEAD', `${SENTINELS.gitSecret}\n`);
  writeVaultFile(vaultDir, '.trash/deleted.md', `${SENTINELS.trashSecret}\n`);

  // Goal
  writeVaultFile(
    vaultDir,
    '目标/年度研究目标.md',
    ['---', 'planned: 10', 'due: 2026-12-31', '---', '年度目标说明。', ''].join('\n'),
  );

  // Ideas (source must NEVER be altered by update_project)
  writeVaultFile(
    vaultDir,
    '想法/想法一.md',
    ['---', 'stage: seed', 'source: "[[原始来源不可改]]"', '---', '想法一正文。', ''].join('\n'),
  );
  writeVaultFile(
    vaultDir,
    '想法/想法二.md',
    ['---', 'stage: growing', 'source: "[[保持原样]]"', '---', '想法二正文。', ''].join('\n'),
  );

  // Literature (regular + Zotero) with unresolved links
  writeVaultFile(
    vaultDir,
    '文献/普通文献.md',
    [
      '---',
      '# 文献注释保留',
      'stage: skimmed',
      'projects:',
      '  - "[[实验设计]]"',
      '  - "[[不存在的项目]]"',
      '---',
      '普通文献结论。',
      '',
    ].join('\r\n'),
  );
  writeVaultFile(
    vaultDir,
    '文献/文献二.md',
    [
      '---',
      'stage: inbox',
      'projects:',
      '  - "[[保留外部项目]]"',
      '---',
      '文献二结论。',
      '',
    ].join('\n'),
  );
  writeVaultFile(
    vaultDir,
    'Zotero/smith2024.md',
    [
      '---',
      'title: "Deep Sea Navigation"',
      'citekey: smith2024',
      'stage: inbox',
      'projects:',
      '  - "[[保留未知项目]]"',
      '---',
      'Zotero literature body.',
      '',
    ].join('\n'),
  );

  // Project with comments, CRLF, milestone extra fields, unresolved links & plain text
  writeVaultFile(
    vaultDir,
    '项目/实验设计.md',
    [
      '---',
      '# 项目顶部注释保留',
      'status: active',
      "due: '2026-12-01'",
      'goals:',
      '  - "[[年度研究目标]]"',
      'people:',
      '  - "[[张三]]"',
      'ideas:',
      '  - "[[想法一]]"',
      '  - "[[已删掉的想法]]"',
      '  - 纯文本想法备忘',
      'literature:',
      '  - "[[普通文献]]"',
      '  - "[[未解析文献]]"',
      '  - 纯文本书目',
      'milestones:',
      '  - title: 立项',
      '    state: done',
      "    date: '2026-10-01'",
      '    note: 手写备注',
      '  - title: 写初稿',
      '    state: in_progress',
      '    note: 保留额外字段',
      '---',
      '实验设计项目说明第一段。',
      '',
    ].join('\r\n'),
  );

  // Tasks: main task (CRLF + comments + quotes + checklist), subtask, overdue task, recurring task
  writeVaultFile(
    vaultDir,
    '任务/主任务.md',
    [
      '---',
      '# 任务顶部注释保留',
      'status: open',
      "scheduled: '2026-10-29'",
      'focus: 1',
      'priority: high',
      "project: '[[实验设计]]'",
      'list: 研究',
      'people:',
      '  - "[[张三]]"',
      'tags:',
      '  - 核心',
      '---',
      '主任务说明段落。',
      '',
      '- [x] 已完成步骤',
      '- [ ] 待完成步骤',
      '',
    ].join('\r\n'),
  );
  writeVaultFile(
    vaultDir,
    '任务/子任务A.md',
    ['---', 'status: open', 'parent: "[[主任务]]"', 'priority: medium', '---', '子任务说明。', ''].join('\n'),
  );
  writeVaultFile(
    vaultDir,
    '任务/逾期任务.md',
    ['---', 'status: open', 'scheduled: 2026-10-25', 'priority: highest', 'list: 工作', '---', '逾期任务说明。', ''].join('\n'),
  );
  writeVaultFile(
    vaultDir,
    '任务/重复任务.md',
    [
      '---',
      'status: open',
      'scheduled: 2026-10-29',
      'repeat: 每天',
      'priority: medium',
      'people:',
      '  - "[[张三]]"',
      '---',
      '- [x] 检查仪器',
      '- [ ] 记录日志',
      '',
    ].join('\n'),
  );

  const cleanup = () => {
    fs.rmSync(sandbox, {recursive: true, force: true});
  };

  return {sandbox, vaultDir, undoDir, outsideDir, cleanup};
}

export function findTmpFiles(dir) {
  const hits = [];
  const walk = cur => {
    for (const entry of fs.readdirSync(cur, {withFileTypes: true})) {
      const full = path.join(cur, entry.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(full);
      else if (/\.tmp(\.|$)/i.test(entry.name)) hits.push(full);
    }
  };
  walk(dir);
  return hits;
}
