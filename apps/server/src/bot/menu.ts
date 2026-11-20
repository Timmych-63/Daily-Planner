import { and, eq, gte, isNull } from "drizzle-orm";
import { DateTime } from "luxon";
import { Bot, InlineKeyboard } from "grammy";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { t, locale } from "../i18n.js";
import { isGoogleConnected } from "../google/auth.js";
import { listEvents } from "../google/calendar.js";
import {
  archiveLocal,
  getTaskById,
  listLocalTasks,
  localUpdate,
  type TaskRow,
} from "../tasks/model.js";
import {
  completeTaskById,
  describeTaskInfo,
  moveTaskById,
} from "../tasks/recurring.js";
import { baseModel, providerName, usageSummary } from "../agent/llm.js";

// Этап 6 (§14): Telegram-меню и экраны задач — всё БЕЗ обращения к модели.
// Разделы собираются из SQL и локальных данных; callback идемпотентны:
// повторное нажатие на уже выполненное действие не повторяет его, а отвечает
// статусом из БД.

const hm = (dt: DateTime) => dt.toFormat("HH:mm");
const localToday = () => DateTime.now().setZone(config.TIMEZONE);
const prioName = (p: number) => ["—", t("prioLow"), t("prioMedium"), t("prioHigh")][p] ?? "—";

export interface MenuView {
  text: string;
  keyboard?: InlineKeyboard;
}

/** Главная клавиатура меню: 9 разделов, callback_data короче 64 байт. */
export function menuKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text(t("menuToday"), "menu:today").text(t("menuWeek"), "menu:week").text(t("menuCats"), "menu:cats")
    .row()
    .text(t("menuAdd"), "menu:add").text(t("menuRepeat"), "menu:repeat").text(t("menuOverdue"), "menu:overdue")
    .row()
    .text(t("menuAi"), "menu:ai").text(t("menuStats"), "menu:stats").text(t("menuSettings"), "menu:settings");
}

function taskLine(task: TaskRow): string {
  const mark = task.priority >= 3 ? "❗" : "•";
  return `${mark} ${task.title}${task.dueDate ? ` (${task.dueDate})` : ""}`;
}

/** Кнопки-действия экрана задачи (без ИИ). */
function taskKeyboard(id: number): InlineKeyboard {
  return new InlineKeyboard()
    .text(t("btnTaskDone"), `task:done:${id}`)
    .text(t("btnTaskMove"), `task:move:${id}`)
    .text(t("btnTaskSnooze"), `task:snooze:${id}`)
    .row()
    .text(t("taskBtnPriority"), `task:prio:${id}`)
    .text(t("taskBtnOpen"), `task:open:${id}`)
    .text(t("taskBtnDelete"), `task:del:${id}`);
}

/** Экран задачи: все поля §14 + «Без времени». */
export function renderTaskScreen(id: number): MenuView | { error: string } {
  const info = describeTaskInfo(id, locale());
  if ("error" in info) return { error: info.error };
  const { task, rule, instanceCount } = info;
  const lines: string[] = [`ℹ️ ${task.title}`];
  lines.push(
    task.dueDate
      ? t("taskDue", { date: task.dueDate, time: task.hasTime ? "" : t("taskNoTime") }).trim()
      : t("infoNoDue"),
  );
  if (task.priority) lines.push(t("infoPriority", { level: prioName(task.priority) }).trim());
  if (task.durationMin) lines.push(t("taskDuration", { min: task.durationMin }));
  if (task.reminderAt) {
    lines.push(t("infoReminder", { time: hm(DateTime.fromISO(task.reminderAt).setZone(config.TIMEZONE)) }).trim());
  }
  const cats: number[] = JSON.parse(task.categoryIds || "[]");
  if (cats.length) {
    lines.push(t("taskCategory", { name: cats.map((c) => t("catsUnnamed", { id: c })).join(", ") }));
  }
  if (task.notes) lines.push(t("taskNotes", { notes: task.notes.slice(0, 120) }));
  if (rule) {
    lines.push(
      t("infoRule", {
        rule: rule.description,
        state: rule.active ? t("infoRuleActive") : t("infoRuleEnded"),
      }).trim(),
    );
  }
  lines.push(t("infoHistory", { count: instanceCount }));
  return { text: lines.join("\n"), keyboard: taskKeyboard(id) };
}

