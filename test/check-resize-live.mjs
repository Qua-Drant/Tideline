// 侧栏展开收起（改尺寸）的过渡：过渡中跟手、停下后尽快重画，防复发。  node test/check-resize-live.mjs
// 1.1.1 之前每帧整页重画（任务页一次几十到上百毫秒），侧栏动画几帧一跳；PR #30 改成“尺寸停下 120ms 后才重画”，不掉帧了，
// 但过渡中页面停在旧尺寸（风景露白或伸出纸外、手绘框够不着边），动画结束后还要再等才一下子跳成新版式。
// 现在：src/ui/resize-settle.ts 每报一次新尺寸调 live（src/ui/resize-live.ts：风景按此刻纸面伸缩、手绘框随元素拉伸、“还有 N 项”先隐去），
// 尺寸连着 RESIZE_QUIET_FRAMES 个动画帧不变就排整页重画（数帧，不用计时器）；重画挂上新风景时清掉伸缩，旧风景副本淡出。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
const setup = () => {
  const clock = fakeClock(), win = clock.win(), seen = {runs: 0, live: []};
  const s = settleMod.createResizeSettle(() => win, {run: () => seen.runs++, live: (w, h) => seen.live.push([w, h])});
  return {clock, win, s, seen};
};

await ok('src/ui/resize-settle.ts 按动画帧数判断停下：RESIZE_QUIET_FRAMES 在 2–3（停下后约 50–67ms 就画），不再等计时器', () => {
  assert.ok(!settleMod.error, 'resize-settle.ts 载入失败：' + settleMod.error?.message);
  assert.equal(typeof settleMod.createResizeSettle, 'function');
  assert.ok(Number.isInteger(settleMod.RESIZE_QUIET_FRAMES) && settleMod.RESIZE_QUIET_FRAMES >= 2 && settleMod.RESIZE_QUIET_FRAMES <= 3, `RESIZE_QUIET_FRAMES=${settleMod.RESIZE_QUIET_FRAMES}：太少过渡中会误判停下，太多动画结束后迟迟不重画`);
  assert.doesNotMatch(read('src/ui/resize-settle.ts'), /setTimeout/, '不再用计时器等尺寸停下（PR #30 的 120ms 让动画结束后还要再等才重画；过渡中一帧拖长也会被计时器误判成停下）');
});
await ok('侧栏动画：16 帧每帧改一次宽度，每帧都跟手（live），期间一次也不整页重画；连着 RESIZE_QUIET_FRAMES 帧没变，下一帧只重画一次', () => {
  const t = setup(), Q = settleMod.RESIZE_QUIET_FRAMES; t.s.resized(1440, 900); assert.equal(t.seen.runs, 1, '第一次报尺寸（刚 observe）应马上排');
  for (let i = 1; i <= 16; i++) t.clock.frame(() => t.s.resized(1440 - i * 18.75, 900));
  assert.equal(t.seen.runs, 1, '动画期间不该整页重画');
  assert.equal(t.seen.live.length, 16, '动画期间每报一次新尺寸都要跟手一次（main 9c04227 上过渡中什么也不做，页面停在旧尺寸）');
  assert.deepEqual(t.seen.live.at(-1), [1140, 900], 'live 拿到的是这一帧的新尺寸');
  // 最后一次变在第 16 帧；第 17 帧才知道第 16 帧变了，第 17…(16+Q) 帧都没变，第 17+Q 帧重画
  for (let i = 0; i < Q; i++) { t.clock.frame(); assert.equal(t.seen.runs, 1, `停下第 ${i + 1} 帧还不该重画`); }
  t.clock.frame(); assert.equal(t.seen.runs, 2, `连着 ${Q} 帧没变，下一帧排整页重画`);
  for (let i = 0; i < 20; i++) t.clock.frame();
  assert.equal(t.seen.runs, 2, '之后不再多画'); assert.equal(t.clock.q.size, 0, '停下后不留排着的动画帧');
});
await ok('过渡中有一帧尺寸没变（不到 RESIZE_QUIET_FRAMES 帧）就接着变：不算停下', () => {
  const t = setup(), Q = settleMod.RESIZE_QUIET_FRAMES; t.s.resized(1440, 900);
  for (let i = 1; i <= 6; i++) { t.clock.frame(() => t.s.resized(1440 - i * 30, 900)); for (let k = 1; k < Q; k++) t.clock.frame(); }
  assert.equal(t.seen.runs, 1, '每次只空了不到 RESIZE_QUIET_FRAMES 帧，不该重画');
});
await ok('动画帧停掉（窗口被挡住、主线程卡住）时不重画；恢复出帧后数满 RESIZE_QUIET_FRAMES 帧再画', () => {
  const t = setup(); t.s.resized(1440, 900); t.s.resized(1300, 900);
  assert.equal(t.seen.runs, 1, '没有出帧就不重画（不靠计时器）');
  for (let i = 0; i <= settleMod.RESIZE_QUIET_FRAMES; i++) t.clock.frame();
  assert.equal(t.seen.runs, 2);
});
await ok('单次改尺寸（最大化、分屏）：RESIZE_QUIET_FRAMES+1 帧后重画一次，期间跟手一次', () => {
  const t = setup(); t.s.resized(1200, 800); t.s.resized(1440, 900); assert.equal(t.seen.runs, 1); assert.equal(t.seen.live.length, 1);
  for (let i = 0; i < settleMod.RESIZE_QUIET_FRAMES; i++) t.clock.frame();
  assert.equal(t.seen.runs, 1); t.clock.frame();
  assert.equal(t.seen.runs, 2);
});
await ok('藏起来（尺寸 0）与再露出来时马上排，不等也不跟手；之前排着的作废', () => {
  const t = setup(); t.s.resized(1440, 900); t.s.resized(1400, 900); t.s.resized(0, 0); assert.equal(t.seen.runs, 2, '藏起来马上排');
  t.s.resized(1440, 900); assert.equal(t.seen.runs, 3, '露出来马上排'); assert.equal(t.seen.live.length, 1, '藏起来、露出来不跟手（不伸缩风景）');
  for (let i = 0; i < 20; i++) t.clock.frame(); assert.equal(t.seen.runs, 3, '作废的那次不再补画');
});
await ok('关视图（cancel）后排着的不再重画', () => { const t = setup(); t.s.resized(1440, 900); t.s.resized(1300, 900); t.s.cancel(); for (let i = 0; i < 20; i++) t.clock.frame(); assert.equal(t.seen.runs, 1); });
await ok('动画帧挂在视图此刻所在的窗口上；搬到弹出窗口后在原窗口取消、在新窗口重数', () => {
  const clock = fakeClock(), a = clock.win(), b = clock.win(); let at = a, runs = 0;
  const s = settleMod.createResizeSettle(() => at, {run: () => runs++});
  s.resized(1440, 900); s.resized(1300, 900); assert.equal([...clock.q.values()].filter(t => t.win === a).length, 1);
  at = b; s.resized(1000, 700); assert.deepEqual([...clock.q.values()].map(t => t.win === b), [true], '原窗口的动画帧要取消，只在新窗口排一个');
  for (let i = 0; i <= settleMod.RESIZE_QUIET_FRAMES; i++) clock.frame(); assert.equal(runs, 2);
});

