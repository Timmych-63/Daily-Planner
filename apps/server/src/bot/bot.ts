import { Bot, InlineKeyboard, type Context } from "grammy";
import { eq } from "drizzle-orm";
import { DateTime } from "luxon";
import { config } from "../config.js";
import { t, locale } from "../i18n.js";
import { db, schema } from "../db/index.js";
import { isGoogleConnected } from "../google/auth.js";
import { syncAllLists } from "../google/tasksSync.js";
import { pendingCount } from "../tasks/queue.js";
import { completeTaskById, describeTaskInfo, moveTaskById } from "../tasks/recurring.js";
import { findDuplicates } from "../google/calendar.js";
import {
  checkModel,
  LlmError,
  providerName,
  routingSummary,
  strongModel,
  usageSummary,
} from "../agent/llm.js";
import { buildDayPlan, gatherFacts } from "../agent/dayPlanner.js";
import { menuKeyboard, registerMenuHandlers } from "./menu.js";
import { sortPlan } from "../agent/plan.js";
import { claimLink, START_PAYLOAD } from "../setup/telegramLink.js";
import type { PendingRequest } from "../agent/tools/index.js";
import {
  attachCardMessage,
  cancelPendingAction,
  cardMessage,
  createPendingCard,
  describeAgentError,
  dropPendingCards,
  executePendingAction,
  livePendingCard,
  resetHistory,
  runAgent,
} from "../agent/agent.js";

// The placeholder keeps the constructor from throwing while the app is still in
// setup mode; bot.start() is never called before the token is configured.
// apiRoot: the official endpoint by default; override via TELEGRAM_API_ROOT on
// hosts whose network blocks Telegram's IP range (relay through a Worker).
export const bot = new Bot(config.TELEGRAM_BOT_TOKEN || "0:SETUP_PLACEHOLDER", {
  client: { apiRoot: config.TELEGRAM_API_ROOT },
});

