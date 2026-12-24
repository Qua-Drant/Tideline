// 想法正文的渲染（src/ui/idea-text.ts）：该显示的照样显示，不可信的内容只成为文字。纯 Node，不开浏览器。
import assert from 'node:assert/strict';
import {doc} from './mini-dom.mjs';
const {ideaNodes, markHits, vaultPath, safeLink, kindOfMedia} = await import('../src/ui/idea-text.ts');
const {plainText} = await import('../src/data/idea-list.ts');
const {h} = await import('../src/draw/dom.ts');

let n = 0; const ok = msg => { n++; console.log('✓', msg); };
const asked = [], FILES = new Set(['想法/flomo/附件/a.png', '想法/flomo/附件/b.jpg', '附件/录音 1.m4a', '附件/c.pdf', '附件/0123456789abcdef0123.m4a']);
const hooks = {src: p => { asked.push(p); return FILES.has(p) ? 'app://vault/' + encodeURI(p) : null; }};
const render = (s, x = {}) => h('div', null, ideaNodes(s, {...hooks, ...x}));
// 节点写成一行好比较的样子
const show = e => e.childNodes.map(c => c.nodeType === 3 ? c.data : `<${c.localName}${c.attributes.filter(a => !['type', 'target', 'rel', 'loading', 'decoding', 'draggable', 'preload'].includes(a.name)).map(a => ` ${a.name}=${a.value}`).join('')}>${show(c)}${['br', 'hr', 'img', 'input'].includes(c.localName) ? '' : `</${c.localName}>`}`).join('');
const is = (md, want) => assert.equal(show(render(md)), want);

// —— 该显示的 ——
is('第一行\n第二行\n\n第二段 **粗** *斜* ~~删~~ `a<b`', '<p>第一行<br>第二行</p><p>第二段 <strong>粗</strong> <em>斜</em> <del>删</del> <code>a<b</code></p>');
is('- 一\n- 二 **粗**\n  - 二一\n\n3. 三\n4. 四', '<ul><li><span>一</span></li><li><span>二 <strong>粗</strong></span><ul><li><span>二一</span></li></ul></li></ul><ol start=3><li><span>三</span></li><li><span>四</span></li></ol>');
is('> 引用\n> 两行', '<blockquote><p>引用<br>两行</p></blockquote>');
is('- [x] 做完\n- [ ] 没做', '<ul><li><input disabled= checked= aria-label=已完成> <span>做完</span></li><li><input disabled= aria-label=未完成> <span>没做</span></li></ul>');
is('# 标题\n\n---\n\n```\n<b>\n```', '<p class=idea-heading><strong>标题</strong></p><hr><pre><code><b></code></pre>');
is('| a | b |\n|---|---|\n| 1 | **2** |', '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td><strong>2</strong></td></tr></tbody></table>');
ok('段落、换行、列表、任务勾选、引用、标题、分隔线、代码、表格');
is('==高亮 **粗**== 和 <u>下划 *斜*</u>，a == b == c，==没配上，<u>也没', '<p><span class=idea-marked>高亮 <strong>粗</strong></span> 和 <u>下划 <em>斜</em></u>，a == b == c，==没配上，<u>也没</p>');
ok('高亮与下划线，配不上的照原样显示');
is('#读书/小说 看完 #2023', '<p><button class=idea-inline-tag data-idea-tag-filter=读书/小说>#读书/小说</button> 看完 <button class=idea-inline-tag data-idea-tag-filter=_2023>#2023</button></p>');
is('\\#不是标签 **粗**#也不是 a#b `#码`', '<p>#不是标签 <strong>粗</strong>#也不是 a#b <code>#码</code></p>');
is('见 [[笔记/某篇#第二节|别名]]、[[另一篇]]、![[别的笔记]] \\[\\[不是\\]\\]', '<p>见 <button class=idea-note-link data-note-link=笔记/某篇>别名</button>、<button class=idea-note-link data-note-link=另一篇>另一篇</button>、<button class=idea-note-link data-note-link=别的笔记>别的笔记</button> [[不是]]</p>');
ok('#标签 与 [[笔记]] 成为按钮，转义过的只是文字');
is('[网页](https://e.com/a?b=1&c=2) www.e.com <mailto:a@b.c>', '<p><a class=idea-web-link href=https://e.com/a?b=1&c=2>网页</a> <a class=idea-web-link href=http://www.e.com>www.e.com</a> <a class=idea-web-link href=mailto:a@b.c>mailto:a@b.c</a></p>');
assert(render('[网页](https://e.com)').querySelectorAll('a').every(a => a.getAttribute('rel') === 'noopener noreferrer' && a.getAttribute('target') === '_blank'));
ok('网页与邮件链接');

