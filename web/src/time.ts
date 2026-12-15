// 时间显示与互转辅助函数。
// 所有日期展示按本地时区处理；datetime-local 值与 ISO 字符串的互转遵循本文件约定。

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 判断给定 ISO 字符串是否能解析为有效日期。 */
function isValid(d: Date): boolean {
  return !Number.isNaN(d.getTime());
}

/** 判断 ISO 字符串（不含日期）是否落在「今天」本地日范围内。 */
function isSameLocalDay(d: Date, ref: Date): boolean {
  return (
    d.getFullYear() === ref.getFullYear() &&
    d.getMonth() === ref.getMonth() &&
    d.getDate() === ref.getDate()
  );
}

/**
 * 展示用时间：今天显示「今天 HH:mm」，明天显示「明天 HH:mm」，
 * 其余显示「M月d日 HH:mm」。无日期返回空字符串。
 */
export function formatDisplayTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!isValid(d)) return '';
  const now = new Date();
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (isSameLocalDay(d, now)) return `今天 ${hm}`;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (isSameLocalDay(d, tomorrow)) return `明天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

/** 仅用于归档分组头：显示「M月d日」。 */
export function formatMonthDay(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!isValid(d)) return '';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 仅显示时间 HH:mm（用于看板徽标等紧凑场景）。 */
export function formatTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!isValid(d)) return '';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * ISO → datetime-local 值（'YYYY-MM-DDTHH:mm'）。
 * 按本地时区取 getFullYear/getMonth 等字段拼接。
 */
export function isoToLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!isValid(d)) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(
    d.getHours(),
  )}:${pad2(d.getMinutes())}`;
}

/**
 * datetime-local 值（'YYYY-MM-DDTHH:mm'）→ ISO 字符串。
 * 空值返回 null。
 */
export function localInputToIso(local: string): string | null {
  const trimmed = local.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  if (!isValid(d)) return null;
  return d.toISOString();
}

/** Date → datetime-local 值，用于快捷提醒按钮填充。 */
export function dateToLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(
    d.getHours(),
  )}:${pad2(d.getMinutes())}`;
}

/** 判断未完成任务是否已逾期。 */
export function isOverdue(dueAt: string | null): boolean {
  if (!dueAt) return false;
  const d = new Date(dueAt);
  return isValid(d) && d.getTime() < Date.now();
}

/** 每日计划区间展示：M月d日 HH:mm-HH:mm */
export function formatPlanRange(t: {
  planDate: string | null;
  planStart: number | null;
  planEnd: number | null;
}): string {
  if (!t.planDate || typeof t.planStart !== 'number' || typeof t.planEnd !== 'number') {
    return '';
  }
  const hm = (m: number) => `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
  return `${Number(t.planDate.slice(5, 7))}月${Number(t.planDate.slice(8, 10))}日 ${hm(t.planStart)}-${hm(t.planEnd)}`;
}

/** 判断截止时间是否属于今天（非逾期，用于列表分组）。 */
export function isToday(dueAt: string | null): boolean {
  if (!dueAt) return false;
  const d = new Date(dueAt);
  return isValid(d) && isSameLocalDay(d, new Date());
}

// ---------- 循环任务 ----------

export function lastDayOfMonth(y: number, m: number): number {
  return new Date(y, m + 1, 0).getDate();
}

/** 任务级周期规则（1.5.4）：weekly 用 weekday，monthly 用 day，quarterly 用 month+day */
export interface RepeatSpec {
  weekday?: number | null;
  day?: number | null;
  month?: number | null;
}

/** 循环规则匹配：anchorDate 为基准日（计划块循环），dateStr 是否命中
 *  （monthly/quarterly 的日按目标月最后一天截断）；传 spec 时按显式规则匹配 */
