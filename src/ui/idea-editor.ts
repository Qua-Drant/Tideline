// 在卡片里改想法的正文。同一时间只开一个编辑框；每打一个字就存成草稿（data/idea-drafts.ts），所以换页、换卡片、关掉 Obsidian 都不丢字。
// 保存交给 pages/lower.ts 的 editIdea：写之前在同一次读写里和打开时的正文比对。别处改过就停下来，列出对方改了什么，让使用者选。
import {HOST} from '../host.ts';
import {h, setNodes} from '../draw/dom.ts';
import {lineDiff} from '../ai/diff.ts';
import {joinTail, splitTail} from '../data/idea-edit.ts';
import type {EditUndo} from '../data/idea-edit.ts';
import type {IdeaDraft} from '../data/idea-drafts.ts';
import {tagsOf} from '../data/idea-list.ts';
import {kindOfMedia, vaultPath} from './idea-text.ts';
import type {Model, ModelIdea} from '../data/types.ts';
import type {CompassView} from '../view.ts';

/** 编辑框下面的提示：empty 正文空着；unkept 草稿存不下；fail 没写成；conflict 别处改过（other 是现在的正文）；missing 笔记不在了 */
type Note = {kind: 'empty' | 'unkept' | 'missing'} | {kind: 'fail'; why: string} | {kind: 'conflict'; other: string};
interface Edit { id: string; /** 打开时的正文 */ before: string; text: string; /** 收起来的文末附件 */ tail: string; note: Note | null; saving: boolean; box: HTMLFormElement | null }
interface Hooks {
  /** 重画想法流；anchor 是位置要稳住的那张卡片 */
  render: (anchor?: string) => void;
  create: (text: string, tags: string[]) => ModelIdea;
  say: (message: string, undo?: () => unknown) => void;
}

