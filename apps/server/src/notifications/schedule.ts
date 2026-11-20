import { DateTime } from "luxon";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { sendToUser } from "../bot/bot.js";
import { listLocalTasks } from "../tasks/model.js";
import { listEvents } from "../google/calendar.js";
import { isGoogleConnected } from "../google/auth.js";
import { locale, t } from "../i18n.js";

// Надёжный планировщик уведомлений (этап 4, ТЗ §13). Каждое уведомление —
// строка в notifications с идемпотентным ключом: рестарт не создаёт дубли,
// отправка помечается ДО фактической посылки (mark-before-send), слишком
// старые «должные» уведомления не отправляются ретро-штормом, а помечаются
// пропущенными. Несколько уведомлений одной минуты уходят одним сообщением (§7).

export type NotificationKind =
  | "reminder"
  | "pre_reminder"
  | "overdue"
  | "evening"
  | "weekly"
  | "sync_error";

export interface NotificationPayload {
  /** Строка для группируемых видов (reminder/pre_reminder/overdue). */
  line?: string;
  taskId?: number;
  reminderId?: number;
  /** Приоритетное исключение: тихие часы не переносят такое уведомление. */
  urgent?: boolean;
}

export type NotificationRow = typeof schema.notifications.$inferSelect;

export function parsePayload(row: NotificationRow): NotificationPayload {
  try {
    return JSON.parse(row.payload) as NotificationPayload;
  } catch {
    return {};
  }
}

/** Попадает ли момент в окно тихих часов (окно может переходить через полночь). */
export function inQuietHours(at: DateTime, fromHHmm: string, toHHmm: string): boolean {
  if (!fromHHmm || !toHHmm) return false;
  const [fh, fm] = fromHHmm.split(":").map(Number);
  const [th, tm] = toHHmm.split(":").map(Number);
  const minutes = at.hour * 60 + at.minute;
  const from = (fh ?? 0) * 60 + (fm ?? 0);
  const to = (th ?? 0) * 60 + (tm ?? 0);
  if (from === to) return false;
  if (from < to) return minutes >= from && minutes < to;
  return minutes >= from || minutes < to;
}

/** Конец окна тихих часов, содержащего момент `at` (null — окно выключено,
 * момент вне окна или уведомление приоритетное). */
export function quietShift(
  at: DateTime,
  fromHHmm: string,
  toHHmm: string,
  urgent = false,
): DateTime | null {
  if (urgent || !inQuietHours(at, fromHHmm, toHHmm)) return null;
  const [th, tm] = toHHmm.split(":").map(Number);
  const endToday = at.startOf("day").set({ hour: th ?? 8, minute: tm ?? 0 });
  const [fh] = fromHHmm.split(":").map(Number);
  const crossesMidnight = (fh ?? 0) > (th ?? 0);
  if (crossesMidnight) {
    // «at» внутри окна через полночь: если мы ещё до конца (утро) — конец
    // сегодня, если уже после начала (вечер) — конец завтра.
    return at.hour * 60 + at.minute < (th ?? 0) * 60 + (tm ?? 0)
      ? endToday
      : endToday.plus({ days: 1 });
  }
  return endToday;
}

