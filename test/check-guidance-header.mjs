// 指引页顶栏（AI 助手关闭时）的“接入 AI 助手”按钮与左侧提示文字的排版。  node test/check-guidance-header.mjs
// 1.1.0 起按钮里的图标和文字贴着手绘框上沿：#connection > button.g28-connect 用 place-items:normal 撤掉 #connection > button 的
// grid 居中，同时把 flex 的 align-items 也改回 normal（拉伸），图标和文字落到 32px 高的按钮顶端。视图变窄时按钮还会被压窄、文字折到框外，
// 提示文字折成两行后第一行被纸面顶部的渐隐遮住。
// 做法：按 tools/build.mjs 的 STYLE_FILES 顺序读 src/styles/*.css，用一个小的选择器匹配与层叠，算出这两个元素最终生效的值：
//   - 按钮：flex 布局、align-items:center、不收缩、不折行；
//   - 提示文字：一行显示，放不下时省略号截断（可以收缩到 0）；
//   - 全部样式里，同一条规则不能既设 flex 布局又设 place-items（place-items 会连带改 align-items，就是这次的根因）。
// @container / @media 里的规则单独再算一遍（当作条件都成立），窄视图下也不能把上面的值改掉。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STYLE_FILES = ['fonts.css', 'reset.css', 'prototype.css', 'container.css', 'narrow.css', 'ai.css'];

let n = 0;
const ok = (what, fn) => { n++; try { fn(); console.log(`✓ ${what}`); } catch (e) { console.error(`✗ ${what}\n  ${e.message}`); process.exitCode = 1; } };

// —— 解析：规则（选择器、声明、所在文件与行、外层条件）
const strip = css => css.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
function close(text, from){ // text[from] 是 '{'，返回配对的 '}' 位置（跳过引号）
  let depth = 0, quote = '';
  for (let i = from; i < text.length; i++) { const c = text[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c; else if (c === '{') depth++; else if (c === '}' && !--depth) return i; }
  throw new Error('花括号不配对');
}
function split(text, sep){ // 在括号、方括号和引号之外按 sep 拆分
  const out = []; let cur = '', depth = 0, quote = '';
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (quote) { cur += c; if (c === '\\') cur += text[++i]; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c; else if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--;
    if (c === sep && !depth) { out.push(cur); cur = ''; } else cur += c; }
  out.push(cur); return out.map(s => s.trim()).filter(Boolean);
}
const rules = [];
function parse(text, file, offset, cond){
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i); if (open < 0) break;
    const end = close(text, open), prelude = text.slice(i, open).trim(), body = text.slice(open + 1, end);
    const line = text.slice(0, open).split('\n').length + offset;
    if (prelude.startsWith('@')) { if (/^@(container|media|supports)\b/.test(prelude)) parse(body, file, line - 1, prelude); }
    else rules.push({file, line, cond, selectors: split(prelude, ','), decls: split(body, ';').map(d => { const k = d.indexOf(':'); const v = d.slice(k + 1).trim(); return {prop: d.slice(0, k).trim().toLowerCase(), value: v.replace(/\s*!important$/i, '').trim(), important: /!important$/i.test(v)}; }), order: rules.length});
    i = end + 1;
  }
}
for (const f of STYLE_FILES) parse(strip(fs.readFileSync(path.join(root, 'src/styles', f), 'utf8')), f, 0, null);

