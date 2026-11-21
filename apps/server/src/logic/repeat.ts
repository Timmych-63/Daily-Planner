import { DateTime } from "luxon";

// Детерминированный движок повторений (этап 4, ТЗ §8). Чистые функции без БД
// и без LLM: по виду правила и дате текущего экземпляра вычисляется дата
// следующего. Границы серии (until/количество) проверяются здесь же;
// граница «не раньше fromDate» применяется при создании первого экземпляра
// (см. tasks/recurring.ts).
//
// «31 число» в коротких месяцах → последнее число месяца: день-якорь первого
// экземпляра хранится в params.anchorDay, поэтому цепочка 31.01 → 28.02 →
// 31.03 не «застревает» на 28-м.

export const REPEAT_KINDS = [
  "daily",
  "weekdays",
  "weekends",
  "by_days",
  "every_n_days",
  "weekly",
  "biweekly",
  "monthly",
  "yearly",
  "after_completion",
] as const;

export type RepeatKind = (typeof REPEAT_KINDS)[number];

export interface RepeatParams {
  /** for by_days: ["MO","TU","WE","TH","FR","SA","SU"] */
  days?: string[];
  /** for every_n_days and after_completion: interval in days (min 1) */
  n?: number;
  /** the series starts no earlier than this date (YYYY-MM-DD) */
  fromDate?: string;
  /** the series ends no later than this date (YYYY-MM-DD) */
  untilDate?: string;
  /** maximum number of instances in the series */
  count?: number;
  /** for monthly: day-of-month of the first instance (keeps "31st" alive) */
  anchorDay?: number;
  /** for yearly: month of the first instance (1–12) */
  anchorMonth?: number;
}

const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

export function isValidRepeatKind(kind: string): kind is RepeatKind {
  return (REPEAT_KINDS as readonly string[]).includes(kind);
}

export function isValidRepeatParams(kind: RepeatKind, params: RepeatParams): boolean {
  if (kind === "by_days") {
    const days = params.days ?? [];
    return days.length > 0 && days.every((d) => (WEEKDAY_CODES as readonly string[]).includes(d));
  }
  if (kind === "every_n_days" || kind === "after_completion") {
    return (params.n ?? 1) >= 1;
  }
  return true;
}

/** Человекочитаемое описание правила (для карточек и кнопки «Подробнее»). */
export function describeRepeat(kind: RepeatKind, params: RepeatParams, locale = "es"): string {
  const es = locale !== "en";
  switch (kind) {
    case "daily":
      return es ? "каждый день" : "every day";
    case "weekdays":
      return es ? "по будням" : "on weekdays";
    case "weekends":
      return es ? "по выходным" : "on weekends";
    case "by_days":
      return es
        ? `по дням: ${(params.days ?? []).join(", ")}`
        : `on: ${(params.days ?? []).join(", ")}`;
    case "every_n_days":
      return es ? `каждые ${params.n ?? 1} дн.` : `every ${params.n ?? 1} days`;
    case "weekly":
      return es ? "каждую неделю" : "weekly";
    case "biweekly":
      return es ? "каждые две недели" : "biweekly";
    case "monthly":
      return es ? "каждый месяц" : "monthly";
    case "yearly":
      return es ? "каждый год" : "yearly";
    case "after_completion":
      return es
        ? `через ${params.n ?? 1} дн. после выполнения`
        : `${params.n ?? 1} days after completion`;
  }
}

const dateOf = (iso: string): DateTime | null => {
  const dt = DateTime.fromISO(iso, { zone: "utc" });
  return dt.isValid && iso.length === 10 ? dt : null;
};

const step = (from: DateTime, days: number): DateTime => from.plus({ days });

const clampDay = (yearMonth: DateTime, day: number): DateTime =>
  yearMonth.set({ day: Math.min(day, yearMonth.daysInMonth ?? 28) });

/**
 * Следующий экземпляр серии строго после `fromISODate` (текущая дата
 * экземпляра, а для after_completion — дата выполнения).
 *
 * Возвращает null, когда серия закончилась: reached untilDate или лимит
 * count. `doneCount` — сколько экземпляров уже сгенерировано (включая
 * текущий).
 */
export function nextDue(
  kind: RepeatKind,
  params: RepeatParams,
  fromISODate: string,
  doneCount = 1,
): string | null {
  const from = dateOf(fromISODate);
  if (!from) return null;
  if (params.count !== undefined && doneCount >= params.count) return null;

  let candidate: DateTime;
  switch (kind) {
    case "daily":
      candidate = step(from, 1);
      break;
    case "weekdays":
    case "weekends":
    case "by_days": {
      const want = kind === "weekdays" ? [1, 2, 3, 4, 5] : kind === "weekends" ? [6, 7] : (params.days ?? []).map((d) => WEEKDAY_CODES.indexOf(d as (typeof WEEKDAY_CODES)[number]) + 1);
      if (!want.length) return null;
      let cur = step(from, 1);
      for (let i = 0; i < 14 && !want.includes(cur.weekday); i += 1) cur = step(cur, 1);
      candidate = cur;
      break;
    }
    case "every_n_days":
      candidate = step(from, Math.max(1, params.n ?? 1));
      break;
    case "weekly":
      candidate = step(from, 7);
      break;
    case "biweekly":
      candidate = step(from, 14);
      break;
    case "monthly": {
      const anchorDay = params.anchorDay ?? from.day;
      candidate = clampDay(from.plus({ months: 1 }).startOf("month"), anchorDay);
      break;
    }
    case "yearly": {
      const month = params.anchorMonth ?? from.month;
      const day = params.anchorDay ?? from.day;
      candidate = clampDay(from.plus({ years: 1 }).startOf("year").set({ month }), day);
      break;
    }
    case "after_completion":
      candidate = step(from, Math.max(1, params.n ?? 1));
      break;
  }

  if (params.untilDate) {
    const until = dateOf(params.untilDate);
    if (until && candidate > until) return null;
  }
  return candidate.toISODate();
}

/** Дата первого экземпляра серии: не раньше fromDate (граница создания). */
export function firstDue(
  kind: RepeatKind,
  params: RepeatParams,
  preferredISODate: string,
): string | null {
  const preferred = dateOf(preferredISODate);
  if (!preferred) return null;
  const fromDate = params.fromDate ? dateOf(params.fromDate) : null;
  const start = fromDate && fromDate > preferred ? fromDate : preferred;
  if (!params.untilDate) return start.toISODate();
  const until = dateOf(params.untilDate);
  if (until && start > until) return null;
  return start.toISODate();
}
