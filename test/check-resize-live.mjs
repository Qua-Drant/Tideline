// 侧栏展开收起（改尺寸）零跳变与低延迟回归测试 + 防复发检查：node test/check-resize-live.mjs
// R2 架构（相对 PR #31 的 0c13d67）：
//   1. 过渡期帧内原地同步 HTML 坐标、风景 SVG、变动手绘框与“还有 N 项”（不再克隆 180ms 淡出重影、不再隐藏 #r33-more、不再强设 preserveAspectRatio="none"）。
//   2. src/ui/resize-settle.ts 以 RESIZE_QUIET_FRAMES = 1 收口，且 live() 返回 true（如指引页 0.2ms 精确落地）时跳过收口补绘。
//   3. src/pages/lower.ts 分离数据签名 drawn[page] 与尺寸 drawnSize[page]，纯改尺寸永不重建整页 DOM。
//   4. src/styles/container.css 将 --cargo-s 注册为不继承（inherits: false），杜绝任务页 2700+ 节点全量样式重算。
//   5. src/view.ts 严格先读后写（measureFrames + more.reposition/update 位于 SVG 写入前），并维护每页 4 槽纯净风景模板 LRU 缓存。
//   6. src/ui/visible.ts 将滚动容器 root 自身纳入裁剪并对 .cargo-manifest 做单调提前终止，消除 500 行离屏扫描。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = process.env.TIDELINE_TEST_ROOT
  ? path.resolve(process.env.TIDELINE_TEST_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const strip = css => css.replace(/\/\*[\s\S]*?\*\//g, '');
let n = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log(`✓ ${what}`); } catch (e) { console.error(`✗ ${what}\n  ${e.message}`); process.exitCode = 1; } };
const load = async f => { try { return await import(pathToFileURL(path.join(root, f)).href); } catch (e) { return {error: e}; } };

// —— 假的动画帧：frame() 先跑这一帧之前排下的动画帧回调，再按需报尺寸（ResizeObserver 在同一帧的动画帧回调之后报）
function fakeClock(){
  const clock = {id: 0, q: new Map(), frames: 0,
    win(){ return {requestAnimationFrame(fn){ const id = ++clock.id; clock.q.set(id, {fn, win: this}); return id; }, cancelAnimationFrame(id){ const t = clock.q.get(id); if (t && t.win === this) clock.q.delete(id); }}; },
    frame(after){ clock.frames++; const due = [...clock.q]; clock.q.clear(); for (const [, t] of due) t.fn(clock.frames * 16.7); after?.(); }};
  return clock;
}
const settleMod = await load('src/ui/resize-settle.ts'), liveMod = await load('src/ui/resize-live.ts');
const setup = (exactLive = false) => {
  const clock = fakeClock(), win = clock.win(), seen = {runs: 0, live: []};
  const s = settleMod.createResizeSettle(() => win, {
    run: () => seen.runs++,
    live: (w, h) => { seen.live.push([w, h]); return exactLive; },
  });
  return {clock, win, s, seen};
};

await ok('src/ui/resize-settle.ts 按 1 个安静帧收口（RESIZE_QUIET_FRAMES === 1），且不用 setTimeout', () => {
  assert.ok(!settleMod.error, 'resize-settle.ts 载入失败：' + settleMod.error?.message);
  assert.equal(typeof settleMod.createResizeSettle, 'function');
  assert.equal(settleMod.RESIZE_QUIET_FRAMES, 1, `期望 RESIZE_QUIET_FRAMES === 1（极速收口），实际 ${settleMod.RESIZE_QUIET_FRAMES}`);
  assert.doesNotMatch(read('src/ui/resize-settle.ts'), /setTimeout/, '不再用计时器等尺寸停下');
});

await ok('非精确跟手路径（live 返回 false）：16 帧动画期间逐帧 live、零整页重画；停下 1 个安静帧后只收口补绘一次', () => {
  const t = setup(false), Q = settleMod.RESIZE_QUIET_FRAMES;
  t.s.resized(1440, 900); assert.equal(t.seen.runs, 1, '首次 observe 立即排画');
  for (let i = 1; i <= 16; i++) t.clock.frame(() => t.s.resized(1440 - i * 18.75, 900));
  assert.equal(t.seen.runs, 1, '动画期间不触发收口重绘');
  assert.equal(t.seen.live.length, 16, '每报一次新尺寸都原地跟手');
  assert.deepEqual(t.seen.live.at(-1), [1140, 900]);
  for (let i = 0; i < Q; i++) { t.clock.frame(); assert.equal(t.seen.runs, 1, `停下第 ${i + 1} 帧尚未收口`); }
  t.clock.frame(); assert.equal(t.seen.runs, 2, `连着 ${Q} 个安静帧后补绘一次`);
  for (let i = 0; i < 10; i++) t.clock.frame();
  assert.equal(t.seen.runs, 2, '之后不再多画'); assert.equal(t.clock.q.size, 0, '停下后不留待执行动画帧');
});

