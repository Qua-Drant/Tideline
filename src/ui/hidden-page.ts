// 要去的页被隐藏时怎么办（issue #16）：有对应的笔记就直接在 Obsidian 里打开，没有才提示。
// 调用方要在改任何界面状态、关设置之前先问它；返回 true 就是已经处理，什么都不用再改。
import {NAV, isModuleVisible} from '../frame.ts';
import type {CompassView} from '../view.ts';

export function divertHidden(view: Pick<CompassView, 'plugin' | 'frame'>, page: string, id?: string | null): boolean{
  if (isModuleVisible(page, view.plugin.local?.device?.hiddenModules)) return false;
  const w = view.plugin.writer;
  if (id?.includes('/') && w.exists?.(id) !== false) { w.open(id); return true; }
  view.frame.feedback(`「${NAV.find(n => n[0] === page)?.[1] || page}」模块已隐藏，可在 设置 › 设备 中重新开启`);
  return true;
}
