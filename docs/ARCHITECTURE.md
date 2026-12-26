# 架构

本文所有事实都对照过 HEAD e3fb7a5 的代码；行号会漂移，以函数名为准。标“未核实”的是只读代码推断、没有运行验证的。

## 1. 模块边界

```
main.ts ── Index(data/index.ts) ← obsidianSource(data/source-obsidian.ts) ← Obsidian metadataCache / vault
   │                                     obsidianWriter ─→ Obsidian fileManager / vault
   └─ CompassView(view.ts)
        ├─ frame.ts        固定的框：侧栏、顶部条、#sheet、#scenery、#help、#feedback
        ├─ pages/today.ts  今日页（直接读 data/day.ts 的 dayView）
        ├─ pages/lower.ts  其余七页：model.ts 建模型 d → 原型模块画 → persist.ts 写回
        │     ├─ pages/thought.ts（周规划、星空）→ ui/ideas.ts（想法流）→ idea-editor / idea-side / idea-media / idea-text；pages/ai.ts（指引，接 ai/controller.ts）
        │     └─ draw/proto/phase2.ts → paper-tasks / paper-projects / paper-review / paper-library-r25 / paper-brain-r31
        ├─ ui/*            插件补的交互（task-plus、people、goals、more、map-search……）
        └─ host.ts HOST    原型模块眼里的 document/window
```

- `src/draw/proto/` 是从纸本原型移植的模块：原型直接用 `document`/`window`，移植时改成 `HOST.…`（`host.ts` 文件头）。这些模块不 import 插件的数据层，只读 `HOST` 与传进来的模型 `d`。
- 依赖方向：`data/` 不依赖 `view`/`pages`；例外：`model.ts` 用 `HOST.weekStart` 等算周期日期，`index.ts` 用 `ai/policy.ts` 的 `defaultLists` 生成默认保护名单。`ai/` 的使用者：`main.ts`、`data/index.ts`、`pages/ai.ts`、`pages/onboarding.ts`、`pages/settings.ts`、`plugin-types.ts`。
- 生成文件：`src/draw/proto/asset-shapes.js`（`tools/make-asset-shapes.mjs`）、`src/data/examples.ts`（`tools/make-examples.mjs`）、`src/ai/entities.ts`（生成脚本在私有 `dev/compare/phase4b/`，不在公开仓库）。`src/draw/proto/vendor/marked.mjs` 是第三方代码。

## 2. 关键入口

**`src/main.ts`**
- `onload()`：读 `data.json`（只取 `clock`）；从本机存储 `tideline-local` 读每台设备的设置 `this.local`（含旧版 AI 设置迁移，`settings.ai` 改成指向 `local.ai` 的访问器）；建 `writer`、`Index`、日历；注册视图、ribbon、命令。
- `workspace.onLayoutReady`：`index.setExamples` → `syncZotero(false)` → `index.build()` → 日历 `load().then(tick)` + `registerInterval` 每 10 分钟 `tick`；`vault.on('create')` 提示清除示例；第一次 `metadataCache 'resolved'` 时 `offref` 自己并 `index.rebuild()`（`main.ts:84`）。
- `onunload()`：`index.dispose()`。视图的清理在 `CompassView.onClose`。
- `saveSettings()`：`saveData({clock})` + `localStore.save('tideline-local', this.local)`（`main.ts:90`）。

**`src/view.ts` `CompassView`**
- `onOpen()`：建 `.compass-root`，`HOST.attach(root)`，装 `HOST.paper`、`HOST.onTransitionEnd`；建框（`buildFrame`）、今日页、各 `ui/*`；输入法组字拦截（`compositionstart/input/compositionend`，捕获阶段，最先登记）；`registerDocEvent('keydown', …)`；`root.onWindowMigrated(...)`；`index.subscribe(() => this.schedule())`；`ResizeObserver`；`registerInterval` 每 15 秒看时刻。
- `schedule()`：在视图所在窗口 `root.win.requestAnimationFrame` 合并成一次 `render()`。
- `render(force)`：组字中或 `taskPlus.holdRender()` 时挡下（`renderHeld`，之后 `releaseRender` 补）；按签名 `[index.version, date, time, page, ui.detail, width, height, theme]` 判断是否跳过；今日页走 `today.render → today.fit → more.update → today.scenery → showScene → todayReward → frames()`；其他页走 `renderLower`。
- `renderLower()`：`lower.render(page, navigating, w, h)`（返回 `reused`：签名没变直接露出）→ `drawScenery(reused)` → 若 `frames()` 没刚放过 “还有 N 项” 再 `more.update()`。
- `drawScenery(reused)`：下方各页风景按页缓存（`scenes[page]`），`showScene` 按描述比较复用节点；节点属于别的 document（搬窗口后）时在当前 document 重建。
- `frames()`：先量完所有 `button.outline, .hand-panel, .hand-pill, .hand-popup, #capture, #map` 再统一写手绘框（避免逐个触发排版）；末尾有纸条/设置开着时补放一次 `more.update()` 并 `moreRuns++`。
- `go(page)`：`HOST.transition.before(old, new)` 量旧画面 → 同步 `render(true)`；出错时清掉风景、`transition.finish()`。
- `onClose()`：`lower.close()`（等写回）、`unsub`、断开 `ResizeObserver`、取消帧；是当前 `HOST` 时 `transition.finish()`、`HOST.detach()`。

