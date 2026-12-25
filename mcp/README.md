# Tideline MCP Server (`stdio`)

面向通用 MCP 客户端的独立本地无头（headless）`stdio` MCP Server，直接读写 Tideline Obsidian 仓库里的纯 Markdown 笔记。无需打开 Obsidian 桌面端即可运行，不引入任何插件本体运行期依赖，不影响 Obsidian 社区插件打包与预检。

> 所有工具仅面向 Tideline 约定业务目录，不包含通用文件读写工具，不执行物理删除或重命名笔记文件名。

## 构建与测试

需要 Node.js 20+（直接运行纯 Node 测试加载 TypeScript 源码需 Node.js 22.18+ / 24）。

```sh
npm --prefix mcp ci
npm --prefix mcp run typecheck
npm --prefix mcp run build
npm --prefix mcp test
```

构建产物为独立单文件 ESM：`mcp/dist/tideline-mcp.mjs`（所有运行期依赖已打包进单文件），可从**任意工作目录**直接启动：

```sh
node /absolute/path/to/Tideline/mcp/dist/tideline-mcp.mjs --vault /path/to/your-vault
```

## CLI 参数与环境变量

| 参数 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `--vault <path>` | `TIDELINE_VAULT` | *必填* | Tideline Obsidian 仓库根目录（启动时拒绝符号链接 / 目录联接，并固化 `realpath`） |
| `--read-only` | `TIDELINE_READ_ONLY` | `false` | 只读模式：仅注册 9 个只读工具与 3 个只读资源，且写盘层硬拒绝一切写调用（`READ_ONLY_DENIED`） |
| `--config-dir <name>` | `TIDELINE_CONFIG_DIR` | `.obsidian` | Obsidian 配置目录名（须为合法单层目录名），永久禁止读写 |
| `--allow-ask-read-paths <csv>` | `TIDELINE_ALLOW_ASK_READ_PATHS` | 空 | 显式放行 `潮线/配置.md` 中 `ai.askRead` 列出的目录前缀（例如 `日记/`）；对系统目录与 `ai.noWrite` 永不放行 |
| `--undo-dir <path>` | `TIDELINE_UNDO_DIR` | 空 | 可选的库外写前原字节滚动快照目录（必须严格位于 Vault 之外，不能是 Vault 内、Vault 根、Vault 父目录或指向 Vault 的符号链接/联接） |
| `--zotero-folders <csv>` | `TIDELINE_ZOTERO_FOLDERS` | 空 | 可选的 Zotero 文献导入目录（相对仓库路径，逗号分隔）；不读取 `.obsidian/` 插件配置 |
| `-h`, `--help` | — | — | 打印帮助信息并退出 |

> 协议通道约束：`stdout` 严格只输出 MCP JSON-RPC 消息，所有诊断日志与警告均写入 `stderr`。

## 通用 MCP 客户端配置示例

### 1. 默认安全模式（屏蔽 `日记/`，可管理任务、项目、日程、目标与想法）

```json
{
  "mcpServers": {
    "tideline": {
      "command": "node",
      "args": [
        "/path/to/Tideline/mcp/dist/tideline-mcp.mjs",
        "--vault",
        "/path/to/your-obsidian-vault",
        "--undo-dir",
        "/path/to/outside-vault-undo-backups"
      ]
    }
  }
}
```

### 2. 完整今日安排模式（显式放行 `日记/` 结构化字段）

```json
{
  "mcpServers": {
    "tideline": {
      "command": "node",
      "args": [
        "/path/to/Tideline/mcp/dist/tideline-mcp.mjs",
        "--vault",
        "/path/to/your-obsidian-vault",
        "--allow-ask-read-paths",
        "日记/",
        "--undo-dir",
        "/path/to/outside-vault-undo-backups"
      ]
    }
  }
}
```

### 3. 纯只读模式

