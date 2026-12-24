// 属性块（frontmatter）与正文的切分，读取侧（index.ts）和写回侧（persist.ts、write.ts、capture.js）共用。
// - 认 LF 与 CRLF 两种换行；
// - 空属性块 `---\n---\n` 直接结束，不会把正文里的 `---` 分隔线当成属性块的结尾；
// - 写回时用 keepEol：先把正文统一成 LF 处理，再按文件原来的换行风格写回，属性块原样保留。

/** 使用者手写的值（属性块、代理传来的参数）按 JS 的 String() 转成文字。值的类型不可信，所以参数是 unknown；
 *  对象照旧变成 "[object Object]"（与原来直接写 String(…) 完全相同，规范收尾批只是把它集中到这里） */
export const looseString = (v: unknown): string => String(v);

// 开头的 `---` 行，接着要么紧跟着结尾的 `---` 行（空属性块），要么是任意内容再接一行 `---`
const FM = /^---[ \t]*\r?\n(?:---|[\s\S]*?\r?\n---)[ \t]*(?:\r?\n|$)/;

// → {fm: 属性块原文（含结尾换行，没有就是 ''）, body: 正文原文}
export function splitFm(text: string | null | undefined): {fm: string; body: string}{
  const s = String(text ?? ''), m = FM.exec(s), fm = m ? m[0] : '';
  return {fm, body: s.slice(fm.length)};
}

// 新笔记的全文：属性块按 Obsidian 的写法（列表一行一项，日期时间不加引号，认不准的文字加双引号），一次写成，不会留下只有属性或只有正文的半份
const scalar = (v: unknown): string => typeof v !== 'string' ? JSON.stringify(v) : /^(?:\p{L}[\p{L}\p{N}_/-]*|\d{4}-\d\d-\d\d(?: \d\d:\d\d(?::\d\d)?)?)$/u.test(v) && !/^(?:true|false|null|yes|no|on|off|y|n)$/i.test(v) ? v : JSON.stringify(v);
export const newNote = (fm: Record<string, unknown>, body: string): string => `---\n${Object.entries(fm).map(([k, v]) => k + ':' + (Array.isArray(v) ? v.map(x => '\n  - ' + scalar(x)).join('') : ' ' + scalar(v)) + '\n').join('')}---\n${body.replace(/\r\n/g, '\n').replace(/\n*$/, body ? '\n' : '')}`;

// 只要正文（换行统一成 LF），读取侧用
export const bodyOf = (text: string | null | undefined): string => splitFm(text).body.replace(/\r\n/g, '\n');

// 文件用 CRLF 就先转成 LF 交给 fn，结果再转回 CRLF；fn 只需要处理 LF
export function keepEol(text: string | null | undefined, fn: (s: string) => string): string{
  const s = String(text ?? '');
  if (!s.includes('\r\n')) return fn(s);
  return fn(s.replace(/\r\n/g, '\n')).replace(/\r?\n/g, '\r\n');
}
