// 没有标题的想法（属性 untitled: true）怎样显示名字，以及导入的想法有哪些约定（docs/笔记格式.md“从 flomo 导入的想法”）。
// 纯函数；插件、MCP 和导入共用。
export const FLOMO_DIR = '想法/flomo/';

const graphemes = new Intl.Segmenter('zh', {granularity: 'grapheme'});
/** 前 n 个看得见的字（不切断 emoji） */
export function head(s: string, n: number): string{ let out = '', k = 0; for (const g of graphemes.segment(s)) { if (k++ >= n) break; out += g.segment; } return out; }

// 转义的标点先换到私用区，去掉记号以后再换回来
const hide = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => String.fromCharCode(0xE000 + c.charCodeAt(0))), show = (s: string) => s.replace(/[\uE021-\uE07E]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xE000));
/** Markdown 正文 → 第一句话（纯文字）；没有文字时是空串 */
export function firstSentence(body: string, max = 48): string{
  let tags = '';
  for (const raw of hide(body).split('\n')) {
    let s = raw.replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    if (/^\s*([-*_]\s*){3,}$/.test(s)) continue;
    s = s.replace(/^\s*(?:(?:>|#{1,6}|[-+*]|\d{1,9}[.)])\s+|>|\[[ xX]\]\s+)*/, '').replace(/<\/?[a-zA-Z][^>]*>/g, '').replace(/\*+|==|~~|`/g, '').replace(/(^|[^\p{L}\p{N}])_+|_+(?=[^\p{L}\p{N}]|$)/gu, '$1');
    s = show(s).replace(/\s+/g, ' ').trim(); if (!s) continue;
    const rest = s.replace(/^(?:#[^\s#]+\s*)+/, ''); if (!rest) { tags ||= s.replace(/#/g, ''); continue; }
    // 到句号、分号、省略号为止（不含）；问号、感叹号留着
    const end = /[。；;…]|[！？!?]+|\.(?=\s|$)/.exec(rest), one = end && end.index > 0 ? rest.slice(0, end.index + (/[！？!?]/.test(end[0]) ? end[0].length : 0)) : rest;
    return head(one, max).trim();
  }
  return head(tags, max).trim();
}
/** 标签的写法：去掉开头的 #，全角半角归一，空白并成一个 */
export const cleanTag = (v: string | null | undefined): string => String(v || '').normalize('NFKC').trim().replace(/^#+/, '').trim().replace(/\s+/g, ' ');
/** 想法显示的名字：有标题就是标题；没有标题取正文第一句，只有图片或音频时用时间 */
export const ideaTitle = (idea: {title: string; untitled?: boolean; body: string; created: string}): string => idea.untitled ? firstSentence(idea.body) || idea.created || idea.title : idea.title;
