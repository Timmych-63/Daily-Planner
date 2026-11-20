import { DateTime } from "luxon";
import { config } from "../config.js";
import { listEvents } from "../google/calendar.js";
import { isGoogleConnected } from "../google/auth.js";
import { listLocalTasks } from "../tasks/model.js";
import { baseModel, callModel, type ChatMessage, type LlmCallKind } from "./llm.js";

// «Спланировать день» (этап 5, ТЗ §12). Сбор фактов — обычными SQL-запросами
// (задачи на день, просрочки, приоритеты, известные длительности) и одним
// чтением календаря; затем ОДИН структурированный запрос к модели без
// инструментов; план валидируется обычным кодом — модель не может предложить
// пересечение с событиями, несуществующую задачу или выдуманную длительность.

const DAY_START_MIN = 8 * 60; // окно планирования 08:00–22:00
const DAY_END_MIN = 22 * 60;
const MIN_SLOT_MIN = 15; // короче — не слот, а щель

export interface DayPlanTaskInfo {
  id: number;
  title: string;
  due_date: string | null;
  priority: number;
  duration_min: number | null;
  overdue: boolean;
}

export interface DayPlanEventInfo {
  title: string;
  start: string; // HH:mm
  end: string; // HH:mm
}

export interface DayPlanFacts {
  date: string; // YYYY-MM-DD
  tasks: DayPlanTaskInfo[];
  events: DayPlanEventInfo[];
  free_slots: { start: string; end: string }[];
  warnings: string[];
}

export interface PlanBlock {
  start: string; // HH:mm
  end: string;
  task_id?: number;
  title: string;
  duration_known: boolean;
  reason?: string;
}

export interface DayPlanResult {
  date: string;
  blocks: PlanBlock[];
  unplaced: { title: string; why: string }[];
  proposal: string; // готовый текст для пользователя
}

const hm = (dt: DateTime): string => dt.toFormat("HH:mm");
const minutesOf = (hhmm: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
};

/** Задачи дня: на дату, без даты («когда-нибудь») и просрочки. */
function tasksForDay(date: string): DayPlanTaskInfo[] {
  return listLocalTasks({ includeCompleted: false })
    .filter((t) => t.dueDate === date || !t.dueDate || t.dueDate < date)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    .map((t) => ({
      id: t.id,
      title: t.title,
      due_date: t.dueDate,
      priority: t.priority ?? 0,
      duration_min: t.durationMin ?? null,
      overdue: !!(t.dueDate && t.dueDate < date),
    }));
}

/** Свободные слоты дня: окно 08:00–22:00 минус события календаря. */
function freeSlots(events: DayPlanEventInfo[]): { start: string; end: string }[] {
  const busy = events
    .map((e) => ({ from: minutesOf(e.start), to: minutesOf(e.end) }))
    .filter((e): e is { from: number; to: number } => e.from !== null && e.to !== null && e.to > e.from)
    .sort((a, b) => a.from - b.from);
  const slots: { start: number; end: number }[] = [];
  let cursor = DAY_START_MIN;
  for (const b of busy) {
    if (b.from > cursor) slots.push({ start: cursor, end: Math.min(b.from, DAY_END_MIN) });
    cursor = Math.max(cursor, b.to);
  }
  if (cursor < DAY_END_MIN) slots.push({ start: cursor, end: DAY_END_MIN });
  return slots
    .filter((s) => s.end - s.start >= MIN_SLOT_MIN)
    .map((s) => ({ start: hm(DateTime.fromObject({ hour: Math.floor(s.start / 60), minute: s.start % 60 })), end: hm(DateTime.fromObject({ hour: Math.floor(s.end / 60), minute: s.end % 60 })) }));
}