await ok('精确跟手路径（live 返回 true，如指引页）：帧内已 100% 精确落地，停下时零额外收口补绘与 rAF', () => {
  const t = setup(true);
  t.s.resized(1440, 900); assert.equal(t.seen.runs, 1);
  for (let i = 1; i <= 8; i++) t.clock.frame(() => t.s.resized(1440 - i * 30, 900));
  assert.equal(t.seen.live.length, 8);
  assert.equal(t.clock.q.size, 0, '精确落地时不再排安静帧等待');
  for (let i = 0; i < 10; i++) t.clock.frame();
  assert.equal(t.seen.runs, 1, '停下后零额外收口补绘');
});

await ok('连续折返 1440→1320→1200→1320→1440：末帧回到起始宽但 resizeDirty=true 时不短路，停下 1 个安静帧后必补绘收口', () => {
  const clock = fakeClock(), win = clock.win();
  let dirty = false, settledAt = null, runs = 0;
  const sig0 = '1440x900';
  const live = liveMod.createResizeLive((w, h, exact) => {
    const sig = `${w}x${h}`;
    if (!dirty && sig === sig0) return true;
    if (!exact) { dirty = true; return false; }
    dirty = false; settledAt = sig; return true;
  });
  const settle = settleMod.createResizeSettle(() => win, {
    live: (w, h) => live.track(w, h),
    run: () => { runs++; if (live.active) { live.reset(); dirty = false; settledAt = '1440x900'; } },
  });
  settle.resized(1440, 900); assert.equal(runs, 1);
  for (const w of [1320, 1200, 1320, 1440]) clock.frame(() => settle.resized(w, 900));
  assert.equal(dirty, true, '回到起始 1440 宽后仍处于待收口状态，禁止短路');
  assert.equal(runs, 1, '过渡中不触发收口');
  for (let i = 0; i <= settleMod.RESIZE_QUIET_FRAMES; i++) clock.frame();
  assert.equal(runs, 2, '停下后必补绘一次收口');
  assert.equal(dirty, false);
  assert.equal(settledAt, '1440x900');
});

await ok('藏起来（0×0）与再露出来时立即排画且不跟手；cancel 后不重画；弹出窗口迁移正确换绑 rAF', () => {
  const t = setup(false);
  t.s.resized(1440, 900); t.s.resized(1400, 900); t.s.resized(0, 0); assert.equal(t.seen.runs, 2);
  t.s.resized(1440, 900); assert.equal(t.seen.runs, 3); assert.equal(t.seen.live.length, 1);
  for (let i = 0; i < 10; i++) t.clock.frame(); assert.equal(t.seen.runs, 3);

  const u = setup(false);
  u.s.resized(1440, 900); u.s.resized(1300, 900); u.s.cancel();
  for (let i = 0; i < 10; i++) u.clock.frame(); assert.equal(u.seen.runs, 1);

  const clock = fakeClock(), a = clock.win(), b = clock.win(); let at = a, runs = 0;
  const s = settleMod.createResizeSettle(() => at, {run: () => runs++, live: () => false});
  s.resized(1440, 900); s.resized(1300, 900); assert.equal([...clock.q.values()].filter(x => x.win === a).length, 1);
  at = b; s.resized(1000, 700); assert.deepEqual([...clock.q.values()].map(x => x.win === b), [true]);
  for (let i = 0; i <= settleMod.RESIZE_QUIET_FRAMES; i++) clock.frame(); assert.equal(runs, 2);
});

