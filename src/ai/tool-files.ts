// 代理的一次工具调用里提到了哪些文件：content 里的 diff、locations、rawInput 三处一起取，去掉写法完全相同的。
// 各家的写法不同：路径可能在数组或嵌套的对象里，可能只写在补丁文本里，改名和移动有源与目标两处。
// 纯函数，不碰界面和磁盘；位置指向哪里、能不能读写由 acp.ts 的 judge 判断。
import type {AcpRawInput, AcpToolCall, ToolRecord} from './types.ts';

// 参数名去掉 _ 与 -、不分大小写后比较
const plain = (k: string): string => k.toLowerCase().replace(/[_-]/g, '');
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
// 写明了文件，又有这些参数，就是要改文件
const WRITES = new Set(['content', 'filetext', 'oldstring', 'newstring', 'oldstr', 'newstr', 'oldtext', 'newtext', 'newsource', 'replacementcontent', 'replacementchunks', 'codecontent', 'edits', 'changes', 'filechanges', 'movepath', 'moveto', 'renameto', 'destination', 'destinationpath', 'destpath', 'dest', 'dst', 'newpath', 'topath']);

// git 给带中文等字符的路径加引号，字符写成八进制
function unquote(s: string): string{
  if (!/^".*"$/.test(s)) return s;
  const bytes: number[] = [], put = (x: string) => bytes.push(...new TextEncoder().encode(x));
  for (const m of s.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)) if (m[1]) bytes.push(parseInt(m[1], 8)); else put(m[2] ? ({t: '\t', n: '\n', r: '\r'} as Record<string, string>)[m[2]] ?? m[2] : m[3]);
  return new TextDecoder().decode(new Uint8Array(bytes));
}
/** 补丁文本里的文件：*** Add/Update/Delete File、*** Move to，以及 diff -u 与 git 的写法。不是补丁时为空 */
export function patchPaths(text: string): string[]{
  const out: string[] = [], lines = text.split(/\r?\n/), git = lines.some(l => l.startsWith('diff --git ')), add = (p: string) => { const x = unquote(p.split('\t')[0].trim()); if (x && x !== '/dev/null') out.push(x); };
  lines.forEach((l, i) => {
    const head = /^\s*\*\*\* (?:(?:Add|Update|Delete) File|Move to):\s*(.+)$/.exec(l) || /^(?:rename|copy) (?:from|to) (.+)$/.exec(git ? l : ''); if (head) { add(head[1]); return; }
    // 只改权限、二进制等没有 --- / +++ 两行的：看 diff --git 这一行（两边是同一个名字）
    const same = /^diff --git (?:a\/(.+) b\/\1|"a\/(.+)" "b\/\2")$/.exec(l); if (same) { add(same[1] ?? `"${same[2]}"`); return; }
    if (!l.startsWith('--- ') || !lines[i + 1]?.startsWith('+++ ') || !(git || lines[i + 2]?.startsWith('@@'))) return;
    const two = [l.slice(4), lines[i + 1].slice(4)].map(s => unquote(s.split('\t')[0].trim())), prefixed = two.every((s, k) => s === '/dev/null' || s.startsWith(k ? 'b/' : 'a/'));
    for (const s of two) if (s !== '/dev/null') add(prefixed ? s.slice(2) : s);
  });
  return out;
}
function rawPaths(raw: unknown): {paths: string[]; writes: boolean}{
  const paths: string[] = []; let writes = false, clear = false;
  const add = (p: string, k = '') => { paths.push(p); if (!VAGUE.has(k)) clear = true; };
  const take = (k: string, v: unknown, listed = false): void => {
    if (WRITES.has(k) && v !== undefined && v !== null) writes = true;
    if (typeof v === 'string') { if (PATCHES.has(k)) { const inside = patchPaths(v); if (inside.length) writes = true; for (const p of inside) add(p); } if (v && !web(v) && (PATHS.has(k) || (MAYBE.has(k) && !/[\r\n]/.test(v)))) add(v, k); }
    else if (Array.isArray(v)) for (const x of v) take(k, x, true);
    else if (v && typeof v === 'object') {
      // 键里没有 / 或 . 的（LICENSE），要整个对象都像以路径为键才算：没有认得的字段名，值都是对象
      const field = (q: string) => [PATHS, MAYBE, WRITES].some(x => x.has(plain(q))), pure = Object.entries(v).every(([q, x]) => !field(q) && x && typeof x === 'object' && !Array.isArray(x));
      for (const [q, x] of Object.entries(v)) { if (KEYED.has(k) && !listed && !field(q) && (pure || /[\\/.]/.test(q))) add(q); take(plain(q), x); }
      // 只给新名字的改名：新名字在原来的文件夹里
      const o = v as Record<string, unknown>, to = o.new_name ?? o.newName, from = o.path ?? o.file_path ?? o.filePath; if (typeof to === 'string' && to && typeof from === 'string') { writes = true; add(/[\\/]/.test(to) ? to : from.replace(/[^\\/]*$/, '') + to); }
    }
  };
  take('', raw); return {paths, writes: writes && clear};
}

/** 一次工具调用（通知或权限请求）里提到的全部文件。gap：有一项没写明是哪个文件 */
export function filesOf(tc: AcpToolCall): Pick<ToolRecord, 'paths' | 'diffs' | 'writes' | 'gap'>{
  const diffs = (Array.isArray(tc.content) ? tc.content : []).filter(c => c?.type === 'diff'), locations = Array.isArray(tc.locations) ? tc.locations : [], raw = rawPaths(tc.rawInput);
  const known = (p: unknown): p is string => typeof p === 'string' && p !== '', paths = [...new Set([...diffs.map(d => d.path), ...locations.map(l => l?.path)].filter(known).concat(raw.paths))];
  // 只有一个文件时，没写路径的 diff 就是它的
  return {paths, diffs, writes: raw.writes || diffs.length > 0, gap: locations.some(l => !known(l?.path)) || (paths.length > 1 && diffs.some(d => !known(d.path)))};
}
const filled = (raw: AcpRawInput | undefined): AcpRawInput | undefined => raw && Object.keys(raw).length ? raw : undefined;
/** 把同一个编号的又一条通知（或请求本身）并进来：文件取并集，其余以后来的为准 */
export function merge(old: ToolRecord | undefined, tc: AcpToolCall): ToolRecord{
  const now = filesOf(tc), meta = tc._meta?.['codebuddy.ai/toolName'];
  return {kind: tc.kind && tc.kind !== 'other' ? tc.kind : old?.kind, name: tc._meta?.claudeCode?.toolName || tc.name || (typeof meta === 'string' ? meta : '') || old?.name, title: tc.title || old?.title, raw: filled(tc.rawInput) || old?.raw,
    paths: [...new Set([...(old?.paths || []), ...now.paths])], diffs: now.diffs.length ? now.diffs : old?.diffs || [], writes: now.writes || !!old?.writes, gap: now.gap || !!old?.gap};
}
