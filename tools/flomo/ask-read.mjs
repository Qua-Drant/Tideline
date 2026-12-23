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
/** 去掉当初加的那几个字。配置后来改过、认不准时返回 null */
export function removeAskRead(text, {at, insert}){
  if (text.slice(at, at + insert.length) === insert) return text.slice(0, at) + text.slice(at + insert.length);
  // 前面的内容变过：只有这几个字恰好出现一次才去掉
  const i = text.indexOf(insert); return i >= 0 && text.indexOf(insert, i + 1) < 0 ? text.slice(0, i) + text.slice(i + insert.length) : null;
}