**`src/host.ts` `HOST`**：`attach/detach`；`addEventListener`（`pointermove/up/cancel` 挂在视图窗口，其余挂根元素，都记在 `listeners`）；`migrate()`；`win`；`requestFrame/cancelFrame`（在视图窗口排帧，时间戳换算到主窗口 `performance.now()` 时间线）；`paper`、`transition`、`transitionApi` 及一组 `task*`/`cargo*`/`person*` 钩子（插件模块往原型里接）。

**`src/frame.ts` `buildFrame`**：只建一次的骨架；`nav/clock/compass/feedback`。`NAV`、`ANGLE` 定义八页及罗盘角度。

## 3. 数据流

读：
```
Obsidian 文件 → metadataCache(frontmatter) + vault.cachedRead(正文)
  → source-obsidian.ts obsidianSource → data/index.ts Index（各类 Map；version 每次 emit +1）
  → 今日页：data/day.ts dayView(index, date, time)
  → 其他页：pages/lower.ts model() → data/model.ts buildModel(index, clock, 旧 d)（原地 Object.assign 到同一个 d）→ 原型模块 / thought / ai
```
写：
```
今日页动作 → data/write.ts todayActions → writer.frontmatter / body
其他页：模块直接改 d → lower.touch()（dirty=true）→ 空闲时 flush → persist.commit(d)：与上次快照逐项比较，只写变了的属性/小节；
  新条目建笔记；删除只认 d.trash 里登记的 id（data/trash.ts）
新建的任务、项目、人物、目标：persist.stash 先存进本机存储（data/unwritten.ts）→ 写成了才删；没写成就关掉的，重开时 ui/unwritten.ts 列出来，点「写入」才写（ADR 22）
“记一笔”：ui/capture.ts → data/safe-write.ts → writer；写成以后才清空输入框，今日页的“随手记”（ui/journal-form.ts → data/write.ts）也一样。人物和新条目的写回也经 safe-write.ts（ADR 21）
可能只写了一半的笔记：各处写入 → data/doubts.ts（本机存储）→ 页头的提醒条 ui/doubt-bar.ts（ADR 22）
改想法正文：ui/idea-editor.ts（每次输入存草稿）→ lower.editIdea → data/idea-edit.ts：写之前先和打开时的正文比对 → persist.adopt 换模型和快照；撤销走 lower.undoEdit（ADR 18）
writer（source-obsidian.ts obsidianWriter）→ processFrontMatter / vault.process / renameFile / trashFile
  → Obsidian metadataCache 'changed' → Index.update(path) → emit → view.schedule() → 重画（model() 按新索引重建 d）
```
完成任务（今日页与任务页同一条路）：`data/complete.ts` 改模型 → `lower.settle()` 写回（`view.toggleTask`）。

笔记格式见 `docs/笔记格式.md`；文件夹名写死在 `data/index.ts` 的 `FOLDERS`。

## 4. 设置与状态存放

| 内容 | 位置 | 代码 |
|---|---|---|
| 固定时钟 `clock`（沙盒用来对齐原型截图） | `data.json`（随仓库同步） | `main.ts` `saveSettings`、`clock()` |
| 设备偏好、AI 助手设置、装过的示例、是否起航过、上次所在页、日历订阅列表、Zotero 开关 | `app.saveLocalStorage('tideline-local')`（本机、按仓库） | `main.ts` `onload` 的 `this.local` |
| AI 对话列表 | 本机存储 `tideline-ai-conversations` | `main.ts` `clearAIConversations`、`ai/controller.ts` |
| 还没写成笔记的新条目 | 本机存储 `tideline-unwritten` | `data/unwritten.ts` |
| 可能只写了一半、等使用者看一眼的笔记 | 本机存储 `tideline-doubts` | `data/doubts.ts` |
| 日历取回的日程 | IndexedDB（打不开时退回本机存储） | `data/calendar.ts` 文件头 |
| API 密钥 | Obsidian `secretStorage`，设置里只存引用名 | `main.ts` `aiApiKey` |
| 习惯、问题、清单、视图、AI 保护名单 | 仓库笔记 `潮线/配置.md` | `data/index.ts` `parseConfig` |
| 视图界面状态 | 内存：`view.ui`、模型 `d.ui`、`d.cache` | `view.ts`、`data/model.ts` |

## 5. AI（ACP）

