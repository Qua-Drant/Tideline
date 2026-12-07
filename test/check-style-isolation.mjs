// 潮线样式隔离与输入光标可见性确定性检查（Issue #13、#17-A 防复发回归门禁）。  node test/check-style-isolation.mjs
// 覆盖：
//   1. 纸本与夜航双主题显式锁住 color-scheme、caret-color 与 CodeMirror 光标变量/规则，反明暗宿主下四类输入控件光标与背景对比度 >= 7:1；
//   2. reset.css 基础重置覆盖 blockquote、b、i、strong、em 及排查到的易串色语义标签，且保持默认主题字重语义；
//   3. .compass-root 收敛常用 Obsidian / 第三方主题透传变量，防止正文、标题、粗斜体、引用、选区、分隔线串色；
//   4. 静态自定义属性完整性：扫描 src/styles/*.css 与打包样式中全部 var(--*)，禁止悬空未定义变量（如 1.0.0 的 --wash）；
//   5. !important 零新增门禁：非注释 !important 数量不得超过 1.0.0 基线（279 处）；
//   6. 作用域严格隔离：所有选择器必须限定在 .compass-root 内（唯一既有例外为 tideline 专属视图容器内边距规则）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styleDir = path.join(root, 'src/styles');
const STYLE_FILES = ['fonts.css', 'reset.css', 'prototype.css', 'container.css', 'narrow.css', 'ai.css'];
const BASELINE_IMPORTANT_MAX = 279;
const ALLOWED_CONTAINER_SELECTOR = '.workspace-leaf-content[data-type="tideline"] .view-content';

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (e) {
    failures.push(`${name}\n  ${e.message}`);
    console.error(`✗ ${name}\n  ${e.message}`);
  }
}

// 剥离 CSS 注释但保留换行号，便于精确定位 file:line
function stripCommentsKeepLines(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
}

// 按括号深度拆分顶层逗号分隔的选择器（不拆 :is(a, b) 内部的逗号）
function splitSelectors(selText) {
  const out = [];
  let cur = '', depth = 0, quote = '';
  for (let i = 0; i < selText.length; i++) {
    const ch = selText[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < selText.length) cur += selText[++i];
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim().replace(/\s+/g, ' '));
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim().replace(/\s+/g, ' '));
  return out;
}

// 解析声明块 "prop: val; --x: y"（按括号/引号深度切分分号）
function parseDecls(blockText) {
  const decls = [];
  let cur = '', depth = 0, quote = '';
  for (let i = 0; i < blockText.length; i++) {
    const ch = blockText[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < blockText.length) cur += blockText[++i];
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ';' && depth === 0) {
      if (cur.trim()) decls.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) decls.push(cur.trim());
  const out = [];
  for (const raw of decls) {
    const idx = raw.indexOf(':');
    if (idx <= 0) continue;
    const prop = raw.slice(0, idx).trim();
    let val = raw.slice(idx + 1).trim();
    const important = /!\s*important$/i.test(val);
    if (important) val = val.replace(/!\s*important$/i, '').trim();
    out.push({prop, val, important});
  }
  return out;
}