// —— 附件 ——
const A = 'app://vault/' + encodeURI('想法/flomo/附件/a.png'), B = 'app://vault/' + encodeURI('想法/flomo/附件/b.jpg');
is('前面\n![[想法/flomo/附件/a.png]]\n![[想法/flomo/附件/b.jpg|猫]]\n后面', `<p>前面</p><img src=${A} alt=图片><img src=${B} alt=猫><p>后面</p>`);
is('![[附件/录音 1.m4a]]', '<button class=idea-note-link data-note-link=附件/录音 1.m4a>录音 1.m4a</button>');
is('![说明](附件/%E5%BD%95%E9%9F%B3%201.m4a) ![[附件/没有.png]] ![[附件/c.pdf]]', `<button class=idea-note-link data-note-link=附件/录音 1.m4a>说明</button><p class=idea-media-missing>找不到附件：没有.png</p><button class=idea-note-link data-note-link=附件/c.pdf>c.pdf</button>`);
const groups = []; render('一\n\n![[想法/flomo/附件/a.png|300]]\n![[想法/flomo/附件/b.jpg]]\n\n二\n![[附件/录音 1.m4a]]', {media: g => { groups.push(g.map(m => [m.kind, m.name, m.alt])); return null; }});
assert.deepEqual(groups, [[['image', 'a.png', ''], ['image', 'b.jpg', '']], [['file', '录音 1.m4a', '']]]);
is('![[附件/0123456789abcdef0123.m4a]]\n![[附件/0123456789abcdef0124.m4a]]', '<button class=idea-note-link data-note-link=附件/0123456789abcdef0123.m4a>录音</button><p class=idea-media-missing>找不到附件：0123456789abcdef0124.m4a</p>');
ok('图片直接显示；录音、PDF 等是附件链接，不内嵌播放；连着的归一组，夹在正文中间的留在原处，找不到的写明白');

// —— 不可信的内容 ——
const SAFE = new Set('div p br strong em del code pre ul ol li blockquote hr table thead tbody tr th td input span u button a img'.split(' ')), ATTR = new Set('class type data-idea-tag-filter data-note-link href target rel src alt loading decoding draggable aria-label disabled checked start'.split(' '));
const every = e => [e, ...e.children.flatMap(every)];
const bad = ['<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '<div onclick="alert(1)">点</div>', '<iframe src="https://e.com"></iframe>', '<svg><script>alert(1)</script></svg>', '<a href="javascript:alert(1)">点</a>', '<u onclick=alert(1)>线</u>', '<u><img src=x onerror=alert(1)></u>', '==<script>alert(1)</script>==',
  '[点](javascript:alert(1))', '[点](JaVaScRiPt:alert(1))', '[点]( javascript:alert(1))', '[点](java\nscript:alert(1))', '[点](&#106;avascript:alert(1))', '[点](data:text/html,<script>1</script>)', '[点](file:///Z:/x)', '[点](obsidian://open?vault=x)', '[点](vbscript:x)', '[点](//e.com/x)', '[点](https:javascript)', '<javascript:alert(1)>', '[x][r]\n\n[r]: javascript:alert(1)',
  '![图](https://e.com/track.png)', '![图](//e.com/track.png)', '![图](http://e.com/a.svg)', '![图](data:image/svg+xml,<svg onload=alert(1)>)', '![图](javascript:alert(1))', '![[https://e.com/a.png]]',
  '![[../../外面/a.png]]', '![[Z:/x/a.png]]', '![[Z:\\x\\a.png]]', '![[/etc/a.png]]', '![[\\\\server\\share\\a.png]]', '![[file:///Z:/a.png]]', '![[.obsidian/a.png]]', '![[附件/../../a.png]]', '![图](..%2F..%2Fa.png)', '![图](%2Fetc/a.png)', '![图](Z%3A%5Ca.png)', '![图](file:///Z:/a.png)', '![图](附件/%00a.png)', '[[../外面]]', '[[javascript:alert(1)]]',
  '%%注释%%', '<% tp.x %>', '```dataviewjs\nalert(1)\n```', '`= this.x`', '<!-- x -->', '&lt;img src=x onerror=alert(1)&gt;', '<u>'.repeat(50), '=='.repeat(301)];
