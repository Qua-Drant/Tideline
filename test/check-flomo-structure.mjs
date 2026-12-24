// flomo 导出文件的结构（src/import/flomo.ts、html.ts）。样例全是虚构的。
//   1. 正文里没有转义的标签文字：条数不少，字符原样留下；边界认不准的拒绝，并指出第几条、什么时间；
//   2. data-tags 是标签的唯一依据，解析不了就报错；属性的次序、引号随便换都认得；
//   3. 列表（li 里套 p、有序、任务、嵌套）、加粗与高亮的各种写法；有序、任务、嵌套和行内样式的写法没有核实过；
//   4. 正文相同、时间不同的都导入；长正文一字不差；统计里没有的项目报 0；自报条数与填写的条数；
//   5. 没有关的 <p>：遇到真的列表、新的 <p> 或外面的结束标签就结束，断开几处都数出来；正常关上的段落里，写着的 <ul>、<p> 仍是文字；
//   6. 随机的正文：写着的标签和没有关的段落混在一起，期望由生成它的那棵树得出。
import assert from 'node:assert/strict';
import {Lexer} from '../src/draw/proto/vendor/marked.mjs';
import {draftMemo, exportError, parseExport} from '../src/import/flomo.ts';
import {parseContent} from '../src/import/html.ts';
import {CLOSING, grow, leaveOpen, lift, paragraphs, plain, random, write, WRITTEN} from './flomo-tree.mjs';