// 递归解析 CSS 规则树（支持 @media / @container / @supports 嵌套，跳过 @keyframes / @font-face / @property 内部）
function parseCssRules(cleanCss, file, baseLine = 1, parentAt = []) {
  const rules = [];
  let i = 0;
  const n = cleanCss.length;
  const lineAt = pos => {
    let ln = baseLine;
    for (let k = 0; k < pos && k < n; k++) if (cleanCss[k] === '\n') ln++;
    return ln;
  };
  while (i < n) {
    while (i < n && /\s/.test(cleanCss[i])) i++;
    if (i >= n) break;
    const start = i;
    let quote = '', depth = 0;
    while (i < n) {
      const ch = cleanCss[i];
      if (quote) {
        if (ch === '\\') i++;
        else if (ch === quote) quote = '';
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
      if (ch === '(' || ch === '[') { depth++; i++; continue; }
      if (ch === ')' || ch === ']') { depth = Math.max(0, depth - 1); i++; continue; }
      if ((ch === '{' || ch === ';') && depth === 0) break;
      i++;
    }
    if (i >= n) break;
    const prelude = cleanCss.slice(start, i).trim();
    if (cleanCss[i] === ';') {
      rules.push({type: 'at-stmt', file, line: lineAt(start), prelude, parentAt});
      i++;
      continue;
    }
    // Find matching '}'
    const bodyStart = i + 1;
    let brace = 1;
    i++;
    quote = '';
    while (i < n && brace > 0) {
      const ch = cleanCss[i];
      if (quote) {
        if (ch === '\\') i++;
        else if (ch === quote) quote = '';
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
      if (ch === '{') brace++;
      else if (ch === '}') brace--;
      i++;
    }
    const bodyText = cleanCss.slice(bodyStart, i - 1);
    const ln = lineAt(start);
    const bodyBaseLine = lineAt(bodyStart);
    if (prelude.startsWith('@')) {
      const atName = prelude.match(/^@([A-Za-z-]+)/)?.[1]?.toLowerCase() || '';
      if (atName === 'media' || atName === 'container' || atName === 'supports') {
        rules.push(...parseCssRules(bodyText, file, bodyBaseLine, [...parentAt, prelude]));
      } else {
        rules.push({type: 'at-block', atName, file, line: ln, prelude, bodyText, parentAt});
      }
    } else {
      rules.push({
        type: 'style',
        file,
        line: ln,
        selectorText: prelude,
        selectors: splitSelectors(prelude),
        decls: parseDecls(bodyText),
        parentAt,
      });
    }
  }
  return rules;
}

// 加载全部 6 个源 CSS 文件
const sourceFiles = STYLE_FILES.map(name => {
  const full = path.join(styleDir, name);
  const raw = fs.readFileSync(full, 'utf8');
  const clean = stripCommentsKeepLines(raw);
  return {name, raw, clean, rules: parseCssRules(clean, name)};
});
const allRules = sourceFiles.flatMap(f => f.rules);

// 收集 src/ 下 TS/JS 动态写入的自定义属性名
function collectSrcCustomProps(dir) {
  const found = new Set();
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'vendor') continue;
      for (const x of collectSrcCustomProps(full)) found.add(x);
    } else if (/\.(ts|js|mjs)$/.test(ent.name)) {
      const text = fs.readFileSync(full, 'utf8');
      for (const m of text.matchAll(/(?:--[A-Za-z][A-Za-z0-9_-]*)/g)) {
        // 排除 CLI 参数如 --experimental-acp / --profile / --acp / --noEmit
        if (!['--experimental-acp', '--acp', '--profile', '--noEmit'].includes(m[0])) {
          found.add(m[0]);
        }
      }
    }
  }
  return found;
}

// 十六进制或 rgb() 颜色解析与 WCAG 对比度计算
function parseHexOrRgb(str) {
  if (!str) return null;
  const s = str.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (hex) {
    const h = hex[1];
    if (h.length === 3) return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return null;
}
function luminance([r, g, b]) {
  const chan = v => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}
function contrastRatio(c1, c2) {
  const l1 = luminance(c1), l2 = luminance(c2);
  const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

// 按主题（paper / night）在顶层（无 @container/@media 限制的常态规则）求值 .compass-root 上的属性与自定义属性
function resolveRootStyle(theme) {
  // 模拟反明暗宿主污染在 body 上的继承初始值（纸本配暗色宿主 #dadada，夜航配亮色宿主 #141414）
  const hostOpposite = theme === 'paper'
    ? {'color-scheme': 'dark', 'caret-color': '#dadada', '--caret-color': '#dadada', '--cursor-color-temp': '#c6c6c6', '--text-normal': '#dadada'}
    : {'color-scheme': 'light', 'caret-color': '#141414', '--caret-color': '#0e0e0e', '--cursor-color-temp': '#0e0e0e', '--text-normal': '#0f0f0f'};
  const props = {...hostOpposite};
  for (const r of allRules) {
    if (r.type !== 'style' || r.parentAt.length > 0) continue;
    const matchesPaper = r.selectors.some(s =>
      s === '.compass-root' ||
      s === '.compass-root:not([data-theme="night"])' ||
      s === '.compass-root[data-theme="paper"]'
    );
    const matchesNight = r.selectors.some(s =>
      s === '.compass-root' ||
      s === '.compass-root[data-theme="night"]' ||
      s === '.compass-root[data-theme]'
    );
    if ((theme === 'paper' && matchesPaper) || (theme === 'night' && matchesNight)) {
      for (const d of r.decls) props[d.prop] = d.val;
    }
  }
  const resolveVal = (val, depth = 0) => {
    if (!val || depth > 8) return val;
    return val.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_, name, fb) => {
      if (props[name] !== undefined) return resolveVal(props[name], depth + 1);
      return fb ? resolveVal(fb.trim(), depth + 1) : '';
    });
  };
  return {props, resolveVal};
}