- `src/ai/acp.ts`：ACP 客户端。在本机启动代理程序（`child_process.spawn`，stdin/stdout 逐行 JSON-RPC，工作目录 = 仓库根 `vaultRoot()`）。`PRESETS`：Claude Agent、Codex、Antigravity、CodeBuddy、DeepSeek Harness、自定义。`probe()` 握手不花用量；`createAcpSession()` 开会话；`askMode` 把代理切到“每次改动都问客户端”的档位，否则保护名单管不到；Claude Agent 开会话后和每次发提示前都切并核对，中途变了就切回，点了允许之后再核对一次，切不成就停下、不发提示。其他几家开对话（包括续用旧对话）时切一次，切不成、没有这个模式或确认不了时照常开始，发 `mode` 事件，由 `controller.ts` 在对话顶上一直提醒。Node 模块全部经 `window.require` 现取（`nodeRequire`）。
- `src/ai/controller.ts`：指引页对话（流式、工具调用、确认卡片、@ 笔记、/ 命令），装到 `HOST.ai`（`send`、`threadInto`、`warn`）。
- `src/ai/policy.ts`：纯函数，按三张名单（askRead / noWrite / autoWrite）与三档权限（read / confirm / auto）决定放行、询问或拒绝。Claude Code 不读写文件、不运行命令的工具由 `decideClaude` 按名字决定，没有列到的先问；它升级后先看有没有新工具，再跑 `test/check-ai-claude-mode.mjs`。使用者自己写的子代理和自带的同名时，Claude 用自己写的那份，所以先问；名字由 `acp.ts` 的 `ownHelpers` 从各处 `.claude/agents` 读：每份只读开头 `HELPER_BYTES` 字节，一共最多看 `HELPER_ITEMS` 项，同一个实际位置只看一次，悬空链接跳过；超过上限、开头的属性没读完或读不出来时返回 null，照“可能有同名的”处理。写了 `isolation` 的，除非明确是 `remote`，都按会另外复制仓库算。
- 会话说明：`acp.ts` 的 `claudeNote` 接在 Claude 自带的说明后面，让它列文件夹、搜索时写明文件夹，读笔记用 Read，少弹窗。只是告诉它怎么做，放不放行仍由规则和 `policy.ts` 决定。
- `src/ai/versions.ts`：纯函数，拿程序报的版本和预设里的 `tested` 比，设置的供应商卡和指引页据此提醒。插件不联网、不安装、不更新这些程序。换新版要先实际测过，再把版本号加到 `tested` 末尾，安装命令随之变；没测过的不写。只试过连接和切换模式的，预设里标 `connectOnly`，提醒和安装说明就写“试连过”；完整测过对话以后去掉这一项，就变回“测过”。程序版本变了，模型清单自动重读（`main.ts` 的 `modelsStale`）。
- `src/ai/tool-files.ts`：纯函数，从代理的一次工具调用里取出提到的全部文件（diff、locations、rawInput，以及同一个编号的通知），各处说过的类别（读、搜索、改、命令），和写明过的全部命令；`acp.ts` 的 `judgeAll` 把每个文件按每种说过的类别各判断一次，取最严的；回答之后再核对代理写的路径、实际位置和命令都没有变。确认卡片上的命令以写明的为准，标题只在一条命令也没有时写出来，并注明代理没有写明命令；同一次请求还要运行命令或用外部工具的，不给“这次对话都允许”。
- `src/ai/markdown.ts` + `html-text.ts` + `entities.ts`：用 marked 的词法记号直接建节点；原始 HTML 转义成文字，链接只留 http(s)/mailto/#，图片不自动加载。
- 文件读写回调：`main.ts` 里 `files.read = readVaultFile`（`adapter.read`），`files.write` 走 `writer.body/create`。
- 页面：`pages/ai.ts` + `draw/proto/paper-guidance-r28.ts`；设置在 `pages/settings.ts`。

## 6. 绘制层

- `draw/ink.ts`：笔压线与小图形（`perfect-freehand`）。节点版 `inkEl/circleEl/iconEl/buttonFrameEl…`，描述版 `inkV/circleV`；只算图形，不读页面和数据。
- `draw/dom.ts`：`h(tag, attrs, ...children)`、`svg`、`setNodes`、`insertNodes`。只用 DOM 方法，不解析字符串；文字一律成为文本节点。
- `draw/scene.ts`：风景描述 `sh()`/`parts()`，`sameParts` 比较、`buildParts(list, doc)` 在指定 document 建节点（弹出窗口可重建）。
- 页面：今日页 `pages/today.ts`（每块区域记上次输入，没变不动）；下方五页由 `draw/proto/phase2.ts` 的 `createPhase2` 汇总，风景 `scenery(box)` 输出描述。过场 `draw/proto/paper-transition-r37.ts` 装 `HOST.transition`；“?” 说明 `draw/proto/paper-help-r39.ts`（视图 `onOpen` 里 `attachHelp`、`onClose` 里 `detachHelp`，见 ADR 16）。

## 7. 样式拼接

`tools/build.mjs` 的 `STYLE_FILES = ['fonts.css', 'reset.css', 'prototype.css', 'container.css', 'narrow.css', 'ai.css']`，按序拼接、前加许可证注释写成 `dist/styles.css`。顺序有意义：`reset.css` 先把 Obsidian 给按钮/输入框/标题的外观 `all:revert`；`prototype.css` 是原型样式；`container.css` 把按窗口排版改成按容器（`@container compass`、`cqw/cqh`）并覆盖原型；`narrow.css` 是窄视图的后置覆盖。所有选择器以 `.compass-root` 开头，唯一例外 `container.css:2` 的 `.workspace-leaf-content[data-type="tideline"] .view-content`（去掉 Obsidian 视图容器的内边距）。

## 8. ADR / 不能删的逻辑

每条：**是什么 / 为什么 / 删了会怎样 / 位置**。