```json
{
  "mcpServers": {
    "tideline-readonly": {
      "command": "node",
      "args": [
        "/path/to/Tideline/mcp/dist/tideline-mcp.mjs",
        "--vault",
        "/path/to/your-obsidian-vault",
        "--read-only"
      ]
    }
  }
}
```

## 6 层安全与隐私保护模型

1. **`ai.noWrite` 实时加载永不可绕过 + 系统目录永久封禁**
   - 每次调用前实时读取 `潮线/配置.md` 的 `ai.noWrite`（配置缺失或 YAML 损坏时自动回退至最严默认名单）。
   - `潮线/配置.md` 本身永久禁止经 MCP 修改。
   - `.obsidian/`（及 `--config-dir`）、`.git/`、`.trash/` 永久禁止一切读写，即使被传入 `--allow-ask-read-paths` 仍强制拒绝（`SYSTEM_DIR_DENIED`）。
2. **`ai.askRead` 非交互默认拒绝（Fail-Closed）**
   - 命中 `ai.askRead`（如 `日记/`、`人物/`、`笔记与生活/`、`归档/`）且未显式列入 `--allow-ask-read-paths` 时一律拒绝读取（`POLICY_ASK_READ_DENIED`）。
   - 汇总接口（`get_today`、`tideline://today`、`list_goals`、`get_review` 周复盘）自动跳过受保护日记文件并返回 `diary_redacted_by_policy: true` / `spent_redacted_by_policy: true`；`get_review` 逐日按策略判定，被拒的日子字段为 `null` 并标 `redacted_by_policy: true`，其数值绝不计入任何合计。
   - `list_ideas` 列表模式跳过受保护想法；按 `id` 精确读取受保护笔记返回 `POLICY_ASK_READ_DENIED`（季度复盘同理）。
   - 关联字段（项目的 `goals`、`ideas`、`literature`，任务的 `project`、`parent`，想法的 `source`）指向受保护笔记时，不论链接写成哪种样子（双链、别名、锚点、路径、Markdown 链接、无引号的 YAML 写法等），返回值里都不含它的名字，另给 `<字段>_redacted_count` 写明去掉了几个；没有去掉时不出现这个字段。`人物/`、`书籍/` 从不列目录：这些字段里只有写明路径的链接（如 `[[人物/某人]]`）会去掉，只写名字的照原样返回。
   - 写回只改有变化的部分：项目和任务的链接列表整组替换、增删或清空时，返回值里去掉的链接、没有对应笔记的链接和认不出的写法都留在笔记里。没有对应笔记的 `goals`、`ideas`、`literature` 链接照旧返回名字，但不能经 MCP 增删；`people` 按名字增删。单个链接的字段（任务的 `project`、想法的 `source`）读出来是空而笔记里有值时，把空传回来不会清掉它；明确传新值才会替换。
   - `ai.askRead`、`ai.noWrite` 名单本身对 MCP 客户端可见（`tideline://config` 的策略摘要）。`list_projects` 的 `goal`、`list_tasks` 的 `project`、`list_ideas` 的 `source` 这类按完整名字筛选的参数按笔记里的原始链接匹配：已经知道名字的客户端能由此推断有没有这一条。
3. **`日记/` 字段级最小暴露（硬锁）**
   - 即使显式传入 `--allow-ask-read-paths 日记/`，所有工具与资源对 `日记/YYYY-MM-DD.md` **仅允许读写**：
     - 结构化 frontmatter 键：`effort`、`habits`、`scores`、`highlight`、`quote`；
     - 结构化列表小节：`## 随手记`、`## 成就`、`## 感恩`。
   - **绝不向任何工具或资源返回日记中的其他自由正文段落、自定义标题或无关属性**；写入时逐字节保留自由正文、手写 YAML 注释、无关字段与 CRLF/LF 换行符。
   - 若 `日记/` 同时位于 `ai.noWrite` 中，则 `noWrite` 优先，仅允许只读上述结构化字段、禁止写入。