asked.length = 0;
for (const s of bad) for (const md of [s, `- ${s}`, `> **${s}**`, `| ${s.replace(/\n/g, ' ')} |\n|---|`]) {
  const root = render(md);
  for (const e of every(root)) {
    assert(SAFE.has(e.localName), `${md} → <${e.localName}>`); for (const a of e.attributes) assert(ATTR.has(a.name), `${md} → ${a.name}`);
    if (e.localName === 'a') assert(/^(https?:\/\/|mailto:)/.test(e.getAttribute('href')), `${md} → ${e.getAttribute('href')}`);
    if (e.localName === 'img') assert(e.getAttribute('src').startsWith('app://vault/'), `${md} → ${e.getAttribute('src')}`);
  }
}
for (const p of asked) assert(!/^[a-z]+:|^[\\/]|\\|(^|\/)\./i.test(p), '不该去找：' + p);
ok(`${bad.length} 种恶意或意外的写法，各放在段落、列表、引用、表格里：只出现允许的元素和属性，仓库外的路径从不去找`);
assert.equal(render('<img src=x onerror=alert(1)>').textContent, '<img src=x onerror=alert(1)>');
assert.equal(show(render('![图](https://e.com/track.png)')), '<p><a class=idea-web-link href=https://e.com/track.png>[图片：图]</a></p>');
assert.equal(render('[点](javascript:alert(1))').textContent, '点'); assert.equal(render('![[../../外面/a.png]]').textContent, '![[../../外面/a.png]]');
ok('这些内容仍看得见：标签成为文字，远程图片换成可点的链接而不加载');
for (const [p, want] of [['a/b.png', 'a/b.png'], ['a.png|300', 'a.png'], ['a/', null], ['a//b', null], ['./a', null], ['', null], ['#x', null], ['附件/a.png:流', null], ['附件:a.png', null], ['a/b:c/d.png', null]]) assert.equal(vaultPath(p), want, p);
assert.equal(safeLink('HTTPS://e.com'), 'HTTPS://e.com'); assert.equal(safeLink('https://e.com/a b'), null); assert.deepEqual(['a.PNG', 'a.m4a', 'a.bin', 'a.html'].map(kindOfMedia), ['image', 'file', 'file', 'file']);
const deep = render('>'.repeat(20000) + ' 底'); assert(deep.textContent.includes('底')); ok('嵌套两万层的引用不会弄坏整页');

// —— 搜索命中 ——
const hit = (md, terms) => { const r = render(md), c = markHits(r, terms); return [c, show(r)]; };
assert.deepEqual(hit('只**换了**样本，换了再换', ['换了样', '换']), [3, '<p>只<strong><mark>换了</mark></strong><mark>样</mark>本，<mark>换</mark>了再<mark>换</mark></p>']);
assert.equal(hit('甲\n\n乙\n丙', ['甲乙'])[0], 0); assert.equal(hit('甲\n\n乙\n丙', ['乙丙'])[0], 0); assert.deepEqual(hit('<b>', ['<b>']), [1, '<p><mark><b></mark></p>']);
assert.deepEqual(hit('[误差](https://e.com/误差) #误差', ['误差'])[0], 2);
ok('命中的字标亮：跨着加粗也标全，不跨段落，网址里的不算');
for (const md of ['只**换了**样本 `x` ~~删~~ ==亮== <u>线</u>', '# 标题\n\n- a\n- b\n\n1. c', '> 引用 [[x|别名]] [网页](https://e.com)', '\\*星\\* a_b_c 3 * 4 * 5 \\#井', '***粗斜*** _斜_ __粗__', '- [x] 做完'])
  assert.equal(plainText(md).replace(/\s+/g, ''), render(md).textContent.replace(/\s+/g, ''), md);
ok('搜索用的文字和画面上看见的一致');
assert.equal(doc.body.childNodes.length, 0);
console.log(`check-idea-text：${n} 项通过`);