export function createIdeaEditor({d, view, render, create, say}: {d: Model; view: CompassView} & Hooks){
  const plugin = view.plugin, idea = (id: string) => d.ideas.find(i => i.id === id), saved = (id: string) => id.includes('/');
  let edit: Edit | null = null, ready: HTMLFormElement | null = null;
  const area = () => edit?.box?.querySelector('textarea') ?? null;
  const whole = (e: Edit) => joinTail(e.text, e.tail), dirty = (e: Edit) => e.text !== splitTail(e.before).text;

  // —— 草稿 ——
  const loose = new Map<string, IdeaDraft>(); // 本机存储写不进去时，先留在这个页面里
  const drafts = (): Map<string, IdeaDraft> => new Map([...plugin.drafts?.all() ?? [], ...loose]);
  const drop = (id: string) => { loose.delete(id); plugin.drafts?.drop(id); };
  function hold(id: string, x: Omit<IdeaDraft, 'at'>): boolean{ const draft = {before: x.before, text: x.text, tail: x.tail, at: Date.now()}, ok = !!plugin.drafts?.set(id, draft); if (ok) loose.delete(id); else loose.set(id, draft); return ok; }
  function keep(e: Edit){ if (!dirty(e)) drop(e.id); else if (!hold(e.id, e) && !e.note) note({kind: 'unkept'}); }
  const off = plugin.drafts?.onMove((from, to) => {
    const next = (id: string) => id === from || id.startsWith(from + '/') ? to + id.slice(from.length) : id;
    for (const [id, x] of [...loose]) if (next(id) !== id) { loose.delete(id); loose.set(next(id), x); }
    if (edit) edit.id = next(edit.id); if (d.ui.idea) d.ui.idea = next(d.ui.idea);
  });
  if (off) view.register(off);

  // —— 画面 ——
  function node(): HTMLElement{
    const e = edit!, ctrl = plugin.mac ? 'Cmd' : 'Ctrl';
    const box = h('form', {class: 'idea-editor'}, h('textarea', {'data-fk': 'idea-editor', 'aria-label': '修改正文', spellcheck: 'false', rows: 2}), h('div', {class: 'idea-editor-files'}), h('div', {class: 'idea-editor-note', role: 'status'}),
      h('div', {class: 'idea-editor-foot'}, h('small', null, `回车换行，${ctrl} + 回车保存，Esc 取消`), h('button', {type: 'button', 'data-action': 'idea-cancel', 'data-fk': 'idea-cancel'}, '取消'), h('button', {type: 'submit', class: 'text-button', 'data-fk': 'idea-save'}, '保存')));
    box.querySelector('textarea')!.value = e.text; e.box = box; return box;
  }
  function files(){
    const box = edit?.box?.querySelector('.idea-editor-files'); if (!box) return; const all = [...edit!.tail.matchAll(/!\[\[([^[\]\n]+)\]\]/g)].map(m => vaultPath(m[1])).filter(p => p !== null);
    setNodes(box, () => all.length ? [all.map(p => { const src = kindOfMedia(p) === 'image' ? plugin.media?.(p, edit!.id)?.src : null; return src ? h('img', {src, alt: ''}) : null; }), h('small', null, '图片和录音留在原处')] : null);
  }
  /** 高度跟着内容走，最高到列表装得下为止 */
  function fit(){
    const ta = area(), feed = HOST.querySelector('#idea-list') as HTMLElement | null; if (!ta || !feed) return; const top = feed.scrollTop;
    ta.style.removeProperty('height'); ta.style.height = Math.min(Math.max(140, feed.clientHeight - 130), ta.scrollHeight + 2) + 'px'; feed.scrollTop = top; view.more?.update();
  }
  /** 想法流画完以后调用：编辑框是新建的，就补上高度、附件和提示 */
  function mounted(){ if (!edit?.box || edit.box === ready) return; ready = edit.box; files(); fit(); paintNote(); }
  function note(n: Note | null){ if (!edit) return; edit.note = n; paintNote(); if (n) edit.box?.querySelector('.idea-editor-note')?.scrollIntoView({block: 'nearest'}); }
  function paintNote(){
    const n = edit?.note, box = edit?.box?.querySelector('.idea-editor-note'); if (!edit || !box) return; edit.box!.dataset.note = n?.kind ?? '';
    const b = (action: string, label: string) => h('button', {type: 'button', 'data-action': action, 'data-fk': action}, label), copy = () => b('idea-copy', '复制文字');
    setNodes(box, () => { switch (n?.kind) {
      case 'empty': return h('p', null, '正文是空的，没有保存。要删掉这条想法，请在 Obsidian 里删除笔记。');
      case 'unkept': return [h('p', null, '这台设备存不下草稿了。离开这一页之前，请先保存或复制。'), h('div', null, copy())];
      case 'fail': return [h('p', null, `没有存上：${n.why}。你写的都还在这里。`), h('div', null, b('idea-retry', '再存一次'), copy())];
      case 'missing': return [h('p', null, '这条想法的笔记已经不在了，可能在别处删掉了。你写的还在这里：'), h('div', null, b('idea-save-new', '另存成一条'), copy(), b('idea-toss', '丢掉'))];
      case 'conflict': return [h('p', null, '这条想法刚在别处改过，还没有保存你写的。先选留哪一份：'),
        h('div', {class: 'idea-other', tabindex: '0', role: 'region', 'aria-label': '别处的版本'}, h('small', null, '别处的版本（标出的是和你打开时不同的地方）'), lineDiff(splitTail(edit!.before).text, splitTail(n.other).text, 1).rows.filter(r => r[1].trim() || r[0] === '…').map(([k, t]) => h('span', {'data-diff': k}, k === '…' ? '……' : t))),
        h('div', null, b('idea-mine', '用我写的'), b('idea-theirs', '用别处的'), b('idea-both', '两份都留'))];
      default: return null;
    } });
  }
  const caret = () => { const ta = area(); if (!ta) return; ta.focus({preventScroll: true}); ta.setSelectionRange(ta.value.length, ta.value.length); ta.closest('.idea-card')?.scrollIntoView({block: 'nearest'}); };

  // —— 打开、离开 ——
  function start(id: string){
    if (edit?.id === id) { area()?.focus(); return; }
    const i = idea(id), draft = drafts().get(id); if (!i && !draft) return;
    if (i && !saved(id)) { void view.lower!.settle().then(() => { if (saved(i.id)) start(i.id); }); return; } // 刚记下、还没有笔记：等写好了再改
    leave(); edit = {id, note: null, saving: false, box: null, ...(draft ? {before: draft.before, text: draft.text, tail: draft.tail} : {before: i!.body, ...splitTail(i!.body)})};
    render(id); caret();
  }
  /** 放下编辑框；没存的已经是草稿 */
  function leave(){ edit = null; }
  function close(){ const id = edit?.id; edit = null; render(id); if (id) ([...HOST.querySelectorAll('#idea-list .idea-card')] as HTMLElement[]).find(c => c.dataset.ideaCard === id)?.focus({preventScroll: true}); }
  const again = (id: string, x: Omit<IdeaDraft, 'at'>) => { hold(id, x); start(id); };
  function cancel(){ const e = edit; if (!e || e.saving) return; const lost = dirty(e); drop(e.id); close(); if (lost) say('没有保存这次修改', () => again(e.id, e)); }

  // —— 别处的改动 ——
  /** 笔记现在的正文是 body：不用问就能接着改时返回 true（没动过、只是附件变了、和我写的一样），否则给出选择 */
  function meet(body: string): boolean{
    const e = edit!; if (body === e.before) { if (e.note?.kind === 'conflict') note(null); return true; }
    const other = splitTail(body), clean = !dirty(e);
    if (!clean && body !== whole(e) && other.text !== splitTail(e.before).text) { if (e.note?.kind !== 'conflict' || e.note.other !== body) note({kind: 'conflict', other: body}); return false; }
    e.before = body; e.tail = other.tail; const ta = area(); if (clean && ta) { const at = ta.selectionStart; e.text = other.text; ta.value = other.text; ta.setSelectionRange(at, at); fit(); }
    keep(e); files(); if (e.note?.kind === 'conflict') note(null); return true;
  }
  /** 每次重画想法流之前看一眼：正在改的那条是不是在别处改了、删了 */
  function check(){
    const e = edit; if (!e || e.saving) return; const i = idea(e.id);
    if (i) { if (e.note?.kind === 'missing') note(null); meet(i.body); } else if (plugin.writer.exists?.(e.id) === false && e.note?.kind !== 'missing') note({kind: 'missing'});
  }

  // —— 保存 ——
  async function save(): Promise<void>{
    const e = edit; if (!e || e.saving) return; if (e.note?.kind === 'conflict' || e.note?.kind === 'missing') { e.box?.querySelector<HTMLElement>('.idea-editor-note button')?.focus(); return; }
    const body = whole(e); if (!body) { note({kind: 'empty'}); return; } if (!dirty(e)) { drop(e.id); close(); return; }
    busy(e, true); const r = await view.lower!.editIdea(e.id, e.before, body); busy(e, false);
    if (r.state === 'saved') { drop(e.id); if (edit === e) close(); else render(); say('改好了', () => undo(e.id, r.undo)); return; }
    if (edit !== e) return; // 存的时候换去改别的了：草稿还在，卡片上有提示
    if (r.state === 'changed') { if (meet(r.theirs)) await save(); } else if (r.state === 'missing') note({kind: 'missing'}); else note({kind: 'fail', why: r.error instanceof Error ? r.error.message : String(r.error)});
  }
  function busy(e: Edit, on: boolean){ e.saving = on; const ta = e.box?.querySelector('textarea'); if (ta) ta.readOnly = on; }
  async function undo(id: string, u: EditUndo){
    const r = await view.lower!.undoEdit(id, u); render(id);
    if (r.state === 'changed') say('这条后来又改过，没有撤销'); else if (r.state === 'missing') say('这条笔记已经不在原处，没有撤销'); else if (r.state === 'failed') say('没有撤销成：' + (r.error instanceof Error ? r.error.message : String(r.error)));
  }
  // 我写的另存成一条新想法：确实写进笔记以后才放下草稿
  async function saveNew(tags: string[], done: string){
    const e = edit!, i = create(whole(e), tags); busy(e, true); await view.lower!.settle(); busy(e, false);
    if (!saved(i.id)) { const at = d.ideas.indexOf(i); if (at >= 0) d.ideas.splice(at, 1); if (edit === e) note({kind: 'fail', why: '新的笔记没有建成'}); return; }
    drop(e.id); if (edit === e) close(); say(done);
  }
  /** 编辑框里的按钮；不是这里的返回 false */
  function act(action: string): boolean{
    const e = edit; if (!e || e.saving) return false; const n = e.note;
    switch (action) {
      case 'idea-cancel': cancel(); break;
      case 'idea-retry': note(null); void save(); break;
      case 'idea-copy': void navigator.clipboard?.writeText(whole(e)); say('已复制'); break;
      case 'idea-toss': drop(e.id); close(); say('丢掉了这份草稿', () => again(e.id, e)); break;
      case 'idea-save-new': void saveNew([], '另存成了一条新想法'); break;
      case 'idea-both': void saveNew(tagsOf(idea(e.id) ?? {tags: []}), '两份都留下了，你写的另存成一条'); break;
      case 'idea-mine': if (n?.kind !== 'conflict') return false; e.before = n.other; e.tail = splitTail(n.other).tail; note(null); keep(e); void save(); break;
      case 'idea-theirs': if (n?.kind !== 'conflict') return false; drop(e.id); close(); say('留下了别处的版本', () => again(e.id, {before: n.other, text: e.text, tail: splitTail(n.other).tail})); break;
      default: return false;
    }
    return true;
  }
  function input(value: string){ const e = edit; if (!e) return; e.text = value; if (e.note && e.note.kind !== 'conflict' && e.note.kind !== 'missing') note(null); keep(e); fit(); }
  return {get id(){ return edit?.id ?? null; }, get box(){ return edit?.box ?? null; }, get dirty(){ return !!edit && dirty(edit); }, drafts, node, mounted, fit, check, start, leave, cancel, save, act, input};
}
export type IdeaEditor = ReturnType<typeof createIdeaEditor>;