1. **索引中途更新时推迟重建模型**（commit 44d60cc）
   是什么：`model()` 发现索引变新时，先用 `persist.pending(d)` 把模型与上次快照逐项比较；有未标记的改动就不重建，排 `syncSoon()` 稍后再试（最多 10 次 × 300ms），写回完成后再重建。同时 task-plus、people、goals 改成先 `touch()` 再 `render()`。
   为什么：页面代码常是“改模型 → render() → touch()”，键盘操作要到 keyup 才置 dirty；这之间若 render 里按索引重建，刚改的内容被旧笔记盖掉（评论、检查项模式、联系频率、人物记录）。
   删了会怎样：编辑偶发丢失，只在索引恰好更新时出现，很难复现。
   位置：`src/pages/lower.ts` `rebuild()`/`model()`/`syncSoon()`（约 :44–:73）；`src/data/persist.ts` `pending()`（:100）。

2. **弹出窗口兼容**（05be706）
   是什么：`CompassView.registerDocEvent` 把 document 监听挂在视图所在窗口，`onWindowMigrated` 时摘下重挂；`root.onWindowMigrated` 里调 `HOST.migrate()`（把 `pointermove/up/cancel` 搬到新窗口）和 `applyDevice()`（新窗口样式表上重设字号与主题）；`HOST.requestFrame` 在视图窗口排帧；过场用 `instanceOf` 与视图 document。
   为什么：原来全挂在主窗口：弹出窗口里快捷键、Esc、拖动收不到；主窗口最小化时动画帧停，过场卡住；`instanceof SVGElement` 认不出别的窗口的元素，思索页过场报错。
   删了会怎样：视图拖到弹出窗口后上述问题全部回来。
   位置：`src/view.ts` `registerDocEvent`（:253）、`onOpen` 里 `onWindowMigrated`（:238）；`src/host.ts` `migrate`（:153）、`requestFrame`（:156）；`src/draw/proto/paper-transition-r37.ts` 文件头。

3. **`@property --r34-cut` 注册为不继承**（e3fb7a5）
   是什么：`@property --r34-cut{syntax:'*';inherits:false}`。
   为什么：`ui/more.ts` 滚动时把收尾线位置写在滚动区上；可继承的自定义属性一改，整个货单（500 条时约 7800 个子孙）都要重算样式。
   删了会怎样：500 条任务时滚动帧间隔从约 27ms 退回约 86ms（Obsidian 实测）。
   位置：`src/styles/prototype.css:2282`；写入方 `src/ui/more.ts:67–69`。

4. **`renderLower` 的 `moreRuns` 去重**（e3fb7a5）
   是什么：`frames()` 末尾放过一次 `more.update()` 就 `moreRuns++`；`renderLower` 比较前后计数，相同才再放一次。
   为什么：两次之间 DOM 没变，第二遍量到的、写的都与第一遍相同，却要约 29ms。
   删了会怎样：只是变慢；但若改成“永远不放第二次”，没有纸条/设置时“还有 N 项”就不画了。
   位置：`src/view.ts` 字段 `moreRuns`（:150）、`renderLower`（:377–:380）、`frames`（:477）。

5. **任务货单按条更新 `keepRows`**（e3fb7a5；重合度条件 T-002）
   是什么：任务页仍整页新建，再把旧的 `.cargo-center > .cargo-left-pane > .cargo-manifest` 链留下，行按 `outerHTML` + `isEqualNode` 与新建结果逐字相同才沿用旧节点。整页重建（返回 false，DOM 不动）的条件：没有旧货单；链上元素不一一对应或属性名先后不同；链上元素有焦点、有横向滚动或（货单以外）纵向滚动、正在播动画；货单滚动位置这次要变；文档选区落在任务页上；能沿用的行太少（T-002：货单子节点按首个子元素的 `data-id` 计，新旧都有的个数 × 3 小于新旧子节点总数，即估计能沿用的行比要摘掉、要插入的行合计还少——切到小清单、切人物、清单切清单、从小清单回全部）。行沿用另要求焦点不在行内、行内没有动画。
   为什么：500 条时整页重建要新建约 7800 个元素再排版。
   删了会怎样：勾选、点开、改名、拖动慢 26–59%。放宽条件会出现焦点丢失、动画不重播、选区错位、滚动跳动。去掉重合度条件：切到小清单、切人物时反而比整页重建慢（每摘 / 插一个节点，浏览器都要过一遍文档里所有还没回收的 Range；风景与“还有 N 项”每次渲染按文字节点建 Range，500 条任务时每个节点约 0.1–0.15ms）。
   位置：`src/draw/proto/paper-tasks.ts` `render()` 调用处（:93）、`keepRows`（:106，重合度条件在 :116–:119）。

6. **风景避让框共用一次测量 `rawObstacles`**（e3fb7a5）
   是什么：每个祖先只量一次（`getComputedStyle` + `getBoundingClientRect`，按 Map 记忆裁剪范围交集），一次测量给出未加边距的文字框与控件框；`scenery()` 用同一份结果分别按 16px（含控件）和 8px（只文字）加边距。
   为什么：原来每个文字矩形对每层祖先都量一遍，同一页还量两次，约 60ms。
   删了会怎样：变慢；若在测量中途写 DOM，记忆的结果就不再成立（结果逐位相同的前提是同一次调用里不写 DOM）。
   位置：`src/draw/proto/phase2.ts` `rawObstacles`（:85）、`textObstacles`（:92）、`scenery`（:96）。

