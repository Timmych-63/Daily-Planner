import { DateTime } from "luxon";
import { config } from "../config.js";

// Люксовые даты бывают «валидными» и «нет» (DateTime<true|false>) — внутри
// модуля работаем с общим типом, входы доверенные (ISO из своих полей).
type DT = DateTime<boolean>;

// Детерминированная логика пересечений (этап 3, ТЗ §7) — без LLM.
//
// Правила:
// - «точные совпадения времени разрешены»: две задачи/события с одинаковым
//   началом не считаются конфликтом, обе сохраняются;
// - предупреждение появляется только у элемента с ЗАДАННОЙ длительностью,
//   наложившегося на другое занятое время; элемент без длительности
//   (напоминание-точка) предупреждений не создаёт;
// - для предупреждённых элементов считаются альтернативные свободные слоты
//   того же дня (чистая функция поверх переданных событий).

export interface IntervalItem {
  /** 0-based позиция в проверяемом плане. */
  index: number;
  title: string;
  /** ISO 8601 — напоминание или due+время. */
  startISO: string;
  /** Длительность в минутах; 0/undefined = точка без длительности. */
  durationMin?: number;
}

export interface EventInterval {
  title: string;
  startISO: string;
  endISO: string;
}

export interface OverlapIssue {
  index: number;
  /** overlap — наложение; exact_match — разрешённое совпадение (не ошибка). */
  kind: "overlap" | "exact_match";
  /** С чем пересеклось: название события/задачи. */
  with: string;
  /** Свободные слоты того же дня (ISO начала), если длительность известна. */
  alternativeSlots: string[];
}

const intervalOf = (item: { startISO: string; durationMin?: number }): { start: DT; end: DT } => {
  const start = DateTime.fromISO(item.startISO, { zone: config.TIMEZONE });
  const end =
    item.durationMin && item.durationMin > 0
      ? start.plus({ minutes: item.durationMin })
      : start;
  return { start: start as DT, end: end as DT };
};

const overlaps = (
  a: { start: DateTime; end: DateTime },
  b: { start: DateTime; end: DateTime },
): boolean => a.start < b.end && b.start < a.end;

const exactMatch = (
  a: { start: DateTime; end: DateTime },
  b: { start: DateTime; end: DateTime },
): boolean => a.start.equals(b.start);

/**
 * Свободные слоты дня: окно 08:00–22:00 минус занятые интервалы (события и
 * задачи с длительностью). Чистая функция — данные переданы снаружи.
 */
export function freeSlotsFor(
  events: EventInterval[],
  day: string,
  minMinutes = 30,
  window = { from: "08:00", to: "22:00" },
): string[] {
  const base = DateTime.fromISO(day, { zone: config.TIMEZONE }).startOf("day");
  if (!base.isValid) return [];
  const [fh, fm] = window.from.split(":").map(Number);
  const [th, tm] = window.to.split(":").map(Number);
  const windowStart = base.set({ hour: fh ?? 8, minute: fm ?? 0 });
  const windowEnd = base.set({ hour: th ?? 22, minute: tm ?? 0 });

  const busy = events
    .map((e) => ({
      start: DateTime.fromISO(e.startISO, { zone: config.TIMEZONE }) as DT,
      end: DateTime.fromISO(e.endISO, { zone: config.TIMEZONE }) as DT,
    }))
    .filter((i) => i.end > windowStart && i.start < windowEnd)
    .sort((a, b) => a.start.toMillis() - b.start.toMillis());

  const slots: string[] = [];
  let cursor: DT = windowStart;
  for (const i of busy) {
    if (i.start > cursor) {
      const gap = i.start.diff(cursor, "minutes").minutes;
      if (gap >= minMinutes) slots.push(cursor.toISO()!);
    }
    if (i.end > cursor) cursor = i.end;
  }
  if (windowEnd > cursor) {
    const gap = windowEnd.diff(cursor, "minutes").minutes;
    if (gap >= minMinutes) slots.push(cursor.toISO()!);
  }
  return slots;
}

/**
 * Проверяет план задач/напоминаний против Calendar-событий и друг друга.
 * Возвращает только находки: разрешённые exact_match — тоже (для карточки),
 * совпадения без длительности молча разрешаются.
 */
export function findOverlaps(
  items: IntervalItem[],
  events: EventInterval[],
  day: string,
): OverlapIssue[] {
  const issues: OverlapIssue[] = [];
  const intervals = items.map(intervalOf);
  const eventIntervals = events.map((e) => ({
    title: e.title,
    ...intervalOf({ startISO: e.startISO, durationMin: DateTime.fromISO(e.endISO, { zone: config.TIMEZONE }).diff(DateTime.fromISO(e.startISO, { zone: config.TIMEZONE }), "minutes").minutes }),
  }));

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const own = intervals[i]!;
    const hasDuration = Boolean(item.durationMin && item.durationMin > 0);

    // Точное совпадение с другим элементом или событием — разрешено, обе живут.
    const exactWith =
      events.find((e) => exactMatch(own, intervalOf({ startISO: e.startISO, durationMin: 1 }))) ??
      undefined;
    // Паре задач достаточно одной записи exact_match — у более позднего
    // элемента (j < i), чтобы не дублировать запись на карточке.
    const exactIndex = intervals.findIndex((iv, j) => j < i && exactMatch(own, iv));
    if (exactWith || exactIndex >= 0) {
      issues.push({
        index: i,
        kind: "exact_match",
        with: exactWith?.title ?? items[exactIndex]!.title,
        alternativeSlots: [],
      });
      continue; // совпадение не проверяется дальше как наложение
    }

    if (!hasDuration) continue; // точка без длительности не создаёт предупреждений

    const againstEvent = eventIntervals.find((e) => overlaps(own, e));
    const againstItemIndex = intervals.findIndex(
      (iv, j) => j !== i && iv.end > iv.start && overlaps(own, iv),
    );
    const conflict: { title: string } | undefined =
      againstEvent ?? (againstItemIndex >= 0 ? { title: items[againstItemIndex]!.title } : undefined);
    if (conflict) {
      issues.push({
        index: i,
        kind: "overlap",
        with: conflict.title,
        alternativeSlots: freeSlotsFor(
          [...events, ...items.filter((_, j) => j !== i).map((it) => ({
            title: it.title,
            startISO: it.startISO,
            endISO: intervalOf(it).end.toISO()!,
          }))],
          DateTime.fromISO(item.startISO, { zone: config.TIMEZONE }).toISODate() ?? day,
          item.durationMin ?? 30,
        ).slice(0, 3),
      });
    }
  }
  return issues;
}
