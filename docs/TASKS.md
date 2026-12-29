# 任务板

多个 Agent 并行时的认领表。规则以 [AGENTS.md](../AGENTS.md) 为准，这里只放流程和任务卡。

## 模块归属

同一时刻一个模块最好只有一个进行中的任务；要跨模块时在任务卡里写明，并先确认没有冲突的进行中任务。

| 模块 | 路径 | 备注 |
|---|---|---|
| data | `src/data/`、`src/changes.ts` | 写回与索引竞态，见 ARCHITECTURE ADR 1、15 |
| tasks 页 | `src/draw/proto/paper-tasks.ts`、`paper-cargo-*.ts`、`paper-inline-editor-r15.ts`、`paper-task-markdown.ts`、`src/ui/task-*.ts` | `keepRows` 是高风险区 |
| 其他页 | `src/view.ts`、`frame.ts`、`host.ts`、`src/pages/`（除 `ai.ts`）、`src/ui/`（除 `task-*`）、其余 `src/draw/` | `view.ts`、`host.ts` 牵动所有页 |
| AI | `src/ai/`、`src/pages/ai.ts`、`src/draw/proto/paper-guidance-r28.ts` | |
| styles | `src/styles/` | `prototype.css` 大段改动只由集成者做 |
| tools/构建 | `tools/`、`eslint.config.mjs`、`tsconfig.json`、`package.json`、`package-lock.json`、`manifest.json`、`versions.json`、`.gitattributes` | 高频冲突文件只由集成者改 |

## 状态流转

`待认领` → `进行中`（认领人填负责 Agent、分支、worktree）→ `待复核`（`npm run check` 全过，写清验证结果）→ `已合并`（集成者合并后改状态）。放弃时退回 `待认领` 并在备注写原因。

## 规则

- 一个任务一个分支 `agent/<工具>/<任务ID>`（例：`agent/codex/T-002`），一个 worktree（例：`git worktree add ../tideline-T-002 -b agent/codex/T-002`）。
- 认领时先在 main 上改本文件的任务卡（状态、负责 Agent、分支、worktree），**单独提交**，再开分支干活。
- 高频冲突文件（`package.json`、`package-lock.json`、`manifest.json`、`versions.json`、`prototype.css` 大段）只由集成者改；依赖升级单独成任务。
- `package-lock.json` 冲突时不手动合并：取一边（通常是 main 的），再 `npm install` 重新生成并提交。
- 新 worktree 没有 `node_modules/` 和 `dev/`：先 `npm ci`，之后 `npm test`（`test/run.mjs` 登记的各项）照常跑；要跑私有浏览器/Obsidian 检查得回到主目录。
- PR 和 main 都跑 CI（`.github/workflows/ci.yml`），CI 红了不合并。
- 合并前 rebase 到最新 main，再跑一次 `npm run check`。
- 提交和推送由用户手动；Agent 只准备好改动和提交说明。

## 任务卡模板

```md
### T-000 标题
- 负责 Agent：
- 分支：agent/<工具>/T-000
- worktree：
- 范围文件：
- 禁碰文件：package.json、package-lock.json、manifest.json、versions.json，以及范围外的一切
- 验收命令：npm run check（另列要跑的私有检查）
- 状态：待认领
- 备注：
```

## 任务

### T-001 “?” 说明模块的监听与计时器跟随视图
- 负责 Agent：Claude Code
- 分支：main（按用户要求直接在主目录改）
- worktree：主目录
- 范围文件：`src/draw/proto/paper-help-r39.ts`；必要时 `src/view.ts`（只加调用，不改别处）
- 禁碰文件：高频冲突文件；`src/host.ts` 的现有接口语义
- 验收命令：`npm run check`；私有 `check-r39-ui`、`check-help-capture`；Obsidian 里关闭再打开视图后按 “?” 仍能排布说明；视图在弹出窗口时改窗口尺寸说明会重排；说明开着时关闭视图，控制台无报错
- 状态：已合并（2026-11-24；测试工具 12/12，真实 Obsidian 9/9：关闭再打开、说明开着时关闭、弹出窗口改尺寸重排都通过，弹出窗口回归 27/27）
- 备注：问题见 HANDOFF 已知问题 1。做法：`paper-help-r39.ts` 去掉模块载入时的 `hook()` 每帧重试与全局 `addEventListener('resize')`，改为导出 `attachHelp(root)` / `detachHelp()`；`view.ts` 只加两处调用（`onOpen` 里 `buildFrame` 之后 `attachHelp`，`onClose` 里 `HOST.detach()` 之前 `detachHelp`）。`resize` 挂在 `root.win`，经 `root.onWindowMigrated` 跟着视图搬窗口；`detachHelp` 断开两个 observer、清计时器、取消挂起的帧。`host.ts` 未改（`HOST.addEventListener` 只把 pointer 三种挂到窗口，`resize` 会挂到根元素上收不到，所以没用它）。`HOST` 是单例：新视图 `attachHelp` 先摘掉旧的。说明的排布、箭头、过场期间不排布等逻辑未动。验证：`npm run check` 全过；私有浏览器检查 16 项全过，`check-help-capture` 24/24；测试工具补测（关闭再打开、说明开着时关闭、iframe 模拟弹出窗口的 resize）改前 4 项失败、改后 12/12 通过。真实 Obsidian 未跑：跑前核对真实配置指纹，哈希相同但修改时间与登记值不同，按本机规则停下。`dist/styles.css` 不变，`dist/main.js` 变。