// —— 跟手：假的 DOM（只有 resize-live.ts 用到的几样）
function fakeEl(attrs = {}){
  const el = {attrs: {...attrs}, dataset: {}, props: {}, cls: new Set(), removed: false, anims: [], next: null,
    style: {setProperty(k, v){ el.props[k] = v; }, removeProperty(k){ delete el.props[k]; }},
    classList: {add(c){ el.cls.add(c); }},
    hasAttribute(k){ return k in el.attrs; }, setAttribute(k, v){ el.attrs[k] = String(v); }, removeAttribute(k){ delete el.attrs[k]; },
    cloneNode(){ const c = fakeEl(el.attrs); c.dataset = {...el.dataset}; c.props = {...el.props}; c.cls = new Set(el.cls); return c; },
    after(x){ el.next = x; }, remove(){ el.removed = true; },
    animate(keys, opts){ const a = {keys, opts, onfinish: null, oncancel: null}; el.anims.push(a); return a; }};
  return el;
}
function fakeView({w = 1200, h = 800, box = {width: 960, height: 800, scroll: false}, fade = false} = {}){
  const svg = fakeEl({id: 'scenery', class: 'scenery'}); svg.dataset = {w: String(w), h: String(h)};
  const frames = [fakeEl({class: 'hand-popup-frame'}), fakeEl({class: 'hand-button-frame'}), fakeEl({class: 'hand-popup-frame', preserveAspectRatio: 'xMinYMin meet'})];
  const rootEl = fakeEl({class: 'compass-root'});
  rootEl.querySelector = sel => sel === '#scenery' ? svg : null;
  rootEl.querySelectorAll = sel => (assert.match(sel, /svg\.hand-popup-frame/), assert.match(sel, /svg\.hand-button-frame/), frames);
  const v = {svg, frames, root: rootEl, box, fades: 0};
  v.live = liveMod.createResizeLive(rootEl, () => v.box, () => { v.fades++; return fade; });
  return v;
}
await ok('src/ui/resize-live.ts 在：过渡中风景按此刻纸面伸缩（scale = 纸面 / 上次重画的尺寸），根上挂 data-resizing', () => {
  assert.ok(!liveMod.error, 'resize-live.ts 载入失败：' + liveMod.error?.message);
  const v = fakeView(); v.live.track();
  assert.ok(v.root.hasAttribute('data-resizing'), '过渡中根上要挂 data-resizing（“还有 N 项”据此隐去）');
  assert.equal(v.svg.props.scale, '0.8 1', '宽 960/1200、高 800/800');
  v.box = {width: 1500, height: 600, scroll: false}; v.live.track(); assert.equal(v.svg.props.scale, '1.25 0.75', '每帧按这一帧的纸面重算');
  v.box = {width: 600, height: 2000, scroll: true}; v.live.track(); assert.equal(v.svg.props.scale, '0.5 1', '纸上下滚动时（窄视图）风景高是内容高，只伸缩宽');
});
await ok('过渡中手绘框跟着元素拉伸（preserveAspectRatio="none"），重画时改回；本来就写了 preserveAspectRatio 的框不动', () => {
  const v = fakeView(); v.live.track(); v.live.track();
  assert.deepEqual(v.frames.map(f => f.attrs.preserveAspectRatio), ['none', 'none', 'xMinYMin meet']);
  v.live.reset();
  assert.deepEqual(v.frames.map(f => f.attrs.preserveAspectRatio), [undefined, undefined, 'xMinYMin meet'], '改回后与过渡前逐项相同（静止时画面不变）');
  assert.ok(!v.root.hasAttribute('data-resizing')); assert.equal(v.svg.props.scale, undefined, '重画挂上新风景时清掉伸缩');
});
await ok('还没画过风景（没有 data-w / data-h）时不伸缩、不挂属性；没在过渡中时 reset() 什么也不做', () => {
  const v = fakeView(); v.svg.dataset = {}; v.live.track(); assert.ok(!v.root.hasAttribute('data-resizing')); assert.equal(v.svg.props.scale, undefined);
  const u = fakeView({fade: true}); u.live.reset(); assert.equal(u.svg.next, null, '没在过渡中：不留副本'); assert.equal(u.fades, 0);
});
await ok('停下重画时旧风景副本盖在上面淡出（动效开着时），新风景直接足墨；副本不带 id，淡完摘掉', () => {
  const v = fakeView({fade: true}); v.live.track(); v.live.reset();
  const copy = v.svg.next; assert.ok(copy, '要在 #scenery 后面放一份旧风景副本');
  assert.equal(copy.attrs.id, undefined, '副本不能带 id（#scenery 只能有一个）'); assert.ok(copy.cls.has('resize-fade'));
  assert.equal(copy.props.scale, '0.8 1', '副本保持过渡中的伸缩，接着刚才那一帧');
  assert.deepEqual(copy.anims[0].keys, [{opacity: 1}, {opacity: 0}]); assert.equal(v.svg.anims.length, 0, '新风景不淡入（两张同时半透明会整页发淡）');
  assert.ok(copy.anims[0].opts.duration >= 120 && copy.anims[0].opts.duration <= 250, '淡入淡出 120–250ms');
  copy.anims[0].onfinish(); assert.ok(copy.removed, '淡完摘掉副本');
  const w = fakeView({fade: true}); w.live.track(); w.live.reset(); w.live.track(); assert.ok(w.svg.next.removed, '上一份副本还没淡完又开始改尺寸：先摘掉');
});
await ok('动效关着（或换页过场中）时不淡入淡出，直接换', () => {
  const v = fakeView({fade: false}); v.live.track(); v.live.reset(); assert.equal(v.svg.next, null); assert.equal(v.svg.anims.length, 0); assert.equal(v.fades, 1);
});

