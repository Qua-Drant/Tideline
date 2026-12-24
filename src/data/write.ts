// 今日页的写入。每个动作只改一个文件里的一处；写完由索引从来源的改动通知里更新，页面再重画。
// writer 由视图给：Obsidian 里是 source-obsidian.ts 的 obsidianWriter，测试工具里是内存。
import {FOLDERS} from './index.ts';
import {keepEol} from './frontmatter.ts';
import {createSafeWrite} from './safe-write.ts';
import type {Clock, Writer} from './types.ts';

const dayPath = (date: string) => `${FOLDERS.journal}/${date}.md`;
const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const stripCtrl = (s: string) => Array.from(s, ch => { const c = ch.charCodeAt(0); return c < 0x20 || c === 0x7f ? ' ' : ch; }).join('');
const cleanEffortName = (raw: string) => stripCtrl(String(raw ?? '')).replace(/\s+/g, ' ').trim().slice(0, 80);
const setOwn = (obj: Record<string, unknown>, key: string, val: unknown) => {
  if (key === '__proto__') Object.defineProperty(obj, key, {value: val, writable: true, enumerable: true, configurable: true});
  else obj[key] = val;
};

export function todayActions(writer: Writer, clock: () => Clock){
  const safe = createSafeWrite(writer); let tried: {text: string; path: string; written?: true}[] = []; // tried：随手记框里现在这一句写过、没写成的那几次；written 是出错以后才知道其实写全了
  const renewJournal = () => { tried = []; safe.disown(); };
  // 按文件路径串行排队，防快速连点 +0.5h 与撤销交错覆写同一篇日记
  const queues = new Map<string, Promise<unknown>>();
  function enqueue<T>(path: string, run: () => Promise<T>): Promise<T>{
    const prev = queues.get(path) || Promise.resolve();
    const next = prev.catch(() => undefined).then(run);
    queues.set(path, next);
    const cleanup = () => { if (queues.get(path) === next) queues.delete(path); };
    next.then(cleanup, cleanup);
    return next;
  }
  return {
    // 完成 / 重新打开任务不在这里：和任务页共用 data/complete.ts，经 view.toggleTask 走 persist.ts 写回（P1-2）
    async chooseFocus(task: {path: string}){
      let before: unknown;
      await enqueue(task.path, () => writer.frontmatter(task.path, fm => { before = fm.focus; fm.focus = 1; }));
      return () => enqueue(task.path, () => writer.frontmatter(task.path, fm => {
        if (fm.focus !== 1) return;
        if (before === undefined) delete fm.focus;
        else fm.focus = before;
      }));
    },
    // 习惯三态：没记 → 完成 → 没完成 → 没记（和原型一样点一下换一态）
    async cycleHabit(id: string){
      const p = dayPath(clock().date);
      await enqueue(p, () => writer.frontmatter(p, fm => { fm.habits ??= {}; const habits = fm.habits as Record<string, unknown>, v = habits[id]; if (v === undefined || v === null) habits[id] = true; else if (v === true) habits[id] = false; else delete habits[id]; }, '---\n---\n'));
    },
    async score(id: string, value: unknown){
      const p = dayPath(clock().date);
      await enqueue(p, () => writer.frontmatter(p, fm => { fm.scores ??= {}; (fm.scores as Record<string, unknown>)[id] = value; }, '---\n---\n'));
    },
    // 今日投入：写入指定日期日记属性块 effort.<名称> = 小时（0 则移除该键，空表删 effort），返回绑定操作当日的并发安全撤销函数
    async setEffort(date: string, rawName: string, rawHours: number){
      const name = cleanEffortName(rawName);
      if (!name) throw new Error('请输入投入的项目或事项名称');
      if (typeof rawHours !== 'number' || !Number.isFinite(rawHours) || rawHours < 0 || rawHours > 24) throw new Error('投入时长须在 0 到 24 小时之间');
      const hours = Math.round(rawHours * 100) / 100, targetPath = dayPath(date);
      let had = false, before: unknown, noop = false;
      await enqueue(targetPath, async () => {
        if (hours === 0 && writer.exists && !writer.exists(targetPath)) { noop = true; return; }
        await writer.frontmatter(targetPath, fm => {
          if (fm.effort !== undefined && !isPlainObject(fm.effort)) throw new Error('今天日记的 effort 字段不是键值表，为免覆盖未写入');
          if (hours === 0 && !fm.effort) { noop = true; return; }
          const effort = (fm.effort ??= {}) as Record<string, unknown>;
          had = Object.prototype.hasOwnProperty.call(effort, name);
          before = had ? effort[name] : undefined;
          if (hours === 0) delete effort[name];
          else setOwn(effort, name, hours);
          if (!Object.keys(effort).length) delete fm.effort;
        }, '---\n---\n');
      });
      return () => enqueue(targetPath, async () => {
        if (noop || (writer.exists && !writer.exists(targetPath))) return;
        await writer.frontmatter(targetPath, fm => {
          if (fm.effort !== undefined && !isPlainObject(fm.effort)) return;
          const effort: Record<string, unknown> = fm.effort || {};
          const present = Object.prototype.hasOwnProperty.call(effort, name);
          const unchanged = hours === 0 ? !present : (present && typeof effort[name] === 'number' && effort[name] === hours);
          if (!unchanged) return;
          if (!had || before === undefined) delete effort[name];
          // 归零的是最后一项时 effort 块已被删掉：先把块挂回 fm 再写回原值（上面的守卫已排除被改成坏类型的 effort）
          else setOwn((fm.effort ??= effort) as Record<string, unknown>, name, before);
          if (fm.effort && !Object.keys(effort).length) delete fm.effort;
        });
      });
    },
    /** 可能只写了一半、又说不准的日记，要告诉使用者（safe-write.ts） */
    doubts: (said = false): string[] => safe.doubts(said),
    /** 随手记的框里字动过了：前几次不再算同一句，以后同一句照样写 */
    renewJournal,
    // 随手记：追加到当天日记“## 随手记”的最后一行（没有这一节就在文末加上）。报了错就等于没写，框里的字没动过再写一次不会有两行。返回要告诉使用者去看一眼的日记
    async addJournal(text: string): Promise<string[]>{
      const {date, time} = clock(), p = dayPath(date), line = `- ${time} ${text.replace(/\n+/g, ' ').trim()}`;
      return enqueue(p, async () => {
        if (tried.some(x => x.text !== text)) renewJournal();
        for (const path of safe.left()) await safe.mend(path).catch(() => undefined);
        const again = tried.find(x => x.written), e = again ?? {text, path: p}; // 上次其实写全了：同一句不再写一遍
        if (!again) { tried.push(e); await safe.body(p, text0 => keepEol(text0, append), '---\n---\n', () => { e.written = true; }); }
        const doubts = [...new Set([...safe.doubts(true), ...tried.filter(x => x.written && x !== e).map(x => x.path)])]; renewJournal(); return doubts;
      });
      function append(s: string): string{
        const lines = s.split('\n'), at = lines.findIndex(l => /^##\s+随手记\s*$/.test(l));
        if (at < 0) return s.replace(/\n*$/, '') + (s.trim() ? '\n\n' : '') + '## 随手记\n' + line + '\n';
        let end = at + 1; while (end < lines.length && !/^#{1,6}\s/.test(lines[end])) end++;
        let last = end; while (last > at + 1 && !lines[last - 1].trim()) last--;
        lines.splice(last, 0, line); return lines.join('\n');
      }
    },
  };
}
