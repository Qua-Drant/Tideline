// 按需启用/隐藏顶层功能模块（issue #16）。  node test/check-module-visibility.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {NAV, CORE_MODULE, OPTIONAL_MODULES, normalizeHiddenModules, isModuleVisible, visibleNav, resolveVisiblePage, toggleHiddenModule} from '../src/frame.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const ok = (what, fn) => { n++; try { fn(); } catch (e) { console.error(`✗ ${what}\n  ${e.message}`); process.exitCode = 1; } };

ok('核心页今日始终保留，其余 7 个顶层模块可开关', () => {
  assert.equal(CORE_MODULE, 'today');
  assert.equal(NAV.length, 8);
  assert.equal(OPTIONAL_MODULES.length, 7);
  assert.ok(!OPTIONAL_MODULES.some(([id]) => id === 'today'));
  assert.deepEqual(visibleNav().map(([id]) => id), NAV.map(([id]) => id));
});

ok('normalizeHiddenModules 过滤非法项、去重并拒绝隐藏今日', () => {
  assert.deepEqual(normalizeHiddenModules(null), []);
  assert.deepEqual(normalizeHiddenModules('tasks'), []);
  assert.deepEqual(normalizeHiddenModules(['today', 'brain', 'unknown', 42, 'thought', 'brain']), ['thought', 'brain']);
  assert.equal(isModuleVisible('today', ['today', 'tasks']), true);
  assert.equal(isModuleVisible('unknown', []), false);
});

ok('轻量化工作台（仅保留今日 + 任务 + 复盘）的导航与回退', () => {
  const hidden = ['thought', 'ai', 'projects', 'library', 'brain'];
  assert.deepEqual(visibleNav(hidden).map(([id]) => id), ['today', 'tasks', 'review']);
  assert.equal(resolveVisiblePage('tasks', hidden), 'tasks');
  assert.equal(resolveVisiblePage('projects', hidden), 'today');
  assert.equal(resolveVisiblePage(null, hidden), 'today');
});

ok('toggleHiddenModule 不可变切换且忽略今日与未知项', () => {
  const base = ['brain'];
  const next = toggleHiddenModule(base, 'thought');
  assert.deepEqual(base, ['brain'], '不原地修改原数组');
  assert.deepEqual(next, ['thought', 'brain']);
  assert.deepEqual(toggleHiddenModule(next, 'brain'), ['thought']);
  assert.deepEqual(toggleHiddenModule(next, 'today'), ['thought', 'brain']);
  assert.deepEqual(toggleHiddenModule(next, 'bogus'), ['thought', 'brain']);
});

ok('导航、视图、小地图搜索与设置页接入完整且不删笔记', () => {
  const viewSrc = fs.readFileSync(path.join(root, 'src/view.ts'), 'utf8');
  const mapSrc = fs.readFileSync(path.join(root, 'src/ui/map-search.ts'), 'utf8');
  const setSrc = fs.readFileSync(path.join(root, 'src/pages/settings.ts'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src/main.ts'), 'utf8');
  assert.match(viewSrc, /resolveVisiblePage\(last,\s*D\.hiddenModules\)/, '启动恢复上次页需校验模块可见');
  assert.match(viewSrc, /this\.frame\.modules\(D\.hiddenModules\)/, 'applyDevice 需同步侧栏模块显示');
  assert.match(viewSrc, /!isModuleVisible\(this\.page,\s*D\.hiddenModules\)/, '隐藏当前页时需安全切回今日');
  assert.match(mapSrc, /visibleNav\(hidden\(\)\)/, '小地图与 Alt+上下切换仅遍历可见模块');
  assert.match(mapSrc, /isModuleVisible\(x\.page,\s*hidden\(\)\)/, '全局搜索需过滤已隐藏模块的结果');
  assert.match(setSrc, /data-settings-act':\s*`module\|\$\{id\}`/, '设置 › 设备提供各模块开关');
  assert.match(mainSrc, /normalizeHiddenModules\(rawHidden\)/, '本机设置加载时清洗 hiddenModules');
});

if (!process.exitCode) console.log(`✓ 功能模块按需启用与隐藏：${n} 项`);