### T-002 切到小清单的 keepRows 开销
- 负责 Agent：Claude Code
- 分支：main（按用户要求直接在主目录改）
- worktree：主目录
- 范围文件：`src/draw/proto/paper-tasks.ts`
- 禁碰文件：高频冲突文件；`src/styles/`
- 验收命令：`npm run check`；私有 `check-task-plus`、`check-task-ui`、`check-race` 全过；500 条任务下 Obsidian 测速：切清单不慢于整页重建，其余场景不退步
- 状态：已完成（2026-11-25，待用户提交）
- 备注：HANDOFF 已知问题 3。瓶颈：拆开计时（500 条，测试工具）后，`outerHTML` 建池约 10–12ms，真正大头是逐个摘 / 插节点：页面用过一阵后每个节点约 0.1–0.15ms（切到 2 条的小清单时摘 450 行约 70ms，从小清单回全部时插 450 行约 40ms）。原因：风景（`phase2.ts` `rawObstacles`）与“还有 N 项”（`ui/more.ts`）每次渲染按文字节点 `createRange`，这些 Range 在回收前都挂在文档上，每摘 / 插一个节点浏览器都要过一遍；强制回收后同样的摘除从约 65ms 降到约 9ms，Range 改成复用一个时约 6ms（实验，未改那两个文件）。整页重建只在根上换 6 个子节点，不受影响。做法：`keepRows` 在现有整页重建条件之后加一条重合度条件——货单子节点按首个子元素的 `data-id` 计，新旧都有的个数 × 3 小于新旧子节点总数（能沿用的行比要摘、要插的行合计还少）就整页重建；原有条件（选区、焦点、滚动偏移、动画、属性先后）一条未动，行比较方式未动。阈值依据：门槛 0 / 0.25 / 1/3 / 总是重建四档 × 500/200/50 条扫描，比例约 0.25 的大清单切换两路持平，更低时重建明显快，勾选 / 点开（约 0.49）沿用明显快。证明 DOM 一致：两条路本来就产生相同的 DOM（`keepRows` 的设计前提），只差节点是否沿用；等价检查 tasks、tasksMany（假任务 120 条）、people、pages 四种走法 × 日夜 × 1440×900 / 760×1000，冻结计时器的计算样式轮 DOM 与计算样式全 0；不冻结的 DOM 轮仅 4 处 `#feedback` 5 秒提示条落在不同步骤（已知计时竞争类别，冻结轮为 0）；无页面报错。沿用语义：真鼠标 / 键盘 22 步 × 50/120/500 条，焦点、选区、输入框光标、滚动位置、正在播的动画逐步与改前相同（120 条一次动画取样差异重跑消失），唯一稳定差异是 50 条时“搜索清除”一步：改后整页重建，不可见的折叠光标（非可编辑区域里的 Caret）落点从左栏变成 `#tasks`，与整页重建时一贯的行为相同。测速（sync 中位，改前 → 改后）：Obsidian 500 条，两对先后相反的测量：切清单 180→148 / 203→137ms（性能批前整页重建为 185ms），切到小清单 112→50 / 94→50，切人物 118→55 / 85→59，回全部 330→308 / 340→298，其余场景在先后漂移范围内（反序一对全部持平或更快）；测试工具交替 10 轮 500 条：小清单 103→51、人物 122→60、回全部 258→231，勾选 / 点开持平。私有检查：浏览器 16 项全过（`check-task-plus` 89、`check-task-ui` 31、`check-race` 10），Obsidian `--task-plus` 89 项全过，前后真实配置指纹不变。`dist/styles.css` 不变，`dist/main.js` 变。

### T-003 公开的纯 Node 测试
- 负责 Agent：
- 分支：
- worktree：
- 范围文件：新增 `test/`、`.github/workflows/`、`tools/check-release-tag.mjs`；`tools/test.mjs`、`eslint.config.mjs`、`package.json`、`package-lock.json`（用户决定由本任务加 devDependency `yaml`）；文档同步
- 禁碰文件：`src/`
- 验收命令：没有 `dev/`、没有 `node_modules/` 的干净副本里 `npm ci && npm run check` 全过；`dist/main.js`、`styles.css` 与改前逐字节相同
- 状态：已完成（2026-11-24，待用户提交）
- 备注：8 项检查（escapes、frontmatter、persist、complete、model、ical、ai-policy、ai-markdown）与 `mem-vault.mjs` 移到 `test/`，入口 `test/run.mjs`；`tools/test.mjs` 不再“没有 dev/ 就跳过”。`test.ics` 夹具放 `test/fixtures/`（虚构课程日历）。`check-escapes` 现在扫 `src/`、`tools/`、`test/`（原来只扫 `src/`）。`check-ai-policy` 的路径样例换成虚构盘符 `X:`/`Y:`，判定不变。`check-ical` 期望值按 Asia/Shanghai，脚本在 TZ 未设时自己设（CI 的 UTC 机器上同样通过）。`yaml@2.6.1` 进根 devDependencies。新增 CI（`ci.yml`）与草稿发布（`release.yml` + `tools/check-release-tag.mjs`）。