/** Собирает факты дня без LLM: SQL + одно чтение календаря. */
export async function gatherFacts(date: string): Promise<DayPlanFacts> {
  const warnings: string[] = [];
  const tasks = tasksForDay(date);
  let events: DayPlanEventInfo[] = [];
  if (isGoogleConnected()) {
    const day = DateTime.fromISO(date, { zone: config.TIMEZONE });
    try {
      events = (await listEvents(day.startOf("day").toISO()!, day.endOf("day").toISO()!)).map((e) => ({
        title: e.title,
        start: hm(DateTime.fromISO(e.start).setZone(config.TIMEZONE)),
        end: hm(DateTime.fromISO(e.end).setZone(config.TIMEZONE)),
      }));
    } catch {
      warnings.push("Календарь недоступен — план строится только по задачам.");
    }
  } else {
    warnings.push("Google Календарь не подключён — план строится только по задачам.");
  }
  const noDuration = tasks.filter((t) => t.duration_min === null).length;
  if (noDuration > 0) {
    warnings.push(`У ${noDuration} задач длительность неизвестна — модель может только предлагать, помечая их как «примерно».`);
  }
  return { date, tasks, events, free_slots: freeSlots(events), warnings };
}

interface RawBlock {
  start?: string;
  end?: string;
  task_id?: number;
  title?: string;
  duration_known?: boolean;
  reason?: string;
}

/**
 * Один запрос к модели (без инструментов) → JSON-план → жёсткая валидация.
 * `call` инъектится для тестов; по умолчанию — обычный callModel с kind plan_day.
 */
type ChatMsg = { role: "system" | "user"; content: string };