4. **严格业务目录白名单（无任意文件读写工具）**
   - 不提供 `read_file` / `write_file` 类任意路径接口；`list_projects` 与 `get_project` 仅透传项目 frontmatter 中的人物链接名，**绝不读取 `人物/` 文件**。
   - 不扫描 `书籍/`，不提供书籍/文库类工具；季度复盘 `潮线/季度/` 只读，不提供写季度复盘的工具。
5. **词法 + 物理路径双重防逃逸 & 原型污染防护**
   - 复用 Tideline 核心路径判定拦断 `..`、绝对越界路径、盘符相对路径、UNC 网络路径 `\\`、Windows ADS `:`、段尾点/空格与控制字符。
   - 逐段调用 `lstatSync` 拒绝符号链接与 Windows NTFS 目录联接（Junction），并经 `realpathSync` 复核目标严格位于仓库根内。
   - 对所有输入与 YAML 键值拒绝 `__proto__`、`constructor`、`prototype` 原型污染键。
6. **零物理删除、零重命名笔记文件名**
   - 取消任务用 `status: cancelled`，归档项目用 `status: archived`；不重命名任务/项目/文献文件名，防止打断全库手工 `[[wikilink]]`。

## 并发、云同步与保格式写回护栏

- **按调用增量刷新**：不依赖长驻进程易失效的 `fs.watch`，每次调用前对白名单业务目录做增量同步：比对每个笔记的 `(mtimeMs, size)` 与内容 `SHA-256`，任一不同即重新载入，因此同步盘或外部工具改了内容却保留原修改时间和大小时也不会漏读；未变化的笔记沿用缓存的解析结果。
- **同路径串行队列 + 写前乐观并发锁**：读盘记录 `(mtimeMs, size, sha256)`，写前复核；若 Obsidian 或同步盘刚改过该文件，自动重读并重放字段级 patch（最多 2 次），仍冲突则中止落盘并返回 `CONFLICT_RETRY`，绝不静默覆盖外部改动。
- **YAML AST 保格式最小化写回**：基于 `yaml` 的 `YAML.parseDocument()` 就地修改变更键，保留注释、键序、引号风格、无 BOM UTF-8、CRLF/LF 换行、项目里程碑 `extra` 字段、未解析 `[[wikilink]]`/纯文本链接与 Zotero `[[citekey]]`；无变化跳过写盘。
- **云同步盘写盘安全**：不在 Vault 内生成 `.tmp` 临时文件；遇瞬时 `EBUSY` / `EPERM` / `EACCES` 按 `50ms / 150ms / 400ms` 短退避重试（耗尽返回 `IO_BUSY_EXHAUSTED`）；温和识别同目录冲突副本（如 `*(1).md`）并返回告警而不覆盖；支持库外 `--undo-dir` 写前原字节快照。

## Resources（3 个）与 Tools（21 个）

### Resources（3）
- `tideline://today`：当日概览（同 `get_today`，遵守 `askRead` 与日记字段锁）
- `tideline://config`：`潮线/配置.md` 的清单、习惯、每日自问、领域、想法标签与当前生效策略摘要（不暴露本地路径）
- `tideline://projects/active`：活跃 / 计划中 / 暂停项目与里程碑进度摘要（不读 `人物/`）

### Tools（21：9 只读 + 12 写入）
- **今日安排**：`get_today`（读）、`set_today_focus`（写）、`log_today_effort`（写）、`update_today_checkin`（写）、`list_events`（读）、`upsert_event`（写）
- **任务**：`list_tasks`（读）、`get_task`（读）、`create_task`（写）、`update_task`（写）、`complete_task`（写）
- **项目**：`list_projects`（读）、`get_project`（读）、`create_project`（写）、`update_project`（写）
- **目标**：`list_goals`（读，可选 `id` / `status` 过滤）、`upsert_goal`（写）
- **想法**：`list_ideas`（读）、`upsert_idea`（写）、`convert_idea`（写）
- **复盘**：`get_review`（读，`period: week | quarter`）