### T-004 指引页超过 5 篇时旗子重叠（issue #3）
- 负责 Agent：Claude Code
- 分支：agent/claude/T-004
- worktree：Orca 分配的独立 worktree
- 范围文件：`src/draw/proto/paper-guidance-r28.ts`、`paper-guidance-art-r19.ts`、`paper-r12-art.ts`，新增 `src/draw/proto/guidance-flags.ts`；`src/styles/prototype.css`（只加翻页控件的几条规则）；`test/run.mjs`，新增 `test/check-guidance-flags.mjs`（后来删去）
- 禁碰文件：package.json、package-lock.json、manifest.json、versions.json、`src/draw/proto/vendor/`，CI 与发布配置，其他页面
- 验收命令：`npm run check`；测试工具里 8 篇时两页截图、翻页与左侧库联动；5 篇时旗位与风景与改前逐字相同
- 状态：待复核（npm run check 全过；测试工具里 5 篇时旗位与风景与改前逐字相同，8 篇两页、翻页、左侧库联动通过）
- 备注：方案 A：每页 5 面（`ui.flagPage`），左侧库点哪篇翻到哪页；一页不足 5 面时沿 5 个挂点居中；超过 5 篇才显示翻页控件；吊绳从缓存里拆出来，只画当前页旗子的。

### T-005 以 1.0.0 上架 Obsidian 社区插件市场
- 负责 Agent：Claude Code
- 分支：agent/claude/T-005
- worktree：Orca 分配的独立 worktree
- 范围文件：`.github/workflows/release.yml`、`tools/check-release-tag.mjs`、`tools/version-bump.mjs`，新增 `.npmrc`、`tools/release-version.mjs`；`package.json`、`package-lock.json`（只改根版本与 scripts）、`manifest.json`、`versions.json`；`src/changes.ts`、`src/settings.ts`（`DEFAULT_AI.enabled`）、`src/pages/ai.ts`、`src/pages/onboarding.ts`（只改 AI 探测时机与一句说明）；`test/run.mjs`、`tools/test.mjs`，新增 `test/check-ai-default-off.mjs`；`README.md`、`AGENTS.md`、`CONTRIBUTING.md`、`docs/HANDOFF.md`、本文件
- 禁碰文件：依赖版本、插件内自更新、其他页面与功能
- 验收命令：`npm run check`；`node tools/check-release-tag.mjs v1.0.0` 失败、`node tools/check-release-tag.mjs 1.0.0` 通过；`test/check-ai-default-off.mjs`（现并入 `test/check-ai-provider.mjs`）改前红、改后绿；GitHub CI 绿
- 状态：待复核（PR #9；npm run check 全过，CI 绿；v1.0.0 被拒、1.0.0 通过；check-ai-default-off 改前 4 项红、改后 6 项绿；未跑私有浏览器与真实 Obsidian 检查）
- 备注：高风险（发版门禁、AI 外部进程探测）。审查 Silas，批准 Justin，合并 Otto。不打 tag、不发 release、不在 community.obsidian.md 提交。

### T-006 官方预检 0 Error（community.obsidian.md）
- 负责 Agent：Claude Code
- 分支：agent/claude/T-006
- worktree：Orca 分配的独立 worktree
- 范围文件：`src/pages/thought.ts`、`src/pages/today.ts`、`src/ui/task-md-editor.ts`、`src/ui/task-plus.ts`（只改清空行内样式的写法）；`src/ai/acp.ts`、`src/obsidian-ex.d.ts`（只改类型）；`src/view.ts`、`src/draw/proto/paper-transition-r37.ts`、`src/ui/people.ts`、`src/ui/task-pickers.ts`（类型断言、globalThis）；`eslint.config.mjs`、`tsconfig.json`、`package.json`（只改 lint 脚本）；`AGENTS.md`、`docs/ARCHITECTURE.md`、本文件
- 禁碰文件：依赖版本、CI 工作流、版本号、`src/draw/dom.ts`、`src/settings.ts`
- 验收命令：`npm run check`；用 eslint-plugin-obsidianmd 0.4.2 + TypeScript 6.0.3 复现预检：改前 7 Error、改后 0 Error；私有浏览器检查改前改后结果一致
- 状态：待复核
- 备注：高风险（AI 外部进程的类型、任务页）。审查 Silas，批准 Justin，合并 Otto。预检报告见 Item #135。剩余 Warning：`src/draw/dom.ts` 的 prefer-create-el 3 条、`src/settings.ts` 的 prefer-setting-definitions 1 条（原因见 PR 说明与 ADR 9、17）。