// —— 选择器：复合选择器（标签、#id、.class、[属性]、伪类）与组合符（空格、>）；兄弟组合符不建模，按不匹配算
function compound(s){
  const parts = []; let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '*') { i++; continue; }
    if (c === '#' || c === '.') { const m = /^[\w-]+/.exec(s.slice(i + 1)); parts.push({kind: c, name: m[0]}); i += 1 + m[0].length; continue; }
    if (c === '[') { let j = i, d = 0; do { if (s[j] === '[') d++; else if (s[j] === ']') d--; j++; } while (d); const m = /^\[\s*([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))(?:\s+([is]))?)?\s*\]$/i.exec(s.slice(i, j)); assert.ok(m, `读不懂属性选择器 ${s.slice(i, j)}`);
      const fold = m[6]?.toLowerCase() === 'i', value = m[3] ?? m[4] ?? m[5]; parts.push({kind: '[', name: m[1], op: m[2], value: fold ? value.toLowerCase() : value, fold}); i = j; continue; }
    if (c === ':') { const el = s[i + 1] === ':'; const m = /^[\w-]+/.exec(s.slice(i + (el ? 2 : 1))); let j = i + (el ? 2 : 1) + m[0].length, arg = null;
      if (s[j] === '(') { let d = 0, k = j; do { if (s[k] === '(') d++; else if (s[k] === ')') d--; k++; } while (d); arg = s.slice(j + 1, k - 1); j = k; }
      parts.push({kind: el ? '::' : ':', name: m[0].toLowerCase(), arg}); i = j; continue; }
    const m = /^[\w-]+/.exec(s.slice(i)); parts.push({kind: 'tag', name: m[0].toLowerCase()}); i += m[0].length;
  }
  return parts;
}
function complex(sel){ // 从左到右：[{c: 复合, comb: 与左边的组合符}]
  const out = []; let cur = '', depth = 0, comb = null, quote = '';
  const push = () => { if (cur.trim()) { out.push({c: compound(cur.trim()), comb}); comb = null; } cur = ''; };
  for (let i = 0; i < sel.length; i++) { const c = sel[i];
    if (quote) { cur += c; if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--;
    if (!depth && /[\s>+~]/.test(c)) { if (cur.trim()) push(); if (c !== ' ' && c !== '\n' && c !== '\t') comb = c; else if (!comb) comb = ' '; continue; }
    cur += c; }
  push(); out[0].comb = null; return out;
}
const STATE = new Set(['hover', 'focus', 'focus-within', 'focus-visible', 'active', 'disabled', 'checked', 'placeholder-shown', 'empty']);
function matchCompound(parts, el){
  for (const p of parts) {
    if (p.kind === 'tag' && el.tag !== p.name) return false;
    if (p.kind === '#' && el.id !== p.name) return false;
    if (p.kind === '.' && !el.classes.has(p.name)) return false;
    if (p.kind === '::') return false; // 伪元素不是元素本身
    if (p.kind === '[') { let v = el.attrs.get(p.name); if (v === undefined) return false; if (p.fold) v = v.toLowerCase();
      if (p.op === '=' && v !== p.value) return false; if (p.op === '~=' && !v.split(/\s+/).includes(p.value)) return false;
      if (p.op === '^=' && !v.startsWith(p.value)) return false; if (p.op === '$=' && !v.endsWith(p.value)) return false; if (p.op === '*=' && !v.includes(p.value)) return false; }
    if (p.kind === ':') {
      if (p.name === 'is' || p.name === 'where') { if (!split(p.arg, ',').some(s => matches(s, el))) return false; }
      else if (p.name === 'not') { if (split(p.arg, ',').some(s => matches(s, el))) return false; }
      else if (p.name === 'first-child') { if (!el.first) return false; }
      else if (p.name === 'last-child') { if (!el.last) return false; }
      else if (STATE.has(p.name)) return false; // 静止状态
      else return false; // 其余伪类不建模，按不匹配算
    }
  }
  return true;
}
function matchFrom(chain, k, el){
  if (!matchCompound(chain[k].c, el)) return false;
  if (k === 0) return true;
  const comb = chain[k].comb;
  if (comb === '>') return !!el.parent && matchFrom(chain, k - 1, el.parent);
  if (comb === ' ') { for (let a = el.parent; a; a = a.parent) if (matchFrom(chain, k - 1, a)) return true; return false; }
  return false;
}
const matches = (sel, el) => { const ch = complex(sel); return matchFrom(ch, ch.length - 1, el); };
function specificity(sel){
  let a = 0, b = 0, c = 0;
  for (const {c: parts} of complex(sel)) for (const p of parts) {
    if (p.kind === '#') a++; else if (p.kind === '.' || p.kind === '[') b++; else if (p.kind === 'tag' || p.kind === '::') c++;
    else if (p.kind === ':') { if (p.name === 'where') continue;
      if (p.name === 'is' || p.name === 'not') { const best = split(p.arg, ',').map(specificity).sort(cmp).at(-1); a += best[0]; b += best[1]; c += best[2]; } else b++; }
  }
  return [a, b, c];
}
const cmp = (x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2];

// —— 层叠：简写展开成长写，再按 !important、特指度、先后取胜
function longhands(prop, value){
  if (prop === 'place-items') { const [al, ju] = value.split(/\s+/); return [['align-items', al], ['justify-items', ju ?? al]]; }
  if (prop === 'flex') { const v = value.split(/\s+/);
    if (v[0] === 'none') return [['flex-grow', '0'], ['flex-shrink', '0'], ['flex-basis', 'auto']];
    if (v[0] === 'auto') return [['flex-grow', '1'], ['flex-shrink', '1'], ['flex-basis', 'auto']];
    const nums = v.filter(x => /^[\d.]+$/.test(x)), basis = v.find(x => !/^[\d.]+$/.test(x));
    return [['flex-grow', nums[0] ?? '1'], ['flex-shrink', nums[1] ?? '1'], ['flex-basis', basis ?? '0%']]; }
  return [[prop, value]];
}
function computed(el, withConditional){
  const win = new Map();
  for (const r of rules) {
    if (r.cond && !withConditional) continue;
    const hit = r.selectors.filter(s => matches(s, el)); if (!hit.length) continue;
    const spec = hit.map(specificity).sort(cmp).at(-1);
    for (const d of r.decls) for (const [prop, value] of longhands(d.prop, d.value)) {
      const old = win.get(prop), cand = {value, important: d.important, spec, order: r.order, at: `${r.file}:${r.line}`};
      if (!old || (cand.important !== old.important ? cand.important : cmp(cand.spec, old.spec) > 0 || (cmp(cand.spec, old.spec) === 0 && cand.order > old.order))) win.set(prop, cand);
    }
  }
  return prop => win.get(prop) ?? {value: undefined, at: '（没有规则设置）'};
}

// —— 元素：和渲染出来的结构一致（src/pages/ai.ts 的外壳 + paper-guidance-r28.ts 的 renderHeader，AI 助手关闭时）
const node = (tag, id, classes, attrs, parent, pos = {}) => ({tag, id, classes: new Set(classes), attrs: new Map(Object.entries(attrs)), parent, first: !!pos.first, last: !!pos.last});
function header(theme){
  const rootEl = node('div', '', ['compass-root'], {'data-theme': theme, 'data-font-scale': '1', 'data-motion': 'brief', 'data-tooltips': 'off'}, null);
  const sheet = node('main', 'sheet', ['sheet'], {}, rootEl);
  const ai = node('section', 'ai', ['page', 'ai', 'ai-off'], {'aria-label': '指引'}, sheet);
  const win = node('div', '', ['ai-window'], {}, ai, {first: true});
  const con = node('div', 'connection', [], {}, win, {first: true});
  return {con, off: node('span', '', ['g28-off'], {}, con, {first: true}), btn: node('button', '', ['g28-connect', 'hand-pill'], {'data-guidance': 'connect', 'aria-label': '接入 AI 助手'}, con, {last: true})};
}
const expect = (get, prop, want, who) => { const g = get(prop); assert.ok(want.includes(g.value), `${who} 的 ${prop} 是 ${g.value}（${g.at}），应为 ${want.join(' 或 ')}`); };

ok('元素模型能对上现有样式（#connection、按钮、提示文字的规则都匹配得到）', () => {
  const {con, off, btn} = header('paper');
  for (const [el, sel] of [[con, '.compass-root #connection'], [btn, '.compass-root #connection > button'], [btn, '.compass-root #connection .g28-connect'], [off, '.compass-root #connection .g28-off']])
    assert.ok(rules.some(r => r.selectors.includes(sel)) && matches(sel, el), `${sel} 没有匹配上`);
});

for (const theme of ['paper', 'night']) for (const cond of [false, true]) {
  const tag = `${theme === 'night' ? '夜航' : '纸本'}${cond ? '（含 @container/@media 规则）' : ''}`;
  ok(`${tag}：接入 AI 助手按钮里的图标和文字垂直居中，不被压窄、不折行`, () => {
    const {btn} = header(theme), get = computed(btn, cond);
    expect(get, 'display', ['inline-flex', 'flex'], '按钮');
    expect(get, 'align-items', ['center'], '按钮');
    expect(get, 'flex-shrink', ['0'], '按钮');
    expect(get, 'white-space', ['nowrap'], '按钮');
  });
  ok(`${tag}：左侧提示文字一行显示，放不下时省略号截断`, () => {
    const {off} = header(theme), get = computed(off, cond);
    expect(get, 'min-width', ['0', '0px'], '提示文字');
    expect(get, 'white-space', ['nowrap'], '提示文字');
    expect(get, 'overflow', ['hidden'], '提示文字');
    expect(get, 'text-overflow', ['ellipsis'], '提示文字');
  });
}

ok('同一条规则不同时设 flex 布局和 place-items（place-items 会连带改掉 align-items）', () => {
  const bad = rules.filter(r => r.decls.some(d => d.prop === 'display' && /^(inline-)?flex$/.test(d.value)) && r.decls.some(d => d.prop === 'place-items')).map(r => `${r.file}:${r.line} ${r.selectors.join(', ')}`);
  assert.deepEqual(bad, []);
});

if (!process.exitCode) console.log(`✓ 指引页顶栏 ${n} 项全部通过`);
