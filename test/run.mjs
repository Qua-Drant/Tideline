// npm test 的入口：43 个纯 Node 检查（不需要浏览器、不需要本地服务），逐个跑，任何一个失败就整体失败。
// 检查直接 import src/ 的 .ts（Node 的类型剥离，需要 Node 22.18+ / 24）。都以仓库根为工作目录：node test/run.mjs，或单跑 node test/check-xxx.mjs。
// 浏览器检查与真实 Obsidian 检查不在这里（私有工具，不随公开仓库发布）。
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECKS = [
  'check-escapes.mjs',      // 被吃掉反斜杠的正则（P2-2）
  'check-frontmatter.mjs',  // 属性块切分、CRLF（P1-1）
  'check-persist.mjs',      // 写回：配置快照、部分失败重试、跨午夜（P2-1）、显式删除（P2-10）、已有的笔记改名没改成
  'check-link-merge.mjs',   // 链接列表按差量写回：认得出的与整组写回相同，认不出的原样留着
  'check-new-links.mjs',    // 刚新建或改名、通知还没到的条目：所有关联一律按实际文件名写链接
  'check-complete.mjs',     // 完成任务的变更，今日页与任务页一致（P1-2）
  'check-model.mjs',        // 笔记 → 数据
  'check-ical.mjs',         // iCal 解析与展开（fixtures/test.ics）
  'check-ai-policy.mjs',    // AI 权限逻辑
  'check-ai-read-path.mjs', // AI 代读文件不越出仓库：仓库外先问或拒绝，fs 只读按仓库根解析好的位置
  'check-ai-claude-read.mjs', // Claude 的读取、搜索与命令：规则一律来问插件，插件按当时的名单与实际位置判断；其他代理不变
  'check-ai-claude-mode.mjs', // Claude 只在每次都问的模式里工作：开、续、载入后和发话前切换并核对，切不成就不发；每种工具在三档下的结果；自己写的同名子代理，读定义的范围和上限；其他几家切不成时照常开始、一直提醒
  'check-ai-version.mjs', // 接入程序的版本提醒：安装命令写明测过或试连过的版本，旧的、没测过的各提一次、能关掉；版本变了模型清单自动重读
  'check-ai-real-path.mjs', // 代理读写按写的位置和磁盘上的实际位置（链接、目录联接、短文件名）各判一次，取更严的
  'check-ai-multi-file.mjs', // 一次权限请求里的每个文件都判断，取最严的；六家代理的写法、只带编号的请求、等确认时换了位置或命令
  'check-ai-card.mjs',      // 确认卡片：写明“这次对话都允许”会放行哪些文件夹；几个文件、几条命令时全部列出
  'check-ai-scroll.mjs',    // 对话区停在哪里：停在底部时新卡片的按钮总在眼前（整页重画、换页、改窗口大小、搬进弹出窗口之后也一样），翻看时不被拉走，刚挪过来的按钮点了不算，重开旧对话后新卡片点得动
  'check-ai-agy.mjs',       // Antigravity（agy acp）预设、路径兜底、未登录透出、思考档映射、工具兜底与切源缓存清理
  'check-ai-markdown.mjs',  // AI 回答渲染（P2-3）
  'check-guidance-flags.mjs', // 指引页旗子分页与居中挂点（issue #3）
  'check-guidance-header.mjs', // 指引页顶栏：接入 AI 助手按钮内容垂直居中、不压窄不折行，提示文字一行省略（层叠算出生效值）
  'check-ai-default-off.mjs', // AI 助手默认关闭：首次起航与指引页在使用者开启前不探测本机代理
  'check-style-isolation.mjs', // 输入光标可见性、宿主/第三方主题隔离、悬空 CSS 变量与 !important 门禁（#13、#17-A）
  'check-thought-menu.mjs', // 思索页想法流声明式单实例菜单（防重复追加 .temporary-menu）、默认全部筛选与转化流转（#18-2）
  'check-untitled-ideas.mjs', // 没有标题的想法：到秒的时间、显示名、写回，导入的标签不进配置，卡片与转换
  'check-flomo-parse.mjs',  // flomo 导出的解析：条数、时间、标签、指纹、恶意内容、随机拼凑、路径穿越、压缩包
  'check-flomo-structure.mjs', // flomo 导出文件的结构：正文里没转义的标签文字、data-tags、列表与行内格式、没有关的段落、条数核对
  'check-flomo-import.mjs', // flomo 迁移脚本：报告不写仓库、三道门、原有文件逐字节不变、再导入零新增、名单写法与越界
  'check-flomo-undo.mjs',   // flomo 迁移脚本：导入和撤销在每一步中断后重跑、撤销后逐字节复原、不穿过联接点、名单什么时候去掉
  'check-idea-list.mjs', // 想法页的计算：标签树、全文搜索、筛选、置顶与排序、星空、热力图
  'check-idea-text.mjs', // 想法正文画成节点：不可信内容（脚本、远程图片、越界路径）、搜索标亮
  'check-idea-edit.mjs', // 改想法正文：附件收起与接回、标签同步、冲突不覆盖；置顶、新想法的属性、草稿、列表局部更新
  'check-idea-page.mjs', // 想法页整页：次序与筛选、改正文的保存与撤销、编辑中外部改动、保存失败、笔记被删或改名、草稿恢复、记录框
  'check-idea-pending.mjs', // 刚记下、还没写成笔记的想法：写回失败、很慢、通知晚到时每个入口都管用，什么时候关掉都不丢字、不多出一篇
  'check-write-fail.mjs', // 写失败不丢字、不写两遍：“记一笔”六种类别、今日页的“随手记”、人物的 ## 记录，没写、写到一半、写完才报错和磁盘一直坏着；只剩附件的想法草稿、闪烁只管自己这一页
  'check-unwritten.mjs', // 新建的任务、项目、人物、目标没写成就关掉：重开时列出来，点「写入」只写一份，链接都对，丢弃前先问；可能只写了一半的提醒条，点「知道了」才收起
  'check-write-effort.mjs', // 今日投入写回：异常 effort 守卫、0–24h 与名称清洗、CRLF 零损、同路径串行队列与跨午夜撤销（#18-4）
  'check-adr1-race.mjs', // 下方页 ADR 1 回声竞态：里程碑增改删与重建撤销、文献双向关联、想法单向关联（#18）
  'check-rework-data-safety.mjs', // 关联差量写回保留未解析链接与纯文本（Z1）、唯一投入归零撤销（G1）、里程碑手写额外字段保留（G2）
  'check-render-cost.mjs', // 任务页点击的渲染开销：大容器上不用 :has()
  'check-resize-live.mjs', // 侧栏展开收起：过渡中风景与手绘框跟手、不逐帧整页重画，停下几帧内重画并淡入淡出
  'check-theme-sync.mjs', // 配套主题 theme/Tideline：许可、零外链、不碰插件视图、明暗核心色值与 prototype.css 一致；设置页不再写“免费开源”
  'check-module-visibility.mjs', // 按需启用或隐藏顶层功能模块（issue #16）
];
const failed = [];
for (const name of CHECKS) {
  console.log(`\n—— ${name}`);
  const r = spawnSync(process.execPath, [path.join(here, name)], {stdio: 'inherit', cwd: path.join(here, '..')});
  if (r.status !== 0) failed.push(name);
}
console.log(failed.length ? `\n✗ 失败：${failed.join('、')}` : `\n✓ ${CHECKS.length} 个检查全部通过`);
process.exitCode = failed.length ? 1 : 0;