await ok('src/ui/resize-live.ts：过渡中全帧走轻量 exact=false（杜绝首帧突刺），无淡出克隆/无 preserveAspectRatio="none"/无 data-resizing', () => {
  assert.ok(!liveMod.error, 'resize-live.ts 载入失败：' + liveMod.error?.message);
  const calls = [];
  const live = liveMod.createResizeLive((w, h, exact) => { calls.push([w, h, exact]); return w === 900; });
  assert.equal(live.active, false); assert.equal(live.deferred, false);
  assert.equal(live.track(1200, 900), false);
  assert.equal(live.active, true); assert.equal(live.deferred, true);
  assert.equal(live.track(900, 900), true);
  assert.equal(live.deferred, false);
  assert.deepEqual(calls, [[1200, 900, false], [900, 900, false]], '过渡中每帧都以 exact=false 轻量跟手');
  live.reset(); assert.equal(live.active, false); assert.equal(live.deferred, false);
  live.track(1000, 900); live.cancel(); assert.equal(live.active, false); assert.equal(live.deferred, false);

  const src = read('src/ui/resize-live.ts').replace(/\/\/.*/g, '');
  assert.doesNotMatch(src, /resize-fade/, '不再克隆旧风景做 180ms 淡出重影');
  assert.doesNotMatch(src, /preserveAspectRatio/, '不再强改手绘框 preserveAspectRatio="none" 导致拉伸后突换');
  assert.doesNotMatch(src, /data-resizing/, '不再挂 data-resizing 隐藏 #r33-more');
});

