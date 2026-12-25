// 代理的一次工具调用里提到了哪些文件：content 里的 diff、locations、rawInput 三处一起取，去掉写法完全相同的。
// 各家的写法不同：路径可能在数组或嵌套的对象里，可能只写在补丁文本里，改名和移动有源与目标两处。
// 纯函数，不碰界面和磁盘；位置指向哪里、能不能读写由 acp.ts 的 judge 判断。
import type {AcpRawInput, AcpToolCall, ToolClaim, ToolRecord} from './types.ts';

// 参数名去掉 _ 与 -、不分大小写后比较
const plain = (k: string): string => k.toLowerCase().replace(/[_-]/g, '');
// 写明了：不是空的，也不只是空格
export const given = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
// 网址不是文件
const web = (s: string) => /^(https?|data):/i.test(s);
const PATHS = new Set(['path', 'paths', 'filepath', 'filepaths', 'filename', 'filenames', 'notebookpath', 'targetfile', 'targetpath', 'absolutepath', 'relativepath', 'relpath', 'movepath', 'moveto', 'renameto',
  'sourcepath', 'sourcefile', 'srcpath', 'src', 'destination', 'destinationpath', 'destinationfile', 'destpath', 'destfile', 'dest', 'dstpath', 'dst', 'frompath', 'topath', 'oldpath', 'newpath', 'oldfilepath', 'newfilepath',
  'searchpath', 'searchdirectory', 'directorypath', 'directory', 'dir', 'folder']);
// 也可能装着一段正文的参数名：只有一行字的才当路径
const MAYBE = new Set(['file', 'files', 'source', 'target', 'from', 'to']);
const PATCHES = new Set(['input', 'patch', 'patchtext', 'diff', 'unifieddiff']);
// 以路径为键的对象：{changes: {'想法/a.md': {…}}}。只看参数本身就是对象的；数组里的每一项是一条记录，它的键是字段名
const KEYED = new Set(['changes', 'filechanges', 'files', 'edits']);
// from、to 一类也可能是人或网址：单凭它们和一段正文，不算要改文件（发消息的工具也有 to 和 content）
const VAGUE = new Set(['source', 'target', 'from', 'to']);
// 移动、改名的去处
const MOVES = ['movepath', 'moveto', 'renameto', 'destination', 'destinationpath', 'destinationfile', 'destpath', 'destfile', 'dest', 'dstpath', 'dst', 'newpath', 'newfilepath', 'topath'];
// 写明了文件，又有这些参数，就是要改文件
const WRITES = new Set(['content', 'filetext', 'filecontent', 'oldstring', 'newstring', 'oldstr', 'newstr', 'oldtext', 'newtext', 'newsource', 'replacementcontent', 'replacementchunks', 'codecontent', 'edits', 'changes', 'filechanges', ...MOVES]);

// git 给带中文等字符的路径加引号，字符写成八进制
function unquote(s: string): string{
  if (!/^".*"$/.test(s)) return s;
  const bytes: number[] = [], put = (x: string) => bytes.push(...new TextEncoder().encode(x));
  for (const m of s.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)) if (m[1]) bytes.push(parseInt(m[1], 8)); else put(m[2] ? ({t: '\t', n: '\n', r: '\r'} as Record<string, string>)[m[2]] ?? m[2] : m[3]);
  return new TextDecoder().decode(new Uint8Array(bytes));
}
const trim = (s: string) => s.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '');
/**
 * 补丁文本里的文件：*** Add/Update/Delete File、*** Move to，以及 diff -u 与 git 的写法。不是补丁时为空；没写名字的一项是空串。
 * 指令前面有空格的：在 Update File 或 diff 的正文里是笔记的内容，不算；其余地方照样算（Codex 与 DeepSeek 的解析都认）
 */