// ── Идемпотентные действия (статус живёт в БД, не в сообщении) ────────────

export interface ActionResult {
  toast: string; // answerCallbackQuery
  note?: string; // строка, дописываемая к сообщению с учётом текущего статуса
}

/** Выполнить задачу (серия — через completeTaskById). Повтор: «уже выполнено». */
export function applyTaskDone(id: number): ActionResult | { error: string } {
  const task = getTaskById(id);
  if (!task || task.deletedAt) return { error: t("taskGone") };
  if (task.status === "completed") return { toast: t("taskDoneAlready") };
  const res = completeTaskById(id);
  if ("error" in res) return { error: t("agentError", { message: res.error }) };
  return {
    toast: t("toastAcked"),
    note: res.nextDue ? "\n" + t("ntaskDoneNext", { date: res.nextDue }) : "\n" + t("ntaskDone"),
  };
}

/** Перенести на завтра. */
export function applyTaskMoveTomorrow(id: number): ActionResult | { error: string } {
  const task = getTaskById(id);
  if (!task || task.deletedAt) return { error: t("taskGone") };
  if (task.status === "completed") return { toast: t("taskDoneAlready") };
  const tomorrow = localToday().plus({ days: 1 }).toISODate()!;
  const res = moveTaskById(id, tomorrow);
  if ("error" in res) return { error: t("agentError", { message: res.error }) };
  return { toast: t("toastAcked"), note: "\n" + t("ntaskMoved", { date: tomorrow }) };
}

/** Отложить напоминание на 15 минут. */
export function applyTaskSnooze15(id: number): ActionResult | { error: string } {
  const task = getTaskById(id);
  if (!task || task.deletedAt) return { error: t("taskGone") };
  if (!task.reminderAt) return { error: t("taskGone") };
  const newFire = DateTime.fromISO(task.reminderAt).setZone(config.TIMEZONE).plus({ minutes: 15 });
  localUpdate(id, { reminderAt: newFire.toISO()! });
  return { toast: t("toastAcked"), note: "\n" + t("ntaskSnoozed", { time: hm(newFire) }) };
}

/** Приоритет по кругу 0→1→2→3→0. */
export function applyTaskPriorityCycle(id: number): ActionResult | { error: string } {
  const task = getTaskById(id);
  if (!task || task.deletedAt) return { error: t("taskGone") };
  const next = ((task.priority ?? 0) + 1) % 4;
  localUpdate(id, { priority: next });
  return { toast: t("toastAcked"), note: "\n" + t("taskPrioritySet", { level: prioName(next) }) };
}

/** Удаление (архивация с сохранением истории) — только ПОСЛЕ подтверждения. */
export function applyTaskDelete(id: number): ActionResult | { error: string } {
  const task = getTaskById(id);
  if (!task || task.deletedAt) return { error: t("taskGone") };
  archiveLocal(id, { skipQueue: false });
  return { toast: t("toastAcked"), note: "\n" + t("taskDeleted") };
}

// ── Разделы меню ──────────────────────────────────────────────────────────

/** 📋 Сегодня: события дня + задачи на сегодня + просрочки. */
export async function renderToday(): Promise<MenuView> {
  const today = localToday();
  const lines: string[] = [t("todayHeader", { date: today.toFormat(t("briefingDateFormat")) })];
  if (isGoogleConnected()) {
    try {
      const events = await listEvents(today.startOf("day").toISO()!, today.endOf("day").toISO()!);
      for (const e of events) {
        lines.push(`📅 ${hm(DateTime.fromISO(e.start).setZone(config.TIMEZONE))} ${e.title}`);
      }
    } catch {
      lines.push("⚠️ " + t("syncFail", { error: "calendar read failed" }).split("\n")[0]!);
    }
  }
  const iso = today.toISODate()!;
  const overdue = listLocalTasks({ includeCompleted: false }).filter((x) => x.dueDate && x.dueDate < iso);
  const todayTasks = listLocalTasks({ includeCompleted: false }).filter((x) => x.dueDate === iso);
  if (overdue.length) lines.push("", t("overdueHeader"));
  for (const x of overdue.slice(0, 8)) lines.push(t("overdueLine", { title: x.title, date: x.dueDate! }));
  if (todayTasks.length) lines.push("", t("briefingTasks"));
  for (const x of todayTasks.slice(0, 12)) lines.push(taskLine(x));
  if (lines.length === 1) lines.push(t("todayEmpty"));
  const openable = [...overdue.slice(0, 8), ...todayTasks.slice(0, 12)];
  const kb = new InlineKeyboard();
  for (const x of openable) {
    kb.text(`ℹ️ ${x.title.slice(0, 16)}`, `task:open:${x.id}`).row();
  }
  return { text: lines.join("\n"), ...(openable.length ? { keyboard: kb } : {}) };
}