const time = n => `2024-01-02 03:04:${String(n).padStart(2, '0')}`;
const memo = (n, content, {tags = '[]', files = ''} = {}) => `<div class="memo" data-tags="${tags.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">\n  <div class="time">${time(n)}</div>\n  <div class="content">${content}</div>\n  <div class="files">${files}</div>\n</div>`;
const page = (memos, top = '') => `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>虚构</title><style>.memo{}</style></head><body><header>${top}</header><div class="memos">\n${memos.join('\n')}\n</div></body></html>`;
const drafts = html => { const doc = parseExport(html); assert.equal(exportError(doc), ''); return doc.memos.map(m => draftMemo(m, () => null)); };
const body = (content, more) => { const ds = drafts(page([memo(1, '<p>前一条</p>'), memo(2, content, more), memo(3, '<p>后一条</p>')])); assert.equal(ds.length, 3, content); assert.deepEqual([ds[0].body, ds[2].body], ['前一条', '后一条'], content); return ds[1].body; };
// Markdown 显示出来的文字
const shown = md => { const go = ts => (ts || []).map(t => t.type === 'br' ? '\n' : t.type === 'html' ? `【HTML ${t.raw}】` : t.tokens ? go(t.tokens) : t.items ? go(t.items) : t.type === 'space' ? '\n' : t.type === 'escape' || t.type === 'text' || t.type === 'codespan' ? t.text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&') : '').join(''); return go(Lexer.lex(md, {gfm: true, breaks: true})); };

{ // 1. 没有转义的标签文字
  const raw = ['<head>', '</head>', '<body>', '</body>', '<html>', '</html>', '<title>', '<title>x', '<table>', '<table><tr><td>x</td></tr></table>', '<p', '<p x', '</p>', '<b', '<b>', '</b>', '<ul>', '<li>', '</li>', '<div>', '</div>', '</div></div>', '</div></div></div>', '<div class="time">', '<div class="content">', '<div class="files">', 'a < b', 'a <b', '1<2', '<', '<!--', '<!-- 注释 -->', '-->', '<!DOCTYPE html>', '<?xml', '<script>', '<script>x</script>', '<style>', '<textarea>', '<iframe src="https://e.com">', '<svg onload=x>', '<input', '<a href="', '<p title="', "<p title='", '<T>', '<my-tag>', '</', '<>'];
  for (const s of raw) { for (const [html, want] of [[`<p>前${s}后</p>`, `前${s}后`], [`<p>${s}</p>`, s], [`<p>一</p><p>前 ${s} 后</p><p>二</p>`, `一\n前 ${s} 后\n二`], [`<ul data-list-layout="bullet"><li><p>前${s}后</p></li><li><p>二</p></li></ul>`, null]]) { const md = body(html), text = shown(md); if (want === null) assert(text.includes(`前${s}后`) && /\n- 二$/.test(md), `${html} → ${md}`); else assert.equal(text, want, `${html} → ${md}`); } }
  // 跨几条笔记的“注释”、没关的引号，不会吞掉中间的
  assert.deepEqual(drafts(page([memo(1, '<p>开 <!-- 始</p>'), memo(2, '<p>中间</p>'), memo(3, '<p>结 --> 束</p>'), memo(4, '<p>引号 <a href="</p>'), memo(5, '<p>尾 "></p>')])).map(d => shown(d.body)), ['开 <!-- 始', '中间', '结 --> 束', '引号 <a href="', '尾 ">']);
  // 会让条数或边界有歧义的：拒绝，并说出是哪一条
  const refuse = (content, why) => { const e = exportError(parseExport(page([memo(1, '<p>一</p>'), memo(2, content), memo(3, '<p>机密三</p>')]))); assert.match(e, why, content); assert.match(e, /第 2 条（2024-01-02 03:04:02）/, content); assert(!e.includes('机密'), e); };
  for (const s of ['<p>机密<div class="memo">机密</p>', '<p>机密</div><div class="files"></div></div>机密</p>', '<p>机密</div><div class="files">机密</p>', memo(9, '<p>机密</p>'), `<p>机密</div><div class="files"></div></div>${memo(9, '<p>机密</p>')}</p>`.replace('</div><div class="files"></div></div><div', '<div')]) refuse(s, /认不准/);
  // 随便拼：要么拒绝并指到这一条，要么三条都在、前后两条不变、汉字一个不少
  let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; }, bits = [...raw, '<p>', '<p>中</p>', '<ul><li>', '<ul><li>项</li></ul>', '</li></ul>', '字', '甲乙', ' ', '"', "'", '&', '<br>', '\n', '</strong>', '<strong>', '<div class="files"></div>', '</p><p>'], han = s => s.replace(/\P{Script=Han}+/gu, ''); let refused = 0;
  for (let i = 0; i < 6000; i++) { let s = ''; for (let k = 1 + rnd(6); k--;) s += bits[rnd(bits.length)]; const doc = parseExport(page([memo(1, '<p>前一条</p>'), memo(2, `<p>始${s}终</p>`), memo(3, '<p>后一条</p>')])), e = exportError(doc);
    if (e) { assert.match(e, /第 2 条（2024-01-02 03:04:02）/, s); refused++; continue; } const ds = doc.memos.map(m => draftMemo(m, () => null)); assert.deepEqual([ds.length, ds[0].body, ds[2].body], [3, '前一条', '后一条'], s); assert.equal(han(shown(ds[1].body)), `始${han(s)}终`, `${s} → ${ds[1].body}`); }
  assert(refused < 1500, String(refused));
  console.log(`✓ 正文里没转义的标签文字：${raw.length} 种都原样留下，条数不少；边界认不准的拒绝，并指出第几条、什么时间`);
}
{ // 2. 标签与属性
  const tagsOf = (attrs, content = '<p>字</p>') => drafts(page([`<div ${attrs}><div class="time">${time(1)}</div><div class="content">${content}</div><div class="files"></div></div>`]))[0].tags;
  for (const [attrs, want] of [['class="memo" data-tags="[]"', []], ['class="memo" data-tags="[&quot;读书/小说&quot;,&quot;2024&quot;]"', ['读书/小说', '_2024']], [`class='memo' data-tags='["读书"]'`, ['读书']], [`data-tags='["a>b"]' id=x class="memo"`, ['a-b']], ['data-tags="[&#34;读书&#34;]" class=memo', ['读书']], ['data-x="1" class="card memo top" data-tags="[ &quot;#读书&quot; , &quot;读书&quot; ]" hidden', ['读书']], ['class="memo" data-tags="[&quot;\\u8bfb&quot;]"', ['读']], ['class = "memo"\n  data-tags = "[]"', []]]) assert.deepEqual(tagsOf(attrs), want, attrs);
  // data-tags 说了算：正文里的 #标签 留着，不另算
  const d = drafts(page([memo(1, '<p>#读书 #读书 #别的 字</p>', {tags: '["读书"]'})]))[0]; assert.deepEqual([d.tags, d.body, d.counts.tagsSuspect], [['读书'], '#读书 #读书 #别的 字', 1]);
  assert.deepEqual(tagsOf('class="memo"', '<p>#旧写法 字</p>'), ['旧写法'], '没有 data-tags 时才看正文');
  for (const bad of ['', '[', '{}', '"读书"', '[1]', '[null]', '["a",]', '读书']) { const e = exportError(parseExport(page([memo(1, '<p>一</p>'), memo(2, '<p>二</p>', {tags: bad})]))); assert.match(e, /第 2 条（2024-01-02 03:04:02）.*标签/, bad); }
  console.log('✓ 标签以 data-tags 为准，解析不了就拒绝；属性换次序、换引号、带别的属性都认得');
}
{ // 3. 列表与行内格式
  const L = 'data-list-layout="bullet"', li = (...x) => x.map(s => `<li>${s}</li>`).join('');
  for (const [html, want] of [
    [`<p>前</p><ul ${L}>${li('<p>一</p>', '<p>二</p>', '<p>三</p>')}</ul><p>后</p>`, '前\n\n- 一\n- 二\n- 三\n\n后'],
    [`<ul ${L}>\n  <li>\n    <p>一</p>\n  </li>\n  <li><p>二</p></li>\n</ul>`, '- 一\n- 二'],
    [`<ul ${L}>${li('<p>一<br>行二</p>', '<p><strong>粗</strong>体</p>')}</ul>`, '- 一\n    行二\n- **粗**体'],
    // 以下写法没有核实过，按常见编辑器的几种变体
    [`<ol data-list-layout="ordered">${li('<p>一</p>', '<p>二</p>')}</ol>`, '1. 一\n2. 二'], [`<ol start="3">${li('<p>三</p>', '<p>四</p>')}</ol>`, '3. 三\n4. 四'], [`<ul data-list-layout="ordered">${li('<p>一</p>', '<p>二</p>')}</ul>`, '1. 一\n2. 二'],
    [`<ul ${L}><li><p>一</p><ul ${L}>${li('<p>甲</p>', '<p>乙</p>')}</ul></li><li><p>二</p></li></ul>`, '- 一\n    - 甲\n    - 乙\n- 二'], [`<ul ${L}><li><p>一</p></li><ul ${L}>${li('<p>甲</p>')}</ul><li><p>二</p></li></ul>`, '- 一\n    - 甲\n- 二'], [`<ol><li><p>一</p><ul>${li('<p>甲</p>')}</ul></li></ol>`, '1. 一\n    - 甲'],
    ['<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked="checked"><span></span></label><div><p>做完</p></div></li><li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>没做</p></div></li></ul>', '- [x] 做完\n- [ ] 没做'], [`<ul>${li('<input type="checkbox" checked> 做完', '<input type="checkbox">没做')}</ul>`, '- [x] 做完\n- [ ] 没做'], ['<ul data-list-layout="task"><li data-checked="true"><p>做完</p></li><li><p>没做</p></li></ul>', '- [x] 做完\n- [ ] 没做'],
    ...['strong', 'b'].map(t => [`<p>字<${t}>粗</${t}>字</p>`, '字**粗**字']), ...['font-weight: bold', 'font-weight:700', 'color:red;font-weight: 600'].map(s => [`<p>字<span style="${s}">粗</span>字</p>`, '字**粗**字']), ['<p>字<span style="font-weight: normal">常</span>字</p>', '字常字'],
    ['<p>字<mark>亮</mark>字</p>', '字==亮==字'], ['<p>字<mark data-color="#ff0" style="background-color:#ff0">亮</mark>字</p>', '字==亮==字'], ...['class="highlight"', 'class="text-highlight"', 'style="background-color: rgb(255, 255, 0)"', 'style="background:#ff0"'].map(a => [`<p>字<span ${a}>亮</span>字</p>`, '字==亮==字']), ['<p>字<span style="background-color: transparent">常</span>字</p>', '字常字'], ['<p>字<strong><mark>又粗又亮</mark></strong>字</p>', '字==**又粗又亮**==字'],
  ]) assert.equal(body(html), want, html);
  console.log('✓ 列表不多空行、不断开；有序、任务、嵌套列表和加粗、高亮的常见写法都转对');
}
{ // 4. 相同正文、长正文、自报条数、计数
  const same = drafts(page([memo(1, '<p>一样的话</p>'), memo(2, '<p>一样的话</p>')])); assert.equal(new Set(same.map(d => d.fingerprint)).size, 2); assert.equal(same[0].body, same[1].body);
  let long = ''; for (let i = 0; long.length < 3000; i++) long += `第${i}句，写些《虚构》的内容 & 符号 <b 和 "引号"、100% 与 a_b；`; const md = body(`<p>${long.replace(/&/g, '&amp;')}</p>`); assert.equal(shown(md), long);
  const paras = Array.from({length: 40}, (_, i) => `第 ${i} 段：${'长正文'.repeat(20)}${i}`), many = body(paras.map(p => `<p>${p}</p>`).join('')); assert.equal(many, paras.join('\n\n'));
  const d = drafts(page([memo(1, '<p>字</p>')]))[0]; assert.deepEqual([d.attachments, d.missing, d.remote, d.counts.refs, d.stats], [[], [], [], 0, {chars: 1, spaced: 1, list: false, bold: false, highlight: false, url: false}]);
  assert.deepEqual(drafts(page([memo(1, '<ul><li><p><b>粗</b> <mark>亮</mark> https://e.com</p></li></ul>')]))[0].stats, {chars: 15, spaced: 17, list: true, bold: true, highlight: true, url: true});
  const said = top => parseExport(page([memo(1, '<p>共 9 条</p>'), memo(2, '<p>二</p>')], top)).said; assert.equal(said('<div class="date">于 2026/1/2 导出 1,002 条 MEMO</div>'), 1002); assert.equal(said('<div>虚构用户</div>'), null); assert.equal(said('共 3 条，导出 2 条'), null, '说法不止一个时不猜');
  console.log('✓ 正文相同、时间不同各算一条；长正文一字不差；没有的项目报 0；页面自报的条数只在说法唯一时才认');
}
{ // 5. 没有关的段落。每行：正文，Markdown，当成文字的标签，断开几处
  const L = 'data-list-layout="bullet"', check = (html, want, literal, splits) => { const [, d] = drafts(page([memo(1, '<p>前一条</p>'), memo(2, html), memo(3, '<p>后一条</p>')])); assert.equal(d.body, want, html); assert.deepEqual([[...d.unknown.values()].reduce((a, n) => a + n, 0), d.counts.splits], [literal, splits], html); };
  for (const one of [
    [`<p> 甲 <ul ${L}><li>一</li><li>二</li></ul> <p>乙</p><p>丙<ul><li>三</li></ul><p>丁</p>`, '甲\n\n- 一\n- 二\n\n乙\n\n丙\n\n- 三\n\n丁', 0, 2], ['<p>甲<ol start="2">\n<li><p>一</p></li>\n</ol><p>乙</p>', '甲\n\n2. 一\n\n乙', 0, 1], ['<p>甲<ul><li>一</li></ul><p>乙</p>', '甲\n\n- 一\n\n乙', 0, 1],
    ['<p>甲<p>乙</p>', '甲\n\n乙', 0, 1], ['<p>甲<p>乙<p>丙', '甲\n\n乙\n\n\\<p>丙', 1, 2], ['<p>用 <p> 包起来</p>', '用\n\n包起来', 0, 1], ['<p>甲<p class="x">乙</p><p>丙</p>', '甲\n\n乙\n\n丙', 0, 1],
    ['<ul><li><p>一<ul><li><p>二</p></li></ul></li></ul>', '- 一\n    - 二', 0, 1], ['<ul><li><p>一</li><li><p>二</p></li></ul>', '- 一\n- 二', 0, 1], ['<ul><li><p>一<p>二</p></li><li>三</li></ul>', '- 一\n\n    二\n- 三', 0, 1], ['<p>甲<ul><li><p>一<ol><li><p>二</li></ol></li></ul><p>乙</p>', '甲\n\n- 一\n    1. 二\n\n乙', 0, 3], ['<p>甲<b>粗</b><ul><li><b>一</b></li></ul><p>乙</p>', '甲**粗**\n\n- **一**\n\n乙', 0, 1],
    // 外面的 </p> 写了，里面的没关；多出来的 </p> 不露成文字
    ['<p>外段<ul><li><p>内项一</li></ul></p>', '外段\n\n- 内项一', 0, 2], ['<ul><li><p>外一<ul><li><p>内二</li></ul></p></li></ul>', '- 外一\n    - 内二', 0, 2], ['<p>外<ul><li><p>一</p></li><li><p>二</li></ul></p><p>后</p>', '外\n\n- 一\n- 二\n\n后', 0, 2], ['<ul><li><p>内</li></ul></p>', '- 内', 0, 1], ['<p>甲<ul><li>一</p></li></ul>', '甲\n\n- 一', 0, 1],
    ['<p>外<ul><li><p>内</li></ul></p></p>', '外\n\n- 内', 0, 2], ['<p>零<ul><li><p>一<ul><li><p>二</li></ul></li></ul></p></p>', '零\n\n- 一\n    - 二', 0, 3], ['<p>甲<ul><li><p>一</li><li> 乙</p><p>丙</p></li></ul>', '甲\n\n- 一\n- 乙\n\n    丙', 0, 2], ['<div>一<b>粗<p>甲<p>乙</p></b></div>', '一**粗**\n\n**甲**\n\n**乙**', 0, 1], ['<p>写 <ul> 呢<p>乙</p>', '写 \\<ul> 呢\n\n乙', 1, 1], ['<p>写 <ul> 和 <li>一</li></ul><p>后</p>', '写 \\<ul> 和 \\<li>一\\</li>\\</ul>\n\n后', 4, 1], ['<p>写 <ul></ul><p>后</p>', '写 \\<ul>\\</ul>\n\n后', 2, 1], ['<p>写 <ul></ul>', '\\<p>写 \\<ul>\\</ul>', 3, 0],
    // 正常关上的段落：里面写着的列表、<p> 都是文字
    ['<ul><li><p>正文写着 <ul><li> 开头</p></li><li><p>正常项二</p></li></ul>', '- 正文写着 \\<ul>\\<li> 开头\n- 正常项二', 2, 0], ['<ol><li><p>示例写 <ol><li> 这样</p></li><li><p>第二项</p></li></ol>', '1. 示例写 \\<ol>\\<li> 这样\n2. 第二项', 2, 0], ['<p>甲 <ul><li>x</li></ul> 乙</p>', '甲 \\<ul>\\<li>x\\</li>\\</ul> 乙', 4, 0], ['<ul><li><p>甲<ul><li>x</li></ul></p></li></ul>', '- 甲\\<ul>\\<li>x\\</li>\\</ul>', 4, 0], ['<p>甲<ul><li>一</li></ul>乙</p><p>丙</p>', '甲\\<ul>\\<li>一\\</li>\\</ul>乙\n\n丙', 4, 0],
    ['<p>用 <p>包</p> 起来</p>', '用 \\<p>包\\</p> 起来', 2, 0], ['<p>甲<p>乙</p>丙</p>', '甲\\<p>乙\\</p>丙', 2, 0], ['<ul><li><p>一</p><ul><li><p>二</p></li></ul></li></ul>', '- 一\n    - 二', 0, 0], ['<p>外<ul><li><p>内</p></li></ul></p>', '外\\<ul>\\<li>\\<p>内\n\n\\</li>\\</ul>\\</p>', 6, 0],
    ['<p>用 <ul> 做列表</p>', '用 \\<ul> 做列表', 1, 0], ['<p>写成 <ul></ul> 就行</p>', '写成 \\<ul>\\</ul> 就行', 2, 0], ['<p>写 <ul><li> 开头</p>', '写 \\<ul>\\<li> 开头', 2, 0], ['<p>写 <ul><li> 开头，用</p><p></ul> 结尾</p>', '写 \\<ul>\\<li> 开头，用\n\n\\</ul> 结尾', 3, 0], ['<p>写 <ul> <li>一</li></p><ul><li>真的</li></ul>', '写 \\<ul> \\<li>一\\</li>\n\n- 真的', 3, 0], ['<p>先 <ol>，再 <li>一</li></ol></p>', '先 \\<ol>，再 \\<li>一\\</li>\\</ol>', 4, 0],
    ['<ul><li><p>前</li>后</p></li></ul>', '- 前\\</li>后', 1, 0], ['<ul><li><p>前</li><li>后</p></li></ul>', '- 前\\</li>\\<li>后', 2, 0], ['<p>前</p>后</p>', '前\\</p>后', 1, 0], ['<h2>题<p>后</h2>', '## 题\\<p>后', 1, 0], ['<p>页面里的 <head> 和 <p 怎么写</p>', '页面里的 \\<head> 和 \\<p 怎么写', 1, 0],
    ['<p>写 <ul><li> 呢</p><p>乙</p></li></ul>', '写 \\<ul>\\<li> 呢\n\n乙\n\n\\</li>\\</ul>', 4, 0], ['<p>写 <ul><li> 呢</p></ul>', '写 \\<ul>\\<li> 呢\n\n\\</ul>', 3, 0], ['<ul><li><p>写 </li></li></ul></p>', '\\<ul>\\<li>\n\n写 \\</li>\\</li>\\</ul>', 5, 0], ['<p>甲 <li><p>乙 <p>丙</p></li></li></p></p>', '甲 \\<li>\\<p>乙 \\<p>丙\n\n\\</li>\\</li>\\</p>\\</p>', 7, 0], ['<ul><li><p>写 </ul> 呢</p>', '\\<ul>\\<li>\n\n写 \\</ul> 呢', 3, 0], ['<ul><li><p>写 </li> 呢</p>', '\\<ul>\\<li>\n\n写 \\</li> 呢', 3, 0],
    // 一处是写着的字，一处真的没关
    ['<ul><li><p>写着 <ul><li> 开头</p></li></ul><p>甲<ul><li>一</li></ul><p>乙</p>', '- 写着 \\<ul>\\<li> 开头\n\n甲\n\n- 一\n\n乙', 2, 1], ['<p>甲<ul><li><p>写着 </li> 呢</p></li></ul><p>乙</p>', '甲\n\n- 写着 \\</li> 呢\n\n乙', 1, 1], ['<ul><li><p>一</li></ul><p>前</p>后</p>', '- 一\n\n前\\</p>后', 1, 1], ['<p>用 <p>包</p> 起来</p><p>甲<p>乙</p>', '用 \\<p>包\\</p> 起来\n\n甲\n\n乙', 2, 1],
    ['列一 <ul> 二<p>写 </ul> 呢</p>', '列一 \\<ul> 二\n\n写 \\</ul> 呢', 2, 0], ['<p>乙<ul><li><p>写 </li><li> <ul> <li>一</li> 呢</p></li><li><p>用 <ol> 呢</p></li></ul><p>后</p>', '乙\n\n- 写 \\</li>\\<li> \\<ul> \\<li>一\\</li> 呢\n- 用 \\<ol> 呢\n\n后', 6, 1], ['<li>甲<p>乙<ul><li>一</li></li></ul>', '\\<li>甲\n\n乙\n\n- 一\n- \\</li>', 2, 1], ['<p>甲<ul><li><p>写 </ul> 呢</p></li></ul>', '甲\n\n- 写 \\</ul> 呢', 1, 1], ['<p>乙<ul><li>甲</li></ul><ul><li><p>写 </li></ul> 呢 <ul><li> 丙</p></li></ul>', '乙\n\n- 甲\n\n* 写 \\</li>\\</ul> 呢 \\<ul>\\<li> 丙', 4, 1], ['<p>写 <ul><li> 呢<p>乙 </li> 丙</p>', '写 \\<ul>\\<li> 呢\n\n乙 \\</li> 丙', 3, 1], ['<p>零<ul><li><p>外<ul><li><p>内</li><li><p>写 </li> 呢</p></li></ul></p></li></ul></p>', '零\n\n- 外\n    - 内\n    - 写 \\</li> 呢', 1, 3],
  ]) check(...one);
  // 故意写坏的长内容：不拖慢；来不及分清、当文字留下的也数出来
  const r = (s, n = 20000) => s.repeat(n); let unsure = 0; for (const s of ['<p>x' + r('<ul><li>'), r('<p>x<ul><li>', 5000) + r('</li></ul>', 5000), r('<p>x', 50000), r('<ul>') + r('<p></p>'), r('<ul><li><p>x</li>'), r('<ul><li><p>x</li>') + r('</p>'), r('<ul><li>') + r('<p><ul><li></p>'), r('<ul><li>') + r('<p>x</li></p>')]) { unsure = 0; const t = performance.now(); parseContent(s, () => {}, () => unsure++); assert(performance.now() - t < 5000, '故意写坏的内容拖了很久'); }
  assert(unsure > 0, '当文字留下的没有数出来');
  console.log('✓ 没有关的段落：遇到真的列表、新的 <p> 或外面的结束标签就结束，断开几处有数；正常关上的段落里写着的 <ul>、<p>、</li>、<head> 仍是文字');
}
{ // 6. 随机的正文：期望由生成它的那棵树直接得出
  const rnd = random(20240102), run = (html, want, splits) => { let n = 0; const got = parseContent(html, () => {}, () => n++).kids; assert.deepEqual(plain(got), plain(want), html); assert.equal(n, splits, html); }; let closed = 0, open = 0;
  for (let i = 0; i < 6000; i++) { const kids = grow(rnd, {written: i % 2 ? WRITTEN : [...WRITTEN, ...CLOSING], loose: ['<head>', '<p ']}); run(write(kids), kids, 0); closed += paragraphs(kids).length; }
  // 去掉一部分 </p>。夹着写着的字的段落照样关好，两种互不影响；一半的份数里段落套着列表，外面的 </p> 写在列表后面
  for (let i = 0; i < 8000; i++) { const kids = grow(rnd, {written: i % 4 < 2 ? WRITTEN : [], loose: ['<head>', '<p '], nest: i % 2 > 0}), [off, splits] = leaveOpen(rnd, kids); run(write(kids, p => off.has(p)), lift(kids), splits); open += off.size; }
  assert(closed > 5000 && open > 5000, `${closed} ${open}`); console.log('✓ 随机的正文 14000 份：全部关好的，写着的标签都是文字；去掉一部分 </p> 的，段落和列表照样分得清，断开几处一处不差');
}