export function patchPaths(text: string): string[]{
  const out: string[] = [], lines = text.split(/\r?\n/), git = lines.some(l => l.startsWith('diff --git ')), add = (p: string) => { const x = unquote(trim(p)); if (x !== '/dev/null') out.push(x); };
  let body = false, update = false;
  lines.forEach((l, i) => {
    const said = body ? l : trim(l), head = /^\*\*\* (Add File|Update File|Delete File|Move to):([^]*)$/.exec(said);
    if (head) { if (head[1] !== 'Move to') body = update = head[1] === 'Update File'; add(head[2]); return; }
    if (/^\*\*\* (Begin|End) Patch/.test(said)) { body = update = false; return; }
    if (update) return;
    const moved = /^(?:rename|copy) (?:from|to) (.+)$/.exec(git ? l : ''); if (moved) { add(moved[1]); return; }
    if (l.startsWith('diff --git ')) body = true;
    // 只改权限、二进制等没有 --- / +++ 两行的：看 diff --git 这一行（两边是同一个名字）
    const same = /^diff --git (?:a\/(.+) b\/\1|"a\/(.+)" "b\/\2")$/.exec(l); if (same) { add(same[1] ?? `"${same[2]}"`); return; }
    if (!l.startsWith('--- ') || !lines[i + 1]?.startsWith('+++ ') || !(git || lines[i + 2]?.startsWith('@@'))) return;
    body = true; const two = [l.slice(4), lines[i + 1].slice(4)].map(s => unquote(s.split('\t')[0].trim())), prefixed = two.every((s, k) => s === '/dev/null' || s.startsWith(k ? 'b/' : 'a/'));
    for (const s of two) if (s !== '/dev/null') add(prefixed ? s.slice(2) : s);
  });
  return out;
}
function rawPaths(raw: unknown): {paths: string[]; writes: boolean; clear: boolean; gap: boolean}{
  const paths: string[] = []; let writes = false, clear = false, gap = false;
  const add = (p: string, k = '') => { paths.push(p); if (!VAGUE.has(k)) clear = true; };
  // listed：v 是数组里的一项；item：v 在数组的某一项里面
  const take = (k: string, v: unknown, listed = false, item = false): void => {
    if (WRITES.has(k) && v !== undefined && v !== null) writes = true;
    if (typeof v === 'string') { if (PATCHES.has(k)) { const inside = patchPaths(v); if (inside.length) writes = clear = true; for (const p of inside) if (p) add(p); else gap = true; } if (given(v) && !web(v) && (PATHS.has(k) || (MAYBE.has(k) && !/[\r\n]/.test(v)))) add(v, k); }
    else if (Array.isArray(v)) { for (const x of v) take(k, x, true, true); return; }
    else if (v && typeof v === 'object') {
      const before = paths.length;
      // 键里没有 / 或 . 的（LICENSE），要整个对象都像以路径为键才算：没有认得的字段名，值都是对象
      const field = (q: string) => [PATHS, MAYBE, WRITES].some(x => x.has(plain(q))), pure = Object.entries(v).every(([q, x]) => !field(q) && x && typeof x === 'object' && !Array.isArray(x));
      for (const [q, x] of Object.entries(v)) { if (KEYED.has(k) && !listed && !field(q) && (pure || /[\\/.]/.test(q))) { if (given(q)) add(q); else gap = true; } take(plain(q), x, false, item); }
      // 只给新名字的改名：新名字在原来的文件夹里
      const o = v as Record<string, unknown>, to = o.new_name ?? o.newName, from = o.path ?? o.file_path ?? o.filePath; if (given(to) && typeof from === 'string') { writes = true; add(/[\\/]/.test(to) ? to : from.replace(/[^\\/]*$/, '') + to); }
      if (listed && (PATHS.has(k) || k === 'files') && paths.length === before) gap = true;
      return;
    }
    // 几个文件里的一项，或移动的去处，写了却是空的或不是字符串
    if (!given(v) && ((item && PATHS.has(k)) || (listed && k === 'files') || (MOVES.includes(k) && v !== undefined && v !== null))) gap = true;
  };
  take(typeof raw === 'string' ? 'input' : '', raw); return {paths, writes, clear, gap};
}

/** 一次工具调用（通知或权限请求）里提到的全部文件，照 ToolRecord 的说明 */
export function filesOf(tc: AcpToolCall): Pick<ToolRecord, 'paths' | 'diffs' | 'writes' | 'clear' | 'gap' | 'loose'>{
  const diffs = (Array.isArray(tc.content) ? tc.content : []).filter(c => c?.type === 'diff'), locations = Array.isArray(tc.locations) ? tc.locations : [], raw = rawPaths(tc.rawInput), shown = [...diffs.map(d => d.path), ...locations.map(l => l?.path)].filter(given);
  return {paths: [...new Set(shown.concat(raw.paths))], diffs, writes: raw.writes, clear: raw.clear || shown.length > 0, gap: raw.gap || locations.some(l => !given(l?.path)), loose: diffs.some(d => !given(d.path))};
}

// 各家的工具名（写法同 plain）→ policy.ts 认得的工具名
const TOOLS = new Map(Object.entries({Read: 'read readfile viewfile readimage notebookread', Glob: 'glob', Grep: 'grep grepsearch findbyname listdir searchfiles', LS: 'ls', Edit: 'edit', MultiEdit: 'multiedit', NotebookEdit: 'notebookedit',
  Write: 'write writefile writetofile editfile replacefilecontent multireplacefilecontent applypatch deletefile createfile movefile renamefile', Bash: 'bash powershell pwsh shell exec runcommand executecommand shellcommand execcommand runshellcommand'}).flatMap(([tool, names]) => names.split(' ').map(n => [n, tool] as const)));