/** 📅 Неделя: события и задачи по дням. */
export async function renderWeek(): Promise<MenuView> {
  const start = localToday().startOf("day");
  const lines: string[] = [t("weekHeader", { from: start.toISODate()!, to: start.plus({ days: 6 }).toISODate()! })];
  let any = false;
  for (let d = 0; d < 7; d++) {
    const day = start.plus({ days: d });
    const iso = day.toISODate()!;
    const parts: string[] = [];
    if (isGoogleConnected()) {
      try {
        const events = await listEvents(day.startOf("day").toISO()!, day.endOf("day").toISO()!);
        for (const e of events) parts.push(`📅 ${hm(DateTime.fromISO(e.start).setZone(config.TIMEZONE))} ${e.title}`);
      } catch {
        // календарь недоступен — неделя продолжается по задачам
      }
    }
    for (const x of listLocalTasks({ includeCompleted: false }).filter((z) => z.dueDate === iso)) {
      parts.push(taskLine(x));
    }
    if (parts.length) {
      any = true;
      lines.push("", `${day.setLocale(locale()).toFormat("cccc d")} —`, ...parts);
    }
  }
  if (!any) lines.push(t("weekEmpty"));
  return { text: lines.join("\n") };
}

/** 📁 Категории: счётчики по id (имена и слияния — через ИИ-предложения). */
export function renderCats(): MenuView {
  const counts = new Map<number, number>();
  for (const x of listLocalTasks({ includeCompleted: false })) {
    for (const c of JSON.parse(x.categoryIds || "[]") as number[]) {
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  }
  if (counts.size === 0) return { text: [t("catsHeader"), t("catsEmpty"), "", t("catsNote")].join("\n") };
  const lines = [t("catsHeader")];
  for (const [id, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    lines.push(`• ${t("catsUnnamed", { id })}: ${n}`);
  }
  lines.push("", t("catsNote"));
  return { text: lines.join("\n") };
}

/** 🔁 Повторяющиеся: активные правила и текущий экземпляр. */
export function renderRepeat(): MenuView {
  const rules = db.select().from(schema.repeatRules).where(eq(schema.repeatRules.active, 1)).all();
  if (rules.length === 0) return { text: [t("repeatHeader"), t("repeatEmpty")].join("\n") };
  const lines = [t("repeatHeader")];
  for (const rule of rules) {
    const tasks = db.select().from(schema.tasks).where(eq(schema.tasks.repeatRuleId, rule.id)).all();
    for (const task of tasks.filter((x) => !x.deletedAt)) {
      const info = describeTaskInfo(task.id, locale());
      const desc = "error" in info ? "" : (info.rule?.description ?? "");
      const next = task.dueDate ? ` → ${task.dueDate}` : "";
      lines.push(`🔁 ${task.title} — ${desc}${next}`);
    }
  }
  if (lines.length === 1) lines.push(t("repeatEmpty"));
  return { text: lines.join("\n") };
}

/** ⚠️ Просроченные с кнопками «выполнить»/«на завтра». */
export function renderOverdue(): MenuView {
  const iso = localToday().toISODate()!;
  const overdue = listLocalTasks({ includeCompleted: false })
    .filter((x) => x.dueDate && x.dueDate < iso)
    .sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1));
  if (overdue.length === 0) return { text: t("overdueEmpty") };
  const lines = [t("overdueHeader")];
  const kb = new InlineKeyboard();
  for (const x of overdue.slice(0, 10)) {
    lines.push(t("overdueLine", { title: x.title, date: x.dueDate! }));
    kb.text(`✅ ${x.title.slice(0, 18)}`, `task:done:${x.id}`).text("📅", `task:move:${x.id}`).row();
  }
  return { text: lines.join("\n"), keyboard: kb };
}

