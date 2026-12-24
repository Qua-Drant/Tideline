// 思索页的想法流（灯塔熄灭时）：记录框、搜索、置顶、卡片、分批加载。左栏在 idea-side.ts，卡片里的编辑框在 idea-editor.ts，图片和其他附件在 idea-media.ts。
// 次序一律是置顶在前、其余从新到旧；标签、日期、搜索可以叠加。没有标题的想法直接显示正文，长的收起来；有标题的先露标题和两行。
// 列表只重建变了的卡片（ui/keyed.ts），正在改的那张不动，所以别处的改动、写回后的重画都不会打断打字。
import {HOST} from '../host.ts';
import {inkEl, circleEl, iconEl, starEl, TICK} from '../draw/ink.ts';
import {h, svg, setNodes, insertNodes, within} from '../draw/dom.ts';
import type {Child} from '../draw/dom.ts';
import {partNodes} from '../draw/scene.ts';
import type {Part} from '../draw/scene.ts';
import {assetShapes} from '../draw/proto/asset-shapes.js';
import {assetBoxes} from '../draw/proto/assets.js';
import {cleanTag, ideaTitle} from '../data/ideas.ts';
import {bodyTags, splitTail} from '../data/idea-edit.ts';
import {createSearchText, filterIdeas, findHits, litIdeas, orderIdeas, plainText, queryTerms, tagsOf, underTag, withoutTagLines} from '../data/idea-list.ts';
import {stampOf} from '../data/dates.ts';
import {createIdeaEditor} from './idea-editor.ts';
import {createIdeaMedia} from './idea-media.ts';
import {createIdeaSide} from './idea-side.ts';
import {ideaNodes, markHits, vaultPath} from './idea-text.ts';
import {keepFocus, rekey, syncList} from './keyed.ts';
import type {KeyedItem} from './keyed.ts';
import type {Model, ModelIdea, UIState} from '../data/types.ts';
import type {CompassView} from '../view.ts';

/** 想法流用到的界面状态（d.ui 上的几项） */
export interface IdeasUI extends UIState {
  ideaExpanded?: boolean; ideaFlash?: string | null; menu: string | null;
  ideaQuery: string; /** 现在加载到第几条 */ ideaLimit: number; /** 下次画的时候把这一条露出来（搜索、星空、别的页跳过来） */ ideaReveal?: string | null; /** 置顶的全部露出来 */ pinsAll?: boolean;
  /** 标签树：展开的、正在找的、键盘停在哪一行 */ tagOpen: string[]; tagFind: string; tagAt?: string; /** 记录框里正在打的 #标签 */ tagTyping?: string | null;
  /** 热力图从哪个月看起；空的就是近 13 周 */ heatAt?: string | null; skyLow?: boolean;
}
interface Hooks {
  /** 整页连风景重画（想法本身变了，星空也要跟着变） */
  update: () => void;
  openNote: (path: string | undefined) => void;
  announce: (message: string) => void;
  newProject?: (title: string, ideaId: string) => Model['projects'][number] | undefined;
}
const BATCH = 30, PINS = 3, FOLD = 170;
const STAGES = [['seed', '萌芽'], ['growing', '发展中'], ['ready', '成形'], ['adopted', '已采用'], ['parked', '搁置']];
const pencilEl = () => svg('svg', {class: 'nav-icon', viewBox: '0 0 20 20', width: 18, height: 18, 'aria-hidden': 'true'}, inkEl([[3, 17], [4.5, 12.5], [14, 3], [17, 6], [7.5, 15.5], [3, 17]], 1.35), inkEl([[12, 5], [15, 8]], 1.1));
const STAR: Record<string, [size: number, opacity: number]> = {seed: [5, .5], growing: [6.5, .75], ready: [8, 1], adopted: [8, 1], parked: [5, .35]};
const ideaStar = (i: ModelIdea) => { const [size, opacity] = STAR[i.stage] ?? STAR.seed; return svg('svg', {viewBox: '0 0 24 24', width: 24, height: 24, 'aria-hidden': 'true'}, svg('g', {opacity}, starEl(12, 12, size), i.review ? circleEl(12, 12, 10, 1) : null)); };

