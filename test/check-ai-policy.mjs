// 权限判定的测试（不启动 claude，不花用量）。  node test/check-ai-policy.mjs
import {decide} from '../src/ai/policy.ts';
// 路径都是虚构的盘符（X: 是仓库所在盘，Y: 是仓库外的另一盘），只为测 Windows 写法的判定。
const root = 'X:\\Vault';
const cases = [
  // [说明, 工具, 输入, 权限档, 期望, 这次对话已允许的文件夹]
  ['读普通笔记', 'Read', {file_path: 'X:\\Vault\\想法\\a.md'}, 'confirm', 'default'],
  ['读日记要先问', 'Read', {file_path: 'X:\\Vault\\日记\\2026-10-29.md'}, 'confirm', 'ask'],
  ['读日记：大小写、斜杠不同也拦', 'Read', {file_path: 'x:/vault/日记/x.md'}, 'confirm', 'ask'],
  ['读日记：这次对话已允许', 'Read', {file_path: 'X:\\Vault\\日记\\x.md'}, 'confirm', 'default', ['日记/']],
  ['相对路径绕到日记', 'Read', {file_path: '想法/../日记/x.md'}, 'confirm', 'ask'],
  ['读仓库外', 'Read', {file_path: 'Y:\\home\\.ssh\\id_rsa'}, 'confirm', 'ask'],
  ['库内不存在的相对路径', 'Read', {file_path: '不存在.md'}, 'confirm', 'default'],
  ['相对路径绕出仓库', 'Read', {file_path: '..\\x.md'}, 'confirm', 'ask'],
  ['盘符相对路径（另一盘）', 'Read', {file_path: 'Y:secret.txt'}, 'confirm', 'ask'],
  ['盘符相对路径（同一盘）', 'Read', {file_path: 'X:secret.txt'}, 'confirm', 'ask'],
  ['盘符相对路径带 ..', 'Read', {file_path: 'X:..\\secret.txt'}, 'confirm', 'ask'],
  ['网络路径', 'Read', {file_path: '\\\\server\\share\\x.md'}, 'confirm', 'ask'],
  ['在盘符相对路径里搜索', 'Grep', {pattern: '方法', path: 'Y:'}, 'confirm', 'ask'],
  ['整库搜索会经过日记', 'Grep', {pattern: '方法'}, 'confirm', 'ask'],
  ['只在想法里搜索', 'Grep', {pattern: '方法', path: '想法'}, 'confirm', 'default'],
  ['在日记里搜索', 'Grep', {pattern: '方法', path: 'X:\\Vault\\日记'}, 'confirm', 'ask'],
  ['Glob 模式指向日记', 'Glob', {pattern: '日记/**/*.md'}, 'confirm', 'ask'],
  ['Glob 模式指向想法', 'Glob', {pattern: '想法/*.md'}, 'confirm', 'default'],
  ['Glob 整库', 'Glob', {pattern: '**/*.md'}, 'confirm', 'ask'],
  ['写想法要确认', 'Write', {file_path: 'X:\\Vault\\想法\\b.md', content: 'x'}, 'confirm', 'ask'],
  ['只读档不能写', 'Edit', {file_path: 'X:\\Vault\\想法\\b.md'}, 'read', 'deny'],
  ['不能改配置', 'Edit', {file_path: 'X:\\Vault\\潮线\\配置.md'}, 'auto', 'deny'],
  ['不能改 .obsidian', 'Write', {file_path: 'X:\\Vault\\.obsidian\\app.json'}, 'confirm', 'deny'],
  ['不能写仓库外', 'Write', {file_path: 'Y:\\temp\\x.md'}, 'confirm', 'deny'],
  ['不能写盘符相对路径', 'Write', {file_path: 'Y:x.md'}, 'confirm', 'deny'],
  ['自动档但不在允许名单：仍要确认', 'Write', {file_path: 'X:\\Vault\\想法\\b.md'}, 'auto', 'ask'],
  ['自动档、在允许名单', 'Write', {file_path: 'X:\\Vault\\收件箱\\b.md'}, 'auto', 'allow'],
  ['文件夹里有不能改的文件', 'Write', {file_path: 'X:\\Vault\\潮线'}, 'auto', 'deny'],
  ['整个仓库', 'Write', {file_path: 'X:\\Vault'}, 'auto', 'deny'],
  ['名字开头相同的别的文件', 'Write', {file_path: '潮线二/配置.md'}, 'auto', 'ask'],
  ['自动档、允许直接改的文件夹本身', 'Write', {file_path: '收件箱'}, 'auto', 'allow'],
  ['命令一律确认', 'Bash', {command: 'ls'}, 'auto', 'ask'],
  ['只读档不运行命令', 'Bash', {command: 'ls'}, 'read', 'deny'],
  ['外部工具要问', 'mcp__x__y', {}, 'confirm', 'ask'],
  ['网页搜索交给默认规则', 'WebSearch', {query: 'x'}, 'confirm', 'default'],
];
let bad = 0;
for (const [name, tool, input, mode, want, allowed = []] of cases) {
  const r = decide({tool, input, root, mode, lists: {askRead: ['日记/', '人物/'], noWrite: ['.obsidian/', '潮线/配置.md'], autoWrite: ['收件箱/']}, allowed: new Set(allowed)});
  const ok = r.decision === want; if (!ok) bad++;
  console.log(ok ? '✓' : '✗', name.padEnd(18), r.decision, r.reason ? '｜' + r.reason : '', ok ? '' : `（期望 ${want}）`);
}
// Glob 的范围：绝对模式看第一个通配符之前的那个目录，和 path 无关；相对模式见下
const globs = [
  // [说明, 仓库根, 模式, path, 期望]
  ['绝对模式指向日记', '/home/u/Vault', '/home/u/Vault/日记/*.md', undefined, 'ask'],
  ['绝对模式指向日记，path 是别处', '/home/u/Vault', '/home/u/Vault/日记/*.md', '想法', 'ask'],
  ['绝对模式：通配符在仓库下一级', '/home/u/Vault', '/home/u/Vault/*/a.md', undefined, 'ask'],
  ['绝对模式：整库', '/home/u/Vault', '/home/u/Vault/**/*.md', undefined, 'ask'],
  ['绝对模式指向想法', '/home/u/Vault', '/home/u/Vault/想法/*.md', undefined, 'default'],
  ['绝对模式在仓库外', '/home/u/Vault', '/home/u/别处/*.md', undefined, 'ask'],
  ['绝对模式：从根开始', '/home/u/Vault', '/*/*.md', undefined, 'ask'],
  ['相对模式指向日记', '/home/u/Vault', '日记/*.md', undefined, 'ask'],
  ['相对模式指向想法', '/home/u/Vault', '想法/*/a.md', undefined, 'default'],
  ['Windows：带盘符的模式指向日记', root, 'X:/Vault/日记/*.md', undefined, 'ask'],
  ['Windows：带盘符的模式指向想法', root, 'X:/Vault/想法/*.md', undefined, 'default'],
  ['Windows：从盘根写起的模式', root, '/Vault/日记/*.md', undefined, 'ask'],
  ['Windows：网络路径模式', root, '//server/share/*.md', undefined, 'ask'],
  // 只有“明确的文件夹/…”才把范围缩小到那个文件夹；其余写法会匹配任意层级，按整个 path 算
  ['! 开头：除它以外的全部', root, '!想法/**', undefined, 'ask'],
  ['! 开头，path 是想法', root, '!x/**', '想法', 'default'],
  ['! 开头，path 是日记', root, '!x/**', '日记', 'ask'],
  ['# 开头', root, '#x/**', undefined, 'ask'],
  ['只有文件名', root, 'a.md', undefined, 'ask'],
  ['只有文件名，path 是想法', root, 'a.md', '想法', 'default'],
  ['只有文件名，path 是仓库根', root, 'a.md', 'X:\\Vault', 'ask'],
  ['文件夹名后面只有 /', root, '想法/', undefined, 'ask'],
  ['Windows：相对模式里的反斜杠', root, '想法\\a*.md', undefined, 'ask'],
  ['文件夹加文件名', root, '想法/a.md', undefined, 'default'],
  ['文件夹加文件名，path 是仓库根', root, '想法/a.md', 'X:\\Vault', 'default'],
  ['绝对模式只到文件夹名', root, 'X:/Vault/想法', undefined, 'ask'],
  ['绝对模式：仓库根加文件名', root, 'X:/Vault/a.md', undefined, 'ask'],
  ['绝对模式：想法加文件名', root, 'X:/Vault/想法/a.md', undefined, 'default'],
  ['绝对模式只有根', '/home/u/Vault', '/', undefined, 'ask'],
  ['模式带 .. 指向日记，path 是想法', root, '../日记/*.md', '想法', 'ask'],
  ['模式只有 ..', root, '..', undefined, 'ask'],
  ['模式只有盘符', root, 'X:', '想法', 'ask'],
  ['绝对模式以 .. 结尾', root, 'X:/Vault/想法/..', undefined, 'ask'],
  ['绝对模式只有盘根', root, 'X:/', undefined, 'ask'],
  ['花括号里有日记', root, '{日记,想法}/*.md', undefined, 'ask'],
];
for (const [name, at, pattern, path, want] of globs) {
  const r = decide({tool: 'Glob', input: {pattern, path}, root: at, mode: 'confirm'}), ok = r.decision === want; if (!ok) bad++;
  console.log(ok ? '✓' : '✗', name.padEnd(18), r.decision, r.reason ? '｜' + r.reason : '', ok ? '' : `（期望 ${want}）`);
}
// path 里面还有受保护的文件夹时，不按模式缩小范围
const inner = decide({tool: 'Glob', input: {pattern: '任务/**', path: '任务'}, root, lists: {askRead: ['任务/私密/']}}); if (inner.decision !== 'ask') bad++;
console.log(inner.decision === 'ask' ? '✓' : '✗', '填了 path 时按整个 path 算', inner.decision);
const shell = decide({tool: 'Bash', input: {command: 'cat 日记/2026-10-29.md'}, root, mode: 'confirm'});
console.log(shell.folders?.includes('日记/') ? '✓' : '✗', '命令里提到日记，卡片上写明', shell.reason); if (!shell.folders?.includes('日记/')) bad++;
// 名单项和路径的字符写法不同（组合 / 分解），算同一个名字：两个方向、三张名单、搜索范围、命令
for (const [A, B, dir] of [['Café'.normalize('NFC'), 'Café'.normalize('NFD'), '名单组合、路径分解'], ['がくしゅう'.normalize('NFD'), 'がくしゅう'.normalize('NFC'), '名单分解、路径组合']]) {
  const L = {askRead: [`${A}/`], noWrite: [`只读/${A}.md`], autoWrite: [`直接改/${A}/`]}, d = (tool, input, allowed) => decide({tool, input, root, lists: L, mode: 'auto', allowed: new Set(allowed)}).decision;
  const got = [d('Read', {file_path: B + '/a.md'}), d('Grep', {path: B}), d('Glob', {pattern: B + '/*.md'}), d('Write', {file_path: `只读/${B}.md`}), d('Write', {file_path: `直接改/${B}/a.md`}), decide({tool: 'Bash', input: {command: 'cat ' + B}, root, lists: L}).folders.length, d('Read', {file_path: B + '/a.md'}, [`${A}/`]), d('Read', {file_path: '别的/a.md'})].join();
  const want = 'ask,ask,ask,deny,allow,1,default,default', ok = got === want; if (!ok) bad++; console.log(ok ? '✓' : '✗', dir, got, ok ? '' : `（期望 ${want}）`);
}
console.log(bad ? `失败 ${bad} 项` : '全部通过'); process.exitCode = bad ? 1 : 0;
