// flomo 导出的解析（src/import/）。样例全是虚构的；导出文件的结构另见 check-flomo-structure.mjs。
//   1. 条数核对、时间、附件、标签、指纹、文件名；认不出的结构留下文字并数出来；
//   2. 恶意内容：脚本、事件属性、javascript: 链接、iframe，以及会被 Obsidian、Templater、Dataview 当成语法的普通文字；
//   3. 随机拼凑的内容转成 Markdown 再解析回来：文字不丢，不多出图片、链接、代码块、任务框、HTML；
//   4. 附件地址与压缩包条目的路径穿越，压缩包的各种异常写法。
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deflateRawSync, inflateRawSync} from 'node:zlib';
import {firstSentence} from '../src/data/ideas.ts';
import {Index} from '../src/data/index.ts';
import {Lexer} from '../src/draw/proto/vendor/marked.mjs';
import {htmlText} from '../src/ai/html-text.ts';
import {attachmentPath, resolveRef, unsafePath} from '../src/import/attachments.ts';
import {draftMemo, exportError, FINGERPRINT, nameHead, parseExport, readTime, renderNote, toTag} from '../src/import/flomo.ts';
import {parseContent} from '../src/import/html.ts';
import {safeHref, toMarkdown} from '../src/import/markdown.ts';
import {Sha256, sha256} from '../src/import/sha256.ts';
import {crc32, dataAt, readZip} from '../src/import/zip.ts';
import {memVault, split} from './mem-vault.mjs';
import {makeZip} from './zip-maker.mjs';