await ok('src/styles/container.css：--cargo-s 注册为 inherits:false，无 .resize-fade / 无 [data-resizing] 隐藏 #r33-more / 无大容器 :has()', () => {
  const css = strip(read('src/styles/container.css'));
  assert.match(css, /@property\s+--cargo-s\s*\{[^}]*inherits:\s*false/i, '--cargo-s 必须注册为 inherits:false，防止任务页改尺寸触发 2700+ 节点样式重算');
  assert.doesNotMatch(css, /\.resize-fade/, 'container.css 不再保留废弃的 .resize-fade 规则');
  assert.doesNotMatch(css, /\[data-resizing\][^{]*#r33-more/, 'container.css 不再在改尺寸时隐藏 #r33-more（消除显隐闪烁）');
  assert.doesNotMatch(css, /\.compass-root(?:\[[^\]]*\])*:has\(/, '保持 PR #30 零大容器 .compass-root:has() 约束');
});

await ok('src/view.ts：ResizeObserver → resizeSettle → resizeLive.track / renderResize，先读后写 + 真 LRU + 迁窗释放 + 防折返短路与非尺寸竞态', () => {
  const v = read('src/view.ts');
  assert.match(v, /new ResizeObserver\(list => \{ const r = list\[list\.length - 1\]\.contentRect; this\.resizeSettle\.resized\(r\.width, r\.height\); \}\)/);
  assert.match(v, /this\.resizeLive = createResizeLive\(\(w, h, exact\) => this\.liveResize\(w, h, exact\)\)/);
  assert.match(v, /this\.resizeSettle = createResizeSettle\(\(\) => this\.root\.win, \{live: \(w, h\) => this\.resizeLive\.track\(w, h\), run: \(\) => this\.renderResize\(\)\}\)/);
  assert.match(v, /measureFrames\(exact = true\)/, '手绘框拆分为先读后写（measureFrames / applyFrames）');
  assert.match(v, /applyFrames\(/);
  assert.match(v, /mountCachedScene\(/, '维护每页 4 槽纯净风景模板 LRU（侧栏开合回到已见宽度 < 1ms 克隆）');
  assert.match(v, /saveCachedScene\(/);
  assert.match(v, /async onClose\(\)\{[\s\S]*?this\.today\?\.destroy\(\);[\s\S]*?this\.resizeSettle\?\.cancel\(\); this\.resizeLive\?\.cancel\(\);[\s\S]*?this\.pruneSceneCaches\(\);/, '关闭视图时解绑随手记监听、取消待执行帧并释放 LRU');
  // ① 防连续折返（1440→1320→1200→1320→1440）相同签名短路
  assert.match(v, /declare resizeDirty: boolean;/, '必须跟踪 resizeDirty 标记未收口的过渡期改动');
  assert.match(v, /if \(!this\.resizeDirty && nonSizeSynced && nextSig === this\.sig\) return true;/, '存在待补绘（resizeDirty=true）时禁止与起始 sig 相同短路');
  // ② 防收口取消时钟/索引/非尺寸刷新竞态与过场重叠留旧签名
  assert.match(v, /declare nonSizeSig: string \| null;/, '必须记录上次完整 render() 已同步的非尺寸签名 nonSizeSig');
  assert.match(v, /if \(this\.navigating\) \{ this\.redrawAtRest = true; this\.resizeDirty = true; return false; \}/, '同步换页导航中跳过 liveResize 必须返回 false 并标 resizeDirty');
  assert.match(v, /if \(this\.root\.hasAttribute\('data-r35-run'\)\) \{\s*this\.redrawAtRest = false;\s*if \(HOST\.root === this\.root\) HOST\.transition\?\.finish\(\);/, '改宽途中遇到换页过场（data-r35-run）须立即结束过场并本帧跟手同步，杜绝宽度固定后突跳');
  assert.match(v, /if \(exact && !nonSizeSynced\) return false;/, '非尺寸状态变化时禁止 liveResize 提交过期模型签名');
  assert.match(v, /const hadScheduled = !!this\.raf;[\s\S]*?hadScheduled \|\| this\.nonSizeSig !== curNonSize \|\| this\.root\.hasAttribute\('data-r35-run'\)/, 'renderResize 遇到排队渲染、非尺寸变化或过场重叠时优先完整 render()');
  // ④ 真 LRU 命中提升顺序 + 迁窗立即清旧 ownerDocument 引用
  const mountBody = v.slice(v.indexOf('\n  mountCachedScene('), v.indexOf('\n  saveCachedScene('));
  assert.match(mountBody, /if \(hit\.doc !== svg\.ownerDocument\) \{\s*map!\.delete\(key\);\s*return false;\s*\}/, 'ownerDocument 不一致时立即删除陈旧缓存项');
  assert.match(mountBody, /map!\.delete\(key\);\s*map!\.set\(key, hit\);/, 'LRU 命中须重新插入以提升至最新使用位');
  assert.match(v, /onWindowMigrated\(\(\) => \{ this\.today\?\.clearResizeAnchor\(\); this\.pruneSceneCaches\(this\.root\.ownerDocument\);/, '视图迁窗时立即清理随手记锚点与旧文档缓存引用');
  // 确认 liveResize 中 more.reposition / more.update 在 showScene 与 syncScenery 之前调用（零强制重排）
  const liveBody = v.slice(v.indexOf('\n  liveResize('), v.indexOf('\n  releaseRender()'));
  assert.ok(liveBody.length > 0, '未定位到 liveResize 方法体');
  assert.ok(liveBody.indexOf('this.more.reposition()') < liveBody.indexOf('this.lower.syncScenery('), 'more 同步须位于 lower.syncScenery 之前（先读后写）');
  assert.ok(liveBody.indexOf('this.measureFrames(exact)') < liveBody.indexOf('this.lower.syncScenery('), 'measureFrames 须位于 SVG 写入之前');
  assert.ok(liveBody.indexOf("this.today.fit(") < liveBody.indexOf("this.sceneCacheKey('today'"), '今日页 fit 恢复滚动位须位于 sceneCacheKey 与 scenery 生成遮罩之前');
});

await ok('src/pages/today.ts：随手记折返滚位锚点守卫（贴底/中段/主动上滚三态、异步滚轮暂停恢复与按滚位区分用户滚动、卸载 5 监听全解绑）', () => {
  const t = read('src/pages/today.ts');
  assert.match(t, /function captureResizeAnchor\(/, '首次变宽前须捕获随手记贴底状态与滚动锚点');
  assert.match(t, /function restoreJournal\(/, '过渡帧与收口帧须按锚点恢复随手记 scrollTop');
  assert.match(t, /function fit\(box: SheetBox, mode\?: 'live' \| 'settle'\)/, 'today.fit 须区分 live 与 settle，避免过渡期被动重排误清 journalFollow');
  assert.match(t, /function endResize\(/, '收口或精确落地后须提交新静止态并释放过渡锚点');
  assert.match(t, /const JOURNAL_INTENT_EVENTS = \['wheel', 'pointerdown', 'touchstart', 'keydown'\] as const;/, '用户主动滚动交互须统一清单登记');
  assert.match(t, /let journalUserPending = false, journalExpectedTop: number \| null = null/, '须追踪用户输入待落地状态与程序预期滚位，杜绝异步滚轮被重捕获贴底拉回');
  assert.match(t, /if \(mode && !journalAnchor && !journalUserPending\) journalAnchor = captureResizeAnchor\(journal\);/, '用户输入待滚动落地期间禁止重新捕获旧锚点');
  assert.match(t, /if \(journalExpectedTop !== null && Math\.abs\(journalEl\.scrollTop - journalExpectedTop\) <= 1\) return;/, 'scroll 监听按实际滚位区分被动钳制/程序写入与真实用户滚动');
  assert.match(t, /function destroy\(\)\{[\s\S]*?journalEl\.removeEventListener\(ev, onJournalIntent\);[\s\S]*?journalEl\.removeEventListener\('scroll', onJournalScroll\);/, 'destroy() 须显式解绑全部 5 个随手记节点监听，确保卸载后 0 残留');
  const fitBody = t.slice(t.indexOf('function fit(box: SheetBox'), t.indexOf('function placeEffortPop()'));
  assert.ok(fitBody.indexOf('alignJournal(journal, !activeAnchor && !journalUserPending)') < fitBody.indexOf('restoreJournal(journal, activeAnchor)'), '须先对齐 paddingBottom 再恢复随手记滚位，防止中段滚位被错误吸底或截断');
});

await ok('S3 视觉防退化：灯塔遮罩不溢出 .rail（x=0, width=w），今日页遮罩内水纹不逐笔套 <g transform>（保留 ClearType）', () => {
  const art = read('src/draw/proto/paper-r12-art.ts');
  assert.match(art, /sh\('mask',\{id:'r12-tower-mask',maskUnits:'userSpaceOnUse',x:'0',y:'-5',width:w,height:'243'/, '灯塔 mask 外框须严格收在纸面内（x=0, width=w），避免溢出左缘盖到 .rail');
  const waterBody = art.slice(art.indexOf('function waterV('), art.indexOf('return{L,C,LV'));
  assert.doesNotMatch(waterBody, /transform:`translate\(/, 'waterV 遮罩内不再逐笔嵌套 <g transform>，避免触发 Skia 遮罩复杂度阈值导致 ClearType 退化');
});

await ok('src/pages/lower.ts 与全 8 页：纯改尺寸不重建 DOM，全部 8 页具备原地坐标/风景同步钩子且灯塔遮罩跨宽度缓存', () => {
  const lower = read('src/pages/lower.ts');
  assert.match(lower, /const drawnSize: Record<string, string>/, 'lower.ts 须将数据签名与尺寸签名分离');
  assert.match(lower, /drawn\[page\] === sig && drawnSize\[page\] && drawnSize\[page\] !== sizeKey/, '纯改尺寸须走原地 resize 而不重建 DOM');
  assert.match(lower, /syncScenery\(page: string/, 'lower.ts 须暴露 syncScenery');
  assert.match(lower, /sceneKey\(page: string/, 'lower.ts 须暴露 sceneKey 供 LRU 失效键使用');

  assert.match(read('src/pages/today.ts'), /function syncScenery\(/);
  assert.match(read('src/pages/thought.ts'), /function resize\(/);
  assert.match(read('src/pages/thought.ts'), /function syncScenery\(/);
  assert.match(read('src/pages/ai.ts'), /\bsyncScenery\(/);
  assert.match(read('src/draw/proto/paper-r12-art.ts'), /towerMaskCache/, '灯塔遮罩图须按 r12Sky.key 缓存，跨宽度零 PNG 编码');
  assert.match(read('src/draw/proto/paper-r12-art.ts'), /function guidanceResize\(/);
  assert.match(read('src/draw/proto/paper-cargo-r23.ts'), /function getStaticHold\(/);
  assert.match(read('src/draw/proto/paper-cargo-r23.ts'), /function getStaticProps\(/);
  assert.match(read('src/draw/proto/paper-cargo-r23.ts'), /function syncScene\(/);
  assert.match(read('src/draw/proto/paper-projects.ts'), /function resize\(/);
  assert.match(read('src/draw/proto/paper-projects.ts'), /function syncScenery\(/);
  assert.match(read('src/draw/proto/paper-review.ts'), /function syncScenery\(/);
  assert.match(read('src/draw/proto/paper-library-r25.ts'), /function resize\(/);
  assert.match(read('src/draw/proto/paper-library-r25.ts'), /function syncScenery\(/);
  assert.match(read('src/draw/proto/paper-brain-r31.ts'), /function resize\(/);
  assert.match(read('src/draw/proto/paper-brain-r31.ts'), /function syncScenery\(/);
});

await ok('src/ui/visible.ts 与 src/ui/more.ts：root 自身裁剪 + .cargo-manifest 单调提前终止 + 过渡期原地重排无闪烁', () => {
  const vis = read('src/ui/visible.ts');
  assert.match(vis, /clips\.set\(root, rootClip\)/, 'walkVisible 须将滚动容器 root 自身纳入裁剪，避免 500 行任务列表全量遍历');
  assert.match(vis, /cargo-manifest/, 'walkVisible 须对单调垂直任务列表做提前终止');
  const more = read('src/ui/more.ts');
  assert.match(more, /function reposition\(/, 'more.ts 须暴露 reposition() 供改尺寸过渡中无闪烁同步');
  assert.match(more, /cutCache/, 'more.ts 须缓存未变高度的列表截断位置');
});

console.log(process.exitCode ? `\n✗ 改尺寸过渡 R2 回归检查：有失败` : `\n✓ 改尺寸过渡 R2 回归检查 ${n} 项全部通过`);