/** 🤖 ИИ-помощник: статус, провайдер, потребление. */
export function renderAi(): MenuView {
  if (!config.LLM_ENABLED) return { text: t("aiHintOff") };
  const usage = usageSummary();
  return {
    text: t("aiHintOn", {
      provider: providerName(),
      model: baseModel(),
      usage: t("diagUsage", {
        calls: usage.calls,
        errors: usage.errors,
        tokens: usage.promptTokens + usage.completionTokens,
      }),
    }),
  };
}

/** 📊 Статистика: только SQL, никаких оценок (§21). */
export function renderStats(): MenuView {
  const iso = localToday().toISODate()!;
  const weekAgo = localToday().minus({ days: 7 }).toISODate()!;
  const all = listLocalTasks({ includeCompleted: false });
  const active = all.filter((x) => !x.deletedAt).length;
  const overdue = all.filter((x) => x.dueDate && x.dueDate < iso).length;
  const done7 = db
    .select()
    .from(schema.tasks)
    .where(and(eq(schema.tasks.status, "completed"), gte(schema.tasks.completedAt, weekAgo)))
    .all()
    .filter((x) => !x.deletedAt).length;
  const reminders = db.select().from(schema.reminders).where(isNull(schema.reminders.firedAt)).all().length;
  const usage = usageSummary();
  return {
    text: [
      t("statsHeader"),
      t("statsTasks", { active, overdue, done7 }),
      t("statsReminders", { count: reminders }),
      t("diagUsage", { calls: usage.calls, errors: usage.errors, tokens: usage.promptTokens + usage.completionTokens }),
    ].join("\n"),
  };
}

/** ⚙️ Настройки: язык, ИИ, ссылка на веб-панель. */
export function renderSettings(): MenuView {
  return {
    text: [
      t("settingsHeader"),
      t("settingsLang", { lang: locale() }),
      t("settingsProvider", { provider: providerName(), model: baseModel() }),
      t("settingsWeb", { url: config.PUBLIC_URL }),
    ].join("\n"),
  };
}

// ── Регистрация обработчиков ──────────────────────────────────────────────

function commandList(): { command: string; description: string }[] {
  return [
    { command: "menu", description: t("cmdMenu") },
    { command: "plan", description: t("cmdPlan") },
    { command: "sync", description: t("cmdSync") },
    { command: "diag", description: t("cmdDiag") },
    { command: "duplicates", description: t("cmdDup") },
    { command: "web", description: t("cmdWeb") },
  ];
}

/** Описания команд для setMyCommands — вызывается из bot.ts после старта. */
export function telegramCommands(): { command: string; description: string }[] {
  return commandList();
}

/** Общий вид ответа на callback: editMessageText с клавиатурой или без. */
type MenuApiCtx = {
  callbackQuery?: unknown;
  answerCallbackQuery: (opts?: { text?: string; show_alert?: boolean }) => Promise<unknown>;
  editMessageText: (text: string, opts?: { reply_markup?: InlineKeyboard }) => Promise<unknown>;
  reply: (text: string, opts?: { reply_markup?: InlineKeyboard }) => Promise<unknown>;
  match: RegExpMatchArray;
};

async function editOrReply(ctx: MenuApiCtx, view: MenuView): Promise<void> {
  const opts = view.keyboard ? { reply_markup: view.keyboard } : undefined;
  if (ctx.callbackQuery) {
    await ctx.editMessageText(view.text, opts).catch(() => {});
  } else {
    await ctx.reply(view.text, opts);
  }
}

async function runAction(
  ctx: MenuApiCtx,
  id: number,
  action: (id: number) => ActionResult | { error: string },
): Promise<void> {
  const res = action(id);
  if ("error" in res) {
    await ctx.answerCallbackQuery({ text: res.error.slice(0, 180) });
    return;
  }
  await ctx.answerCallbackQuery({ text: res.toast });
  const base = (ctx as unknown as { callbackQuery: { message?: { text?: string } } }).callbackQuery.message?.text ?? "";
  await ctx.editMessageText(`${base}${res.note ?? ""}`.slice(0, 4000)).catch(() => {});
}

