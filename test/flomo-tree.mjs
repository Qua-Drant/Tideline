// 给 flomo 检查用的随机正文：先长出一棵合法的结构（段落、多层列表、列表项带或不带 <p>、行内格式），再写成标签；要解析出什么由这棵树直接得出。内容全是虚构的。
export const random = seed => n => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), seed | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) % n; };
const WORDS = ['甲', '乙', '丙丁', '一句话', 'abc', '，', '1 2'], INLINE = ['b', 'strong', 'em', 'u', 's', 'mark', 'code'];
/** 正文里写着的字，写进导出文件时没有转义 */
export const WRITTEN = ['<ul>', '<ol>', '<li>', '<ul><li>', '<ol><li>', '<ul> <li>一</li>', '<ul><li>x</li></ul>', '<ol><li>x</li><li>y</li></ol>', '<ul><li>x<ol><li>y</li></ol></li></ul>', '<ul></ul>', '<head>', '<p ', '<p', '<div>'];
/** 段落里写着的结束标签 */
export const CLOSING = ['</li>', '</ul>', '</ol>', '</li></ul>', '</li><li>'];
/** written：段落里可以夹着哪些写着的字；loose：不带 <p> 的列表项里可以夹哪些；nest：段落里也套真的列表（HTML 不许这样写，用来造“外面的 </p> 写在列表后面”），这种段落里没有写着的字 */
export function grow(rnd, {written = [], loose = [], nest = false} = {}){
  const text = from => { let s = WORDS[rnd(WORDS.length)]; for (let k = from.length ? rnd(3) : 0; k--;) s += [' ', ''][rnd(2)] + from[rnd(from.length)] + [' ', '呢'][rnd(2)] + WORDS[rnd(WORDS.length)]; return s; };
  const inline = from => { const out = []; for (let k = 1 + rnd(3); k--;) out.push(rnd(4) ? text(from) : {tag: INLINE[rnd(INLINE.length)], kids: [text(from)]}); return out; };
  const p = depth => { const inner = nest && depth < 3 && !rnd(3) ? [list(depth + 1)] : []; return {tag: 'p', kids: [...inline(inner.length ? [] : written), ...inner]}; };
  const item = depth => { const kids = rnd(3) ? Array.from({length: 1 + (rnd(5) === 0)}, () => p(depth)) : inline(loose); if (depth < 3 && !rnd(3)) kids.push(list(depth + 1)); return {tag: 'li', kids}; };
  const list = depth => ({tag: rnd(3) ? 'ul' : 'ol', kids: Array.from({length: 1 + rnd(3)}, () => item(depth))});
  return Array.from({length: 1 + rnd(4)}, () => rnd(5) < 3 ? p(0) : list(0));
}
/** 写成标签。open(p) 为真的 <p> 不写 </p> */
export const write = (kids, open = () => false) => kids.map(k => typeof k === 'string' ? k : `<${k.tag}>${write(k.kids, open)}${open(k) ? '' : `</${k.tag}>`}`).join('');
/** 树 → 好比较的样子：标签和文字分得开，相邻的文字连起来 */
export const plain = kids => { const out = []; for (const k of kids) if (typeof k !== 'string') out.push([k.tag, plain(k.kids)]); else if (typeof out[out.length - 1] === 'string') out[out.length - 1] += k; else out.push(k); return out; };
export const paragraphs = kids => kids.flatMap(k => typeof k === 'string' ? [] : [...(k.tag === 'p' ? [k] : []), ...paragraphs(k.kids)]);
const isList = k => k.tag === 'ul' || k.tag === 'ol';
/** 段落里套着的列表拿到段落后面：HTML 的规则 */
export const lift = kids => kids.flatMap(k => typeof k === 'string' ? [k] : k.tag === 'p' ? [{tag: 'p', kids: k.kids.filter(x => !isList(x))}, ...lift(k.kids.filter(isList))] : [{tag: k.tag, kids: lift(k.kids)}]);
/** 挑一些段落不写 </p>，返回 [这些段落, 要断开的几处]。夹着写着的字的照样写；最后一段也写，后面什么都没有，看不出没关。套着列表的，自己或里面至少有一个不写 */
export function leaveOpen(rnd, kids){
  const all = paragraphs(kids), nested = p => p.kids.some(isList), off = new Set(all.filter(p => (nested(p) || p !== kids[kids.length - 1]) && rnd(2) && !WRITTEN.some(s => write(p.kids).includes(s) && !nested(p))));
  for (const p of all) if (nested(p) && !off.has(p) && !paragraphs(p.kids).some(q => off.has(q))) off.add(p);
  return [off, all.filter(p => off.has(p) || nested(p)).length];
}
