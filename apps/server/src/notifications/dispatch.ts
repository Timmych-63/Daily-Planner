import { and, eq, isNull, lte } from "drizzle-orm";
import { DateTime } from "luxon";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { sendToUser } from "../bot/bot.js";
import { InlineKeyboard } from "grammy";
import { t } from "../i18n.js";
import { parsePayload, buildEveningMessage, buildWeeklyReport, type NotificationRow } from "./schedule.js";

// Диспетчер очереди уведомлений (этап 4). Один вызов в тик планировщика.
//
// Гарантии:
// - mark-before-send: `sent_at` ставится до фактической посылки — рестарт
//   после клейма не дублирует сообщение;
// - ретро-шторм: уведомления, чей срок ушёл дальше окна догоняющего, не
//   отправляются — помечаются как пропущенные;
// - группировка §7: несколько уведомлений одной минуты уходят одним сообщением;
// - лимит повторов: сбой отправки откатывает клейм максимум MAX_ATTEMPTS раз.

const CATCHUP_WINDOW_HOURS = 12;
const MAX_ATTEMPTS = 3;

/** Виды, которые группируются в одно сообщение внутри одной минуты. */
const GROUPABLE = new Set(["reminder", "pre_reminder", "overdue"]);

/** Клавиатура уведомления о задаче: ✅ Выполнено / ⏰ +15 мин / 📅 Перенести / ℹ️ Подробнее. */
export function taskNotificationKeyboard(taskId: number, reminderId?: number): InlineKeyboard {
  const kb = new InlineKeyboard();
  kb.text(t("btnTaskDone"), `ntask:done:${taskId}`);
  if (reminderId) kb.text(t("btnTaskSnooze"), `ntask:snooze:${reminderId}`);
  kb.text(t("btnTaskMove"), `ntask:move:${taskId}`).text(t("btnTaskInfo"), `ntask:info:${taskId}`);
  return kb;
}

export interface DispatchReport {
  sent: number; // фактических сообщений
  grouped: number; // уведомлений, склеенных в групповые сообщения
  missed: number; // ретро-шторм: не отправлены сознательно
  failed: number; // остались в очереди после сбоя отправки
}

interface SendOutcome {
  sent: number;
  failed: number;
  error?: Error;
}

async function sendGroupOrSingle(
  rows: NotificationRow[],
  send: (text: string, keyboard?: InlineKeyboard) => Promise<void>,
): Promise<SendOutcome> {
  const texts = rows
    .map((row) => parsePayload(row).line ?? "")
    .filter(Boolean);
  try {
    await send(texts.join("\n"));
    return { sent: 1, failed: 0 };
  } catch (err) {
    return { sent: 0, failed: rows.length, error: err as Error };
  }
}

async function sendLongContent(
  row: NotificationRow,
  send: (text: string, keyboard?: InlineKeyboard) => Promise<void>,
): Promise<SendOutcome> {
  const nowDT = DateTime.now().setZone(config.TIMEZONE);
  const text =
    row.kind === "evening" ? await buildEveningMessage(nowDT) : await buildWeeklyReport(nowDT);
  try {
    await send(text);
    return { sent: 1, failed: 0 };
  } catch (err) {
    return { sent: 0, failed: 1, error: err as Error };
  }
}

async function sendTaskNotification(
  row: NotificationRow,
  send: (text: string, keyboard?: InlineKeyboard) => Promise<void>,
): Promise<SendOutcome> {
  const payload = parsePayload(row);
  const text = payload.line ?? t("reminder", { message: payload.line ?? "" });
  const keyboard = payload.taskId
    ? taskNotificationKeyboard(payload.taskId, payload.reminderId)
    : undefined;
  try {
    await send(text, keyboard);
    return { sent: 1, failed: 0 };
  } catch (err) {
    return { sent: 0, failed: 1, error: err as Error };
  }
}