/**
 * Подключает меню и действия к боту. Логика — в чистых функциях выше,
 * идемпотентность и тексты проверяются тестами без Telegram.
 */
export function registerMenuHandlers(bot: Bot): void {
  bot.command(["menu"], async (ctx) => {
    await ctx.reply(t("menuTitle") + "\n\n" + t("menuHint"), { reply_markup: menuKeyboard() });
  });

  bot.callbackQuery("menu:root", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(t("menuTitle") + "\n\n" + t("menuHint"), { reply_markup: menuKeyboard() }).catch(() => {});
  });

  bot.callbackQuery("menu:today", async (ctx) => {
    await ctx.answerCallbackQuery();
    await editOrReply(ctx as unknown as MenuApiCtx, await renderToday());
  });
  bot.callbackQuery("menu:week", async (ctx) => {
    await ctx.answerCallbackQuery();
    await editOrReply(ctx as unknown as MenuApiCtx, await renderWeek());
  });
  bot.callbackQuery("menu:cats", async (ctx) => {
    await ctx.answerCallbackQuery();
    await editOrReply(ctx as unknown as MenuApiCtx, renderCats());
  });
  bot.callbackQuery("menu:add", async (ctx) => {
    await ctx.answerCallbackQuery();
    await editOrReply(ctx as unknown as MenuApiCtx, { text: t("addHint") });
  });
  bot.callbackQuery("menu:repeat", async (ctx) => {
    await ctx.answerCallbackQuery();
    await editOrReply(ctx as unknown as MenuApiCtx, renderRepeat());
  });
  bot.callbackQuery("menu:overdue", async (ctx) => {
    await ctx.answerCallbackQuery();
    await editOrReply(ctx as unknown as MenuApiCtx, renderOverdue());
  });
  bot.callbackQuery("menu:ai", async (ctx) => {
    await ctx.answerCallbackQuery();
    await editOrReply(ctx as unknown as MenuApiCtx, renderAi());
  });
  bot.callbackQuery("menu:stats", async (ctx) => {
    await ctx.answerCallbackQuery();
    await editOrReply(ctx as unknown as MenuApiCtx, renderStats());
  });
  bot.callbackQuery("menu:settings", async (ctx) => {
    await ctx.answerCallbackQuery();
    await editOrReply(ctx as unknown as MenuApiCtx, renderSettings());
  });

  bot.callbackQuery(/^task:open:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const view = renderTaskScreen(Number(ctx.match[1]));
    if ("error" in view) {
      await ctx.reply(view.error);
      return;
    }
    await editOrReply(ctx as unknown as MenuApiCtx, view);
  });

  bot.callbackQuery(/^task:done:(\d+)$/, async (ctx) => runAction(ctx as unknown as MenuApiCtx, Number(ctx.match[1]), applyTaskDone));
  bot.callbackQuery(/^task:move:(\d+)$/, async (ctx) => runAction(ctx as unknown as MenuApiCtx, Number(ctx.match[1]), applyTaskMoveTomorrow));
  bot.callbackQuery(/^task:snooze:(\d+)$/, async (ctx) => runAction(ctx as unknown as MenuApiCtx, Number(ctx.match[1]), applyTaskSnooze15));
  bot.callbackQuery(/^task:prio:(\d+)$/, async (ctx) => runAction(ctx as unknown as MenuApiCtx, Number(ctx.match[1]), applyTaskPriorityCycle));

  // Удаление — только через подтверждение: первая кнопка показывает вопрос,
  // вторая (task:del2) выполняет.
  bot.callbackQuery(/^task:del:(\d+)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const task = getTaskById(id);
    if (!task || task.deletedAt) {
      await ctx.answerCallbackQuery({ text: t("taskGone") });
      return;
    }
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard().text(t("btnConfirm"), `task:del2:${id}`).text(t("btnCancel"), "menu:root");
    await ctx.reply(t("taskDeleteConfirm", { title: task.title }), { reply_markup: kb });
  });
  bot.callbackQuery(/^task:del2:(\d+)$/, async (ctx) => runAction(ctx as unknown as MenuApiCtx, Number(ctx.match[1]), applyTaskDelete));
}