7. **构建前校验 asset-shapes**
   是什么：`tools/build.mjs` 开头跑 `node tools/make-asset-shapes.mjs --check`，不一致就退出 1。
   为什么：风景按 `asset-shapes.js` 的描述建节点，页面模板仍按字符串用 `assets.js`；改了素材忘了重新生成，两边画面不一致。
   删了会怎样：不一致的素材悄悄进入发布包。
   位置：`tools/build.mjs:16–17`；生成器 `tools/make-asset-shapes.mjs`（生成后会把描述拼回字符串与原素材逐字比较）。

8. **`--deploy` 只认含 sandbox 的路径**
   是什么：目标不是 Obsidian 仓库（没有 `.obsidian`）或路径不含 `sandbox`（不区分大小写）就抛错。
   为什么：防止 Agent 把开发构建装进真实仓库，覆盖用户在用的插件。
   删了会怎样：一次误操作即可改坏真实仓库的插件。
   位置：`tools/build.mjs` `deploy()`（:55）。

9. **`src/settings.ts` 关掉 `prefer-setting-definitions`**
   是什么：只对这个文件关闭 `obsidianmd/settings-tab/prefer-setting-definitions`。
   为什么：Obsidian 自带设置页里潮线那块只放三样，照旧用 `display()` 画；改成 `getSettingDefinitions()` 后由 Obsidian 来画，那几行会进设置搜索、按钮与下拉换成框架画法、`display()` 不再被调用，超出“行为不变”的范围。
   删了会怎样：`npm run lint` 报错；照规则改则改变用户可见行为。官方预检不读本仓库的 eslint 配置，仍对 `src/settings.ts` 报这条 Warning（已知、接受）。
   位置：`eslint.config.mjs` 末尾一块。

10. **剩余的 `!important`**（e5a19a5 把 334 条声明降到 276；05be706 把过场写在行内的 `!important` 搬成 3 条 CSS 规则，现为 279 条声明，不计注释）
    原因分类（e5a19a5 提交说明 + 抽样核对）：
    - 盖过 Obsidian/主题给 svg、按钮、输入框、滚动条的样式：如 `container.css:108–109`（`scrollbar-width:none`、`::-webkit-scrollbar`），`prototype.css:777` `.cargo-nav button > svg` 尺寸。
    - 盖过 JS 写的行内样式：如 `prototype.css:2320` `#sheet > .r35-leaving{display:var(--r35-leave-display)!important}`（值由过场写进自定义属性）。
    - 减弱动态开关：`container.css:128`、`:167` 的 `animation:none!important`。
    - `[hidden]` 必须赢：`prototype.css:15` `.compass-root [hidden]{display:none!important}`；因此 `prototype.css:1878` `#ai.ai-off …{display:none!important}` 也得留着。
    - 后置覆盖原型自己的 `!important`：`narrow.css:99` brain 节点 svg 尺寸（`narrow.css:7` 注释说明）；`container.css:21`、`:26`、`:88`、`:247` 的 `background:var(--paper)!important`（让这些纸条用实底；具体对手规则未逐条核实）。
    - 去掉会输给自己的普通规则：`prototype.css:1854` `.ob-course` 的 `position`。
    删了会怎样：某些主题或状态下画面变化，且只在特定主题/尺寸/动态设置下出现。不要新增。

11. **`data.json` 只存 `clock`**
    是什么：`saveSettings()` 只 `saveData({clock})`；其余设置在本机存储；`onload` 把旧版存在 `data.json` 的 `ai` 迁走并换成访问器。
    为什么：`data.json` 在仓库里、随同步盘走；AI 命令路径、日历地址、设备偏好是每台设备不同的，同步会互相覆盖（也会把命令路径同步到别的电脑）。
    删了会怎样：多设备互相覆盖设置；旧数据迁移逻辑（`main.ts:50–61`）被破坏会丢用户 AI 设置。
    位置：`src/main.ts:39`、`:46–61`、`:90`。

12. **`isDesktopOnly: true` 的依赖**
    是什么：`manifest.json` 声明只在桌面加载。
    为什么：`src/ai/acp.ts` 经 `window.require` 用 `child_process`、`fs`、`path`、`os` 并读 `process.env/platform`；`src/main.ts` `vaultRoot()` 用 `adapter.basePath`（移动端没有）；构建 `platform: 'node'`（`tools/build.mjs:72`）。
    删了会怎样：移动端加载后 AI 与依赖仓库绝对路径的功能直接报错。

13. **索引在第一次 `metadataCache 'resolved'` 后再全量重建**
    是什么：`onLayoutReady` 里 `index.build()` 一次；第一次 `resolved` 时 `offref` 自己并 `index.rebuild()`。
    为什么：布局就绪时还有文件的属性没缓存好（`getFileCache` 为空），那批笔记会按“没有属性”被索引。
    删了会怎样：大仓库冷启动时部分任务/项目缺属性，要等文件被改动才恢复。只重建一次是有意的：`rebuild()` 不重复注册改动监听。
    位置：`src/main.ts:84`；`src/data/index.ts` `build`（:100）、`rebuild`（:109）。