所有工具 `openWorldHint: false`、`destructiveHint: false`（纯离线、零外连、零删除）；9 个只读工具 `readOnlyHint: true`。新增 5 个工具的参数对象为严格模式，未知参数直接报错。

#### 目标 `upsert_goal`
- 传 `title` 新建（`on_conflict`: `suffix` 默认加 ` 2` / `return_existing`），传 `id` 更新；二者只能给一个。
- 只写 `planned`（每周小时 0–168，保留两位小数）、`status`（`active` / `paused` / `done`）、`resume`、`due`、`completed`（`YYYY-MM-DD` 或 `null`）；其他手写键原样保留，**正文逐字节不变**（拒收 `body` / `markdown`）。
- 状态联动与插件一致：`active` 清除 `status`、`resume`、`completed`；`paused` 写入状态并清除 `completed`；`done` 清除 `resume`，`completed` 为空时填当天。
- `projects: {add, remove}` 只改对应 `项目/*.md` 的 `goals` 列表（增量合并，其他链接原样保留），不在目标笔记里写 `projects`；所有文件先整体预检（`ai.noWrite`、路径、项目存在、并发冲突），任一不通过则一个文件都不写；撤销快照覆盖每个被改文件。

#### 想法 `list_ideas` / `upsert_idea` / `convert_idea`
- `list_ideas`：按 `stage`、`review`、`tag`（带不带 `#` 均可）、`source`、`project`、`query`、`limit` 过滤；列表模式只给元数据、`bodyLength` 与不超过 160 字的摘要（不截断字符），传 `id` 才返回完整正文。没有标题的想法（笔记里有 `untitled: true`）返回 `untitled: true`，这时 `title` 只是文件名，正文第一句话才是它的内容。
- `upsert_idea`：`stage`（新建默认 `seed`）、`review`（`false` 删除该键）、`tags`（去 `#`、去重）、`source`（项目或目标名写成 `[[名称]]`，已有 `[[...]]` 保留，`null` 或空串删除，不传则原样）、`created`（`YYYY-MM-DD`、`YYYY-MM-DD HH:MM` 或 `YYYY-MM-DD HH:MM:SS`，新建默认当天）。
- 正文由 `body_mode` 控制：`keep`（默认，正文逐字节不变）、`append`（在原正文后追加，保留原有字节与换行风格）、`replace`。`body_mode` 为 `keep` 时传 `body` 视为参数错误；新建带正文请用 `replace`。
- `convert_idea`：`target: task` 在 `任务/` 新建任务（`status: open`、`priority: medium`，默认收件箱，可选 `scheduled` / `project` / `list` / `priority`，正文为想法正文，不写回链）；`target: project` 在 `项目/` 新建项目（`status: planned`、`ideas: ["[[想法]]"]`，正文仅在传 `description` 时写入）。没有标题的想法，新笔记用正文第一句话起名；只有图片或音频时用 `created` 的时间。想法只改 `stage: adopted`；两个文件先预检再写；已 `adopted` 的想法拒绝（`INVALID_OPERATION`）。

#### 复盘 `get_review`
- `period: week`：`date` 所在周（周一至周日）的完成任务、12 周完成趋势、目标周计划与按日记统计的投入；日记字段（习惯、评分均值、投入、成就、感恩、语录）仅对 `ai.askRead` 允许读的日子返回，并给出 `readable_diary_days`（共 7 天）。
- `period: quarter`：读取 `潮线/季度/YYYY-Qn.md`（`quarter` 参数或 `date` 所在季度），返回 `wheel`、`harvest`、`directions`、`experiments`、`metrics`、`tasks`、`hours`、`time` 与正文导语；笔记不存在时 `exists: false`。`quarter` 参数只能与 `period: quarter` 一起用。

> 已知边界：桌面端外部 iCal 订阅缓存位于 Obsidian IndexedDB，本无头服务仅读写 `潮线/日程.md` 手写日程；暂不提供重命名笔记文件名或物理删除文件工具。