/**
 * Забирает должные уведомления из очереди и отправляет. Возвращает отчёт.
 * Любой сбой отправки не роняет вызывающий тик — уведомление остаётся в
 * очереди с попыткой+1 (пока не исчерпан лимит).
 */
export async function dispatchDueNotifications(
  send: (text: string, keyboard?: InlineKeyboard) => Promise<void> = sendToUser,
): Promise<DispatchReport> {
  const report: DispatchReport = { sent: 0, grouped: 0, missed: 0, failed: 0 };
  const nowDT = DateTime.now().setZone(config.TIMEZONE);
  const nowISO = nowDT.toISO()!;
  const catchupFloor = nowDT.minus({ hours: CATCHUP_WINDOW_HOURS }).toISO()!;

  // Ретро-шторм: слишком старые помечаем пропущенными — не отправляем.
  const missed = db
    .update(schema.notifications)
    .set({ sentAt: nowISO, lastError: "missed: scheduled_at far in the past" })
    .where(and(isNull(schema.notifications.sentAt), lte(schema.notifications.scheduledAt, catchupFloor)))
    .returning()
    .all();
  report.missed = missed.length;

  // Клейм: mark-before-send в одной транзакции с выборкой.
  const due = db.transaction((tx) => {
    const rows = tx
      .select()
      .from(schema.notifications)
      .where(and(isNull(schema.notifications.sentAt), lte(schema.notifications.scheduledAt, nowISO)))
      .all();
    if (rows.length) {
      tx
        .update(schema.notifications)
        .set({ sentAt: nowISO })
        .where(and(isNull(schema.notifications.sentAt), lte(schema.notifications.scheduledAt, nowISO)))
        .run();
    }
    return rows;
  });
  if (!due.length) return report;

  // Разбор на потоки отправки.
  const singleRows = due.filter((row) => !GROUPABLE.has(row.kind));
  const groupable = due.filter((row) => GROUPABLE.has(row.kind));
  const groups = new Map<string, NotificationRow[]>();
  for (const row of groupable) {
    const minute = DateTime.fromISO(row.scheduledAt).setZone(config.TIMEZONE).startOf("minute").toISO()!;
    const list = groups.get(minute) ?? [];
    list.push(row);
    groups.set(minute, list);
  }

  for (const row of singleRows) {
    const outcome =
      row.kind === "evening" || row.kind === "weekly"
        ? await sendLongContent(row, send)
        : await sendTaskNotification(row, send);
    if (outcome.sent) {
      report.sent += outcome.sent;
    } else {
      await registerFailure(row, outcome.error);
      report.failed += outcome.failed;
    }
  }

  for (const rows of groups.values()) {
    // Одиночное уведомление уходит с кнопками задачи; группа — одним сообщением.
    const outcome =
      rows.length === 1
        ? await sendTaskNotification(rows[0]!, send)
        : await sendGroupOrSingle(rows, send);
    if (outcome.sent) {
      report.sent += outcome.sent;
      if (rows.length > 1) report.grouped += rows.length;
    } else {
      for (const row of rows) await registerFailure(row, outcome.error);
      report.failed += outcome.failed;
    }
  }
  return report;
}

/** Сбой отправки: клейм откатывается, пока не исчерпан лимит попыток. */
async function registerFailure(row: NotificationRow, error?: Error): Promise<void> {
  const attempts = row.attempts + 1;
  const giveUp = attempts >= MAX_ATTEMPTS;
  db.update(schema.notifications)
    .set({
      attempts,
      lastError: (error?.message ?? "send failed").slice(0, 300),
      // give-up: клейм остаётся; иначе откатываем — следующая попытка в тик.
      sentAt: giveUp ? row.sentAt : null,
    })
    .where(eq(schema.notifications.id, row.id))
    .run();
  if (!giveUp) {
    console.error(`Notification #${row.id} send failed (attempt ${attempts}):`, error?.message);
  }
}