14. **输入法组字期间不重画、`holdRender`**
    是什么：`compositionstart` 到 `compositionend` 之间拦下 `input` 并挡住 `render()`，结束后补发 `input` 并补渲染；任务详情里打字时写回引起的重画由 `taskPlus.holdRender()` 推迟。
    为什么：原型的搜索框每打一下就重画并重设光标，会打断拼音组字，字母留在框里。
    删了会怎样：中文输入法在搜索框等处无法正常输入。
    位置：`src/view.ts` `onOpen`（:191–:202）、`render`（:328–:331）；`src/ui/task-plus.ts` `holdRender`。

15. **删除只认显式登记**
    是什么：`persist.commit` 只把 `d.trash` 里登记过的 id 移进回收站（`data/trash.ts`）；撤销期内的删除放在 `hold`，纸条消失后才真正删。
    为什么：模型重建或模块 bug 让某条目暂时不在 `d` 里时，不能据此删笔记。
    删了会怎样：可能误删用户笔记。
    位置：`src/data/persist.ts` `commit`（:114）；`src/data/trash.ts`；`src/pages/lower.ts` `hold`、`close()`。

16. **“?” 说明模块随视图挂上 / 摘下**（T-001）
    是什么：`paper-help-r39.ts` 不在模块载入时找 `#help`，而是导出 `attachHelp(root)` / `detachHelp()`。视图 `onOpen` 建好框（`buildFrame`）后 `attachHelp`：先 `detachHelp`，再观察这个视图的 `#help`、把 `resize` 挂在 `root.win` 上，并经 `root.onWindowMigrated` 在视图搬窗口时把 `resize` 搬过去。`onClose` 里（`HOST.root === this.root` 时，`HOST.detach()` 之前）`detachHelp`：断开 `#help` 与整页的两个 `MutationObserver`、清 400ms 计时器、取消挂起的 `HOST.requestFrame`（并复位 `queued`）、摘掉 `resize` 与搬窗口回调。`HOST` 是单例：新视图 `attachHelp` 会先摘掉旧视图的。
    为什么：原来只观察第一次打开的那个 `#help`（之后关掉再开，说明不再排布）；说明开着时关闭视图，计时器每 400ms 读 `HOST.root!` 抛错；`resize` 挂在主窗口全局，视图在弹出窗口里改尺寸不重排；载入时没有视图就每帧重试。
    删了会怎样：上述问题回来。`detachHelp` 里若不复位 `queued`，取消挂起的帧后 `settle()` 永远不再排帧，下一个视图的说明不排布。
    位置：`src/draw/proto/paper-help-r39.ts` 末尾 `attachHelp` / `detachHelp`；`src/view.ts` `onOpen`（`buildFrame` 下一行）、`onClose`。

17. **lint 与 community.obsidian.md 官方预检对齐**（T-006）
    是什么：`eslint.config.mjs` 的 `no-restricted-syntax` 补回 eslint-plugin-obsidianmd 0.4.2 的写死样式检查（`el.style.x = '字面值'`，清空 `''` 也算；`style.setProperty(…, 字面值)`；`setAttribute('style', …)`；`setCssProps` / `setCssStyles` 的字符串键不是 `--` 开头）；`tsconfig.json` 写 `"types": []`，不自动带 `@types/node`；`npm run lint` 带 `--max-warnings 0`。清空行内样式写 `style.removeProperty('max-width')`；`src/ai/acp.ts` 自己写用到的那几样 Node 类型，不 `import type` Node 模块。
    为什么：2026-12-04 官方预检报 7 个 Error、本地 0 个。预检结果与“eslint-plugin-obsidianmd 0.4.2 + TypeScript 6”逐条一致：0.5 起这条规则不再报清空，预检仍报；TypeScript 6 的 `types` 默认 `[]`，Node 类型成了 any，预检在 acp.ts 报一串 `no-unsafe-*`。
    删了会怎样：本地 `npm run check` 全绿，预检又报 Error（上架被拒或下架）。
    位置：`eslint.config.mjs` 文件头与第一块 `rules`；`tsconfig.json` `types`；`src/ai/acp.ts` 文件头的 Node 类型。