export function matchesRepeat(
  anchorDate: string | null,
  repeat: string,
  dateStr: string,
  spec?: RepeatSpec,
): boolean {
  if (repeat === 'none') return false;
  const d = new Date(dateStr + 'T00:00:00');
  if (!isValid(d)) return false;

  if (spec) {
    const day =
      typeof spec.day === 'number' ? Math.min(spec.day, lastDayOfMonth(d.getFullYear(), d.getMonth())) : null;
    switch (repeat) {
      case 'daily':
        return true;
      case 'weekly':
        return typeof spec.weekday === 'number' && d.getDay() === spec.weekday;
      case 'monthly':
        return day != null && d.getDate() === day;
      case 'quarterly':
        return (
          typeof spec.month === 'number' &&
          d.getMonth() % 3 === (spec.month - 1) % 3 &&
          day != null &&
          d.getDate() === day
        );
      default:
        return false;
    }
  }

  if (!anchorDate) return false;
  const a = new Date(anchorDate + 'T00:00:00');
  if (!isValid(a)) return false;
  if (d.getTime() < a.getTime()) return false;
  const day = Math.min(a.getDate(), lastDayOfMonth(d.getFullYear(), d.getMonth()));
  switch (repeat) {
    case 'daily':
      return true;
    case 'weekly':
      return d.getDay() === a.getDay();
    case 'monthly':
      return d.getDate() === day;
    case 'quarterly':
      return d.getMonth() % 3 === a.getMonth() % 3 && d.getDate() === day;
    default:
      return false;
  }
}

/** 星期中文（0=周日） */
export const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 把任务对象转成周期匹配用的 spec（无显式规则时返回 undefined，走基准日逻辑） */
export function repeatSpecOf(task: {
  repeatWeekday?: number | null;
  repeatDay?: number | null;
  repeatMonth?: number | null;
}): RepeatSpec | undefined {
  if (
    task.repeatWeekday == null &&
    task.repeatDay == null &&
    task.repeatMonth == null
  ) {
    return undefined;
  }
  return {
    weekday: task.repeatWeekday ?? null,
    day: task.repeatDay ?? null,
    month: task.repeatMonth ?? null,
  };
}

/** 周期规则的中文标签，如「每周四」「每月 15 日」「每季度 1 月 5 日」「每天」 */
export function repeatRuleLabel(
  repeat: string,
  spec?: RepeatSpec,
): string {
  if (!repeat || repeat === 'none') return '';
  switch (repeat) {
    case 'daily':
      return '每天';
    case 'weekly':
      return typeof spec?.weekday === 'number' ? `每${WEEKDAY_LABELS[spec.weekday]}` : '每周';
    case 'monthly':
      return typeof spec?.day === 'number' ? `每月 ${spec.day} 日` : '每月';
    case 'quarterly':
      return typeof spec?.day === 'number'
        ? `每季度 ${spec.month ?? ''} 月 ${spec.day} 日`.replace('  ', ' ')
        : '每季度';
    default:
      return '';
  }
}

/** 循环类型中文标签（none 返回空串） */
export function repeatLabel(repeat: string): string {
  switch (repeat) {
    case 'daily':
      return '每天';
    case 'weekly':
      return '每周';
    case 'monthly':
      return '每月';
    case 'quarterly':
      return '每季度';
    default:
      return '';
  }
}

// ---------- 番茄工作法 ----------

/** 番茄倒计时显示 mm:ss（不足 1 秒按 0） */
export function fmtCountdown(remainMs: number): string {
  const s = Math.max(0, Math.floor(remainMs / 1000));
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

/** 任务番茄统计：完成数 / 中断数 / 最近一次打断原因 */
export function pomodoroStats(
  pomodoros: { status: string; reason?: string | null }[] | undefined,
): { done: number; interrupted: number; lastReason: string | null } {
  let done = 0;
  let interrupted = 0;
  let lastReason: string | null = null;
  for (const p of pomodoros || []) {
    if (p.status === 'completed') done += 1;
    else if (p.status === 'interrupted') {
      interrupted += 1;
      if (p.reason) lastReason = p.reason;
    }
  }
  return { done, interrupted, lastReason };
}
