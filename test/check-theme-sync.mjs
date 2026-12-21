// 配套主题与设置页文案的防复发检查（纯 Node，无第三方依赖）：
// 1. theme/Tideline/manifest.json 元数据齐全（含 authorUrl）；theme.css 带 MITNC-1.0 许可标识、无内部代号、零外链、零 @import、零 @font-face、
//    不碰插件视图（.compass-root），且 .theme-light / .theme-dark 的核心色值与 src/styles/prototype.css 实际生效的值一致（亮色 --muted 以后面的覆盖为准）。
// 2. 设置页（src/pages/settings.ts）不再写“免费开源”；src/changes.ts 里 0.9.6 的历史说明原样保留。
// 3. 检查逻辑本身的正反例：旧色值、“免费开源”、缺许可、外链、.compass-root 等都必须被拦下。
import fs from 'node:fs';

const read = p => fs.readFileSync(p, 'utf8');
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '');
const CORE = ['paper', 'ink', 'secondary', 'muted', 'line', 'tick', 'now'];
const MANIFEST = {name: 'Tideline', version: '0.3.0', minAppVersion: '1.5.0', author: '潮线', authorUrl: 'https://github.com/Qua-Drant/Tideline'};

// prototype.css 里潮线视图的核心色：按出现顺序叠加（后写的覆盖先写的），分亮色与夜航两套
export function pluginColors(protoCss){
  const light = {}, dark = {};
  const lightSel = new Set(['.compass-root', '.compass-root:not([data-theme="night"])']);
  const darkSel = new Set(['.compass-root[data-theme="night"]']);
  for (const m of stripComments(protoCss).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim(), target = lightSel.has(sel) ? light : darkSel.has(sel) ? dark : null;
    if (!target) continue;
    for (const d of m[2].matchAll(/--([a-z-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g)) if (CORE.includes(d[1])) target[d[1]] = d[2].toUpperCase();
  }
  return {light, dark};
}

// 与 pluginColors 同样按出现顺序叠加：同名块写了几次，后写的覆盖先写的（防末尾追加一块把色值改回去）；一块都没有时返回 null
function themeBlock(css, sel){
  let vars = null;
  for (const m of stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].trim() !== sel) continue;
    vars ??= {};
    for (const d of m[2].matchAll(/--tl-([a-z-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g)) vars[d[1]] = d[2].toUpperCase();
  }
  return vars;
}

export function checkThemeCss(css, protoCss){
  const errs = [];
  if (!css.includes('SPDX-License-Identifier: LicenseRef-MITNC-1.0')) errs.push('缺 SPDX-License-Identifier: LicenseRef-MITNC-1.0');
  if (!css.includes('Copyright (c) 2026 潮线 (Tideline)')) errs.push('缺版权行');
  if (/\bR\d{2,}\b|原型/.test(css)) errs.push('含内部代号（Rxx / 原型）');
  if (/https?:\/\/|url\(\s*['"]?\/\//i.test(css)) errs.push('含外链');
  if (/@import\b/i.test(css)) errs.push('含 @import');
  if (/@font-face\b/i.test(css)) errs.push('含 @font-face');
  if (css.includes('.compass-root')) errs.push('碰到了插件视图 .compass-root');
  const plugin = pluginColors(protoCss);
  for (const [sel, want] of [['.theme-light', plugin.light], ['.theme-dark', plugin.dark]]) {
    const got = themeBlock(css, sel);
    if (!got) { errs.push(`缺 ${sel}`); continue; }
    for (const k of CORE) {
      if (!want[k]) errs.push(`prototype.css 里找不到 ${sel} 对应的 --${k}`);
      else if (got[k] !== want[k]) errs.push(`${sel} --tl-${k} 是 ${got[k] ?? '（缺）'}，插件是 ${want[k]}`);
    }
  }
  return errs;
}

export function checkThemeManifest(text){
  let m;
  try { m = JSON.parse(text); } catch { return ['manifest.json 不是合法 JSON']; }
  return Object.entries(MANIFEST).filter(([k, v]) => m[k] !== v).map(([k, v]) => `manifest.json 的 ${k} 应为 ${JSON.stringify(v)}，实际 ${JSON.stringify(m[k])}`);
}

export function checkSettingsCopy(settingsTs, changesTs){
  const errs = [];
  if (settingsTs.includes('免费开源')) errs.push('src/pages/settings.ts 仍写着“免费开源”');
  if (!settingsTs.includes("'本地功能免费开放，靠支持者走得更远'")) errs.push('src/pages/settings.ts 缺“本地功能免费开放，靠支持者走得更远”');
  if (!changesTs.includes('潮线免费开源、不锁功能')) errs.push('src/changes.ts 的 0.9.6 历史说明被改动');
  return errs;
}

let failed = 0;
const expect = (label, errs, ok) => {
  const pass = ok ? errs.length === 0 : errs.length > 0;
  console.log(`${pass ? '✓' : '✗'} ${label}${errs.length ? '：' + errs.join('；') : ''}`);
  if (!pass) failed++;
};

const proto = read('src/styles/prototype.css');
const css = read('theme/Tideline/theme.css');
const manifest = read('theme/Tideline/manifest.json');
const settings = read('src/pages/settings.ts');
const changes = read('src/changes.ts');

// 解析出的插件色值本身要齐（防 prototype.css 改写法后检查变成空比较）
const pc = pluginColors(proto);
expect('prototype.css 解析出亮色与夜航各 7 个核心色', CORE.filter(k => !pc.light[k] || !pc.dark[k]).map(k => `--${k} 缺`), true);
expect('prototype.css 亮色 --muted 取覆盖后的 #677177', pc.light.muted === '#677177' ? [] : [`实际 ${pc.light.muted}`], true);

// 正例：仓库里的现行文件
expect('theme.css 许可、零外链、色值与插件一致', checkThemeCss(css, proto), true);
expect('theme manifest.json 元数据', checkThemeManifest(manifest), true);
expect('设置页文案与 0.9.6 历史说明', checkSettingsCopy(settings, changes), true);

// 反例：每种退回都必须被拦下
expect('反例：亮色 --tl-muted 退回 #7A8489', checkThemeCss(css.replace(/--tl-muted: #677177;/, '--tl-muted: #7A8489;'), proto), false);
expect('反例：末尾追加 .theme-light 块把 --tl-muted 改回 #7A8489', checkThemeCss(css + '\n.theme-light { --tl-muted: #7A8489; }\n', proto), false);
expect('反例：末尾追加 .theme-dark 块改 --tl-now', checkThemeCss(css + '\n.theme-dark { --tl-now: #C8206A; }\n', proto), false);
expect('反例：夜航 --tl-now 改色',checkThemeCss(css.replace(/--tl-now: #EC5C97;/, '--tl-now: #EC5C98;'), proto), false);
expect('反例：缺 MITNC-1.0 许可标识', checkThemeCss(css.replace('LicenseRef-MITNC-1.0', 'MIT'), proto), false);
expect('反例：含外链', checkThemeCss(css + '\n/* https://example.invalid */\n', proto), false);
expect('反例：含 @import', checkThemeCss("@import 'x.css';\n" + css, proto), false);
expect('反例：含 @font-face', checkThemeCss(css + "\n@font-face { font-family: X; src: local('X'); }\n", proto), false);
expect('反例：含 .compass-root', checkThemeCss(css + '\n.compass-root .x { color: red; }\n', proto), false);
expect('反例：含内部代号', checkThemeCss(css.replace('Obsidian 配套主题', 'Obsidian 配套主题（R39 原型）'), proto), false);
expect('反例：manifest 缺 authorUrl', checkThemeManifest(JSON.stringify({...JSON.parse(manifest), authorUrl: undefined})), false);
expect('反例：设置页写回“免费开源”', checkSettingsCopy(settings.replace('本地功能免费开放，靠支持者走得更远', '免费开源，靠支持者走得更远'), changes), false);
expect('反例：changes.ts 历史说明被改', checkSettingsCopy(settings, changes.replace('潮线免费开源、不锁功能', '潮线本地功能免费开放、不锁功能')), false);

console.log(failed ? `\n✗ ${failed} 项不符` : '\n✓ 配套主题与设置页文案检查通过');
process.exitCode = failed ? 1 : 0;
