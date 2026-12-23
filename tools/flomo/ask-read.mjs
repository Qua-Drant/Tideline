// 把 想法/flomo/ 加进 潮线/配置.md 的“读取前先问”名单（ai.askRead）：只插入几个字，其余一个字节都不动；加完用插件和 MCP 的读法各验一遍。
import {isDeepStrictEqual} from 'node:util';
import YAML from 'yaml';
import {canReadByPolicy, loadLivePolicy} from '../../mcp/src/security.ts';
import {decide, defaultLists} from '../../src/ai/policy.ts';
import {FLOMO_DIR} from '../../src/data/ideas.ts';
import {FOLDERS, Index} from '../../src/data/index.ts';
import {splitFm} from '../../src/data/frontmatter.ts';
import {stop} from './files.mjs';

export const CONFIG = FOLDERS.config;
const BY_HAND = `请在潮线的“设置 › AI”里把“${FLOMO_DIR}”加进“读取前先问”，再重新运行`;
const yamlOf = text => { const {fm} = splitFm(text); return {start: fm.indexOf('\n') + 1, fm}; };

/** 名单里已经有了（或有它的上级）吗：插件的判断和 MCP 的判断都要成立 */
export function askReadEffective(root, text, configDir){
  const probe = [FLOMO_DIR + '2023/x.md', FLOMO_DIR + '附件/x.png'], {fm} = yamlOf(text), data = YAML.parse(fm.replace(/^---.*\r?\n|---[ \t]*\r?\n?$/g, '')) || {};
  const {askRead, noWrite, autoWrite} = new Index({files: () => [], frontmatter: () => null, read: async () => '', onChange: () => () => {}, configDir}).parseConfig(data).ai;
  const plugin = probe.every(p => decide({tool: 'Read', input: {file_path: p}, root, lists: {askRead, noWrite, autoWrite}}).decision === 'ask') && ['Grep', 'Glob', 'LS'].every(tool => decide({tool, input: {path: FLOMO_DIR, pattern: '*'}, root, lists: {askRead, noWrite, autoWrite}}).decision === 'ask');
  const live = loadLivePolicy(root, configDir), options = {configDir, allowAskReadPaths: [], vaultRealpath: root}; return plugin && !live.degraded && probe.every(p => !canReadByPolicy(p, live, options));
}