18. **改想法正文不走逐项比较，单独写、写前比对**
    是什么：`lower.editIdea` 排在写回队伍里，经 `writer.edit`（`vault.process`）在同一次读写里比对“打开编辑时的正文”和“现在的正文”，不一样就抛错放弃，返回 `changed`；写成后才用 `processFrontMatter` 改 `tags`，标签没写成就把正文退回去。写完由 `persist.adopt` 把模型和快照一起换成新的，`lower` 把索引里那一份也换掉。撤销（`undoEdit`）放回整篇原文，只在这篇后来没再改过时写。笔记不在时返回 `missing`，不新建。
    界面：`ui/idea-editor.ts` 每次重画前看一眼笔记（`check`）：没动笔就跟着换成新正文，动过笔就停下来让使用者选；没存的字一直在草稿里（`data/idea-drafts.ts`，本机存储）。
    为什么：正文可能要改好几分钟，期间同步或 Obsidian 里都可能改过同一篇；`commit` 只和内存里的快照比，会整篇盖掉。
    删了会怎样：别处的修改被悄悄覆盖；已删的笔记又被建出来；快照不跟着换的话，下一次 `commit` 会把正文再写一遍；索引不跟着换的话，改动通知到之前的一次重建会带回旧正文。
    新建的一条（记下、另存成一条、两份都留）：`persist` 把整篇一次写成，不像别的条目分“建笔记、写属性、写正文”三步，所以不会留下空笔记。id 在动笔之前就换成了路径，有没有写成要问 `lower.unmade(id)`，不能看 id 里有没有斜杠；同一次写回里别的笔记失败，不影响这一条算写成。“另存成一条”“两份都留”没写成时，界面把它从模型里拿掉，字留在草稿里；刚记下的一条没写成时留在列表里，照旧下次操作时重试，点修改才转去改它的草稿（见第 20 条）。磁盘写到一半断掉留下的半份，下次接着写或移到回收站，前提是能确定是自己留下的：动笔前那里没有笔记，断掉后马上就看得到，之后也没有人动过。过后才出现的、报同名的，空的也不碰，重试时换个名字写；没写成又不再写的，记录随下一次写回清掉。任务、项目等仍是三步加“下次操作时重试”。
    位置：`src/data/idea-edit.ts` `editIdea`、`undoEdit`；`src/data/persist.ts` `adopt`、`unmade`、`makeIdea`；`src/pages/lower.ts` `writeIdea`；`src/ui/idea-editor.ts`；检查 `test/check-idea-edit.mjs`、`test/check-idea-page.mjs`、`test/check-persist.mjs`。
19. **Ctrl / Cmd + 回车登记在视图的按键表（`view.scope`）里，而且登记成“所有按键”**
    是什么：`ui/ideas.ts` 用 `scope.register(null, null, …)` 登记，在函数里认 Mod + 回车；焦点在想法编辑框里才保存并返回 `false`，其余一律返回 `undefined`。
    为什么：Obsidian 自带的 Mod + 回车（在新标签页打开链接）在 window 的捕获阶段就拦下了，页面上的 `keydown` 收不到。登记成 `['Mod'], 'Enter'` 也不行：指明了按键的登记，返回什么都算处理过，不会再问上一层，别处的 Mod + 回车就失灵了；两个参数都是 `null` 的，返回 `undefined` 才接着问。
    删了会怎样：编辑框里按 Ctrl + 回车没有反应，或者潮线开着时 Obsidian 的这个快捷键不能用。
    位置：`src/view.ts` `onOpen`、`onClose`；`src/ui/ideas.ts` `saveKey`；检查 `test/check-idea-page.mjs`。
20. **刚记下的想法：编号一换，页面原地跟上；记下时就存草稿，写成了再删**
    是什么：`persist.commit` 在动笔之前把 `new-N` 换成路径，同时经 `IdeaNews.moved` 告诉想法页。页面不重画，只把挂着旧编号的地方换掉：卡片和它的 `data-fk`、`ui/keyed.ts` 记的键、星星和它的位置、正在闪的那条、大图。`IdeaNews.made` 在写成时调用。按下回车的同时就存一份草稿（键是 `unmade-…`，`fresh` 是标签和时间），换编号时在草稿里记下 `to`（要写成哪一篇、写的是什么），`made` 时删掉。
    草稿归谁：在写或正开着编辑框的那一份由那个页面 `claim`，不算“没存的修改”，别的潮线页也不显示；页面关掉、写完最后一次以后才 `free`。写成了却没来得及删草稿就关掉的，重开时 `tidy` 按 `to` 认出那一篇（路径、时间、正文都一样才算）；索引还没读到时，再存一次之前由 `landed` 直接看文件。
    通知晚到：写成了、索引里还没有的想法记在 `lower.ts` 的 `late` 里，这期间按索引重建时补回模型。
    为什么：写回在记下约 150 毫秒后自动开始，失败后页面不重画。编号不跟上，卡片上的按钮全都找不到这条想法，关掉页面字就丢了。关 Obsidian 时等不到异步的写回，所以草稿要在记下时就存好。
    删了会怎样：写失败、写得慢、通知晚到时点卡片没有反应；关掉就丢字；或者重开后同一条被存成两篇。改成重画也不行：按到一半的点击会落空。
    位置：`src/data/persist.ts` `IdeaNews`；`src/pages/lower.ts` `late`；`src/pages/thought.ts` `moved`；`src/ui/ideas.ts` `relabel`；`src/ui/idea-editor.ts` `follow`、`moved`、`written`、`tidy`；`src/data/idea-drafts.ts` `claim`、`free`；检查 `test/check-idea-pending.mjs`。
