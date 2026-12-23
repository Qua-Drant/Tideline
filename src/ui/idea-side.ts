// 想法页的左栏：热力图（近 13 周，或按年份、月份翻看）和标签树（父标签含子标签，下面的框用来找，找不到就新建）。
import {HOST} from '../host.ts';
import {inkEl, iconEl, randomFor, INK} from '../draw/ink.ts';
import {h, svg, setNodes} from '../draw/dom.ts';
import type {Child} from '../draw/dom.ts';
import {heatCounts, heatStart, tagLines, tagPath, tagTree, yearMonths} from '../data/idea-list.ts';
import type {TagLine, TagNode} from '../data/idea-list.ts';
import {keepFocus} from './keyed.ts';
import type {Model} from '../data/types.ts';
import type {IdeasUI} from './ideas.ts';

const MONTH = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
const addDays = (date: string, n: number) => { const t = new Date(date + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const chevronEl = (dir: 'left' | 'right' | 'down', size = 14) => svg('svg', {class: 'nav-icon', viewBox: '0 0 20 20', width: size, height: size, 'aria-hidden': 'true'}, inkEl(dir === 'down' ? [[4, 7], [10, 13.5], [16, 7]] : dir === 'right' ? [[7, 4], [13.5, 10], [7, 16]] : [[13, 4], [6.5, 10], [13, 16]], 1.5));

export function createIdeaSide({d, ui, filter, tagNames}: {d: Model; ui: IdeasUI; filter: (change: Partial<IdeasUI>) => void; /** 配置里和想法里的全部标签 */ tagNames: () => string[]}){
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => HOST.querySelector(s) as T, today = () => d.clock.date;

  // —— 热力图 ——
  function cellEl(count: number, date: string){
    const rand = randomFor(date), level = Math.min(4, count), s: Child[] = [inkEl([[4, 1.5], [16, 1.5], [18.5, 4], [18.5, 16], [16, 18.5], [4, 18.5], [1.5, 16], [1.5, 4], [4, 1.5]], .85, '#A8B3B7')];
    for (let row = 0; row < level * 2; row++) { const yy = 16.3 - row * 1.65, x1 = 3 + rand(), x2 = level === 1 ? 10.5 + rand() * 2 : level === 2 ? 13.5 + rand() * 2 : 17; s.push(inkEl([[x1, yy], [x1 + (x2 - x1) * .42, yy - .45], [x2, yy - .1]], 2.15, INK, {opacity: '.72'})); }
    return svg('svg', {viewBox: '0 0 20 20', 'aria-hidden': 'true', 'data-coverage': level}, s);
  }
  let heatSig = '';
  function renderHeat(){
    const c = heatCounts(d.ideas), now = today(), thisYear = Number(now.slice(0, 4)), at = ui.heatAt, year = at ? Number(at.slice(0, 4)) : thisYear, start = heatStart(now, at), end = addDays(start, 90);
    const days = Array.from({length: 91}, (_, n) => { const date = addDays(start, n); return {date, count: c.days.get(date) ?? 0}; }), months = yearMonths(c, year), box = $('#idea-heatmap');
    const sig = JSON.stringify([now, at, start, ui.ideaDate, c.first, months, days.map(x => x.count)]); if (sig === heatSig && box.firstChild) return; heatSig = sig;
    const focus = ui.ideaDate && ui.ideaDate >= start && ui.ideaDate <= end ? ui.ideaDate : addDays(start, 84), total = at ? `全年 ${months.reduce((s, n) => s + n, 0)} 条` : '近 13 周', most = Math.max(1, ...months);
    keepFocus(box, () => setNodes(box, () => [
      h('div', {class: 'heat-head'}, h('button', {type: 'button', 'data-year': year - 1, 'data-fk': 'year-prev', disabled: year <= (c.first ?? thisYear), 'aria-label': '前一年'}, chevronEl('left')),
        h('button', {type: 'button', class: 'heat-year', 'data-action': 'idea-months', 'data-fk': 'year', 'aria-expanded': String(!!at), 'aria-label': `${year} 年，按月翻看`}, year + ' 年'), h('button', {type: 'button', 'data-year': year + 1, 'data-fk': 'year-next', disabled: year >= thisYear, 'aria-label': '后一年'}, chevronEl('right')),
        h('span', {class: 'heat-read', 'data-default': total}, total), at ? h('button', {type: 'button', class: 'heat-now', 'data-action': 'idea-recent'}, '回到近期') : null),
      at ? h('div', {class: 'heat-strip', role: 'group', 'aria-label': year + ' 年各月'}, months.map((n, m) => { const k = `${year}-${String(m + 1).padStart(2, '0')}`; // 露出至少四天才算在图里
        return h('button', {type: 'button', 'data-month': k, 'data-fk': 'month' + m, disabled: k > now.slice(0, 7), 'data-on': String(k + '-25' >= start && k + '-04' <= end), 'aria-label': `${m + 1} 月，${n} 条`},
          svg('svg', {viewBox: '0 0 16 18', 'aria-hidden': 'true'}, Array.from({length: Math.ceil(n / most * 7)}, (_, i) => inkEl([[2, 16.4 - i * 2.2], [8, 16 - i * 2.2], [14, 16.3 - i * 2.2]], 2.3, INK, {opacity: '.72'}))), h('span', null, m + 1)); })) : null,
      h('div', {class: 'heat-months'}, [0, 6, 12].map(n => h('span', null, MONTH[Number(addDays(start, n * 7 + 3).slice(5, 7)) - 1]))),
      h('div', {class: 'heat-grid'}, days.map(({date, count}) => { const future = date > now;
        return h('button', {type: 'button', class: `heat-cell ${date === ui.ideaDate ? 'selected' : ''}`, 'data-heat-date': date, 'data-fk': 'day:' + date, tabindex: date === focus ? '0' : '-1', 'data-count': count, disabled: future, 'aria-pressed': String(date === ui.ideaDate), 'aria-label': `${date}，${count} 条想法`}, cellEl(future ? 0 : count, date)); }))]));
  }
  // 指着、或用键盘走到哪一天，右上角写那天几条
  function read(e: Event, on: boolean){ const c = (e.target as Element).closest?.<HTMLElement>('.heat-cell'), r = $('.heat-read'); if (r && c) r.textContent = on ? `${c.dataset.heatDate!.slice(5)}\u3000${c.dataset.count} 条` : r.dataset.default!; }
  for (const [type, on] of [['pointerover', true], ['pointerout', false], ['focusin', true], ['focusout', false]] as const) HOST.addEventListener(type, e => read(e, on));

  // —— 标签树 ——
  const roots = (): TagNode[] => tagTree(d.ideas, tagNames());
  const lines = (from = roots()): TagLine[] => tagLines(from, new Set(ui.tagOpen), ui.tagFind);
  /** 条数多的在前（记录框里挑标签用） */
  function flat(): string[]{ const out: TagNode[] = [], walk = (l: TagNode[]) => { for (const x of l) { out.push(x); walk(x.kids); } }; walk(roots()); return out.sort((a, b) => b.count - a.count).map(x => x.path); }
  function unfold(path: string, on: boolean){ ui.tagOpen = on ? [...new Set([...ui.tagOpen, path])] : ui.tagOpen.filter(p => p !== path && !p.startsWith(path + '/')); }
  /** 展开通向它的各层 */
  function show(path: string){ for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) unfold(path.slice(0, at), true); ui.tagAt = path; }
  const pick = (path: string) => { show(path); filter({ideaTag: ui.ideaTag === path ? null : path}); };
  let tagSig = '';
  function renderTags(){
    const list = lines(), all = !ui.ideaDate && !ui.ideaTag && !ui.ideaQuery.trim(), find = ui.tagFind.trim().replace(/^#/, ''), at = [ui.tagAt, ui.ideaTag, list[0]?.node.path].find(p => p && list.some(l => l.node.path === p)), box = $('#idea-tag-list'), clear = $('#tag-find-clear');
    const every = $('#idea-all'); every.classList.toggle('active', all); every.setAttribute('aria-pressed', String(all)); every.querySelector('small')!.textContent = String(d.ideas.length); clear.hidden = !ui.tagFind; const input = $<HTMLInputElement>('#tag-inline-name'); if (input.value !== ui.tagFind) input.value = ui.tagFind;
    const sig = JSON.stringify([list.map(l => [l.node.path, l.node.count, l.open, l.node.kids.length]), ui.ideaTag, at, find]); if (sig === tagSig && box.firstChild) { fit(); return; } tagSig = sig;
    const name = (s: string): Child => { const k = find ? s.toLowerCase().indexOf(find.toLowerCase()) : -1; return k < 0 ? s : [s.slice(0, k), h('mark', null, s.slice(k, k + find.length)), s.slice(k + find.length)]; }, top = box.scrollTop;
    keepFocus(box, () => setNodes(box, () => list.length ? list.map(({node: x, depth, open}) => h('div', {class: 'tag-row', style: `--depth:${depth}`},
      x.kids.length ? h('button', {type: 'button', class: 'tag-twist', tabindex: '-1', 'data-twist': x.path, 'aria-label': `${open ? '收起' : '展开'} ${x.path}`}, chevronEl(open ? 'down' : 'right')) : h('span', {class: 'tag-twist', 'aria-hidden': 'true'}, iconEl('star', 14)),
      h('button', {type: 'button', class: `idea-filter ${ui.ideaTag === x.path ? 'active' : ''}`, 'data-idea-tag-filter': x.path, 'data-tree': true, 'data-fk': 'tag:' + x.path, tabindex: x.path === at ? '0' : '-1', 'aria-pressed': String(ui.ideaTag === x.path), 'aria-expanded': x.kids.length ? String(open) : null, 'aria-label': `${x.path}，${x.count} 条${x.kids.length ? '，含子标签' : ''}`}, h('span', null, name(x.name)), h('small', null, x.count))))
      : find ? h('p', {class: 'tag-none'}, `没有“${find}”，回车新建`) : null));
    box.scrollTop = top; fit();
  }
  /** 标签只露整行，至少两行；想法流铺到窗口下沿。单栏时（很窄的侧栏里）跟着整张纸滚动，不限高 */
  function fit(){
    if (ui.page !== 'thought' || ui.lamp) return; const list = $('#idea-tag-list'), feed = $('#idea-list'); if (!list || !feed) return;
    if (HOST.root!.clientWidth <= 900) { list.style.removeProperty('max-height'); feed.style.removeProperty('--feed'); return; }
    const down = $('#sheet').scrollTop, top = (el: HTMLElement) => el.getBoundingClientRect().top + down, under = $('#tag-inline-form').getBoundingClientRect().height + 26;
    list.style.maxHeight = Math.max(2, Math.floor((HOST.bottom - 18 - top(list) - under) / 29)) * 29 + 3 + 'px'; feed.style.setProperty('--feed', Math.max(200, Math.floor(HOST.bottom - 18 - top(feed))) + 'px');
  }
  /** 找标签的框里按回车：找到了就选中最前面那个，没有就新建。返回新建的标签 */
  function enter(): string | null{
    const tag = tagPath(ui.tagFind); if (!tag) return null; const list = lines(), hit = (list.find(l => l.node.path === tag) ?? list.find(l => l.node.path.toLowerCase().includes(tag.toLowerCase())))?.node.path; ui.tagFind = '';
    if (hit) { show(hit); filter({ideaTag: hit}); return null; }
    d.ideaTags.push(tag); show(tag); return tag;
  }

  // —— 键盘 ——
  function key(e: KeyboardEvent, t: HTMLElement): boolean{
    if (t.dataset.tree !== undefined) {
      const list = [...$('#idea-tag-list').querySelectorAll<HTMLElement>('[data-tree]')], k = list.indexOf(t), path = t.dataset.ideaTagFilter!, open = t.getAttribute('aria-expanded');
      const go = (el: HTMLElement | undefined) => { if (!el) return; ui.tagAt = el.dataset.ideaTagFilter; for (const x of list) x.tabIndex = x === el ? 0 : -1; el.focus(); }, twist = (on: boolean) => { unfold(path, on); ui.tagAt = path; renderTags(); };
      switch (e.key) {
        case 'ArrowDown': go(list[k + 1]); return true;
        case 'ArrowUp': go(list[k - 1]); return true;
        case 'ArrowRight': if (open === 'false') twist(true); return true;
        case 'ArrowLeft': if (open === 'true') twist(false); else go(list.find(x => x.dataset.ideaTagFilter === path.slice(0, path.lastIndexOf('/')))); return true;
        default: return false;
      }
    }
    const by = ({ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7} as Record<string, number>)[e.key]; if (!t.dataset.heatDate || !by) return false;
    const next = HOST.querySelector(`.heat-cell[data-heat-date="${addDays(t.dataset.heatDate, by)}"]`) as HTMLButtonElement | null; if (next && !next.disabled) { t.tabIndex = -1; next.tabIndex = 0; next.focus(); } return true;
  }
  /** 左栏里的点击；不是这里的返回 false */
  function click(ds: DOMStringMap): boolean{
    if (ds.heatDate) filter({ideaDate: ui.ideaDate === ds.heatDate ? null : ds.heatDate});
    else if (ds.year) { ui.heatAt = Number(ds.year) >= Number(today().slice(0, 4)) ? null : ds.year + '-10'; renderHeat(); fit(); }
    else if (ds.month) { ui.heatAt = ds.month.slice(0, 5) + String(Math.min(10, Number(ds.month.slice(5)))).padStart(2, '0'); renderHeat(); } // 十月起的 13 周正好到年底
    else if (ds.twist) { unfold(ds.twist, !ui.tagOpen.includes(ds.twist)); renderTags(); }
    else if (ds.action === 'idea-months') { ui.heatAt = ui.heatAt ? null : addDays(heatStart(today()), 6).slice(0, 7); renderHeat(); fit(); }
    else if (ds.action === 'idea-recent') { ui.heatAt = null; renderHeat(); fit(); $('.heat-year').focus({preventScroll: true}); }
    else return false;
    return true;
  }
  return {render(){ renderHeat(); renderTags(); }, renderTags, flat, pick, enter, fit, key, click};
}