/** The LLM insists on markdown and Telegram renders it literally: always strip it. */
function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/gs, "$1")
    .replace(/__(.+?)__/gs, "$1")
    .replace(/(?<![\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])/g, "$1")
    .replace(/(?<![\w_])_(?!\s)([^_\n]+?)_(?![\w_])/g, "$1")
    .replace(/`{1,3}([^`]+?)`{1,3}/gs, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)");
}

/** Telegram rejects anything longer than this, and a plan can get long. */
const TELEGRAM_LIMIT = 4096;

/** Splits on line breaks so a plan never loses its shape mid-message. */
function chunk(text: string): string[] {
  if (text.length <= TELEGRAM_LIMIT) return [text];
  const parts: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    // A single line over the limit is rare; hard-cut it rather than fail.
    const pieces = line.length > TELEGRAM_LIMIT ? (line.match(/.{1,4000}/gs) ?? [line]) : [line];
    for (const piece of pieces) {
      if (current.length + piece.length + 1 > TELEGRAM_LIMIT) {
        parts.push(current);
        current = piece;
      } else {
        current = current ? `${current}\n${piece}` : piece;
      }
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** Sends possibly-long plain text; returns the last message sent. */
async function sendLong(ctx: Context, text: string, keyboard?: InlineKeyboard) {
  const parts = chunk(stripMarkdown(text));
  let last;
  for (const [i, part] of parts.entries()) {
    const isLast = i === parts.length - 1;
    last = await ctx.reply(part, isLast && keyboard ? { reply_markup: keyboard } : {});
  }
  return last;
}

/**
 * Shows a confirmation card and retires the previous one. It goes out BEFORE
 * the assistant's own text so the user reads the actual plan first and never
 * sees a "done ✅" for something that has not happened yet.
 */
async function sendCard(ctx: Context, card: PendingRequest) {
  for (const oldId of card.supersededIds) {
    const old = cardMessage(oldId);
    if (!old) continue;
    await ctx.api
      .editMessageText(old.chatId, old.messageId, `${old.summary}\n\n${t("planSuperseded")}`)
      .catch(() => {}); // the message may be too old to edit
  }
  const keyboard = card.blocked
    ? undefined
    : new InlineKeyboard().text(t("btnConfirm"), `confirm:${card.id}`).text(t("btnCancel"), `cancel:${card.id}`);
  const sent = await sendLong(ctx, card.summary, keyboard);
  if (sent) attachCardMessage(card.id, String(sent.chat.id), sent.message_id);
}

/**
 * Typed equivalents of the card's buttons. Narrow on purpose: an ambiguous "ok"
 * or "dale" must never apply a plan the user was not even looking at.
 */
const CONFIRM_TEXT =
  /^\s*[✅👍]?\s*(?:s[ií],?\s*)?(?:lo\s+|la\s+)?confirm(?:o|a|as|ar|arlo|arla|ado|ada|ed|s)?\s*[.!👍✅]*\s*$/i;
const CANCEL_TEXT =
  /^\s*❌?\s*(?:no,?\s*)?(?:lo\s+|la\s+)?cancel(?:o|a|as|ar|arlo|arla|ado|ada|led|s)?\s*[.!❌]*\s*$/i;

/** Puts the outcome under the card itself, and sends it as a message too. */
async function closeCard(ctx: Context, id: number, outcome: string) {
  const card = cardMessage(id);
  if (card) {
    // Editing with no reply_markup also takes the buttons away.
    await ctx.api
      .editMessageText(card.chatId, card.messageId, `${card.summary}\n\n${outcome}`.slice(0, TELEGRAM_LIMIT))
      .catch(() => {}); // too old to edit, or never delivered
  }
  await sendLong(ctx, outcome);
}

/**
 * Answering a card used to be possible ONLY through its inline buttons, so a
 * card that never rendered (or simply scrolled away) left the user with no way
 * at all to apply what they had just asked for — they typed "Confirmar" and
 * nothing happened. Now it works, and when nothing is pending the answer says
 * exactly that instead of the model inventing a card that was never sent.
 * Returns true when the message was an answer and the turn is over.
 */
async function handleTypedAnswer(ctx: Context, text: string): Promise<boolean> {
  const confirm = CONFIRM_TEXT.test(text);
  if (!confirm && !CANCEL_TEXT.test(text)) return false;

  const card = livePendingCard();
  if (!card) {
    await ctx.reply(t("nothingPending"));
    return true;
  }
  if (!confirm) {
    await cancelPendingAction(card.id);
    await closeCard(ctx, card.id, t("markCancelled"));
    return true;
  }
  const outcome = await executePendingAction(card.id);
  await closeCard(ctx, card.id, outcome.text);
  return true;
}

let botRunning = false;
export const isBotRunning = () => botRunning;
export const setBotRunning = (v: boolean) => {
  botRunning = v;
};

// Linking from the setup page: a /start carrying its one-time code comes from
// the account about to become the allowed user, so it goes before the filter.
bot.use(async (ctx, next) => {
  const payload = ctx.message?.text?.match(START_PAYLOAD)?.[1];
  if (payload && ctx.from && (await claimLink(payload, ctx.from, (text) => ctx.reply(text)))) return;
  await next();
});

// Single-user: every other chat is ignored (the ID is logged so that
// TELEGRAM_ALLOWED_USER_ID can be filled in the first time).
/** §20: поддельный callback от постороннего ID должен отбрасываться до любого обработчика. */
export function isForeignUserId(id: number | undefined): boolean {
  return id !== config.TELEGRAM_ALLOWED_USER_ID;
}

bot.use(async (ctx, next) => {
  if (isForeignUserId(ctx.from?.id)) {
    console.log(
      `Ignored message from user ID ${ctx.from?.id} (@${ctx.from?.username ?? "no username"})`,
    );
    return;
  }
  await next();
});

bot.command("start", async (ctx) => {
  if (!isGoogleConnected()) {
    await ctx.reply(t("startNeedsGoogle", { url: `${config.PUBLIC_URL}/oauth/login` }));
    return;
  }
  await ctx.reply(t("startReady"));
  // Этап 6: главное меню открывается сразу после приветствия.
  await ctx.reply(t("menuTitle") + "\n\n" + t("menuHint"), { reply_markup: menuKeyboard() });
});

bot.command("web", async (ctx) => {
  await ctx.reply(t("webPanel", { url: config.PUBLIC_URL }));
});

// Полная синхронизация задач вручную; отчёт показывает очередь и сбои.
bot.command(["sync", "sincronizar"], async (ctx) => {
  if (!isGoogleConnected()) {
    await ctx.reply(t("needsGoogle", { url: `${config.PUBLIC_URL}/oauth/login` }));
    return;
  }
  await ctx.reply(t("syncRunning"));
  const report = await syncAllLists();
  if (!report.ok) {
    await ctx.reply(t("syncFail", { error: report.error ?? "?" }));
    return;
  }
  await ctx.reply(
    t("syncDone", {
      lists: report.lists,
      pulled: report.pulled,
      created: report.created,
      archived: report.archived,
      pending: pendingCount(),
    }),
  );
});

bot.command("reset", async (ctx) => {
  resetHistory();
  dropPendingCards();
  await ctx.reply(t("historyReset"));
});

/** How far ahead the duplicate scan looks. */
const DUPLICATE_SCAN_DAYS = 60;

// Cleanup for a calendar that already got messy: finds events repeated with the
// same title and time and proposes leaving exactly one copy of each.
bot.command(["duplicates", "duplicados"], async (ctx) => {
  if (!isGoogleConnected()) {
    await ctx.reply(t("needsGoogle", { url: `${config.PUBLIC_URL}/oauth/login` }));
    return;
  }
  await ctx.reply(t("dupScanning"));
  const from = DateTime.now().setZone(config.TIMEZONE).startOf("day");
  const report = await findDuplicates(
    from.toISO()!,
    from.plus({ days: DUPLICATE_SCAN_DAYS }).endOf("day").toISO()!,
  );
  if (!report.deletions.length) {
    await ctx.reply(t("dupNone", { days: DUPLICATE_SCAN_DAYS }));
    return;
  }
  await ctx.reply(t("dupFound", { groups: report.groups.length, days: DUPLICATE_SCAN_DAYS }));
  const card = createPendingCard(
    sortPlan(
      report.deletions.map((d) => ({
        tool: "delete_event",
        args: { event_id: d.id, title: d.title, start: d.when, series: d.kind === "series" },
      })),
    ),
  );
  await sendCard(ctx, card);
});

// Checks the model end to end: key, model id, routing and cost of one call.
bot.command("diag", async (ctx) => {
  await ctx.reply(t("diagRunning", { provider: providerName() }));
  const result = await checkModel();
  const usage = usageSummary();
  const lines = [
    result.ok
      ? t("diagOk", {
          llm: providerName(),
          model: result.model,
          provider: result.provider ?? "?",
          latency: result.latencyMs,
          cost: result.cost !== undefined ? t("diagCost", { cost: result.cost.toFixed(6) }) : "",
        })
      : t("diagFail", { llm: providerName(), model: result.model, error: result.error ?? "" }),
    t("diagRouting", { routing: routingSummary() }),
    t("diagUsage", {
      calls: usage.calls,
      errors: usage.errors,
      tokens: usage.promptTokens + usage.completionTokens,
    }),
  ];
  // The reinforcement model is worth testing here precisely because it is not
  // used every day: a typo in it would only surface on the worst turn.
  const strong = strongModel();
  if (!strong) {
    lines.push(t("diagStrongOff"));
  } else {
    const backup = await checkModel(strong);
    lines.push(
      backup.ok
        ? t("diagStrongOk", { model: backup.model, latency: backup.latencyMs })
        : t("diagStrongFail", { model: backup.model, error: backup.error ?? "" }),
    );
  }
  await ctx.reply(lines.join("\n"));
});

// «Спланировать день» без агента: сбор фактов + один структурированный запрос.
// Текст — готовое предложение; в календарь ничего не пишется.
bot.command("plan", async (ctx) => {
  const date = DateTime.now().setZone(config.TIMEZONE).toISODate()!;
  await ctx.replyWithChatAction("typing");
  try {
    const facts = await gatherFacts(date);
    const plan = await buildDayPlan(facts);
    await sendLong(ctx, plan.proposal);
  } catch (err) {
    const hint =
      err instanceof LlmError
        ? err.userHint
        : t("agentError", { message: (err as Error).message.slice(0, 200) });
    await ctx.reply(hint);
  }
});

bot.on("message:text", async (ctx) => {
  if (!isGoogleConnected()) {
    await ctx.reply(t("needsGoogle", { url: `${config.PUBLIC_URL}/oauth/login` }));
    return;
  }
  if (await handleTypedAnswer(ctx, ctx.message.text)) return;
  await ctx.replyWithChatAction("typing");
  const typing = setInterval(() => {
    ctx.replyWithChatAction("typing").catch(() => {});
  }, 5000);
  try {
    const result = await runAgent(ctx.message.text);
    clearInterval(typing);
    for (const card of result.pending) {
      try {
        await sendCard(ctx, card);
      } catch (err) {
        // A card nobody ever saw must not stay confirmable: a later "confirmar"
        // would apply a plan the user never got to read.
        console.error("Card delivery failed:", err);
        await cancelPendingAction(card.id);
        await ctx.reply(t("cardNotShown"));
      }
    }
    await sendLong(ctx, result.text);
  } catch (err) {
    clearInterval(typing);
    console.error("Agent error:", err);
    await ctx.reply(describeAgentError(err));
  }
});

bot.callbackQuery(/^confirm:(\d+)$/, async (ctx) => {
  const id = Number(ctx.match[1]);
  await ctx.answerCallbackQuery({ text: t("toastExecuting") });
  const outcome = await executePendingAction(id);
  const original = ctx.callbackQuery.message?.text ?? "";
  // Keeping both makes the message self-contained, but it must still fit.
  const full = `${original}\n\n${outcome.text}`;
  if (full.length <= TELEGRAM_LIMIT) {
    await ctx.editMessageText(full);
  } else {
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await sendLong(ctx, outcome.text);
  }
});

bot.callbackQuery(/^cancel:(\d+)$/, async (ctx) => {
  const id = Number(ctx.match[1]);
  await cancelPendingAction(id);
  await ctx.answerCallbackQuery({ text: t("toastCancelled") });
  await ctx.editMessageText(`${ctx.callbackQuery.message?.text ?? ""}\n\n${t("markCancelled")}`);
});

// Acknowledgement of urgent reminders: stops the escalation.
bot.callbackQuery(/^ack:(\d+)$/, async (ctx) => {
  const { eq } = await import("drizzle-orm");
  const { db, schema } = await import("../db/index.js");
  const id = Number(ctx.match[1]);
  const nowISO = new Date().toISOString();
  db.update(schema.reminders)
    .set({ ackedAt: nowISO, firedAt: nowISO })
    .where(eq(schema.reminders.id, id))
    .run();
  await ctx.answerCallbackQuery({ text: t("toastAcked") });
  await ctx.editMessageText(`${ctx.callbackQuery.message?.text ?? ""}\n\n${t("markSeen")}`);
});

// ── Кнопки уведомлений о задачах (этап 4): с БД напрямую, без LLM ─────────

bot.callbackQuery(/^ntask:done:(\d+)$/, async (ctx) => {
  const id = Number(ctx.match[1]);
  const res = completeTaskById(id);
  await ctx.answerCallbackQuery({ text: t("toastAcked") });
  const suffix =
    "error" in res
      ? `\n\n${t("ntaskMoveFail", { message: res.error })}`
      : res.nextDue
        ? `\n\n${t("ntaskDoneNext", { date: res.nextDue })}`
        : `\n\n${t("ntaskDone")}`;
  await ctx
    .editMessageText(`${ctx.callbackQuery.message?.text ?? ""}${suffix}`)
    .catch(() => {});
});

bot.callbackQuery(/^ntask:move:(\d+)$/, async (ctx) => {
  const id = Number(ctx.match[1]);
  const tomorrow = DateTime.now().setZone(config.TIMEZONE).plus({ days: 1 }).toISODate()!;
  const res = moveTaskById(id, tomorrow);
  await ctx.answerCallbackQuery({ text: t("toastExecuting") });
  const suffix =
    "error" in res
      ? `\n\n${t("ntaskMoveFail", { message: res.error })}`
      : `\n\n${t("ntaskMoved", { date: tomorrow })}`;
  await ctx
    .editMessageText(`${ctx.callbackQuery.message?.text ?? ""}${suffix}`)
    .catch(() => {});
});

bot.callbackQuery(/^ntask:snooze:(\d+)$/, async (ctx) => {
  const id = Number(ctx.match[1]);
  const r = db.select().from(schema.reminders).where(eq(schema.reminders.id, id)).get();
  if (!r) {
    await ctx.answerCallbackQuery({ text: t("pendingGone") });
    return;
  }
  const newFire = DateTime.fromISO(r.fireAt).setZone(config.TIMEZONE).plus({ minutes: 15 });
  db.update(schema.reminders)
    .set({ fireAt: newFire.toISO()!, firedAt: null, ackedAt: null, lastAttemptAt: null })
    .where(eq(schema.reminders.id, id))
    .run();
  await ctx.answerCallbackQuery({ text: t("toastAcked") });
  await ctx
    .editMessageText(
      `${ctx.callbackQuery.message?.text ?? ""}\n\n${t("ntaskSnoozed", { time: newFire.toFormat("HH:mm") })}`,
    )
    .catch(() => {});
});

bot.callbackQuery(/^ntask:info:(\d+)$/, async (ctx) => {
  const id = Number(ctx.match[1]);
  const info = describeTaskInfo(id, locale());
  await ctx.answerCallbackQuery();
  if ("error" in info) {
    await ctx.reply(info.error);
    return;
  }
  const { task, rule } = info;
  const levels = ["—", t("prioLow"), t("prioMedium"), t("prioHigh")];
  const dueLine = task.dueDate ? t("infoDue", { date: task.dueDate }) : `${t("infoNoDue")}\n`;
  const prioLine = task.priority
    ? t("infoPriority", { level: levels[task.priority] ?? "—" })
    : "";
  const remLine = task.reminderAt
    ? t("infoReminder", { time: DateTime.fromISO(task.reminderAt).setZone(config.TIMEZONE).toFormat("HH:mm") })
    : "";
  const ruleLine = rule
    ? t("infoRule", {
        rule: rule.description,
        state: rule.active ? t("infoRuleActive") : t("infoRuleEnded"),
      })
    : "";
  await ctx.reply(
    t("ntaskInfo", {
      title: task.title,
      due: dueLine,
      priority: prioLine,
      reminder: remLine,
      rule: ruleLine,
      history: t("infoHistory", { count: info.instanceCount }),
    }),
  );
});

// Этап 6: меню и экраны задач — действия без обращения к модели.
// Регистрируется ПОСЛЕ гвард-мидлвари выше: посторонний ID отбрасывается
// до любого обработчика меню.
registerMenuHandlers(bot);

bot.catch((err) => {
  console.error("Bot error:", err.error);
});

/** For the scheduler and notifications: send proactive messages to the user. */
export async function sendToUser(text: string, keyboard?: InlineKeyboard): Promise<void> {
  await bot.api.sendMessage(
    config.TELEGRAM_ALLOWED_USER_ID,
    text,
    keyboard ? { reply_markup: keyboard } : undefined,
  );
}

/** Urgent reminder with an acknowledgement button. */
export async function sendReminderAttempt(reminderId: number, text: string): Promise<void> {
  await bot.api.sendMessage(config.TELEGRAM_ALLOWED_USER_ID, text, {
    reply_markup: new InlineKeyboard().text(t("btnSeen"), `ack:${reminderId}`),
  });
}