// 检查选择器是否可以匹配某种输入控件或 CodeMirror 光标
function expandIsSelector(sel) {
  const m = /:is\(([^()]+)\)/.exec(sel);
  if (!m) return [sel];
  const parts = m[1].split(',').map(s => s.trim());
  return parts.flatMap(p => expandIsSelector(sel.slice(0, m.index) + p + sel.slice(m.index + m[0].length)));
}

// 1. 光标、color-scheme 与 CodeMirror 光标规则及反明暗对比度检查
check('纸本与夜航根容器显式锁住 color-scheme、caret-color 与宿主光标变量，反明暗宿主下对比度 >= 7:1', () => {
  for (const [theme, expectedScheme] of [['paper', 'light'], ['night', 'dark']]) {
    const {props, resolveVal} = resolveRootStyle(theme);
    assert.equal(
      resolveVal(props['color-scheme']),
      expectedScheme,
      `[${theme}] .compass-root 的 color-scheme 应锁为 ${expectedScheme}，实际为 ${resolveVal(props['color-scheme'])}（未锁定时会继承反明暗宿主）`
    );
    const paperRgb = parseHexOrRgb(resolveVal(props['--paper']));
    const caretRaw = resolveVal(props['caret-color']);
    const caretRgb = parseHexOrRgb(caretRaw);
    assert.ok(paperRgb && caretRgb, `[${theme}] 无法解析 --paper(${resolveVal(props['--paper'])}) 或 caret-color(${caretRaw})`);
    const ratio = contrastRatio(paperRgb, caretRgb);
    assert.ok(
      ratio >= 7,
      `[${theme}] 反明暗宿主下 .compass-root 的 caret-color(${caretRaw}) 与背景(${resolveVal(props['--paper'])}) 对比度仅 ${ratio.toFixed(2)}:1，必须 >= 7:1`
    );
    const cmVarCaret = parseHexOrRgb(resolveVal(props['--caret-color']));
    assert.ok(cmVarCaret && contrastRatio(paperRgb, cmVarCaret) >= 7, `[${theme}] .compass-root 未显式收敛 --caret-color 到高对比度墨色`);
  }

  // 检查四类输入控件与 CodeMirror 光标选择器（.cm-cursor / .cm-cursor-primary）存在显式光标色保护
  const expandedRules = allRules
    .filter(r => r.type === 'style' && r.parentAt.length === 0)
    .flatMap(r => r.selectors.flatMap(s => expandIsSelector(s).map(es => ({sel: es.replace(/\s+/g, ' ').trim(), decls: r.decls}))));

  for (const control of ['input', 'textarea', '[contenteditable]', '.cm-editor']) {
    const hasExplicitOrRootCaret = expandedRules.some(r =>
      (r.sel === `.compass-root ${control}` || (r.sel === '.compass-root' && r.decls.some(d => d.prop === 'caret-color'))) &&
      r.decls.some(d => d.prop === 'caret-color' && /var\(--ink\)/.test(d.val))
    );
    const hasControlRule = expandedRules.some(r =>
      r.sel === `.compass-root ${control}` && r.decls.some(d => d.prop === 'caret-color' && /var\(--ink\)/.test(d.val))
    );
    assert.ok(hasExplicitOrRootCaret && hasControlRule, `缺少针对 .compass-root ${control} 的显式 caret-color: var(--ink) 规则`);
  }

  for (const cursorSel of ['.cm-cursor', '.cm-cursor-primary']) {
    const hasCmCursor = expandedRules.some(r =>
      r.sel.startsWith('.compass-root') &&
      r.sel.endsWith(cursorSel) &&
      r.decls.some(d => (d.prop === 'border-left-color' || d.prop === 'border-color') && /var\(--ink\)/.test(d.val))
    );
    assert.ok(hasCmCursor, `缺少针对 CodeMirror 光标 (${cursorSel}) 的显式 border-left-color: var(--ink) 规则`);
  }
});