/** 算出要插入什么、插在哪里（按字符）；认不准的写法不改，请使用者自己加 */
export function planAskRead(text, configDir){
  const {fm, start} = yamlOf(text); if (!fm) stop(`“${CONFIG}”没有属性块，没法加名单。${BY_HAND}`);
  const end = fm.search(/---[ \t]*(?:\r?\n)?$/), src = fm.slice(start, end), eol = fm.includes('\r\n') ? '\r\n' : '\n', doc = YAML.parseDocument(src); if (doc.errors.length || (doc.contents && !YAML.isMap(doc.contents))) stop(`“${CONFIG}”的属性块有语法错误，没有动它`);
  const ai = doc.contents?.get('ai', true), lineEnd = at => { const n = src.indexOf('\n', at); return n < 0 ? src.length : n + 1; }, col = at => src.slice(src.lastIndexOf('\n', at - 1) + 1, at), defaults = defaultLists(configDir).askRead; let at, insert;
  if (ai === undefined) { at = src.length; insert = ['ai:', '  askRead:', ...[...defaults, FLOMO_DIR].map(x => '    - ' + x), ''].join(eol); }
  else if (YAML.isMap(ai) && !ai.flow && ai.items.length) {
    const list = ai.get('askRead', true);
    if (list === undefined) { at = ai.items[0].key.range[0]; const pad = col(at); if (pad.trim()) stop(BY_HAND); at -= pad.length; insert = pad + 'askRead:' + eol + [...defaults, FLOMO_DIR].map(x => `${pad}  - ${x}${eol}`).join(''); }
    else if (YAML.isSeq(list) && list.flow) { at = list.range[1] - 1; if (src[at] !== ']') stop(BY_HAND); const inner = src.slice(list.range[0] + 1, at).trimEnd(); insert = (!inner ? '' : inner.endsWith(',') ? ' ' : ', ') + FLOMO_DIR; at = list.range[0] + 1 + inner.length; if (inner.includes('#')) stop(BY_HAND); }
    else if (YAML.isSeq(list) && list.items.length) { const last = list.items.at(-1), head = src.slice(src.lastIndexOf('\n', last.range[0] - 1) + 1, last.range[0]); if (!YAML.isScalar(last) || !/^[ \t]*-[ \t]+$/.test(head)) stop(BY_HAND); at = lineEnd(last.range[1]); insert = head + FLOMO_DIR + eol; }
  }
  if (insert === undefined) stop(`“${CONFIG}”里 ai.askRead 的写法认不准，没有动它。${BY_HAND}`);
  const next = text.slice(0, start + at) + insert + text.slice(start + at), before = doc.toJS() || {}, after = YAML.parse(next.slice(start, end + insert.length)) || {}, had = before.ai?.askRead ?? defaults;
  if (!isDeepStrictEqual(after, {...before, ai: {...before.ai, askRead: [...had, FLOMO_DIR]}})) stop(`往“${CONFIG}”里加名单时核对不上，没有动它。${BY_HAND}`);
  return {at: start + at, insert, next};
}
/** 撤销时去掉加进去的那一项。没动过当初加的那一段就恢复原样，动过就只去掉这一项；改完重新解析核对，认不准时返回 null */
export function removeAskRead(text, {at, insert}){
  const {fm, start} = yamlOf(text); if (!fm) return null;
  const end = fm.search(/---[ \t]*(?:\r?\n)?$/), src = fm.slice(start, end), doc = YAML.parseDocument(src); if (doc.errors.length || (doc.contents && !YAML.isMap(doc.contents))) return null;
  const now = doc.toJS() ?? {}, mine = x => typeof x === 'string' && x.replace(/\/*$/, '/') === FLOMO_DIR, had = now.ai?.askRead; if (had === undefined) return text; if (!Array.isArray(had)) return null;
  if (!had.some(mine)) return text; // 使用者已经自己去掉了
  const only = {...now, ai: {...now.ai, askRead: had.filter(x => !mine(x))}}, build = (from, to, by = '') => src.slice(0, from) + by + src.slice(to), means = (next, want) => { const d = YAML.parseDocument(next); return !d.errors.length && isDeepStrictEqual(d.toJS() ?? {}, want); }, done = next => text.slice(0, start) + next + text.slice(end);
  // 当初加的那几个字还在，后面也没有接着写东西：整段去掉
  const i = src.startsWith(insert, at - start) ? at - start : src.indexOf(insert);
  if (i >= 0 && (i === at - start || src.indexOf(insert, i + 1) < 0)) {
    const key = /^([ \t]*)(ai|askRead):/.exec(insert), added = key && YAML.parse(insert)[key[2]], next = build(i, i + insert.length); let want = only;
    if (key) { const {ai, ...top} = now, {askRead, ...rest} = ai; want = key[2] === 'ai' ? isDeepStrictEqual(ai, added) && top : isDeepStrictEqual(askRead, added) && {...top, ai: rest}; if (/^[ \t]*/.exec(src.slice(i + insert.length))[0].length > key[1].length) want = false; }
    if (want && means(next, want)) return done(next);
  }
  // 只去掉这一项
  const list = doc.getIn(['ai', 'askRead'], true); if (!YAML.isSeq(list)) return null; const n = list.items.findIndex(x => YAML.isScalar(x) && mine(x.value)); if (n < 0) return null;
  const [from, to] = list.items[n].range; let next;
  if (list.flow) { const after = list.items[n + 1]?.range?.[0], before = list.items[n - 1]?.range?.[1], [a, b] = after !== undefined ? [from, after] : before !== undefined ? [before, to] : [list.range[0] + 1, list.range[1] - 1]; if (src.slice(a, b).includes('#')) return null; next = build(a, b); }
  else {
    const line = src.lastIndexOf('\n', from - 1) + 1, stop = src.indexOf('\n', to) + 1, head = /^([ \t]*)-[ \t]+$/.exec(src.slice(line, from)), tail = /^[ \t]*(#.*?)?\r?\n$/.exec(src.slice(to, stop)); if (!head || !tail) return null;
    next = build(line, stop, tail[1] ? head[1] + src.slice(to, stop).trimStart() : ''); // 这一行后面写的注释留下
    if (had.length === 1) { const colon = /^[ \t]*askRead[ \t]*:/m.exec(src); if (!colon || colon.index > line) return null; const k = colon.index + colon[0].length; next = next.slice(0, k) + ' []' + next.slice(k); } // 空着会被当成默认名单
  }
  return means(next, only) ? done(next) : null;
}