const memo = (time, content, files = '') => `<div class="memo"><div class="time">${time}</div><div class="content">${content}</div><div class="files">${files}</div></div>`;
const page = (...memos) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>虚构的笔记</title><style>.memo{color:red}</style></head><body><header class="top"><div class="user">虚构用户</div></header><div class="memos">${memos.join('\n')}</div></body></html>`;
const T = '2023-04-05 06:07:08', sha = s => createHash('sha256').update(s).digest('hex'), files = {'file/a.png': sha('a'), 'file/录音.m4a': sha('b')};
const lookup = paths => { const p = paths.find(x => files[x]); return p ? {path: p, sha: files[p]} : null; };
const one = (content, att) => { const doc = parseExport(page(memo(T, content, att))); assert.equal(exportError(doc), ''); assert.equal(doc.memos.length, 1, JSON.stringify(doc.problems)); return draftMemo(doc.memos[0], lookup); };

{ // sha256 与 Node 的一致（分块喂也一样）
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) { const b = Buffer.alloc(n, n), h = new Sha256(); for (let i = 0; i < n; i += 7) h.update(b.subarray(i, i + 7)); assert.equal(sha256(b), sha(b)); assert.equal(h.hex(), sha(b)); }
  assert.equal(sha256('中文😀'), sha('中文😀'));
}
{ // 条数核对
  const doc = parseExport(page(memo(T, '<p>一</p>'), memo('2023-02-29 00:00:00', '<p>不存在的日期</p>'), memo('昨天', '<p>x</p>'), '<div class="memo"><div class="content"><p>没有时间</p></div></div>'));
  assert.deepEqual([doc.declared, doc.memos.length, doc.problems.map(p => p.index)], [4, 1, [2, 3, 4]]); assert.match(exportError(doc), /^第 2 条（没读到时间）：时间不是.*；第 3 条.*；第 4 条（没读到时间）：没有时间$/);
  assert.match(exportError(parseExport('<html><body><p>别的网页</p></body></html>')), /没有找到任何笔记/);
  // 没关好的标签让一条笔记钻进另一条里、藏在注释或脚本里的：整包拒绝
  assert.match(exportError(parseExport(page('<div class="memo"><div class="time">' + T + '</div>' + memo(T, '<p>x</p>')))), /第 1 条（2023-04-05 06:07:08）：没有正文/);
  assert.match(exportError(parseExport(page(memo(T, 'x'), `<!-- ${memo(T, 'y')} -->`))), /第 2 条（没读到时间）：在注释或脚本里/);
  assert.match(exportError(parseExport(page(memo(T, 'x'), `<script>${memo(T, 'y')}</script>`))), /第 2 条（没读到时间）：在注释或脚本里/);
  assert.equal(readTime('2024-02-29T23:59:59'), '2024-02-29 23:59:59'); for (const bad of ['2023-13-01 00:00:00', '2023-01-01 24:00:00', '2023-01-01 00:00', '2023-1-1 00:00:00', '2023-01-01 00:00:60']) assert.equal(readTime(bad), null, bad);
  assert.equal(exportError({...parseExport(page(memo(T, 'x'))), declared: 2}), '源文件里有 2 条笔记，只解析出 1 条');
  console.log('✓ 条数对不上、没有笔记、时间不对、边界不清都拒绝，不猜');
}
{ // 格式、附件、标签、文件名
  const d = one('<p>#阅读/小说 #2023 #C++/v1.0 #阅读/小说 今天<strong>很好，</strong>去了<em>海边</em><u>线</u><mark>亮</mark><s>删</s>。第二句</p><ul><li>一</li><li><p>二</p><ol><li>子</li></ol></li></ul><p>行一<br>行二</p><blockquote>引用</blockquote><p>见 <a href="https://example.com/a_(b)?q=1">链接</a></p>', '<img src="file/a.png"><audio src="file/%E5%BD%95%E9%9F%B3.m4a"></audio><img src="file/a.png">');
  assert.deepEqual(d.tags, ['阅读/小说', '_2023', 'C/v1-0']); assert.equal(d.counts.tagsConverted, 2); assert.equal(d.stem, '2023-04-05 060708 今天很好，去了海边线亮删');
  assert.equal(d.body, `#阅读/小说 #2023 #C++/v1.0 #阅读/小说 今天**很好**，去了*海边*<u>线</u>==亮==~~删~~。第二句\n\n- 一\n- 二\n    1. 子\n\n行一\n行二\n\n> 引用\n\n见 [链接](https://example.com/a_%28b%29?q=1)\n\n![[${attachmentPath(files['file/a.png'], 'a.png')}]]\n\n![[${attachmentPath(files['file/录音.m4a'], 'x.m4a')}]]`);
  assert.deepEqual(d.attachments.map(a => a.kind), ['image', 'audio']); assert.match(d.fingerprint, FINGERPRINT);
  const [fm, body] = split(renderNote(d)); assert.deepEqual(fm, {untitled: true, created: T, tags: ['阅读/小说', '_2023', 'C/v1-0'], flomo: d.fingerprint}); assert.equal(body, d.body + '\n');
  // 图片写在正文中间：嵌入仍放在末尾
  assert.match(one('<p>前<img src="file/a.png">后</p><p>尾</p>').body, /^前后\n\n尾\n\n!\[\[/);
  // 只有图片：文件名只有时间；空笔记也留着
  assert.equal(one('', '<img src="file/a.png">').stem, '2023-04-05 060708'); assert.equal(one('').counts.empty, 1);
  assert.deepEqual([['/a//b/', 'a/b'], ['12/3', '_12/3'], ['a b', 'a-b'], ['a，。b', 'a-b'], ['👨‍👩‍👧家', '👨‍👩‍👧家'], ['...', '']].map(([a, b]) => [toTag(a), b]).filter(([a, b]) => a !== b), []);
  assert.deepEqual(one('<p>网址 https://a.b/c#frag 价格#紧贴 C# 语言 #微博式# 尾</p>').tags, ['微博式']); assert.equal(one('<p>价格#紧贴</p>').counts.tagsSuspect, 1);
  assert.equal(one('<p><a href="https://v.flomoapp.com/mine/?memo_id=abc">MEMO</a> 和 https://v.flomoapp.com/mine/?memo_id=def</p>').counts.refs, 2);
  console.log('✓ 段落、列表、行内格式、附件、标签、引用计数与文件名');
}
{ // 文件名
  for (const [raw, want] of [['a/b\\c:d*e?f"g<h>i|j', 'a b c d e f g h'], ['[[x]]#y^z', 'x y z'], ['末尾的点...', '末尾的点'], ['  空  白  ', '空 白'], ['a\u202Eb\u200Bc', 'a b c'], ['一二三四五六七八九十一二三四五六七八', '一二三四五六七八九十一二三四五六']]) assert.equal(nameHead(raw), want);
  const fam = '👨‍👩‍👧‍👦', cut = nameHead(fam.repeat(20)); assert(Buffer.byteLength(cut) <= 90 && cut.length % fam.length === 0 && cut.length, 'emoji 被切断');
  for (const n of ['CON', 'nul', 'a.', 'COM1']) assert.match(one(`<p>${n}</p>`).stem, /^2023-04-05 060708 /); assert(Buffer.byteLength(one(`<p>${fam.repeat(20)}</p>`).stem + ' 999.md') <= 120);
  console.log('✓ 文件名：非法字符、坏链接字符、末尾点、保留名、emoji 截断、字节上限');
}
{ // 指纹
  const fp = (c, f) => one(c, f).fingerprint, base = fp('<p>你好 <strong>世界</strong></p>');
  for (const same of ['<p>你好  <b>世界</b></p>\n', '<div><p>\n你好 <strong class="x">世界</strong></p></div>', '<p><span>你好 </span><strong>世界</strong></p>']) assert.equal(fp(same), base, same);
  for (const other of ['<p>你好 世界</p>', '<p>你好 <strong>世界！</strong></p>', '<p>你好</p><p><strong>世界</strong></p>', '<p>你好 <a href="https://a.b">世界</a></p>']) assert.notEqual(fp(other), base, other);
  assert.notEqual(fp('<p>x</p>', '<img src="file/a.png">'), fp('<p>x</p>')); assert.notEqual(fp('<p>x</p>', '<img src="file/a.png">'), fp('<p>x</p>', '<img src="file/没有.png">'));
  const at = t => draftMemo(parseExport(page(memo(t, 'x'))).memos[0], lookup).fingerprint; assert.notEqual(at(T), at('2023-04-05 06:07:09'));
  assert.equal(base, 'v1-' + sha(JSON.stringify([T, '<p>你好 <b>世界</b></p>', []])).slice(0, 32), '指纹算法变了：要换版本号');
  console.log('✓ 指纹：只看时间、规范化的原文和附件内容；无意义的包装和空白不影响');
}
// 会“活起来”的写法：代码段之外都不许出现
const active = md => /(?<!\\)\[\[(?!想法\/flomo\/附件\/[0-9a-f]{20}\.)|%%|<%|^\s*```|^\s*~~~(?!~)|^---\s*$|(?<!\\)<(?!\/?u>)[a-zA-Z/!?]/m.exec(md.replace(/`[^`\n]*`/g, ''))?.[0];
const outline = md => { const out = new Set(); const go = ts => { for (const t of ts || []) { if (t.type === 'html' && !/^<\/?u>$/.test(t.raw)) out.add('html ' + t.raw); if (['image', 'code', 'table', 'def', 'hr', 'heading'].includes(t.type)) out.add(t.type); if (t.type === 'link' && !/^(https?|mailto):/.test(t.href)) out.add('link ' + t.href); if (t.task) out.add('task'); go(t.tokens); go(t.items); } }; go(Lexer.lex(md, {gfm: true, breaks: true})); return [...out]; };
{ // 恶意内容与碰巧是语法的文字
  const T1 = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), plain = ['[[别的笔记]]', '![[别的笔记]]', '![图](https://e.com/x.png)', '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<iframe src="https://e.com"></iframe>', '%%注释%%', '<% tp.file.delete() %>', '<%* await app.vault.delete() %>', '`= this.file.name`', '`$= dv.pages()`', '---', '***', '# 标题', '- [ ] 任务', '> 引用', '> [!note] 提示', '[x]: https://e.com', '[^1]: 脚注', '^[行内脚注]', '字 ^block-id', '$$x$$', '|a|b|', '&lt;b&gt;', '    缩进'];
  for (const s of plain) for (const html of [`<p>${T1(s)}</p>`, `<p>前<br>${T1(s)}</p>`, `<ul><li>${T1(s)}</li></ul>`, `<blockquote><p>${T1(s)}</p></blockquote>`]) { const d = one(html); assert.equal(active(d.body), undefined, d.body); assert.deepEqual(outline(d.body), [], d.body); }
  for (const s of ['```dataviewjs\ndv.pages()\n```', '~~~\ncode\n~~~', '---\ntags: x\n---', '标题\n===', '标题\n---', '|a|b|\n|---|---|\n|1|2|', '%%\n多行\n%%', '<%*\nx\n%>']) for (const html of [`<p>${T1(s).replace(/\n/g, '<br>')}</p>`, s.split('\n').map(l => `<p>${T1(l)}</p>`).join(''), `<pre>${T1(s)}</pre>`]) { const d = one(html); assert.equal(active(d.body), undefined, d.body); assert.deepEqual(outline(d.body), [], d.body); }
  // 正文里不认得的标签当成文字留下（转义过，不会生效）；附件区里的只留里面的文字
  const tags = [['<script>alert(1)</script>', '\\<script>alert(1)\\</script>'], ['<p onclick="x()" onmouseover=y>字</p>', '字'], ['<img src=x onerror="alert(1)">', '（图片缺失）'], ['<style>p{}</style>', '\\<style>p{}\\</style>'], ['<svg onload=alert(1)><text>图中字</text></svg>', '\\<svg onload=alert(1)>\\<text>图中字\\</text>\\</svg>'], ['<iframe src="javascript:alert(1)"></iframe>', '\\<iframe src="javascript:alert(1)">\\</iframe>'], ['<form><button>按钮</button></form>', '\\<form>\\<button>按钮\\</button>\\</form>']];
  for (const [html, want] of tags) { const d = one(html); assert.equal(d.body, want, html); assert.equal(active(d.body), undefined, d.body); assert.deepEqual(outline(d.body), [], d.body); }
  for (const [html, want] of [['<script>alert(1)</script>', 'alert(1)'], ['<object data="https://e.com/x"></object>', '[附件](https://e.com/x)'], ['<iframe src="javascript:alert(1)"></iframe>', '（附件没有导入：javascript: 地址）'], ['<svg onload=alert(1)><text>图中字</text></svg>', '图中字']]) assert.equal(one('', html).body, want, html);
  for (const href of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', '&#106;avascript:alert(1)', 'data:text/html,<script>', 'vbscript:x', 'file:///C:/x', 'obsidian://open?vault=x', '../x.md', '//e.com/x', 'https:e.com']) { const d = one(`<p><a href="${href}">点我</a></p>`); assert.equal(d.body, '点我', href); assert.equal(d.counts.droppedLinks, 1); }
  assert.equal(safeHref('https://e.com/a b)c](x'), 'https://e.com/ab%29c%5D%28x'); assert.equal(one('<p>!<a href="https://e.com/x.png">图</a>\\!<a href="https://e.com/x.png">图</a></p>').body, '\\![图](https://e.com/x.png)\\\\\\![图](https://e.com/x.png)');
  const remote = one('<p>x</p>', '<img src="https://e.com/x.png">'); assert.equal(remote.body, 'x\n\n[图片](https://e.com/x.png)'); assert.deepEqual(remote.remote, ['https://e.com/x.png']);
  const odd = one('<p>认识</p><details><summary>折叠</summary>里面的字</details><p>语音</p>', '<div class="audio-text">转写的字</div>'); assert.match(odd.body, /折叠[\s\S]*里面的字[\s\S]*转写的字/); assert.deepEqual(new Set(odd.unknown.keys()), new Set(['<details>（当成文字）', '<summary>（当成文字）', '（附件区里的文字）']));
  const v = memVault([['想法/flomo/2023/x.md', renderNote(one(`<p>${T1('---')}</p><p>${T1('a: b')}</p><p>${T1('---')}</p>`))]]), ix = new Index(v.source); await ix.build(); assert.equal([...ix.ideas.values()][0].body, '\\---\n\na: b\n\n\\---');
  console.log('✓ 恶意标签、危险链接、Obsidian / Templater / Dataview 语法都成了普通文字，不认识的结构留字并计数');
}
{ // 随机拼凑
  let seed = 20231; const rnd = n => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
  const A = ['字', '你好', 'a', 'B1', ' ', ' ', '，', '。', '“', '*', '**', '_', '__', '~', '~~', '=', '==', '[', ']', '[[', ']]', '![[', '(', ')', '](', ']:', '!', '`', '```', '~~~', '#', '# ', '#标签', '> ', '>', '-', '- ', '---', '+ ', '1. ', '2) ', '|', '|-|', '$', '$$', '%%', '%', '<', '</', '<%', '%>', '<b', '&', '&amp;', ';', '\\', '^', '^a', '[^1]', '\n', '\n', 'http://a.com/x_y', 'https://b.cn/?q=1==', ':', '{', '}', '😀', '\u3000', '    ', '\t'], TAGS = ['b', 'i', 'u', 's', 'mark', 'strong', 'code', 'span', 'a'];
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>'), word = () => { let s = ''; for (let k = 1 + rnd(6); k--;) s += A[rnd(A.length)]; return s; };
  const inl = d => { let h = ''; for (let k = 1 + rnd(4); k--;) { if (d && rnd(3) === 0) { const t = TAGS[rnd(TAGS.length)]; h += t === 'a' ? `<a href="https://x.y/(a)_b">${inl(0)}</a>` : `<${t}>${inl(d - 1)}</${t}>`; } else h += esc(word()); } return h; };
  const flat = ts => (ts || []).map(t => t.type === 'br' ? '\n' : t.type === 'html' ? '' : t.type === 'escape' || t.type === 'codespan' ? t.text : t.tokens ? flat(t.tokens) : t.items ? flat(t.items) : t.type === 'text' ? htmlText(t.text ?? '') : '').join('');
  // 比字母和数字：标点里混着记号，marked 与 CommonMark 对极端嵌套的看法不一，不逐个比
  const letters = s => s.replace(/[^\p{L}\p{N}]+/gu, ''); let lost = 0; const N = 6000;
  for (let i = 0; i < N; i++) {
    const kind = rnd(4), html = kind === 0 ? `<ul><li>${inl(1)}</li><li><p>${inl(1)}</p><ul><li>${inl(1)}</li></ul></li></ul>` : kind === 1 ? `<blockquote><p>${inl(1)}</p></blockquote><p>${inl(1)}</p>` : `<p>${inl(2)}</p><p>${inl(2)}</p>`;
    const md = toMarkdown(parseContent(html, () => {}).kids, {media() {}, unknown() {}, droppedLink() {}}), kinds = outline(md);
    assert.equal(active(md), undefined, JSON.stringify({html, md})); assert.deepEqual(kinds, [], JSON.stringify({html, md}));
    if (letters(flat(Lexer.lex(md, {gfm: true, breaks: true}))) !== letters(htmlText(html.replace(/<br>/g, '\n').replace(/<[^>]*>/g, '')))) lost++;
  }
  assert(lost <= N / 500, `有 ${lost} 段文字对不上`); console.log(`✓ 随机拼凑 ${N} 段：没有多出图片、代码块、任务框、HTML 或嵌入；字母数字对不上的 ${lost} 段`);
}
{ // 附件地址
  for (const bad of ['../a.png', 'file/../../a.png', '/etc/passwd', '\\\\srv\\x\\a.png', '//srv/x/a.png', 'C:/a.png', 'C:\\a.png', 'c:a.png', 'file:///C:/a.png', 'file/a.png:流', 'file\\a.png', '%2e%2e/a.png', '..%2fa.png', '%252e%252e%252fa.png', 'file/%5c..%5ca.png', 'C%3A/a.png', 'file/a.png%3Ax', 'a\0.png', 'a%00.png', 'data:image/png;base64,AA', 'blob:x', 'file/con.png', 'file/a.png.', './../a.png', 'file/./a.png', 'file//a.png', '\\\\?\\C:\\a.png', '\\\\.\\pipe\\x']) assert.equal(resolveRef(bad).kind, 'unsafe', bad);
  assert.equal(unsafePath('file/../../a.png'), '上级目录', '写进笔记和报错里的原因'); // 末尾是点的规则也会拦下，但说的是另一个原因
  assert.deepEqual(resolveRef('./file/a%20b.png'), {kind: 'local', paths: ['file/a%20b.png', 'file/a b.png']}); assert.equal(resolveRef('https://e.com/a.png').kind, 'remote'); assert.equal(unsafePath('file/2023-01-01/101/图片.png'), '');
  assert.equal(attachmentPath('ab'.repeat(32), 'x/a.PNG'), '想法/flomo/附件/abababababababababab.png'); for (const [f, e] of [['a.md', '.md.bin'], ['a.html', '.html.bin'], ['a', '.bin'], ['a.js', '.js.bin']]) assert(attachmentPath('ab'.repeat(32), f).endsWith('ab' + e), f);
  console.log('✓ 附件地址：上级目录、绝对路径、盘符、网络路径、file:、编码、反斜杠、备用数据流都不读');
}
{ // 压缩包
  const open = (buf, limits) => { const read = (at, n) => buf.subarray(at, at + n); return readZip(buf.length, read, limits).map(e => { const at = dataAt(e, read), raw = read(at, e.packed), data = e.method ? inflateRawSync(raw, {maxOutputLength: e.size}) : raw; assert.equal(crc32(data), e.crc); return [e.name, data.toString()]; }); };
  const ok = [{name: '虚构的笔记.html', data: '正文'.repeat(50)}, {name: 'file/', data: ''}, {name: 'file/录音.m4a', data: 'x', store: true}, {name: '__MACOSX/._a', data: 'x'}];
  assert.deepEqual(open(makeZip(ok)).map(x => x[0]), ['虚构的笔记.html', 'file/录音.m4a']); assert.equal(open(makeZip(ok))[0][1], '正文'.repeat(50));
  // 没有 UTF-8 标志：UTF-8 字节、GBK 字节、Unicode Path 扩展字段
  assert.equal(open(makeZip([{name: '中文.html', data: 'x', utf8: false}]))[0][0], '中文.html'); assert.equal(open(makeZip([{name: Buffer.from([0xD6, 0xD0, 0xCE, 0xC4, 0x2E, 0x68]), data: 'x', utf8: false}]))[0][0], '中文.h');
  assert.equal(open(makeZip([{name: Buffer.from([0xD6, 0xD0, 0x2E, 0x68]), unicode: '真名.h', data: 'x', utf8: false}]))[0][0], '真名.h');
  const bad = {上级目录: [{name: '../a', data: 'x'}], 中间的上级目录: [{name: 'a/../../b', data: 'x'}], 绝对路径: [{name: '/a', data: 'x'}], 盘符: [{name: 'C:/a', data: 'x'}], 反斜杠: [{name: 'a\\b', data: 'x'}], 网络路径: [{name: '//srv/a', data: 'x'}], 备用数据流: [{name: 'a.png:b', data: 'x'}], 保留名: [{name: 'NUL.txt', data: 'x'}], 重名: [{name: 'A.png', data: 'x'}, {name: 'a.png', data: 'y'}], 符号链接: [{name: 'l', data: '/etc', mode: 0xA1FF}], 加密: [{name: 'a', data: 'x', flags: 1}], 压缩方式: [{name: 'a', data: 'x', method: 14}], 名字不一致: [{name: 'a', data: 'x', local: 'b'}]};
  for (const [why, list] of Object.entries(bad)) assert.throws(() => open(makeZip(list)), /压缩包不能用/, why);
  assert.throws(() => open(makeZip(ok), {entries: 3, total: 1e9}), /条目太多/); assert.throws(() => open(makeZip(ok), {entries: 9, total: 100}), /解压后太大/);
  assert.throws(() => open(makeZip([{name: 'a', data: 'x'.repeat(1000), claim: 10}]))); // 目录里写小、实际解出来更大：解压时按上限截住
  const full = makeZip(ok); assert.throws(() => open(full.subarray(0, full.length - 30)), /找不到目录/); assert.throws(() => open(makeZip([{name: 'a', data: 'x'}, {name: 'b', data: 'x', overlap: true}])), /重叠/); assert.equal(deflateRawSync('x').length > 0, true);
  // 本地头谎报扩展字段的长度，让两个文件共用一段数据；Windows 的链接标记
  assert.throws(() => open(makeZip([{name: 'a', data: '同一段', store: true, skew: 9 + 31}, {name: 'b', data: '同一段', store: true}])), /重叠/);
  for (const by of [0, 10, 14]) { assert.throws(() => open(makeZip([{name: 'l', data: 'x', by, attrs: 0x420}])), /符号链接/, String(by)); assert.deepEqual(open(makeZip([{name: 'a', data: 'x', by, attrs: 0x2020}, {name: 'd/', data: '', by, attrs: 0x10}])), [['a', 'x']]); }
  // 正常的压缩包：两边的扩展字段不一样长、原样和压缩混着放
  assert.deepEqual(open(makeZip([{name: 'a', data: '甲', pad: 28}, {name: 'b', data: '乙', store: true, pad: 9}, {name: 'c', data: '', store: true}, {name: 'd', data: '同一段', pad: 0}, {name: 'e', data: '同一段', pad: 36}])).map(x => x[1]), ['甲', '乙', '', '同一段', '同一段']);
  console.log('✓ 压缩包：中文名、限额、路径穿越、符号链接、加密、重名、重叠、谎报大小；正常的包照常能读');
}
assert.equal(firstSentence(one('<p>#标签 他说：“你好。”然后</p>').body), '他说：“你好');
