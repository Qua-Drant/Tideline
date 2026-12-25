// AI 每次要用工具之前，插件按这里决定：直接放行（default，交给 Claude Code 的默认规则）、允许（allow）、先问你（ask）、拒绝（deny）。
// 纯函数，不碰界面和文件。
// 三张名单（潮线/配置.md 的 ai 属性）：askRead 读取前先问、noWrite 不能改、autoWrite 允许直接改（只在“自动接受改动”这一档生效）。
// 三档权限：read 只读、confirm 改前确认（默认）、auto 自动接受改动。不提供“全部放行”。
import type {PolicyLists} from '../data/types.ts';
import {looseString} from '../data/frontmatter.ts';
import type {PermissionMode, PolicyResult, ToolInput} from './types.ts';

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

const slash = (s: unknown): string => looseString(s || '').replace(/\\/g, '/');
/** 名单项的写法统一成仓库里的相对路径（/ 分隔，不带开头的 ./ 或 /）；卡片上的文件夹名、“这次对话都允许”记下的都是它 */
export const folder = (s: unknown): string => { const x = slash(s).replace(/^\.?\//, ''); return x; };
// 比较名字时：不分大小写，字符写法统一（带音标等的字有组合、分解两种写法，macOS 与 Windows 给出的可能不同）
const plain = (s: string): string => s.normalize('NFC').toLowerCase();

// 配置目录用仓库的 app.vault.configDir（来源的 configDir），不写死：使用者可以改它的名字。
// 不知道配置目录时（来源没给）就不列它——Obsidian 里来源总会给（source-obsidian.ts）；DEFAULT_LISTS 只是没有配置笔记时的兜底，同样不列
export function defaultLists(configDir?: string): PolicyLists{
  const dir = folder(configDir).replace(/\/+$/, '');
  return {askRead: ['日记/', '人物/'], noWrite: dir ? [dir + '/', '潮线/配置.md'] : ['潮线/配置.md'], autoWrite: []};
}
export const DEFAULT_LISTS = defaultLists();

// 盘符相对路径（C:file、C:..\x）：落在那个盘的“当前目录”下，位置看进程状态，不由这串字和仓库定下来
const driveRelative = (x: string) => /^[a-zA-Z]:(?!\/)/.test(x);
// / 分隔的绝对路径消掉 . 与 ..；盘符留在最前，.. 不越过盘根（同 Windows）
function squash(abs: string): string{
  const drive = /^[a-zA-Z]:/.exec(abs)?.[0] ?? '', parts: string[] = [];
  for (const seg of abs.slice(drive.length).split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.' && seg !== '') parts.push(seg); }
  return drive + '/' + parts.join('/');
}
// 仓库里的相对路径；在仓库外返回 null。Windows 上不分大小写
export function relPath(p: string | null | undefined, root: string): string | null{
  if (p === undefined || p === null || p === '') return '';
  const r = slash(root).replace(/\/+$/, ''), x = slash(p);
  if (driveRelative(x)) return null;
  const abs = /^([a-zA-Z]:\/|\/)/.test(x) ? x : r + '/' + x;
  const parts: string[] = []; for (const seg of abs.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.' && seg !== '') parts.push(seg); }
  const norm = (/^[a-zA-Z]:/.test(parts[0] || '') ? '' : '/') + parts.join('/'), rr = (/^[a-zA-Z]:/.test(r) ? '' : '') + r;
  const lower = (s: string) => s.toLowerCase();
  if (lower(norm) === lower(rr)) return '';
  // 剥掉仓库根后剩下的必须是干净的相对路径：段里带冒号（Y:\x、a.md:流）拼回仓库根时会被当成另一盘或备用数据流，算仓库外
  if (lower(norm).startsWith(lower(rr) + '/')) { const rel = norm.slice(rr.length + 1); return rel.includes(':') ? null : rel; }
  return null;
}
// 以仓库为当前目录打开 p 时的确切位置（/ 分隔）：相对路径接在仓库根下，Windows 上 \x 落在仓库所在的盘。
// 位置定不下来的返回 null，不读：盘符相对路径；\\ 开头的网络路径与设备路径（\\server\share、\\?\、\\.\，读网络路径还会把本机登录凭据交给对方），
// 以及仓库本身在网络路径上时的相对路径；仓库在 macOS / Linux 上时带盘符的路径（那里它是相对路径）；
// 盘符之后还有冒号（另一盘、备用数据流），或段尾带点、空格（Windows 打开时会去掉）：打开的不是这串字
export function absPath(p: string | null | undefined, root: string): string | null{
  const r = slash(root).replace(/\/+$/, ''), x = slash(p), drive = /^[a-zA-Z]:/.exec(r)?.[0];
  if (driveRelative(x) || x.startsWith('//')) return null;
  let at: string;
  if (/^[a-zA-Z]:\//.test(x)) { if (!drive && !r.startsWith('//')) return null; at = squash(x); }
  else if (r.startsWith('//')) return null;
  else at = squash(x.startsWith('/') ? (drive ?? '') + x : r + '/' + x);
  return /:|[. ](\/|$)/.test(at.replace(/^[a-zA-Z]:/, '')) ? null : at;
}
// 代理给的路径只在这里解析一次：at 是要打开的确切位置，rel 是它在仓库里的相对路径（仓库外为 null），rel 拼回仓库根正好是 at。
// 授权、确认卡片、经 Obsidian 读和经 Node 读都用这一个结果；位置定不下来，或拼回仓库根对不上，返回 null，不读
export function locate(p: string | null | undefined, root: string): {at: string; rel: string | null} | null{
  const at = absPath(p, root); if (at === null) return null;
  const rel = relPath(at, root); if (rel === null) return {at, rel};
  const back = absPath(rel, root);
  return back !== null && relPath(back, root) === rel ? {at: back, rel} : null;
}
// 一个名单项（文件夹以 / 结尾，或单个文件）是否覆盖 p；scope=true 时，p 是一个范围（要搜索的，或要删除、移动的文件夹），范围包含了名单项也算
function hits(p: string, item: string, scope: boolean): boolean{
  const a = plain(p), b = plain(folder(item));
  if (b.endsWith('/')) return a === b.slice(0, -1) || a.startsWith(b) || (scope && (a === '' || b.startsWith(a.replace(/\/?$/, '/'))));
  return a === b || (scope && (a === '' || b.startsWith(a.replace(/\/?$/, '/'))));
}
const anyHit = (p: string, list: string[], scope: boolean) => list.filter(item => hits(p, item, scope));

// Glob 实际会搜到的范围（宁可宽，不能窄）。模式按 gitignore 的写法匹配（同 rg --glob）：
// 绝对模式从第一个通配符之前的目录找起（没有通配符就是上一级目录），和 path 无关。
// 相对模式只有写成“明确的文件夹/…”时才固定在那个文件夹；没有中间的 /、以 ! 或 # 开头、带反斜杠的，会匹配任意层级，按整个 path 算。
// 填了 path（不是仓库根）时也按整个 path 算：模式从 path 还是从仓库根算起，各平台不一样
// 带 .. 或盘符的，按字面拼出来的位置也算进去
function globScopes(pattern: string, base: string, root: string): string[]{
  const x = slash(pattern).trimEnd(), segs = x.replace(/\/+$/, '').split('/'), wild = segs.findIndex(s => /[*?[{]/.test(s)), start = /^\/\/?/.exec(x)?.[0] ?? '';
  const upTo = (end?: number) => start + segs.slice(0, end).filter(Boolean).join('/'), head = upTo(wild < 0 ? -1 : wild), up = segs.includes('..');
  if (start || /^[a-zA-Z]:\//.test(x)) return [head || x, ...(up ? [upTo(wild < 0 ? undefined : wild)] : [])];
  if (up || /^[a-zA-Z]:/.test(x)) return [base, slash(base).replace(/\/?$/, base ? '/' : '') + upTo(wild < 0 ? undefined : wild)];
  return [head && !/^[!#]/.test(x) && !looseString(pattern).includes('\\') && relPath(base, root) === '' ? head : base];
}
// 这次调用会碰到哪些路径；scope 表示是搜索范围（目录），不是单个文件
export function targets(tool: string, input: ToolInput, root: string): {path: string; scope: boolean}[]{
  const out: {path: string; scope: boolean}[] = [];
  for (const p of [input.file_path, input.notebook_path]) if (typeof p === 'string' && p.trim()) out.push({path: p, scope: false});
  if (tool === 'Glob' || tool === 'Grep' || tool === 'LS') {
    const base = input.path ?? '';
    for (const path of tool === 'Glob' ? globScopes(input.pattern || '', base, root) : [base]) out.push({path, scope: true});
  }
  return out;
}

// 读取类工具这次要读的确切位置（at，/ 分隔）；不是读取类工具，或有一处的写法定不下位置，返回 null。
// 定不下来的写法：~ 开头、通配符之后还有 ..、仓库在 macOS / Linux 上时的反斜杠，以及 locate 定不下或在仓库外的
export function readSpots(tool: string, input: ToolInput, root: string): {at: string; scope: boolean}[] | null{
  if (!READ_TOOLS.has(tool)) return null;
  const pattern = tool === 'Glob' ? looseString(input.pattern || '') : '', written = [input.file_path, input.notebook_path, input.path, pattern].map(s => looseString(s || ''));
  if (/[*?[{].*\.\./.test(pattern) || written.some(s => s.startsWith('~') || (s.includes('\\') && !/^([a-zA-Z]:|\\\\)/.test(root)))) return null;
  const ts = targets(tool, input, root), out: {at: string; scope: boolean}[] = [];
  for (const t of ts) { const loc = locate(t.path, root); if (!loc || loc.rel === null) return null; out.push({at: loc.at, scope: t.scope}); }
  return out.length ? out : null;
}

export function decide({tool, input = {}, root, lists = DEFAULT_LISTS, mode = 'confirm', allowed = new Set()}: {
  tool: string; input?: ToolInput; root: string; lists?: Partial<PolicyLists>; mode?: PermissionMode; allowed?: Set<string>;
}): PolicyResult{
  const L = {askRead: lists.askRead || [], noWrite: lists.noWrite || [], autoWrite: lists.autoWrite || []};
  const res = (decision: PolicyResult['decision'], reason: string, extra: Partial<PolicyResult> = {}): PolicyResult => ({decision, reason, ...extra});
  if (tool.startsWith('mcp__')) return res('ask', '使用外部工具（MCP）', {kind: 'other'});
  if (READ_TOOLS.has(tool)) {
    const ts = targets(tool, input, root), outside: string[] = [], guarded = new Set<string>();
    // 写的是文件夹时，里面含有名单项也算。allowed 里可以是文件夹（“这次对话都允许”）或单篇笔记（你在对话里用 @ 提到的）
    for (const t of ts) { const r = relPath(t.path, root); if (r === null) { outside.push(slash(t.path)); continue; } if (!t.scope && allowed.has(r)) continue; for (const g of anyHit(r, L.askRead, true)) if (!allowed.has(folder(g))) guarded.add(folder(g)); }
    if (outside.length) return res('ask', '要读仓库之外的位置', {kind: 'read', paths: outside});
    if (guarded.size) return res('ask', '读取前先问的文件夹', {kind: 'read', paths: ts.map(t => relPath(t.path, root)), folders: [...guarded]});
    if (ts.some(t => !t.scope && relPath(t.path, root) === '')) return res('ask', '要读的是整个仓库', {kind: 'read', paths: ['']});
    return res('default', '', {kind: 'read'});
  }
  if (WRITE_TOOLS.has(tool)) {
    if (mode === 'read') return res('deny', '这一段对话是只读的', {kind: 'write'});
    const ts = targets(tool, input, root).map(t => relPath(t.path, root));
    if (ts.some(r => r === null)) return res('deny', '不能改仓库之外的文件', {kind: 'write'});
    if (ts.includes('')) return res('deny', '不能动整个仓库', {kind: 'write'});
    // 目标是文件夹时（删除、移动），里面含有名单项也算
    const blocked = ts.flatMap(r => anyHit(r as string, L.noWrite, true));
    if (blocked.length) return res('deny', `“${folder(blocked[0])}”在不能改的名单里`, {kind: 'write', paths: ts});
    if (mode === 'auto' && ts.length && ts.every(r => anyHit(r as string, L.autoWrite, false).length)) return res('allow', '允许直接改的文件夹', {kind: 'write', paths: ts});
    return res('ask', '改文件前先确认', {kind: 'write', paths: ts});
  }
  if (SHELL_TOOLS.has(tool)) {
    if (mode === 'read') return res('deny', '这一段对话是只读的，不运行命令', {kind: 'shell'});
    const cmd = plain(slash(input.command || ''));
    const named = [...L.askRead, ...L.noWrite].map(folder).filter(f => cmd.includes(plain(f.replace(/\/$/, ''))));
    return res('ask', named.length ? `命令里提到了受保护的位置：${named.join('、')}` : '运行命令前先确认', {kind: 'shell', folders: named});
  }
  return res('default', '', {kind: 'other'});
}

// —— Claude Code 的其余内置工具（不读写仓库文件，也不运行命令的）——
// 交给它的规则让每一种都先来问（acp.ts 的 CLAUDE_ASK），在这里按名字决定。没有列到的一律先问。
// 只影响这段对话自己：待办、后台任务的查看与停下、找工具、报告结果。不碰仓库、不联网、不另起一件事
const OWN = new Set(['TodoWrite', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell', 'ToolSearch', 'ListAgents', 'ReportFindings', 'CronList', 'WaitForMcpServers', 'RefreshMcpTools', 'SubagentHandback', 'StructuredOutput']);
// 子代理用的每个工具照样逐个来问；只有自带的几种、参数都认得的才直接开始。自己写的（包括和自带的同名的）可能另有设置，先问
const HELPERS = new Set(['general-purpose', 'Explore', 'Plan', 'claude', 'fork']), HELPER_ARGS = new Set(['description', 'prompt', 'subagent_type', 'model', 'effort', 'run_in_background', 'name']);
/** 自己写的一个子代理：名字（认不出写法的是 '*'）与它要不要在另外的环境里运行（isolation）：没有写为空，写了但认不出的按 'worktree' */
export interface OwnHelper { name: string; isolation: string }
/** 读一份子代理定义（.claude/agents 里的 .md）。Claude 只认开头属性里的 name，没有的不当子代理，返回 null。cut：text 只是文件的开头一段；开头属性到这里还没完时抛错 */
export function ownHelper(text: string, cut = false): OwnHelper | null{
  const head = /^\ufeff?---[^\S\n]*\n([^]*?)\n---/.exec(text.replace(/\r\n?/g, '\n'))?.[1]; if (head === undefined) { if (cut && /^\ufeff?---/.test(text)) throw new Error('开头属性没有读完'); return null; }
  const said = (key: string) => [...head.matchAll(new RegExp(`^["']?${key}["']?[^\\S\\n]*:(.*)$`, 'gm'))].map(m => m[1].replace(/(^|\s)#.*$/, '').trim().replace(/^(["'])(.*)\1$/, '$2').trim()), [name, twice] = said('name');
  if (name === undefined && !/name|[\\{]/i.test(head)) return null;
  // isolation 这个键写在哪里都算（缩进的、{} 里的、带引号的），键名里有转义、认不出是不是它的也算。只写了一次、那一行写明 remote 的照它说的；空的、分行的、写了几次的、别的值，都按会复制仓库算
  const keys = head.replace(/^[^\S\n]*#.*$/gm, '').match(/(?:^|[\s{,?])["']?isolation["']?\s*:|(?:^|[{,?])\s*"[^"\n]*\\[^"\n]*"\s*:/gm)?.length ?? 0;
  const remote = keys === 1 && said('isolation')[0] === 'remote' && !/^["']?isolation\b.*\n(?:[^\S\n]*\n)*[^\S\n]+\S/m.test(head);
  return {name: !name || twice !== undefined || /^[|>&*!"'[{]|\\/.test(name) ? '*' : name, isolation: !keys ? '' : remote ? 'remote' : 'worktree'};
}
// 会在仓库里留下东西：只读时拒绝
const COPY = '会在 .claude/worktrees/ 另外复制一份仓库，副本不在当前保护范围内', LEAVES = new Map([['EnterWorktree', COPY], ['ExitWorktree', '会离开复制出来的那份仓库，可能把它删掉'], ['CronCreate', '会建一个定时任务，可能写进仓库的 .claude/'], ['CronDelete', '会删掉一个定时任务，可能改仓库的 .claude/']]);
/** own：使用者自己写的子代理（仓库与使用者的 .claude/agents），读不出来时为 null。和自带的同名时 Claude 用自己写的那份，所以先问 */
export function decideClaude(tool: string, input: ToolInput, mode: PermissionMode, own: OwnHelper[] | null): PolicyResult{
  const helper = tool === 'Agent' || tool === 'Task', type = looseString(input.subagent_type ?? ''), lower = (type ? [type] : ['general-purpose', 'claude', 'fork']).map(x => x.toLowerCase());
  const mine = helper && own ? own.filter(x => x.name === '*' || lower.includes(x.name.toLowerCase())) : [], isolation = helper ? input.isolation || mine.find(x => x.isolation)?.isolation : undefined;
  const left = isolation ? isolation === 'worktree' ? COPY : '会在这台电脑之外另开一个环境来做' : helper && !own && mode === 'read' ? '读不出自己写的子代理的设置' : LEAVES.get(tool);
  if (left) return mode === 'read' ? {decision: 'deny', reason: '这一段对话是只读的', kind: 'other'} : {decision: 'ask', reason: left, kind: 'other'};
  if (tool === 'EnterPlanMode' || tool === 'ExitPlanMode') return {decision: 'deny', reason: '潮线里不使用计划模式', kind: 'other'};
  if (helper && (!own || mine.length)) return {decision: 'ask', reason: own ? `子代理${type ? `“${type}”` : ''}是自己写的，设置可能和自带的不同` : '读不出自己写的子代理的设置，先问', kind: 'other'};
  if (OWN.has(tool) || (helper && (input.subagent_type === undefined || HELPERS.has(type)) && Object.keys(input).every(k => HELPER_ARGS.has(k)))) return {decision: 'allow', reason: '', kind: 'other'};
  return {decision: 'ask', reason: '用这个工具前先确认', kind: 'other'};
}