export const toolOf = (name: string | undefined): string => TOOLS.get(plain(name || '')) || '';
/** 工具名或请求的类别（kind）说的是读、搜索、改还是命令；看不出为空 */
export function claimOf(name: string | undefined, kind?: string): ToolClaim[]{
  const tool = toolOf(name), out: ToolClaim[] = /^mcp__/.test(name || '') ? ['mcp'] : tool ? [tool === 'Read' ? 'read' : tool === 'Bash' ? 'shell' : /^(Glob|Grep|LS)$/.test(tool) ? 'search' : 'write'] : [];
  if (kind === 'edit' || kind === 'delete' || kind === 'move') out.push('write'); else if (kind === 'read' || kind === 'search') out.push(kind); else if (kind === 'execute') out.push('shell');
  return out;
}
/** 既能看又能改的编辑工具：看它的 command。还没有 command 时为空 */
export const editorClaim = (r: {name?: string; title?: string}, raw: AcpRawInput | undefined): ToolClaim[] => [r.name, r.title].includes('str_replace_editor') && raw?.command ? [raw.command === 'view' ? 'read' : 'write'] : [];
/** 要运行的命令，照代理的几种写法找，写了几处不同的都算；没有写明时为空 */
export const commandsOf = (raw: AcpRawInput | undefined): string[] => [...new Set([raw?.command, raw?.cmd, raw?.argv, raw?.CommandLine].map((c: unknown) => (Array.isArray(c) ? c.join(' ') : typeof c === 'string' ? c : '').trim()).filter(Boolean))];
const filled = (raw: AcpRawInput | undefined): AcpRawInput | undefined => raw && Object.keys(raw).length ? raw : undefined;
// 后一条的参数是前一条的补全：原有的字段都在，值没变
const completes = (old: AcpRawInput, now: AcpRawInput): boolean => Object.entries(old).every(([k, v]) => JSON.stringify(v) === JSON.stringify(now[k as keyof AcpRawInput]));
/**
 * 把同一个编号的又一条通知（或请求本身）并进来：说过的类别、文件、命令、搜索范围取并集，其余以后来的为准。
 * 参数一路只是在补全的（Claude 收完一个字段报一次，先有 pattern、后有 path），搜索范围只看补全后的；有一条改了、少了字段，或换了工具，说过的就都留着
 */
export function merge(old: ToolRecord | undefined, tc: AcpToolCall): ToolRecord{
  const now = filesOf(tc), meta = tc._meta?.['codebuddy.ai/toolName'], names = [tc._meta?.claudeCode?.toolName, tc.name, typeof meta === 'string' ? meta : ''].filter(n => !!n), own = names[0], kind = tc.kind && tc.kind !== 'other' ? tc.kind : undefined, name = own || old?.name, title = tc.title || old?.title, raw = filled(tc.rawInput);
  // 有的代理没有工具名和类别，标题就是工具名
  const claims = [...(old?.claims || []), ...claimOf(own || (kind ? '' : tc.title), kind), ...names.slice(1).flatMap(n => claimOf(n)), ...editorClaim({name, title}, raw), ...(now.diffs.length ? ['write' as const] : [])];
  const base = raw && [raw.path, raw.SearchPath, raw.DirectoryPath, raw.directory, raw.dir, raw.Path].find(given) || '', tool = toolOf(name || (kind ? '' : title)), search = raw && (typeof raw.pattern === 'string' || /^(Glob|Grep|LS)$/.test(tool)) ? [{tool, pattern: String(raw.pattern ?? ''), path: base}] : [];
  const said = old?.searches || [], steady = !old || (old.steady && toolOf(old.name || old.title) === toolOf(name || title) && (!tc.rawInput || !old.raw || completes(old.raw, tc.rawInput)));
  return {kind: kind ?? old?.kind, name, title, raw: raw || old?.raw, commands: [...new Set([...(old?.commands || []), ...commandsOf(raw)])], claims: [...new Set(claims)], steady, searches: steady && search.length ? search : [...said, ...search.filter(s => !said.some(x => x.tool === s.tool && x.pattern === s.pattern && x.path === s.path))],
    paths: [...new Set([...(old?.paths || []), ...now.paths])], diffs: now.diffs.length ? now.diffs : old?.diffs || [], writes: now.writes || !!old?.writes, clear: now.clear || !!old?.clear, gap: now.gap || !!old?.gap, loose: now.loose || !!old?.loose};
}