export async function buildDayPlan(
  facts: DayPlanFacts,
  call: (messages: ChatMessage[], kind: LlmCallKind) => Promise<{ content: string | null }> = async (
    messages,
    kind,
  ) => {
    const reply = await callModel(messages, undefined, baseModel(), kind);
    return { content: reply.message.content };
  },
): Promise<DayPlanResult> {
  const prompt = [
    "Ты — планировщик дня. Верни ТОЛЬКО JSON без пояснений в формате:",
    '{"blocks":[{"start":"HH:mm","end":"HH:mm","task_id":123,"title":"...","duration_known":true,"reason":"коротко"}],"notes":["..."]}',
    `Дата: ${facts.date} (сегодня). Окно планирования: 08:00–22:00.`,
    `Свободные слоты: ${facts.free_slots.map((s) => `${s.start}–${s.end}`).join(", ") || "нет"}.`,
    `События календаря (нельзя трогать и пересекать): ${facts.events.map((e) => `${e.start}–${e.end} ${e.title}`).join("; ") || "нет"}.`,
    `Задачи (id, приоритет 0–3, известная длительность): ${facts.tasks
      .map((t) => `#${t.id} «${t.title}» prio=${t.priority}${t.duration_min ? ` dur=${t.duration_min}m` : " dur=?"}${t.overdue ? " ПРОСРОЧЕНА" : ""}${t.due_date ? ` due=${t.due_date}` : " без даты"}`)
      .join("; ") || "нет"}.`,
    "Правила:",
    "- Используй ТОЛЬКО известные длительности (dur); для dur=? бери 60 минут и ставь duration_known=false.",
    "- Блоки только внутри свободных слотов, без пересечений между собой и с событиями.",
    "- Просроченные и приоритетные (prio>=2) — в первые слоты. Сначала крупные, потом мелочь.",
    "- Не выдумывай задачи: task_id — только из списка; если задача не влезла — не включай её.",
    "- 1–2 коротких комментария в notes (по-русски).",
  ].join("\n");

  const reply = await call(
    [
      { role: "system", content: "Ты — детерминированный планировщик расписания. Отвечаешь исключительно JSON." },
      { role: "user", content: prompt },
    ],
    "plan_day",
  );

  const parsed = parseJsonReply(reply.content ?? "");
  const knownIds = new Set(facts.tasks.map((t) => t.id));
  const eventBounds = facts.events
    .map((e) => ({ from: minutesOf(e.start), to: minutesOf(e.end) }))
    .filter((b): b is { from: number; to: number } => b.from !== null && b.to !== null);

  const blocks: PlanBlock[] = [];
  const unplaced: { title: string; why: string }[] = [];
  const accepted: { from: number; to: number }[] = [];
  for (const raw of parsed.blocks ?? []) {
    const title = String(raw.title ?? "").slice(0, 120);
    const from = minutesOf(String(raw.start ?? ""));
    const to = minutesOf(String(raw.end ?? ""));
    if (!title || from === null || to === null || to <= from) {
      if (title) unplaced.push({ title, why: "некорректное время" });
      continue;
    }
    if (raw.task_id !== undefined && !knownIds.has(Number(raw.task_id))) {
      unplaced.push({ title, why: "неизвестная задача" });
      continue;
    }
    const overlapsEvent = eventBounds.some((b) => from < b.to && to > b.from);
    const overlapsBlock = accepted.some((b) => from < b.to && to > b.from);
    const insideWindow = from >= DAY_START_MIN && to <= DAY_END_MIN;
    if (overlapsEvent || overlapsBlock || !insideWindow) {
      unplaced.push({ title, why: "пересекает события, другие блоки или окно дня" });
      continue;
    }
    accepted.push({ from, to });
    blocks.push({
      start: String(raw.start),
      end: String(raw.end),
      ...(raw.task_id !== undefined ? { task_id: Number(raw.task_id) } : {}),
      title,
      duration_known: raw.duration_known !== false,
      ...(raw.reason ? { reason: String(raw.reason).slice(0, 140) } : {}),
    });
  }

  return { date: facts.date, blocks, unplaced, proposal: formatProposal(facts.date, blocks, unplaced, parsed.notes ?? []) };
}

interface ParsedPlan {
  blocks?: RawBlock[];
  notes?: string[];
}

/** Терпимый парсер: модель любит ```json-заборы и вводный текст. */
function parseJsonReply(text: string): ParsedPlan {
  const stripped = text.replace(/```(?:json)?/g, "").trim();
  const first = stripped.indexOf("{");
  const last = stripped.lastIndexOf("}");
  if (first === -1 || last <= first) return {};
  try {
    return JSON.parse(stripped.slice(first, last + 1)) as ParsedPlan;
  } catch {
    return {};
  }
}

// Заголовки предложения плана. Для es/en — i18n-ключи; для ru — инлайн
// (таблицы i18n получат русский на этапе 6), i18n на ru сейчас отдаёт es.
const HEADINGS = {
  es: {
    header: (d: string) => `📅 Plan para ${d}:`,
    empty: "No hay huecos libres o tareas adecuadas.",
    unplaced: "⚠️ No cupo:",
    note: (n: string) => `💡 ${n}`,
    footer: "Es una propuesta: nada se escribió en el calendario.",
  },
  en: {
    header: (d: string) => `📅 Plan for ${d}:`,
    empty: "No free slots or suitable tasks.",
    unplaced: "⚠️ Didn't fit:",
    note: (n: string) => `💡 ${n}`,
    footer: "It's a proposal: nothing was written to the calendar.",
  },
  ru: {
    header: (d: string) => `📅 План на ${d}:`,
    empty: "Свободных слотов или подходящих задач не нашлось.",
    unplaced: "⚠️ Не поместилось:",
    note: (n: string) => `💡 ${n}`,
    footer: "Это предложение: ничего в календарь не записано.",
  },
} as const;

function formatProposal(
  date: string,
  blocks: PlanBlock[],
  unplaced: { title: string; why: string }[],
  notes: string[],
): string {
  const h = HEADINGS[config.LANGUAGE === "en" ? "en" : config.LANGUAGE === "ru" ? "ru" : "es"];
  const lines: string[] = [h.header(date)];
  if (blocks.length) {
    for (const b of blocks) {
      const mark = b.duration_known ? "" : " (≈1ч, уточните)";
      const ref = b.task_id ? ` [#${b.task_id}]` : "";
      lines.push(`${b.start}–${b.end} • ${b.title}${ref}${mark}${b.reason ? ` — ${b.reason}` : ""}`);
    }
  } else {
    lines.push(h.empty);
  }
  if (unplaced.length) {
    lines.push("", h.unplaced);
    lines.push(unplaced.map((u) => `  • ${u.title} — ${u.why}`).join("\n"));
  }
  if (notes.length) lines.push("", ...notes.slice(0, 3).map((n) => h.note(n)));
  lines.push("", h.footer);
  return lines.join("\n");
}