// 2. reset.css 基础重置标签覆盖检查
check('reset.css 基础样式重置明确覆盖 blockquote、b、i、strong、em 及同类易串色语义标签', () => {
  const resetFile = sourceFiles.find(f => f.name === 'reset.css');
  assert.ok(resetFile, '找不到 src/styles/reset.css');
  const revertTags = new Set();
  for (const r of resetFile.rules) {
    if (r.type !== 'style') continue;
    if (!r.decls.some(d => d.prop === 'all' && d.val === 'revert')) continue;
    for (const sel of r.selectors) {
      for (const exp of expandIsSelector(sel)) {
        const m = /^\.compass-root\s+([a-z0-9]+)$/i.exec(exp.trim());
        if (m) revertTags.add(m[1].toLowerCase());
      }
    }
  }
  const requiredTags = [
    'button', 'input', 'textarea', 'select',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'a', 'kbd', 'code', 'pre', 'small', 'time', 'cite',
    'blockquote', 'b', 'i', 'strong', 'em', 'hr', 'del', 'mark',
    'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'details', 'summary', 'dialog', 'figure',
  ];
  const missing = requiredTags.filter(t => !revertTags.has(t));
  assert.equal(missing.length, 0, `reset.css 的 all:revert 缺少以下标签：${missing.join('、')}`);

  // 确认 b / strong 保持 600 字重，避免 all:revert 后退回浏览器 700 造成默认主题字重漂移
  const boldWeightKept = resetFile.rules.some(r =>
    r.type === 'style' &&
    ['b', 'strong'].every(tag => r.selectors.flatMap(expandIsSelector).some(s => s.trim() === `.compass-root ${tag}`)) &&
    r.decls.some(d => d.prop === 'font-weight' && d.val === '600')
  );
  assert.ok(boldWeightKept, 'reset.css 需在 all:revert 后将 .compass-root :is(b,strong) 字重保持为 600，防止默认主题视觉漂移');
});

// 3. .compass-root 宿主与第三方主题 CSS 变量隔离映射检查（只计潮线自身规则显式声明的变量，不计宿主继承模拟值）
check('.compass-root 收敛常用 Obsidian 与第三方主题（Minimal / Blue Topaz）透传变量', () => {
  const ownRootVars = new Set();
  for (const r of allRules) {
    if (r.type !== 'style' || r.parentAt.length > 0) continue;
    if (r.selectors.includes('.compass-root')) {
      for (const d of r.decls) if (d.prop.startsWith('--')) ownRootVars.add(d.prop);
    }
  }
  const requiredHostMappings = [
    '--caret-color',
    '--cursor-color',
    '--cursor-color-temp',
    '--text-normal',
    '--text-muted',
    '--text-faint',
    '--text-accent',
    '--text-selection',
    '--bt-native-highlight-color',
    '--bt-native-highlight-background',
    '--bold-color',
    '--italic-color',
    '--blockquote-color',
    '--blockquote-border-color',
    '--hr-color',
    '--background-primary',
    '--background-secondary',
    '--background-modifier-border',
    '--font-family-strong',
    '--font-family-em',
    '--font-family-inline-code',
  ];
  const missingVars = requiredHostMappings.filter(v => !ownRootVars.has(v));
  assert.equal(missingVars.length, 0, `.compass-root 未收敛以下易透传宿主/主题变量：${missingVars.join('、')}`);
});