await ok('视图接线：ResizeObserver 交给 resizeSettle（不逐帧重画），live 接 resizeLive.track、run 接 renderNow；挂新风景前 reset；关视图时取消', () => {
  const v = read('src/view.ts');
  assert.match(v, /new ResizeObserver\(list => \{ const r = list\[list\.length - 1\]\.contentRect; this\.resizeSettle\.resized\(r\.width, r\.height\); \}\)/, 'ResizeObserver 回调要交给 resizeSettle.resized');
  assert.doesNotMatch(v, /new ResizeObserver\(\(\) => this\.schedule\(\)\)/, 'ResizeObserver 不能每次直接 schedule（侧栏动画会逐帧整页重画）');
  assert.match(v, /this\.resizeLive = createResizeLive\(this\.root, \(\) => this\.liveBox\(\), \(\) => !this\.navigating && !this\.root\.hasAttribute\('data-r35-run'\) && this\.plugin\.local\?\.device\?\.motion !== 'off' && !this\.motionPreference\.matches\);/, '淡入淡出要看动效设置、系统“减少动态效果”，换页过场中不做');
  assert.match(v, /this\.resizeSettle = createResizeSettle\(\(\) => this\.root\.win, \{live: \(\) => this\.resizeLive\.track\(\), run: \(\) => this\.renderNow\(\)\}\);/, '过渡中跟手（live）与停下后重画（run）都要接上；停下时已在动画帧回调里，马上画，不再多等一帧');
  assert.match(v, /renderNow\(\)\{ if \(this\.raf\) \{ this\.rafWin\?\.cancelAnimationFrame\(this\.raf\); this\.raf = 0; \} this\.render\(\); \}/, 'renderNow 先作废排着的那次再画（不会一帧里画两遍）');
  assert.match(v, /showScene\(svg: SceneSvg, list: readonly Part\[\]\)\{\s*this\.resizeLive\?\.reset\(\);/, 'showScene 挂新风景之前先 reset（这时 #scenery 里还是伸缩着的旧风景，副本才对）');
  assert.match(v, /async onClose\(\)\{[\s\S]*?this\.resizeSettle\?\.cancel\(\); this\.resizeLive\?\.cancel\(\);/, 'onClose 要取消排着的重画、摘掉副本');
  assert.match(v, /liveBox\(\): LiveBox\{\s*if \(this\.page === 'today'\) return this\.sheetBox\(\);/, '今日页的纸面与 render() 量的一样（sheetBox）');
});
await ok('样式：过渡中风景原点在纸的左上角、“还有 N 项”隐去；副本原点相同，夜航配色与 #scenery 的每条规则一一对应', () => {
  const css = strip(read('src/styles/container.css')), proto = strip(read('src/styles/prototype.css'));
  assert.match(css, /\.compass-root\[data-resizing\] #scenery\{transform-origin:0 0;will-change:transform\}/, '过渡中风景单独成一层（否则每帧重画整张风景，隔离 Obsidian 里换页以外各页最长帧多 10–30ms）');
  assert.match(css, /\.compass-root\[data-resizing\] #r33-more\{visibility:hidden\}/);
  assert.match(css, /\.compass-root \.resize-fade\{transform-origin:0 0\}/);
  const night = [...proto.matchAll(/\.compass-root\[data-theme="night"\] (?::is\(#scenery,[^{]*?\)|#scenery) (\[[^\]]+\])(:not\(mask \*\))?\{([^}]*)\}/g)];
  assert.ok(night.length >= 5, `prototype.css 里 #scenery 的夜航规则只找到 ${night.length} 条，解析不对`);
  for (const [, attr, not = '', decl] of night) assert.ok(css.includes(`.compass-root[data-theme="night"] .resize-fade ${attr}${not}{${decl}}`), `container.css 缺副本的夜航规则：.resize-fade ${attr}${not}{${decl}}`);
  assert.doesNotMatch(css.match(/[^}]*data-resizing[^{]*/g).join(','), /:has\(/, 'data-resizing 的规则里不用 :has()');
});

console.log(process.exitCode ? `\n✗ 改尺寸过渡：有失败` : `\n✓ 改尺寸过渡 ${n} 项通过`);