/** 想法流的固定外壳（只建一次）：打字的地方都在这里，重画时不动它们 */
export function ideasShell(){
  return h('div', {id: 'ideas', class: 'ideas', hidden: true},
    h('div', {class: 'ideas-layout'},
      h('aside', {class: 'ideas-index'}, h('div', {id: 'idea-heatmap', class: 'idea-heatmap'}),
        h('div', {id: 'idea-filters', class: 'idea-filters'},
          h('button', {id: 'idea-all', type: 'button', class: 'idea-filter', 'data-action': 'idea-all'}, iconEl('nodes'), h('span', null, '全部'), h('small')),
          h('div', {id: 'idea-tag-list', class: 'idea-tag-scroll', role: 'region', 'aria-label': '想法标签'}),
          h('form', {id: 'tag-inline-form', class: 'tag-inline-create'}, h('span', {'aria-hidden': 'true'}, iconEl('search', 16)),
            h('span', {class: 'tag-input-line'}, h('input', {id: 'tag-inline-name', 'aria-label': '找标签；没有时回车新建', placeholder: '找标签，或新建', autocomplete: 'off'}), svg('svg', {viewBox: '0 0 128 30', preserveAspectRatio: 'none', 'aria-hidden': 'true'}, inkEl([[0, 28], [64, 27.7], [128, 28]], .95, TICK))),
            h('button', {id: 'tag-find-clear', type: 'button', 'data-action': 'idea-find-clear', 'aria-label': '清空', hidden: true}, '×')))),
      h('div', {class: 'ideas-stream'},
        h('form', {id: 'idea-form', class: 'idea-composer', 'data-empty': 'true'},
          h('textarea', {id: 'idea-input', 'aria-label': '记下一条想法', placeholder: '现在的想法是…', rows: 1}),
          h('div', {class: 'composer-bottom'},
            h('div', {class: 'composer-tag-tools', 'data-expanded': 'false'},
              h('button', {class: 'composer-tag-toggle', id: 'idea-tag-toggle', type: 'button', 'aria-label': '选择想法标签', 'aria-controls': 'idea-tag-drawer', 'aria-expanded': 'false'}, h('span', {id: 'composer-mark', 'aria-hidden': 'true'}, iconEl('star', 19))),
              h('div', {class: 'composer-tag-runway'},
                h('div', {id: 'idea-tag-drawer', class: 'tag-inline-drawer', role: 'group', 'aria-label': '想法标签选择', 'aria-hidden': 'true', inert: true}, h('div', {id: 'tag-inline-options', class: 'tag-inline-options'})),
                h('div', {id: 'chosen-tag-wrap', class: 'chosen-tag-wrap'}, h('div', {id: 'composer-tags', class: 'composer-tags'})))),
            h('button', {class: 'text-button', type: 'submit'}, '记下'))),
        h('div', {class: 'idea-bar'}, h('div', {id: 'idea-status', class: 'idea-status'}),
          h('form', {id: 'idea-search', class: 'idea-search', role: 'search'}, iconEl('search', 16), h('input', {id: 'idea-query', 'aria-label': '搜索想法', placeholder: '搜索想法', autocomplete: 'off'}), h('button', {type: 'button', class: 'idea-search-x', 'data-action': 'idea-query-clear', 'aria-label': '清空搜索'}, '×'))),
        h('div', {id: 'idea-list', class: 'idea-feed'}))));
}
/** 看大图的一层，盖在整页上 */
export const ideaPhotoShell = () => h('div', {id: 'idea-photo', class: 'idea-photo', role: 'dialog', 'aria-modal': 'true', 'aria-label': '查看图片', hidden: true});

