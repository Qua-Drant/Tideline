// 任务页点击顿挫的根因，防复发。  node test/check-render-cost.mjs
// 样式：不在插件根、纸、风景或整页（.compass-root、#sheet、#scenery、section.page 与各页的 id）上用 :has()。
//    1.1.0 加的 .compass-root:has(#today-effort-pop:not([hidden]),#project-link-picker) #r33-more 让根元素受 :has() 影响：
//    页里任何与 :has() 参数有关的增删改（按钮、hidden、焦点……）都会按全部 :has() 规则合并出的失效集
//    （path、line、circle、span……）把根下几千个元素重算样式，点一下任务的同步渲染里样式计算占了两百多毫秒。
//    改成脚本在根上记 data-effort-pop / data-link-picker，“还有 N 项”照旧让开。
// 侧栏展开收起（改尺寸）的重画时机与过渡中跟手见 test/check-resize-live.mjs。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const STYLE_FILES = ['fonts.css', 'reset.css', 'prototype.css', 'container.css', 'narrow.css', 'ai.css'];

let n = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log(`✓ ${what}`); } catch (e) { console.error(`✗ ${what}\n  ${e.message}`); process.exitCode = 1; } };

// —— 样式：拆出每条选择器（含 @container / @media 里的），再按组合符拆成复合选择器
const strip = css => css.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
function split(text, test){ // 在括号、方括号和引号之外，test(字符) 为真处切开
  const out = []; let cur = '', depth = 0, quote = '';
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (quote) { cur += c; if (c === '\\') cur += text[++i]; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c; else if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--;
    if (!depth && test(c)) { out.push(cur); cur = ''; } else cur += c; }
  out.push(cur); return out.map(s => s.trim()).filter(Boolean);
}
const selectors = [];
function parse(text, file, offset){
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i); if (open < 0) break;
    let depth = 0, end = open; for (; end < text.length; end++) { if (text[end] === '{') depth++; else if (text[end] === '}' && !--depth) break; }
    const prelude = text.slice(i, open).trim(), line = text.slice(0, open).split('\n').length + offset;
    if (prelude.startsWith('@')) { if (/^@(container|media|supports)\b/.test(prelude)) parse(text.slice(open + 1, end), file, line - 1); }
    else for (const s of split(prelude, c => c === ',')) selectors.push({file, line, s});
    i = end + 1;
  }
}
for (const f of STYLE_FILES) parse(strip(read('src/styles/' + f)), f, 0);
// 复合选择器本身（:has() 的参数去掉）是否落在大容器上：根、纸、风景、整页
const lower = read('src/pages/lower.ts'), list = s => [...s.matchAll(/'([\w-]+)'/g)].map(m => m[1]);
const pageIds = ['today', 'placeholder', ...list(/const LOWER = \[([^\]]*)\]/.exec(lower)[1]), ...list(/export const PAGES = \[([^\]]*)\]/.exec(lower)[1])];
const WIDE = new RegExp(String.raw`(?:^|[^\w-])(?:\.compass-root|#sheet|\.sheet|#scenery|\.page|${pageIds.map(id => '#' + id).join('|')})(?![\w-])|^(?:html|body|main|:root)(?![\w-])`);
const withoutHas = c => { let out = '', i = 0; while (i < c.length) { const at = c.indexOf(':has(', i); if (at < 0) { out += c.slice(i); break; } out += c.slice(i, at); let d = 0, k = at + 4; do { if (c[k] === '(') d++; else if (c[k] === ')') d--; k++; } while (d && k < c.length); i = k; } return out; };

await ok('样式里不在插件根、纸、风景或整页上用 :has()（会让整页几千个元素跟着重算样式）', () => {
  assert.ok(selectors.length > 1000, `只拆出 ${selectors.length} 条选择器，解析不对`);
  const bad = [];
  for (const {file, line, s} of selectors) for (const c of split(s, ch => /[\s>+~]/.test(ch))) if (c.includes(':has(') && WIDE.test(withoutHas(c))) bad.push(`${file}:${line}  ${s}`);
  assert.deepEqual(bad, [], '这些选择器在大容器上用了 :has()，改成脚本在根上记属性（见 container.css 里 data-effort-pop 那条）：\n  ' + bad.join('\n  '));
});
await ok('投入纸条开着、关联选择器在时“还有 N 项”让开：根属性规则在，脚本按纸条与选择器同步记属性', () => {
  const css = strip(read('src/styles/container.css'));
  for (const attr of ['data-effort-pop', 'data-link-picker']) assert.match(css, new RegExp(String.raw`\.compass-root\[${attr}\] #r33-more[^{]*\{visibility:hidden\}`), `container.css 缺 .compass-root[${attr}] #r33-more{visibility:hidden}`);
  assert.match(read('src/pages/today.ts'), /pop\.hidden = !ui\.effortOpen;\s*root\.toggleAttribute\('data-effort-pop', !pop\.hidden\);/, 'today.ts：设纸条 hidden 的同一处要同步根上的 data-effort-pop');
  const pp = read('src/ui/project-plus.ts'), sync = "root.toggleAttribute('data-link-picker', !!$('#project-link-picker'))";
  assert.ok(pp.includes(`function placePicker(){ placeFloatingPicker(); ${sync}; }`), 'project-plus.ts：摆完选择器后同步根上的 data-link-picker');
  assert.ok(!/[^\w]placeFloatingPicker\(\);/.test(pp.replace(`function placePicker(){ placeFloatingPicker();`, '')), 'project-plus.ts：调用方都要走 placePicker()，不能绕过同步直接调 placeFloatingPicker()');
  assert.match(pp, /close\(\)\{[\s\S]*?\$\('#projects #project-link-picker'\)\?\.remove\(\);\s*root\.toggleAttribute\('data-link-picker', !!\$\('#project-link-picker'\)\);/, 'project-plus.ts：close() 拿掉选择器后同步根属性');
});

console.log(process.exitCode ? `\n✗ 样式开销：有失败` : `\n✓ 样式开销 ${n} 项通过`);