// 4. 静态自定义属性完整性检查（捕获 --wash 等悬空变量）
check('src/styles/ 与打包样式中不存在未定义的悬空 var(--*) 自定义属性引用', () => {
  const definedVars = new Set();
  for (const r of allRules) {
    if (r.type === 'at-stmt' || r.type === 'at-block') {
      const m = /^@property\s+(--[A-Za-z0-9_-]+)/.exec(r.prelude);
      if (m) definedVars.add(m[1]);
    } else if (r.type === 'style') {
      for (const d of r.decls) {
        if (d.prop.startsWith('--')) definedVars.add(d.prop);
      }
    }
  }
  for (const v of collectSrcCustomProps(path.join(root, 'src'))) definedVars.add(v);

  const dangling = [];
  for (const f of sourceFiles) {
    const lines = f.clean.split('\n');
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
        if (!definedVars.has(m[1])) dangling.push(`${f.name}:${idx + 1} 引用了未定义变量 ${m[1]}`);
      }
    });
  }

  // 同时检查拼接后的打包文本（以及若已构建存在的 dist/styles.css）
  const bundledClean = sourceFiles.map(f => f.clean).join('\n');
  for (const m of bundledClean.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
    if (!definedVars.has(m[1]) && !dangling.some(x => x.endsWith(' ' + m[1]))) {
      dangling.push(`bundled-styles 引用了未定义变量 ${m[1]}`);
    }
  }
  const distCssPath = path.join(root, 'dist/styles.css');
  const maxSrcMtime = Math.max(...STYLE_FILES.map(f => fs.statSync(path.join(styleDir, f)).mtimeMs));
  if (fs.existsSync(distCssPath) && fs.statSync(distCssPath).mtimeMs >= maxSrcMtime) {
    const distClean = stripCommentsKeepLines(fs.readFileSync(distCssPath, 'utf8'));
    distClean.split('\n').forEach((line, idx) => {
      for (const m of line.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
        if (!definedVars.has(m[1])) dangling.push(`dist/styles.css:${idx + 1} 引用了未定义变量 ${m[1]}`);
      }
    });
  }
  assert.equal(dangling.length, 0, `发现未定义的 CSS 变量引用：\n    ${dangling.join('\n    ')}`);
});

// 5. !important 零新增门禁
check(`!important 数量不超过 1.0.0 基线（<= ${BASELINE_IMPORTANT_MAX}，严守零新增）`, () => {
  let total = 0;
  const byFile = {};
  for (const f of sourceFiles) {
    const count = (f.clean.match(/!\s*important\b/gi) || []).length;
    byFile[f.name] = count;
    total += count;
  }
  assert.ok(
    total <= BASELINE_IMPORTANT_MAX,
    `src/styles/ 中 !important 总数为 ${total}，超出 1.0.0 基线上限 ${BASELINE_IMPORTANT_MAX}：${JSON.stringify(byFile)}`
  );
  const distCssPath = path.join(root, 'dist/styles.css');
  const maxSrcMtime = Math.max(...STYLE_FILES.map(f => fs.statSync(path.join(styleDir, f)).mtimeMs));
  if (fs.existsSync(distCssPath) && fs.statSync(distCssPath).mtimeMs >= maxSrcMtime) {
    const distClean = stripCommentsKeepLines(fs.readFileSync(distCssPath, 'utf8'));
    const distCount = (distClean.match(/!\s*important\b/gi) || []).length;
    assert.ok(
      distCount <= BASELINE_IMPORTANT_MAX,
      `dist/styles.css 中 !important 总数为 ${distCount}，超出 1.0.0 基线上限 ${BASELINE_IMPORTANT_MAX}`
    );
  }
});

// 6. 选择器作用域严格隔离检查
check('所有 CSS 选择器严格限定在 .compass-root 作用域内（不污染 Obsidian 宿主全局样式）', () => {
  const leaked = [];
  for (const r of allRules) {
    if (r.type !== 'style') continue;
    for (const sel of r.selectors) {
      if (sel === ALLOWED_CONTAINER_SELECTOR && r.file === 'container.css') continue;
      if (!/^\.compass-root(?=$|[\s.:#\[>+~])/.test(sel)) {
        leaked.push(`${r.file}:${r.line} 选择器越出 .compass-root 作用域：${sel}`);
      }
    }
  }
  assert.equal(leaked.length, 0, `发现未限定在 .compass-root 内的全局选择器：\n    ${leaked.join('\n    ')}`);
});

if (failures.length) {
  console.error(`\ncheck-style-isolation：通过 ${passed} 项，失败 ${failures.length} 项`);
  process.exitCode = 1;
} else {
  console.log(`✓ 样式隔离与光标可见性门禁：${passed} 项全部通过`);
}