/** Ставит уведомление в очередь. Повторный вызов с тем же ключом — no-op. */
export function scheduleNotification(input: {
  kind: NotificationKind;
  idempotencyKey: string;
  scheduledAt: string;
  payload?: NotificationPayload;
}): { scheduled: boolean; scheduledAt: string } {
  // Люкс различает DateTime<true|false>; внутри функции общий тип.
  const at = DateTime.fromISO(input.scheduledAt, { zone: config.TIMEZONE }) as DateTime<boolean>;
  let final: DateTime<boolean> = at.isValid ? at : (DateTime.now().setZone(config.TIMEZONE) as DateTime<boolean>);
  // Тихие часы: двигают точечные уведомления (reminder/pre_reminder/overdue),
  // но не слоты вечер/недельный — их время выбирает сам пользователь, и не
  // приоритетные исключения (urgent).
  if (input.kind === "reminder" || input.kind === "pre_reminder" || input.kind === "overdue") {
    final = quietShift(final, config.QUIET_FROM, config.QUIET_TO, input.payload?.urgent) ?? final;
  }
  const res = db
    .insert(schema.notifications)
    .values({
      idempotencyKey: input.idempotencyKey,
      kind: input.kind,
      payload: JSON.stringify(input.payload ?? {}),
      scheduledAt: final.toISO()!,
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing({ target: schema.notifications.idempotencyKey })
    .run();
  return { scheduled: res.changes > 0, scheduledAt: final.toISO()! };
}

const atTimeOn = (day: DateTime, hhmm: string): DateTime => {
  const [h, m] = hhmm.split(":").map(Number);
  return day.startOf("day").set({ hour: h ?? 0, minute: m ?? 0 });
};

/**
 * Ежедневные и недельные слоты: вечерний обзор и недельный отчёт. Один вызов
 * в тик; идемпотентные ключи по дате не дают дублей после рестартов.
 */
export function maybeScheduleDailySlots(nowDT: DateTime): void {
  const today = nowDT.toISODate()!;
  if (config.EVENING_TIME) {
    scheduleNotification({
      kind: "evening",
      idempotencyKey: `evening:${today}`,
      scheduledAt: atTimeOn(nowDT, config.EVENING_TIME).toISO()!,
    });
  }
  const weeklyDay = Number(config.WEEKLY_DAY);
  if (weeklyDay >= 1 && weeklyDay <= 7 && nowDT.weekday === weeklyDay) {
    scheduleNotification({
      kind: "weekly",
      idempotencyKey: `weekly:${today}`,
      scheduledAt: atTimeOn(nowDT, config.BRIEFING_TIME || "07:30").toISO()!,
    });
  }
}

/** Просрочки: по одному группируемому уведомлению на задачу в день, в час сводки. */
export function maybeScheduleOverdue(nowDT: DateTime): void {
  const today = nowDT.toISODate()!;
  const overdue = listLocalTasks({ includeCompleted: false }).filter(
    (task) => task.dueDate && task.dueDate < today,
  );
  const at = atTimeOn(nowDT, config.BRIEFING_TIME || "07:30");
  for (const task of overdue) {
    scheduleNotification({
      kind: "overdue",
      idempotencyKey: `overdue:${today}:${task.id}`,
      scheduledAt: at.toISO()!,
      payload: {
        taskId: task.id,
        line: t("overdueLine", { title: task.title, date: task.dueDate ?? "" }),
      },
    });
  }
}

/** Ошибки синхронизации: не чаще раза в час, одним сообщением. */
export function maybeScheduleSyncError(failedCount: number, errors: string[]): void {
  if (failedCount <= 0) return;
  const hour = DateTime.now().setZone(config.TIMEZONE).toFormat("yyyy-MM-dd-HH");
  scheduleNotification({
    kind: "sync_error",
    idempotencyKey: `syncerr:${hour}`,
    scheduledAt: new Date().toISOString(),
    payload: { line: t("syncErrorNotify", { count: failedCount, sample: errors[0] ?? "" }) },
  });
}

// ── Содержимое длинных уведомлений (строится в момент отправки) ──────────

/** Вечерний обзор: завтрашний день + незавершённое на сегодня. */
export async function buildEveningMessage(nowDT: DateTime): Promise<string> {
  const tomorrow = nowDT.plus({ days: 1 });
  const fmt = (iso: string) => DateTime.fromISO(iso).setZone(config.TIMEZONE).toFormat("HH:mm");
  const lines: string[] = [
    t("eveningHeader", {
      date: tomorrow.setLocale(locale()).toFormat(t("briefingDateFormat")),
    }),
  ];

  if (isGoogleConnected()) {
    try {
      const events = await listEvents(tomorrow.startOf("day").toISO()!, tomorrow.endOf("day").toISO()!);
      lines.push("", t("eveningTomorrow"));
      lines.push(
        events.length
          ? events.map((e) => `  ${fmt(e.start)}–${fmt(e.end)}  ${e.title}`).join("\n")
          : t("eveningNothing"),
      );
    } catch {
      // календарь недоступен — вечерний обзор всё равно уходит
    }
  }

  const tomorrowISO = tomorrow.toISODate()!;
  const tasks = listLocalTasks({ includeCompleted: false });
  const forTomorrow = tasks.filter((task) => task.dueDate === tomorrowISO || !task.dueDate);
  if (forTomorrow.length) {
    lines.push("", t("eveningTasks"));
    lines.push(forTomorrow.map((task) => `  • ${task.title}${task.dueDate ? "" : t("noTimeMark")}`).join("\n"));
  }
  return lines.join("\n");
}

/** Недельный отчёт: выполненные задачи из БД + часы по событиям. */
export async function buildWeeklyReport(nowDT: DateTime): Promise<string> {
  const start = nowDT.startOf("week");
  const end = nowDT.endOf("week");
  const doneTasks = db
    .select()
    .from(schema.tasks)
    .all()
    .filter(
      (task) =>
        task.status === "completed" &&
        task.completedAt &&
        DateTime.fromISO(task.completedAt).setZone(config.TIMEZONE) >= start &&
        DateTime.fromISO(task.completedAt).setZone(config.TIMEZONE) <= end,
    ).length;

  let hoursLine = "";
  if (isGoogleConnected()) {
    try {
      const events = await listEvents(start.toISO()!, end.toISO()!);
      const minutes = events.reduce(
        (sum, e) => sum + Math.max(0, DateTime.fromISO(e.end).diff(DateTime.fromISO(e.start), "minutes").minutes),
        0,
      );
      hoursLine = t("weeklyHours", { hours: Math.round((minutes / 60) * 10) / 10 });
    } catch {
      // без календаря отчёт всё равно уходит
    }
  }
  return [
    t("weeklyHeader", { from: start.toISODate() ?? "", to: end.toISODate() ?? "" }),
    t("weeklyDone", { count: doneTasks }),
    hoursLine,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Отправка по умолчанию — в Telegram пользователю. */
export const defaultSend = sendToUser;
