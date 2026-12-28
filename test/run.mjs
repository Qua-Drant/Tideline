// npm test 的入口：33 个纯 Node 检查（不需要浏览器、不需要本地服务），逐个跑，任何一个失败就整体失败。
// 检查直接 import src/ 的 .ts（Node 的类型剥离，需要 Node 22.18+ / 24）。都以仓库根为工作目录：node test/run.mjs，或单跑 node test/check-xxx.mjs。
// 浏览器检查与真实 Obsidian 检查不在这里（私有工具，不随公开仓库发布）。
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECKS = [
  'check-escapes.mjs', // 被吃掉反斜杠的正则
  'check-frontmatter.mjs', // 属性块切分、CRLF
  'check-model.mjs', // 笔记 → 数据
  'check-ical.mjs', // iCal 解析与展开（fixtures/test.ics）
  'check-persist.mjs', // 写回：配置快照、部分失败重试、跨午夜、显式删除、已有的笔记改名没改成
  'check-link-merge.mjs', // 链接列表按差量写回：认得出的与整组写回相同，认不出的原样留着
  'check-new-links.mjs', // 刚新建或改名、通知还没到的条目：所有关联一律按实际文件名写链接
  'check-project-links.mjs', // 项目里的里程碑、想法、文献：连着改、撤销和索引回声碰到一起不丢，手写的额外字段、没有笔记的链接和纯文本都留着
  'check-complete.mjs', // 完成任务的变更，今日页与任务页一致
  'check-write-effort.mjs', // 今日投入写回：异常 effort 守卫、名称与范围、CRLF 零损、同一篇排队写、归零与跨午夜撤销
  'check-write-fail.mjs', // 写失败不丢字、不写两遍：“记一笔”六种类别、今日页的“随手记”、人物的 ## 记录，没写、写到一半、写完才报错和磁盘一直坏着
  'check-unwritten.mjs', // 新建的任务、项目、人物、目标没写成就关掉：重开时列出来，点「写入」只写一份，链接都对，丢弃前先问；可能只写了一半的提醒条，点「知道了」才收起
  'check-idea-edit.mjs', // 改想法正文：附件收起与接回、标签同步、冲突不覆盖；置顶、新想法的属性、草稿、写回队伍
  'check-idea-page.mjs', // 想法页整页：筛选、改正文的保存与撤销、编辑中外部改动、保存失败、笔记被删或改名、草稿恢复、记录框
  'check-idea-pending.mjs', // 刚记下、还没写成笔记的想法：写回失败、很慢、通知晚到时每个入口都管用，什么时候关掉都不丢字、不多出一篇
  'check-idea-list.mjs', // 想法页的计算：标签树、全文搜索、筛选、置顶与排序
  'check-idea-text.mjs', // 想法正文画成节点：不可信内容（脚本、远程图片、越界路径）、搜索标亮
  'check-untitled-ideas.mjs', // 没有标题的想法：到秒的时间、显示名、写回，导入的标签不进配置，转换
  'check-flomo-parse.mjs', // flomo 导出的解析：条数、时间、标签、指纹、恶意内容、随机拼凑、路径穿越、压缩包
  'check-flomo-structure.mjs', // flomo 导出文件的结构：正文里没转义的标签文字、data-tags、列表与行内格式、没有关的段落、条数核对
  'check-flomo-import.mjs', // flomo 迁移脚本：报告不写仓库、三道门、原有文件逐字节不变、再导入零新增、名单写法与越界
  'check-flomo-undo.mjs', // flomo 迁移脚本：导入和撤销在每一步中断后重跑、撤销后逐字节复原、不穿过联接点、名单什么时候去掉
  'check-ai-policy.mjs', // AI 权限逻辑
  'check-ai-provider.mjs', // AI 助手的接入：默认关闭、开启前不探测本机代理，密钥与登录，旧设置迁移，旧对话不跨家续用
  'check-ai-read-path.mjs', // AI 代读文件不越出仓库：仓库外先问或拒绝，fs 只读按仓库根解析好的位置
  'check-ai-real-path.mjs', // 代理读写按写的位置和磁盘上的实际位置（链接、目录联接、短文件名）各判一次，取更严的
  'check-ai-multi-file.mjs', // 一次权限请求里的每个文件都判断，取最严的；六家代理的写法、只带编号的请求、等确认时换了位置或命令
  'check-ai-claude-read.mjs', // Claude 的读取、搜索与命令：规则一律来问插件，插件按当时的名单与实际位置判断；其他代理不变
  'check-ai-claude-mode.mjs', // Claude 只在每次都问的模式里工作：开、续、载入后和发话前切换并核对，切不成就不发；每种工具在三档下的结果；自己写的同名子代理；其他几家切不成时照常开始、一直提醒
  'check-ai-card.mjs', // 确认卡片：写明“这次对话都允许”会放行哪些文件夹，几个文件、几条命令时全部列出；按钮刚出现时点了不算
  'check-ai-markdown.mjs', // AI 回答渲染
  'check-module-visibility.mjs', // 隐藏功能模块、关掉对话：正在改的字都存进笔记，没答的确认都算没有同意
  'check-guidance-flags.mjs', // 指引页旗子分页与居中挂点
];
const failed = [];
for (const name of CHECKS) {
  console.log(`\n—— ${name}`);
  const r = spawnSync(process.execPath, [path.join(here, name)], {stdio: 'inherit', cwd: path.join(here, '..')});
  if (r.status !== 0) failed.push(name);
}
console.log(failed.length ? `\n✗ 失败：${failed.join('、')}` : `\n✓ ${CHECKS.length} 个检查全部通过`);
process.exitCode = failed.length ? 1 : 0;
