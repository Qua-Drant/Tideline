// 纯日期计算（YYYY-MM-DD，按 UTC 中午避免本机时区与夏令时漂移）：原型宿主 host.ts 与数据层 model.ts 共用。
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** 新想法的 created：日期加时刻，知道秒时带上秒 */
export const stampOf = (c: {date: string; time: string; seconds?: string}): string => `${c.date} ${c.time}${c.seconds ? ':' + c.seconds : ''}`;

/** 本周一（YYYY-MM-DD） */
export function weekStart(date: string): string{
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return iso(d);
}

/** 本周日（YYYY-MM-DD） */
export function weekEnd(date: string): string{
  const d = new Date(weekStart(date) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + 6);
  return iso(d);
}

/** 本月最后一天（YYYY-MM-DD） */
export function monthEnd(date: string): string{
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return iso(d);
}