export function createIdeas({d, view, update, openNote, announce, newProject}: {d: Model; view: CompassView} & Hooks){
  const ui = d.ui as IdeasUI, plugin = view.plugin, $ = <T extends HTMLElement = HTMLElement>(s: string) => HOST.querySelector(s) as T;
  ui.ideaQuery ??= ''; ui.ideaLimit ??= BATCH; ui.tagOpen ??= []; ui.tagFind ??= '';
  const say = (message: string, undo?: (() => unknown) | null, icon: string | null = 'check') => view.frame.feedback(message, undo, icon), textOf = createSearchText();
  const media = createIdeaMedia(view), editor = createIdeaEditor({d, view, create, discard, relabel, say, render: anchor => { keep = anchor ?? null; render(); }}), side = createIdeaSide({d, ui, filter, tagNames});
  let keep: string | null = null; // 这次重画要稳住位置的卡片
  const cards = () => [...HOST.querySelectorAll('#idea-list .idea-card')] as HTMLElement[], cardOf = (id: string) => cards().find(c => c.dataset.ideaCard === id);
  const find = (id: string | null | undefined) => d.ideas.find(i => i.id === id), at = (b: Element) => find(b.closest<HTMLElement>('[data-idea-card]')?.dataset.ideaCard);

  // —— 列哪些 ——
  // 配置里的和想法里的标签并在一起（persist.ts 的 ownIdeaTags 会挡下只在导入的想法里出现的，不写进配置）
  function tagNames(){ const all = [...new Set([...d.ideaTags, ...d.ideas.flatMap(tagsOf)].map(cleanTag).filter(Boolean))]; if (all.join('|') !== d.ideaTags.join('|')) d.ideaTags = all; return all; }
  const terms = () => queryTerms(ui.ideaQuery), filtering = () => !!(ui.ideaDate || ui.ideaTag || terms().length), opened = (i: ModelIdea) => i.id === ui.idea && !!ui.ideaExpanded;
  const visible = () => orderIdeas(filterIdeas(d.ideas, {tag: ui.ideaTag, date: ui.ideaDate, query: ui.ideaQuery}, textOf));

  // —— 卡片 ——
  const tool = (action: string, i: ModelIdea, label: string, icon: Child, attrs = {}) => h('button', {type: 'button', 'data-action': action, 'data-fk': action + ':' + i.id, 'aria-label': label, title: label, ...attrs}, icon);
  function card(i: ModelIdea, drafted: boolean): HTMLElement{
    const open = opened(i), editing = editor.id === i.id, q = terms(), name = ideaTitle(i), tags = tagsOf(i), {text, tail} = splitTail(i.body), words = withoutTagLines(text, tags), hooks = media.hooks(i.id);
    const flash = ui.ideaFlash === i.id ? 'is-flash' : '', lit = (el: HTMLElement) => { markHits(el, q); return el; };
    const badge = drafted && !editing ? h('button', {type: 'button', class: 'idea-draft-badge', 'data-action': 'idea-edit'}, '有没存的修改') : null;
    const pin = tool('idea-pin', i, i.pinned ? '取消置顶' : '置顶', iconEl('anchor', 18), {class: 'idea-tool', 'aria-pressed': String(!!i.pinned)}), edit = editing ? null : tool('idea-edit', i, '修改正文', pencilEl(), {class: 'idea-tool'});
    const star = tool('idea-open', i, `${open ? '折回' : '展开'} ${name}`, ideaStar(i), {class: 'idea-card-star', 'data-fk': 'idea-star:' + i.id, 'aria-expanded': i.untitled ? String(open) : null});
    const base = {'data-idea-card': i.id, 'data-fk': 'card:' + i.id, tabindex: '0', 'aria-label': (i.pinned ? '置顶，' : '') + name};
    // 置顶的平时一条一行；展开、修改、筛选时和别的卡片一样
    if (i.pinned && !open && !editing && !filtering()) return h('article', {class: `idea-card is-pin ${flash}`, ...base}, h('time', null, i.created.slice(5, 10)),
      h('button', {type: 'button', class: 'idea-pin-line', 'data-action': 'idea-open', 'data-fk': 'idea-title:' + i.id, 'aria-expanded': 'false'}, i.untitled ? plainText(words).split('\n').find(l => l.trim()) ?? name : name), badge, h('span', {class: 'idea-card-tools'}, pin, edit, star));
    return h('article', {class: `idea-card ${i.untitled ? 'is-untitled' : ''} ${open ? 'expanded' : ''} ${flash} ${editing ? 'is-editing' : ''}`, ...base},
      h('div', {class: 'idea-card-meta'}, h('time', null, i.created.slice(0, 16)), tags.length ? h('span', {class: 'idea-card-tags'}, tags.map(t => h('button', {type: 'button', 'data-idea-tag-filter': t, 'aria-label': `筛选标签：${t}`}, t))) : null,
        i.stage === 'adopted' ? h('span', {class: 'idea-stage-badge'}, '已采用') : null, badge, h('span', {class: 'idea-card-tools'}, pin, edit, star)),
      i.untitled ? null : lit(h('button', {type: 'button', class: 'idea-card-title', 'data-action': 'idea-open', 'data-fk': 'idea-title:' + i.id, 'aria-expanded': String(open)}, i.title)),
      editing ? editor.node() : [!words.trim() ? null : i.untitled || open ? lit(h('div', {class: 'idea-text idea-md' + (open ? '' : ' can-fold')}, ideaNodes(words, hooks))) : excerpt(words, q, lit),
        ideaNodes(tail, hooks), open ? h('div', {id: 'idea-detail', class: 'idea-detail'}, h('button', {type: 'button', class: 'fold', 'data-action': 'idea-source', 'aria-label': '在 Obsidian 里打开这篇笔记'}), relations(i), actions(i)) : null]);
  }
  // 有标题的先露两行：第一段；搜索时露命中的那一段
  function excerpt(words: string, q: string[], lit: (el: HTMLElement) => HTMLElement){
    const paras = words.split(/\n{2,}/).filter(p => plainText(p)), p = (q.length ? paras.find(x => findHits(plainText(x), q).length) : null) ?? paras[0];
    return p ? lit(h('div', {class: 'idea-excerpt'}, ideaNodes(p, {src: () => null, media: () => null}))) : null;
  }
  const linked = (i: ModelIdea) => i.projectIds.map(id => d.projects.find(p => p.id === id)).filter((p): p is Model['projects'][number] => !!p && p.title !== i.source);
  function relations(i: ModelIdea){
    const projs = linked(i); if (!i.source && !projs.length) return null;
    return h('div', {class: 'idea-relations'}, i.source ? h('button', {type: 'button', class: 'source', 'data-action': 'idea-origin', 'aria-label': `打开来源 ${i.source}`}, iconEl('route', 14), h('span', null, `来源：${i.source}`)) : null,
      projs.map(p => h('button', {type: 'button', class: 'idea-proj-chip', 'data-idea-jump-proj': p.id, 'aria-label': `打开关联项目 ${p.title}`}, iconEl('route', 13), h('span', null, p.title))));
  }
  const sources = () => ({projs: d.projects.filter(p => p.status !== 'archived'), goals: d.goals.filter(g => g.status !== 'done')});
  function actions(i: ModelIdea): Child{
    return [h('div', {class: 'actions'}, tool('idea-stage', i, '更改想法的成熟度', ideaStar(i), {'aria-expanded': String(ui.menu === 'idea-stage')}), tool('idea-link', i, '关联来源项目或目标', iconEl('route'), {'aria-expanded': String(ui.menu === 'idea-link')}),
        i.stage === 'adopted' ? h('span', {class: 'idea-adopted-state'}, iconEl('check', 15), h('span', null, '已转化为行动'))
          : [h('button', {type: 'button', class: 'text-button', 'data-convert': 'task'}, '转为任务'), h('button', {type: 'button', class: 'text-button', 'data-convert': 'project'}, '转为项目')]),
      ui.menu === 'idea-stage' ? h('div', {class: 'temporary-menu'}, STAGES.map(([s, n]) => h('button', {type: 'button', 'data-stage': s, 'aria-pressed': String(i.stage === s)}, n))) : null, ui.menu === 'idea-link' ? linkMenu(i) : null];
  }
  function linkMenu(i: ModelIdea){
    const {projs, goals} = sources(), group = (label: string, icon: string, list: {title: string}[]) => list.length ? h('div', {class: 'idea-link-group'}, h('small', {class: 'idea-link-label'}, label),
      h('div', {class: 'idea-link-items'}, list.map(p => h('button', {type: 'button', 'data-idea-source-val': p.title, 'aria-pressed': String(i.source === p.title)}, iconEl(icon, 14), h('span', null, p.title))))) : null;
    return h('div', {class: 'temporary-menu idea-link-menu', role: 'group', 'aria-label': '关联来源'}, group('项目', 'route', projs), group('目标', 'flag', goals),
      i.source ? h('div', {class: 'idea-link-foot'}, h('button', {type: 'button', class: 'idea-source-clear', 'data-idea-source-clear': 'true'}, '清除来源')) : null);
  }
  /** 一张卡片的画面由哪些内容决定：别的卡片变了，它就原样留着 */
  function sigOf(i: ModelIdea, drafted: boolean){
    const open = opened(i), files = i.body.includes('![[') ? [...i.body.matchAll(/!\[\[([^[\]|\n]+)/g)].map(m => { const p = vaultPath(m[1]); return p && plugin.media?.(p, i.id)?.src; }) : null;
    return JSON.stringify([editor.id === i.id, i.untitled ? '' : i.title, i.body, i.stage, i.review, i.tags, i.created, i.untitled, i.pinned && !filtering() ? 'line' : !!i.pinned, terms(), drafted, ui.ideaFlash === i.id, files, HOST.root!.dataset.fontScale,
      open && [i.source, ui.menu, linked(i).map(p => [p.id, p.title]), ui.menu === 'idea-link' && Object.values(sources()).map(l => l.map(x => x.title))]]);
  }

  // —— 想法流 ——
  function renderFeed(){
    editor.tidy(); editor.check();
    const feed = $('#idea-list'), all = visible(), drafts = editor.drafts(), few = !ui.pinsAll && !filtering(), many = all.findIndex(i => !i.pinned), pins = many < 0 ? all : all.slice(0, many), rest = all.slice(pins.length);
    const pinned = few ? pins.filter((i, n) => n < PINS || i.id === editor.id || opened(i)) : pins, hidden = pins.length - pinned.length; ui.ideaLimit = Math.max(BATCH, ui.ideaLimit);
    const flow = rest.slice(0, Math.max(0, ui.ideaLimit - pins.length)), shown = pins.length + flow.length, lost = !!editor.id && !find(editor.id);
    if (editor.id && !lost && ![...pinned, ...flow].some(i => i.id === editor.id)) editor.leave(); // 正在改的那条被筛掉了：没存的已经是草稿
    const items: KeyedItem[] = [], push = (key: string, sig: unknown, node: () => HTMLElement) => items.push({key, sig: JSON.stringify(sig), node}), cardItem = (i: ModelIdea) => items.push({key: i.id, sig: sigOf(i, drafts.has(i.id)), node: () => card(i, drafts.has(i.id))});
    // 笔记已经不在、还有没存的字：编辑框留在最上面
    if (lost) push(editor.id, 'lost', () => h('article', {class: 'idea-card is-editing', 'data-idea-card': editor.id, tabindex: '0', 'aria-label': '没存的修改'}, h('div', {class: 'idea-card-meta'}, h('span', null, '没存的修改')), editor.node()));
    if (pins.length) {
      push('@pin', [pins.length, hidden, filtering()], () => h('div', {class: 'idea-group'}, iconEl('anchor', 15), h('span', null, `置顶 ${pins.length}`), hidden || (pins.length > PINS && !filtering()) ? h('button', {type: 'button', 'data-action': 'idea-pins', 'data-fk': 'idea-pins', 'aria-expanded': String(!hidden)}, hidden ? `再看 ${hidden} 条` : '收起') : null));
      pinned.forEach(cardItem); if (flow.length) push('@time', 0, () => h('div', {class: 'idea-group'}, h('span', null, '按时间')));
    }
    flow.forEach(cardItem);
    if (!all.length) push('@none', [ui.ideaTag, ui.ideaDate, ui.ideaQuery, d.ideas.length], none);
    else if (shown < all.length) push('@more', [shown, all.length], () => h('button', {type: 'button', class: 'idea-more', 'data-action': 'idea-more', 'data-fk': 'idea-more'}, `继续往下，或点这里再加载 ${Math.min(BATCH, all.length - shown)} 条`, h('small', null, `${shown} / ${all.length}`)));
    else if (all.length > 8) push('@end', all.length, () => h('p', {class: 'idea-end'}, `${all.length} 条都在这里了`));
    const held = keep ? cardOf(keep) : null, was = held?.getBoundingClientRect().top;
    keepFocus(feed, () => { within(feed.ownerDocument, () => syncList(feed, items, new Set(editor.box?.isConnected ? [editor.id!] : []))); measure(); });
    if (editor.id) { const p = cardOf(editor.id)?.querySelector('[data-action="idea-pin"]'), on = !!find(editor.id)?.pinned; if (p) { p.setAttribute('aria-pressed', String(on)); p.setAttribute('aria-label', on ? '取消置顶' : '置顶'); } }
    feed.classList.toggle('is-empty', !all.length);
    if (was !== undefined) { const now = cardOf(keep!); if (now) feed.scrollTop += now.getBoundingClientRect().top - was; } keep = null;
    editor.mounted(); status(all.length, shown, drafts);
  }
  // 长的收起来，露出大约六行；搜索命中在收起的部分时写明还有几处
  function measure(){
    const list = ([...HOST.querySelectorAll('#idea-list .can-fold')] as HTMLElement[]).filter(el => el.dataset.measured === undefined), long = list.map(el => el.scrollHeight > FOLD + 34), hits = list.map((el, k) => long[k] ? [...el.querySelectorAll('mark')].filter(m => m.offsetTop - el.offsetTop > FOLD - 14).length : 0);
    list.forEach((el, k) => { el.dataset.measured = ''; el.classList.toggle('is-folded', long[k]); if (!long[k]) return; const id = el.closest<HTMLElement>('.idea-card')!.dataset.ideaCard!;
      insertNodes(el, 'afterend', () => h('button', {type: 'button', class: 'idea-unfold', 'data-action': 'idea-open', 'data-fk': 'idea-unfold:' + id}, h('span', null, '展开全文'), h('small', null, hits[k] ? `后面还有 ${hits[k]} 处“${terms().join(' ')}”` : `约 ${Math.max(1, Math.round(el.textContent.length / 10)) * 10} 字`))); });
  }
  let measuring = 0;
  /** 宽度变了：停下来以后重新量哪些该收起来 */
  function resized(){
    side.fit(); window.clearTimeout(measuring);
    measuring = window.setTimeout(() => { if (!HOST.root || ui.page !== 'thought' || ui.lamp) return; for (const el of HOST.querySelectorAll('#idea-list .can-fold') as Iterable<HTMLElement>) { delete el.dataset.measured; el.classList.remove('is-folded'); const b = el.nextElementSibling; if (b?.classList.contains('idea-unfold')) b.remove(); } measure(); editor.fit(); view.more?.update(); }, 150);
  }
  // 筛选条件和条数
  function status(total: number, shown: number, drafts: ReadonlyMap<string, unknown>){
    const chip = (kind: string, text: string, label: string) => h('button', {type: 'button', class: 'idea-chip', 'data-clear': kind, 'data-fk': 'chip:' + kind, 'aria-label': `去掉${label}：${text}`}, h('span', null, text), h('i', {'aria-hidden': 'true'}, '×')), q = ui.ideaQuery.trim();
    const seen = new Set(cards().map(c => c.dataset.ideaCard)), away = [...drafts.keys()].filter(id => !seen.has(id) && !editor.owned(id)), box = $('#idea-status');
    keepFocus(box, () => setNodes(box, () => [ui.ideaTag ? chip('tag', ui.ideaTag, '标签') : null, ui.ideaDate ? chip('date', ui.ideaDate, '日期') : null, q ? chip('query', `“${q}”`, '搜索') : null,
      h('span', {class: 'idea-count', role: 'status'}, `${filtering() ? '' : '共 '}${total} 条${total > shown ? `，已加载 ${shown}` : ''}`), away.length ? h('button', {type: 'button', class: 'idea-draft-badge', 'data-action': 'idea-draft', 'data-id': away[0]}, `${away.length} 条没存的修改`) : null]));
  }
  // 没有结果：说清现在的范围，给出放宽的办法；一条想法都没有时还是原来那幅画
  function none(){
    const art = svg('svg', {class: 'idea-empty-art', viewBox: assetBoxes['telescope-r10'], preserveAspectRatio: 'xMaxYMax meet', role: 'img', 'aria-label': '岸边的三脚架望远镜，镜筒指向天空'}, partNodes(assetShapes['telescope-r10'] as readonly Part[]));
    if (!filtering()) return h('div', {class: 'idea-empty', 'data-idea-empty': true}, svg('svg', {class: 'idea-empty-planets', viewBox: '0 0 240 115', 'aria-hidden': 'true'}, circleEl(70, 38, 23, 1.4), inkEl([[33, 54], [52, 46], [88, 28], [109, 16]], 1.1), inkEl([[33, 54], [40, 58], [77, 43], [109, 16]], 1.1), circleEl(161, 66, 11, 1.25), starEl(18, 19, 4), starEl(140, 12, 3.5), starEl(195, 88, 3)),
      h('p', {class: 'idea-empty-quote'}, '每一个微小的念头，都可能成为一颗星。'), art);
    const q = ui.ideaQuery.trim(), scope = [ui.ideaTag && `标签“${ui.ideaTag}”`, ui.ideaDate && ui.ideaDate + ' 这一天'].filter(Boolean), wide = q && scope.length ? filterIdeas(d.ideas, {query: q}, textOf).length : 0, link = (action: string, text: string) => h('button', {type: 'button', class: 'text-button', 'data-action': action, 'data-fk': 'none:' + action}, text);
    return h('div', {class: 'idea-empty', 'data-idea-empty': true}, h('div', {class: 'idea-none'}, h('p', null, q ? `没有想法写到“${q}”。` : '这里还没有想法。'),
      scope.length ? h('p', {class: 'idea-none-why'}, `现在只看${scope.join('、')}。`, wide ? `去掉这个范围有 ${wide} 条。` : null) : h('p', {class: 'idea-none-why'}, '搜的是正文和标题。换个短一点的词试试。'), h('div', null, wide ? link('idea-wide', '在全部想法里搜') : null, link('idea-all', '回到全部想法'))), art);
  }

  // —— 记录框 ——
  function renderComposer(){
    const open = !!ui.tagPicker, tools = $('.composer-tag-tools'), toggle = $('#idea-tag-toggle'), part = ui.tagTyping?.toLowerCase(), options = $('#tag-inline-options'), scroll = options.scrollLeft; $('#idea-form').dataset.empty = String(!$<HTMLTextAreaElement>('#idea-input').value);
    tools.dataset.expanded = String(open); toggle.setAttribute('aria-expanded', String(open)); toggle.setAttribute('aria-label', (open ? '收回想法标签' : '选择想法标签') + (ui.draftTags.length ? '：' + ui.draftTags.join('、') : ''));
    setNodes($('#composer-tags'), () => ui.draftTags.map(t => h('button', {type: 'button', 'data-remove-draft-tag': t, 'aria-label': `移除标签：${t}`}, t)));
    const names = open ? side.flat().filter(t => !part || t.toLowerCase().includes(part)).slice(0, 40) : [];
    keepFocus(options, () => setNodes(options, () => names.length || !open ? names.map(t => h('button', {type: 'button', class: 'tag-inline-choice', 'data-draft-tag': t, 'data-fk': 'pick:' + t, 'aria-pressed': String(ui.draftTags.includes(t))}, t)) : h('span', {class: 'tag-inline-choice'}, '新标签，记下时一起建好'))); options.scrollLeft = scroll;
    for (const [el, off] of [[$('#idea-tag-drawer'), !open], [$('#chosen-tag-wrap'), open]] as const) { el.inert = off; el.setAttribute('aria-hidden', String(off)); }
  }
  const closeTags = () => { ui.tagPicker = false; ui.tagTyping = null; renderComposer(); };
  // 光标前正在打的 #标签；不在打标签时是 null
  const typing = () => { const el = $<HTMLTextAreaElement>('#idea-input'); return /(?:^|\s)#([^\s#]*)$/.exec(el.value.slice(0, el.selectionStart))?.[1] ?? null; };
  function pickTyped(tag: string){ const el = $<HTMLTextAreaElement>('#idea-input'), end = el.selectionStart; el.setRangeText(`#${tag} `, el.value.slice(0, end).lastIndexOf('#'), end, 'end'); closeTags(); el.focus({preventScroll: true}); }
  // 先回到样式里的高度，写了几行就撑多高
  function fitEntry(){ const el = $<HTMLTextAreaElement>('#idea-input'); el.style.removeProperty('height'); if (el.value.includes('\n') || el.scrollHeight > 40) el.style.height = Math.min(120, Math.max(32, el.scrollHeight)) + 'px'; side.fit(); }
  /** 新的一条放进模型（由 persist.ts 写成笔记）：没有标题，时间到秒；正文里的 #标签 也算。会把它挡住的筛选条件去掉，不展开它。created 只在补写以前记下的那条时给，draft 是它已有的草稿 */
  function create(text: string, tags: string[], created = stampOf(plugin.clock()), draft?: string): ModelIdea{
    const all = [...new Set([...tags.map(cleanTag), ...bodyTags(text)].filter(Boolean))], i = {id: 'new-' + d.serial++, title: text.split('\n')[0].slice(0, 48), body: text, stage: 'seed', review: false, tag: all[0] || '', tags: all, created, untitled: true, projectIds: []} as unknown as ModelIdea;
    if (ui.ideaDate && ui.ideaDate !== d.clock.date) ui.ideaDate = null; if (ui.ideaTag && !tagsOf(i).some(t => underTag(t, ui.ideaTag!))) ui.ideaTag = null; ui.ideaQuery = '';
    ui.menu = null; ui.ideaFlash = i.id; editor.follow(i, draft); d.ideas.unshift(i); view.lower?.touch?.(); update(); return i;
  }
  /** 没写成笔记的一条从模型里拿掉（字已经在草稿里） */
  function discard(i: ModelIdea){ const at = d.ideas.indexOf(i); if (at < 0) return; d.ideas.splice(at, 1); if (ui.idea === i.id) ui.idea = null; if (ui.ideaFlash === i.id) ui.ideaFlash = null; view.lower?.touch?.(); update(); }
  function submit(){
    const el = $<HTMLTextAreaElement>('#idea-input'), text = el.value.trim(); if (!text) { el.focus(); return; }
    const tags = [...ui.draftTags]; ui.draftTags = []; ui.tagPicker = false; ui.tagTyping = null; el.value = ''; const i = create(text, tags); fitEntry(); if (editor.kept(i)) say('记下了'); else say('记下了。这台设备存不下草稿，写成笔记以前先别关掉潮线', null, null); el.focus({preventScroll: true});
  }

  // —— 改动 ——
  function pin(i: ModelIdea){
    const set = (on: boolean) => { const x = find(i.id); if (!x) return; if (on) x.pinned = true; else delete x.pinned; view.lower?.touch?.(); render(); }, on = !i.pinned;
    set(on); say(on ? '已置顶' : '已取消置顶，回到原来的时间位置', () => set(!on), on ? 'anchor' : null);
  }
  function toggle(i: ModelIdea){ if (opened(i)) ui.ideaExpanded = false; else { ui.idea = i.id; ui.ideaExpanded = true; } ui.menu = null; keep = i.id; render(); view.more?.update(); }
  const focusTool = (action: string) => (HOST.querySelector(`#idea-detail [data-action="${action}"]`) as HTMLElement | null)?.focus({preventScroll: true});
  function menu(which: 'idea-stage' | 'idea-link'){ ui.menu = ui.menu === which ? null : which; render(); focusTool(which); HOST.querySelector('#idea-detail .temporary-menu')?.scrollIntoView({block: 'nearest'}); }
  function setSource(i: ModelIdea, source: string | undefined){ if (source) i.source = source; else delete i.source; ui.menu = null; view.lower?.touch?.(); render(); focusTool('idea-link'); }
  function convert(i: ModelIdea, to: string){
    if (i.stage === 'adopted') return; const title = ideaTitle(i), done = (text: string, run: () => void) => { i.stage = 'adopted'; ui.menu = null; view.lower?.touch?.(); update(); view.frame.feedback(`${text} · ${title}`, null, 'check', {label: '去查看', run}); };
    if (to === 'task') {
      const task = {id: 'new-' + d.serial++, title, description: i.body, markdown: i.body, date: null, status: 'open', peopleIds: [], listId: null, projectId: null, priority: 'medium'} as unknown as Model['tasks'][number]; d.tasks.push(task);
      done('已转为任务（收件箱）', () => { const hit = (d.tasks.includes(task) ? task : null) || d.tasks.find(t => t.id === task.id || t.title === title); if (hit) view.lower?.openObject('task', hit.id); else view.go('tasks'); });
    } else {
      const proj = newProject?.(title, i.id); if (proj) i.projectIds = [...new Set([...i.projectIds, proj.id])];
      done('已转为项目', () => { const hit = (proj && d.projects.includes(proj) ? proj : null) || d.projects.find(p => p.id === proj?.id || p.title === title); if (hit) view.lower?.openObject('project', hit.id); else view.go('projects'); });
    }
  }
  function origin(i: ModelIdea){
    if (!i.source) return; const p = d.projects.find(x => x.title === i.source), g = d.goals.find(x => x.title === i.source); if (p) view.lower?.openObject('project', p.id); else if (g) view.lower?.openObject('goal', g.id); else announce(i.source);
  }
  function follow(path: string, i: ModelIdea | undefined){ const hit = plugin.media?.(path, i?.id ?? ''); if (hit) openNote(hit.path); else say('没有找到这篇笔记：' + path, undefined, null); }

  // —— 换编号 ——
  /** 刚记下的一条动笔之前，编号从 new-N 换成路径（persist.ts）：卡片原地跟上，不重画，所以按到一半的点击、光标、滚动位置都不受影响 */
  function relabel(from: string, to: string){
    const feed = view.root.querySelector<HTMLElement>('#idea-list'), card = ([...feed?.querySelectorAll('.idea-card') ?? []] as HTMLElement[]).find(c => c.dataset.ideaCard === from); if (!feed || !card) return;
    rekey(feed, from, to); card.dataset.ideaCard = to; for (const el of [card, ...card.querySelectorAll<HTMLElement>('[data-fk]')]) { const fk = el.dataset.fk; if (fk?.endsWith(':' + from)) el.dataset.fk = fk.slice(0, -from.length) + to; }
  }
  function moved(from: string, to: string){ if (flashing?.id === from) flashing.id = to; editor.moved(from, to); media.moved(from, to); relabel(from, to); }

  // —— 画 ——
  let flashing: {id: string} | null = null;
  function render(){
    if (ui.lamp || HOST.root !== view.root) return; if (ui.ideaReveal) { const id = ui.ideaReveal; ui.ideaReveal = null; reveal(id); }
    const box = $<HTMLInputElement>('#idea-query'); if (box.value !== ui.ideaQuery) box.value = ui.ideaQuery; $('#idea-search').dataset.on = String(!!ui.ideaQuery);
    side.render(); renderComposer(); renderFeed();
    const id = ui.ideaFlash; if (!id || id === flashing?.id || !cardOf(id)) return; const now = flashing = {id}; cardOf(id)!.scrollIntoView({block: 'nearest'});
    window.setTimeout(() => { if (flashing === now) flashing = null; if (ui.ideaFlash === now.id) ui.ideaFlash = null; view.root.querySelector('#idea-list .is-flash')?.classList.remove('is-flash'); }, 1600);
  }
  /** 换了筛选条件：回到最上面，只留第一批 */
  function filter(change: Partial<IdeasUI>){ Object.assign(ui, change); ui.menu = null; ui.ideaLimit = BATCH; render(); $('#idea-list').scrollTop = 0; view.more?.update(); }
  /** 把一条露出来：去掉挡住它的条件，加载到它那里，展开 */
  function reveal(id: string){
    const i = find(id); if (!i) return; if (!visible().includes(i)) Object.assign(ui, {ideaDate: null, ideaTag: null, ideaQuery: ''}); if (i.pinned) ui.pinsAll = true;
    const n = visible().indexOf(i); if (n >= ui.ideaLimit) ui.ideaLimit = Math.ceil((n + 1) / BATCH) * BATCH; ui.idea = id; ui.ideaExpanded = true; ui.menu = null; ui.ideaFlash = id;
  }
  function more(){ ui.ideaLimit += BATCH; renderFeed(); view.more?.update(); }

  // —— 事件 ——
  function run(action: string, b: HTMLElement): boolean{
    const i = at(b);
    switch (action) {
      case 'idea-open': if (i) toggle(i); return true;
      case 'idea-pin': if (i) pin(i); return true;
      case 'idea-edit': editor.start(b.closest<HTMLElement>('[data-idea-card]')!.dataset.ideaCard!); return true;
      case 'idea-draft': if (find(b.dataset.id)) { reveal(b.dataset.id!); ui.ideaExpanded = false; } editor.start(b.dataset.id!); return true;
      case 'idea-more': more(); return true;
      case 'idea-pins': ui.pinsAll = !ui.pinsAll; render(); return true;
      case 'idea-all': filter({ideaDate: null, ideaTag: null, ideaQuery: ''}); return true;
      case 'idea-wide': filter({ideaDate: null, ideaTag: null}); $('#idea-query').focus(); return true;
      case 'idea-query-clear': filter({ideaQuery: ''}); $('#idea-query').focus(); return true;
      case 'idea-find-clear': ui.tagFind = ''; side.renderTags(); $('#tag-inline-name').focus(); return true;
      case 'idea-stage': case 'idea-link': menu(action); return true;
      case 'idea-source': openNote(i?.id); return true;
      case 'idea-origin': if (i) origin(i); return true;
      case 'idea-photo-prev': media.step(-1, true); return true;
      case 'idea-photo-next': media.step(1, true); return true;
      case 'idea-photo-close': media.close(); return true;
      default: return editor.act(action);
    }
  }
  HOST.addEventListener('click', e => {
    if (ui.page !== 'thought' || ui.lamp) return; const t = e.target as Element; if (t.id === 'idea-photo') { media.close(); return; }
    const b = t.closest<HTMLButtonElement>('button'); if (!b || b.disabled || !b.closest('#ideas, #idea-photo')) return; const ds = b.dataset, i = at(b);
    if (b.id === 'idea-tag-toggle') { ui.tagPicker = !ui.tagPicker; ui.tagTyping = null; renderComposer(); }
    else if (ds.draftTag !== undefined) { const tag = ds.draftTag; if (ui.tagTyping != null) pickTyped(tag); else { ui.draftTags = ui.draftTags.includes(tag) ? ui.draftTags.filter(x => x !== tag) : [...ui.draftTags, tag]; renderComposer(); } }
    else if (ds.removeDraftTag !== undefined) { ui.draftTags = ui.draftTags.filter(x => x !== ds.removeDraftTag); renderComposer(); $('#idea-tag-toggle').focus({preventScroll: true}); }
    else if (ds.ideaTagFilter !== undefined) side.pick(ds.ideaTagFilter);
    else if (ds.clear) { filter(ds.clear === 'tag' ? {ideaTag: null} : ds.clear === 'date' ? {ideaDate: null} : {ideaQuery: ''}); ((HOST.querySelector('#idea-status .idea-chip') as HTMLElement | null) ?? $('#idea-query')).focus({preventScroll: true}); }
    else if (ds.photo) media.open(b.closest<HTMLElement>('[data-idea-card]')!.dataset.ideaCard!, Number(ds.photo));
    else if (ds.noteLink !== undefined) follow(ds.noteLink, i);
    else if (ds.stage) { if (i) { i.stage = ds.stage; ui.menu = null; view.lower?.touch?.(); update(); focusTool('idea-stage'); } }
    else if (ds.ideaSourceVal !== undefined) { if (i) setSource(i, ds.ideaSourceVal); }
    else if (ds.ideaSourceClear) { if (i) setSource(i, undefined); }
    else if (ds.ideaJumpProj) view.lower?.openObject('project', ds.ideaJumpProj);
    else if (ds.convert) { if (i) convert(i, ds.convert); }
    else if (!side.click(ds) && ds.action) run(ds.action, b);
  });
  HOST.addEventListener('submit', e => {
    const f = e.target as HTMLFormElement;
    if (f.id === 'idea-form') { e.preventDefault(); submit(); } else if (f.id === 'idea-search') e.preventDefault(); else if (f.classList.contains('idea-editor')) { e.preventDefault(); void editor.save(); }
    else if (f.id === 'tag-inline-form') { e.preventDefault(); const tag = side.enter(); if (tag) { view.lower?.touch?.(); side.renderTags(); renderComposer(); say('新建了标签 · ' + tag); } }
  });
  HOST.addEventListener('input', e => {
    const t = e.target as HTMLInputElement;
    if (t.id === 'idea-query') filter({ideaQuery: t.value}); else if (t.id === 'tag-inline-name') { ui.tagFind = t.value; side.renderTags(); $('#idea-tag-list').scrollTop = 0; }
    else if (t.id === 'idea-input') { const part = typing(); if (part !== null) { ui.tagPicker = true; ui.tagTyping = part; } else if (ui.tagTyping != null) { ui.tagPicker = false; ui.tagTyping = null; } renderComposer(); fitEntry(); }
    else if (t.closest('.idea-editor')) editor.input(t.value);
  });
  // 快到底时接着加载（想法流自己滚，或者窄视图里整张纸一起滚）
  HOST.addEventListener('scroll', () => { if (ui.page !== 'thought' || ui.lamp) return; const b = (HOST.querySelector('#idea-list .idea-more') as HTMLElement | null); if (b && b.getBoundingClientRect().top < HOST.bottom + 500) more(); }, true);
  function escape(t: HTMLElement): boolean{
    if (ui.tagPicker) { closeTags(); $('#idea-tag-toggle').focus({preventScroll: true}); }
    else if (ui.menu) { const which = ui.menu; ui.menu = null; render(); focusTool(which); }
    else if (t.id === 'idea-query' && ui.ideaQuery) filter({ideaQuery: ''}); else if (t.id === 'tag-inline-name' && ui.tagFind) { ui.tagFind = ''; side.renderTags(); } else return false;
    return true;
  }
  function cardKey(e: KeyboardEvent, t: HTMLElement): boolean{
    const i = find(t.dataset.ideaCard), list = cards(), next = e.key === 'ArrowDown' ? list[list.indexOf(t) + 1] : e.key === 'ArrowUp' ? list[list.indexOf(t) - 1] : null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { next?.focus({preventScroll: true}); next?.scrollIntoView({block: 'nearest'}); return true; }
    if (!i) return false; if (e.key === 'Enter') toggle(i); else if (e.key.toLowerCase() === 'e') editor.start(i.id); else if (e.key.toLowerCase() === 'p') pin(i); else return false;
    return true;
  }
  function key(e: KeyboardEvent): boolean{
    const t = e.target as HTMLElement, mod = e.ctrlKey || e.metaKey; if (ui.page !== 'thought' || ui.lamp || e.isComposing) return false;
    if (media.key(e)) return true;
    if (t.closest?.('.idea-editor')) { if (e.key !== 'Escape') return false; editor.cancel(); return true; }
    if (t.id === 'idea-input' && e.key === 'Tab' && !e.shiftKey && ui.tagTyping) { const first = (HOST.querySelector('#tag-inline-options [data-draft-tag]') as HTMLElement | null); if (first) { pickTyped(first.dataset.draftTag!); return true; } }
    if (t.id === 'idea-input' && e.key === 'Enter' && !e.shiftKey) { submit(); return true; }
    if (e.key === 'Escape') return escape(t); if (mod || e.altKey) return false;
    return side.key(e, t) || (!!t.classList?.contains('idea-card') && cardKey(e, t));
  }
  const onKey = (e: KeyboardEvent) => { if (key(e)) { e.preventDefault(); e.stopImmediatePropagation(); } };
  HOST.addEventListener('keydown', e => onKey(e as KeyboardEvent), true);
  // Ctrl / Cmd + 回车保存要登记在视图的按键表里：Obsidian 自己有同样的快捷键（在新标签页打开链接），在页面收到按键之前就拦走了。
  // 两个参数都是 null（所有按键都来问）是有意的：登记成 Mod + Enter 的话，返回什么都算处理过，焦点在别处时 Obsidian 的快捷键就失灵；这样登记，返回 undefined 才接着往下问，返回 false 是拦下
  const {scope} = view, saveKey = scope?.register(null, null, e => {
    if (e.key !== 'Enter' || e.isComposing || e.shiftKey || e.altKey || e.ctrlKey === !!plugin.mac || e.metaKey !== !!plugin.mac || !editor.typing()) return undefined;
    if (!e.repeat) void editor.save(); return false;
  });
  if (scope && saveKey) view.register(() => scope.unregister(saveKey));
  // 焦点不在页面里（比如刚点过空白处）时 Esc 也管用；焦点在别的窗格里就不管
  view.registerDocEvent?.('keydown', e => { const t = e.target as Node; if (e.key === 'Escape' && view.root.isConnected && (t === view.root.doc.body || view.root.contains(t))) onKey(e); }, {capture: true});

  const off = plugin.drafts?.onFree(editor.me, () => { if (ui.page === 'thought') render(); }); if (off) view.register(off); // 别的潮线页关掉了，它没写成的那些轮到这里显示

  return {render, resized, moved, written: editor.written, shut: editor.shut, /** 焦点放到这张卡片上 */ focus: (id: string) => cardOf(id)?.focus({preventScroll: true}), fit: () => side.fit(), lit: () => litIdeas(d.ideas, d.clock.date), closeTags};
}
