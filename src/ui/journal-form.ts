// 今日页“随手记”下面的输入框：确实写进日记以后才清空；没写成时字留着，写明原因，按回车再存一次。写的过程中再按不会写第二份。
import {setNodes} from '../draw/dom.ts';
import {whyOf} from '../data/safe-write.ts';
import type {CompassView} from '../view.ts';

export function createJournalForm(view: CompassView){
  const {root} = view; let saving = false;
  // 多出一两行字，上面的随手记要让出地方，所以重排一次
  const say = (why: string) => { const note = root.querySelector('#journal-note'); if (!note || (!why && !note.textContent)) return; setNodes(note, () => why || null); view.render(true); };
  view.registerDomEvent(root, 'input', e => { const t = e.target as HTMLInputElement; if (t.id !== 'journal-input') return; view.actions.renewJournal(); if (!t.value.trim()) say(''); });
  return async (form: HTMLFormElement): Promise<void> => {
    const input = form.querySelector('input')!, text = input.value.trim(); if (saving || !text) return;
    saving = true; input.readOnly = true; view.ui.journalFollow = true; let why = '';
    try { const doubts = await view.actions.addJournal(text); input.value = ''; view.plugin.doubts.report(view.actions, doubts, true); }
    catch (e) { why = `没有存上：${whyOf(e)}。你写的还在框里，按回车再存一次。`; view.plugin.doubts.report(view.actions, view.actions.doubts()); console.error('[潮线] 随手记没写成', e); }
    saving = false; input.readOnly = false; say(why);
  };
}