21. **写入出错后马上看一眼笔记：“记一笔”、今日页的“随手记”和人物的 `## 记录` 不丢字、不写两遍**
    是什么：`data/safe-write.ts` 包在 `writer` 外面。写入报错时先读一遍笔记：已经写全的算写成；写了一半的放回动笔前的样子（原来没有这篇就移到回收站），再把错报上去，所以报了错就等于没写。磁盘还没好、当场放不回去的记在内存里，下次写回时再放。
    移走、放回只认一条：现在的内容和出错后亲眼看到的那半份逐字相同。当时没读出来的（盘掉线了）、现在读不出来的、后来变过的都不碰，宁可多留半份：新笔记再写时换个名字，日记和已有的人物接着往下写，并在提醒条上列出「某某」可能只写了一半（ADR 22）。不按样子猜，因为使用者补好的任务常常只有属性没有正文，和写到一半的分不出来。当时没读出来的，过后读到的和要写的逐字节相同才算写成，不再写一遍；少一个换行、属性多一项少一项，都当没写全。新笔记要比的全文由 `newNote` 拼出来，和 Obsidian 写法不同的（时刻、数字开头的标签，`newNote` 会加引号）对不上，就多写一篇并提示。给已有的人物改属性，写完是什么样由 Obsidian 定，证明不了，一律照模型再写一次。
    “记一笔”写成以后才清空、收起；没写成时字、类别、纸条都留着，写明原因，写的过程中再点保存不会写第二份。“同一句不再写一遍”只管框里没动过的那次重试：改了字、清空、换了类别、收起纸条，或者另存了别的，以前那几次就作废，再写同一句照样写进去；作废的那条说不准，仍会列出在哪一篇。今日页的“随手记”照同样的规矩。
    人物的 `## 记录` 只往列表末尾添，重写一遍就多一行，所以 `persist` 对人物写成一步就记进旧快照（新建连属性、正文、改名各算一步），同一批里别的笔记没写成时不会再写它；改名没成就把编号退回原来的路径。新建的任务、项目、人物、目标也是写成一步记一步；属性没写成时，刚建的空笔记留着下次接着用，不新建了才收走；属性写好了、正文说不准写成什么样的，不接着写那一篇，整篇另写。已有的别的笔记重写一遍结果相同，照旧整批重试；改名没成同样退回原来的路径，不然下次会把它当成新的一篇，在新名字下另建。同一批里有改名的，别的笔记、配置和季度也写成一处记一处：链接已经写成新名字，名字又改了回来时，要认得出写回来；想法另要记下来源的名字，它决定来源算不算改过。
    没有管的：已有的条目改了没写成，下次操作会重试，这之前关掉页面，这次的修改就没了。“记一笔”、随手记没写成的字留在输入框里，关掉整个潮线页也就没了。
    为什么：写入可能根本没动、只写了一半，也可能写完了才报错（同步软件占用、磁盘满、网络盘掉线），只看有没有报错分不出来。
    删了会怎样：“记一笔”一失败字就没了，再打一遍又多出一篇空笔记；人物的同一条记录写出两遍，或者留下半行；放宽“亲眼看到、逐字相同”这一条，就会把使用者自己写的笔记移进回收站；放宽“逐字节相同才算写成”，会把清空了的、少了属性的笔记当成写好了，也不提示。
    位置：`src/data/safe-write.ts`；`src/ui/capture.ts` `submit`、`save`；`src/data/persist.ts` `move`、`another`、`wrote`、`redo`；`src/ui/journal-form.ts`；`src/data/write.ts` `addJournal`；检查 `test/check-write-fail.mjs`、`test/check-persist.mjs`。
22. **没写成的新条目先存在这台设备上，重开时列出来，点一下再写**
    是什么：新建的任务、项目、人物、目标，在动笔之前（每次操作之后马上，不等 150 毫秒的写回）整条存进本机存储，写成了才删，使用者自己撤掉的也删。没写成就关掉的，重开时页头出现「上次有 N 条没写成」并展开清单，每条可以看内容、「写入」或「丢弃」（先问一次）。不自动补写，不处理就一直留着。正在别的潮线页手里的不列（`put` 的 `by`、`free`）。
    只写一份：动笔前先记下正要写成哪一篇，没写成时再记下留在那里的内容：只记自己上一步写好的样子和亲眼看到的那半份（`newBody`），那里已经换成别的内容就不记。再写之前看一眼那一篇：写全了就不再写；和记下的那半份逐字相同就接着用；别的一律不碰，换个名字写，并在另写以前就列到提醒条上，这次再断掉也说得清。写入排着队做，连点、两个潮线页各点一下都只写一次。
    “写全了”比的是读出来的属性（不多不少，每一项都相同，属性块收了尾）和逐字节相同的正文，不比属性的排版：关掉以前其实写成了的，Obsidian 的写法未必和 `newNote` 拼的一样，按全文比就会多写一篇。
    链接：指向另一条也没写成的，`to` 里记的是那一条的键；写入时先写它用到的那几条，再按写成的名字写链接。用到的那条丢弃了，就不写这个链接。
    提醒条：说不准的笔记当场列在页头，存在这台设备上，点「知道了」才收起；重试以后弄清楚了的（`report` 按写入的地方各算各的）自己撤下去。底部几秒就换掉的提示不说这件事。提醒条一直在，所以宽的时候放在页头中间，窄的时候放在页头和正文之间的空档，不盖住各页最上面的按钮。
    为什么：新条目以前只在内存里，写失败以后马上关掉，内容就没了；一句几秒就消失的提示，使用者多半看不到。
    删了会怎样：磁盘满、网络盘掉线时新建的条目，一关就丢；去掉动笔前记下的路径和内容，点「写入」会写出第二份，或者把使用者改过的那一篇盖掉。
    位置：`src/data/unwritten.ts`、`src/data/doubts.ts`；`src/data/persist.ts` `stash`、`track`、`landed`、`another`、`newBody`；`src/pages/lower.ts` `entries`、`stash`；`src/ui/unwritten.ts`、`src/ui/doubt-bar.ts`；检查 `test/check-unwritten.mjs`。
