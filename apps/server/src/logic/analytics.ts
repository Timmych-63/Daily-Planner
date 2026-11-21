import { and, asc, desc, eq, gte, isNull, lt, ne, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";

// Этап 7 (§16): аналитика на SQL — реальные времена из БД (completedAt,
// dueDate, movedTo), никаких оценок модели. Всё, что видит пользователь
// в разделе «Аналитика» и что получает бот для статистических вопросов,
// считается здесь.

const localNow = () => DateTime.now().setZone(config.TIMEZONE);
const isoDate = (dt: DateTime) => dt.toISODate()!;
const daysAgo = (n: number) => isoDate(localNow().minus({ days: n }));

export interface DayCount {
  date: string; // YYYY-MM-DD
  count: number;
}

/** Выполнение по дням: сколько задач завершено в каждый день окна. */
export function completionByDay(days: number): DayCount[] {
  const from = daysAgo(days);
  return db
    .select({
      day: sql<string>`substr(${schema.tasks.completedAt}, 1, 10)`,
      n: sql<number>`count(*)`,
    })
    .from(schema.tasks)
    .where(
      and(
        eq(schema.tasks.status, "completed"),
        isNull(schema.tasks.deletedAt),
        gte(schema.tasks.completedAt, from),
      ),
    )
    .groupBy(sql`1`)
    .orderBy(sql`1`)
    .all()
    .map((r) => ({ date: r.day, count: Number(r.n) }));
}

export interface OverdueItem {
  id: number;
  title: string;
  dueDate: string;
  daysOverdue: number;
}

export interface OverdueStats {
  count: number;
  oldestDaysOverdue: number;
  items: OverdueItem[]; // до 10 самых старых
}

/** Просрочки: активные задачи, у которых срок уже прошёл. */
export function overdueTasks(): OverdueStats {
  const today = isoDate(localNow());
  const rows = db
    .select()
    .from(schema.tasks)
    .where(
      and(
        eq(schema.tasks.status, "needsAction"),
        isNull(schema.tasks.deletedAt),
        lt(schema.tasks.dueDate, today),
        ne(schema.tasks.dueDate, ""),
      ),
    )
    .orderBy(asc(schema.tasks.dueDate))
    .all();
  const items: OverdueItem[] = rows.slice(0, 10).map((r) => ({
    id: r.id,
    title: r.title,
    dueDate: r.dueDate!,
    daysOverdue: Math.round(
      localNow().diff(DateTime.fromISO(r.dueDate!, { zone: config.TIMEZONE }), "days").days,
    ),
  }));
  return {
    count: rows.length,
    oldestDaysOverdue: items[0]?.daysOverdue ?? 0,
    items,
  };
}

export interface CompletionRate {
  dueInWindow: number; // задачи со сроком в окне
  completedInWindow: number; // из них выполнено
  pct: number; // 0–100, 0 если сроков не было
}

/** % выполнения: доля выполненных среди задач со сроком в окне. */
export function completionRate(days: number): CompletionRate {
  const from = daysAgo(days);
  const today = isoDate(localNow());
  const rows = db
    .select({ status: schema.tasks.status })
    .from(schema.tasks)
    .where(
      and(
        isNull(schema.tasks.deletedAt),
        gte(schema.tasks.dueDate, from),
        lt(schema.tasks.dueDate, today),
        ne(schema.tasks.dueDate, ""),
      ),
    )
    .all();
  const total = rows.length;
  const done = rows.filter((r) => r.status === "completed").length;
  return {
    dueInWindow: total,
    completedInWindow: done,
    pct: total === 0 ? 0 : Math.round((done / total) * 100),
  };
}

export interface MoveShare {
  resolved: number; // завершённых экземпляров повторов в окне (не pending)
  moved: number;
  skipped: number;
  movePct: number; // частота переносов, 0–100
}

/** Частота переносов: доля «moved» среди разрешённых экземпляров правил в окне. */
export function moveShare(days: number): MoveShare {
  const from = daysAgo(days);
  const rows = db
    .select({ status: schema.repeatInstances.status })
    .from(schema.repeatInstances)
    .where(
      and(
        ne(schema.repeatInstances.status, "pending"),
        gte(sql`coalesce(${schema.repeatInstances.completedAt}, ${schema.repeatInstances.movedTo}, ${schema.repeatInstances.dueDate})`, from),
      ),
    )
    .all();
  const resolved = rows.length;
  const moved = rows.filter((r) => r.status === "moved").length;
  const skipped = rows.filter((r) => r.status === "skipped").length;
  return {
    resolved,
    moved,
    skipped,
    movePct: resolved === 0 ? 0 : Math.round((moved / resolved) * 100),
  };
}

export interface Regularity {
  daysActive: number; // дней с хотя бы одной выполненной задачей
  daysWindow: number;
  pct: number;
}

/** Регулярность: доля дней окна, когда было хоть одно выполнение. */
export function regularity(days: number): Regularity {
  const active = completionByDay(days).length;
  return { daysActive: active, daysWindow: days, pct: Math.round((active / days) * 100) };
}

export interface CategoryLoad {
  categoryId: number; // имена категорий появляются через ИИ-предложения
  active: number;
  overdue: number;
}

/** Нагрузка по категориям: активные и просроченные задачи на категорию. */
export function categoryLoad(): CategoryLoad[] {
  const today = isoDate(localNow());
  const rows = db
    .select({ categoryIds: schema.tasks.categoryIds, status: schema.tasks.status, dueDate: schema.tasks.dueDate })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.status, "needsAction"), isNull(schema.tasks.deletedAt)))
    .all();
  const acc = new Map<number, CategoryLoad>();
  for (const r of rows) {
    for (const c of JSON.parse(r.categoryIds || "[]") as number[]) {
      const entry = acc.get(c) ?? { categoryId: c, active: 0, overdue: 0 };
      entry.active += 1;
      if (r.dueDate && r.dueDate < today) entry.overdue += 1;
      acc.set(c, entry);
    }
  }
  return [...acc.values()].sort((a, b) => b.active - a.active);
}

export interface RepeatHistoryItem {
  ruleId: number;
  taskId: number | null;
  taskTitle: string;
  dueDate: string | null;
  status: string;
  completedAt: string | null;
  movedTo: string | null;
}

/** История повторений: последние экземпляры всех правил (новые сверху). */
export function repeatHistory(limit = 20): RepeatHistoryItem[] {
  const rows = db
    .select()
    .from(schema.repeatInstances)
    .orderBy(desc(schema.repeatInstances.dueDate), desc(schema.repeatInstances.id))
    .limit(Math.min(100, Math.max(1, limit)))
    .all();
  const titles = new Map<number, string>();
  for (const r of rows) {
    if (r.taskId && !titles.has(r.taskId)) {
      const t = db
        .select({ title: schema.tasks.title })
        .from(schema.tasks)
        .where(eq(schema.tasks.id, r.taskId))
        .get();
      titles.set(r.taskId, t?.title ?? "(задача удалена)");
    }
  }
  return rows.map((r) => ({
    ruleId: r.ruleId,
    taskId: r.taskId,
    taskTitle: r.taskId ? (titles.get(r.taskId) ?? "(задача удалена)") : "(без задачи)",
    dueDate: r.dueDate,
    status: r.status,
    completedAt: r.completedAt,
    movedTo: r.movedTo,
  }));
}

export interface AnalyticsSnapshot {
  windowDays: number;
  generatedAt: string;
  completionByDay: DayCount[];
  overdue: OverdueStats;
  completionRate: CompletionRate;
  moveShare: MoveShare;
  regularity: Regularity;
  categoryLoad: CategoryLoad[];
  repeatHistory: RepeatHistoryItem[];
}

/** Весь срез одним вызовом — эндпоинт /api/analytics и блок фактов бота. */
export function analyticsSnapshot(days = 14): AnalyticsSnapshot {
  const windowDays = Math.min(90, Math.max(1, Math.round(days)));
  return {
    windowDays,
    generatedAt: localNow().toISO()!,
    completionByDay: completionByDay(windowDays),
    overdue: overdueTasks(),
    completionRate: completionRate(windowDays),
    moveShare: moveShare(windowDays),
    regularity: regularity(windowDays),
    categoryLoad: categoryLoad(),
    repeatHistory: repeatHistory(20),
  };
}

/** Компактный текстовый блок SQL-фактов для промпта агента (этап 7, п.2). */
export function analyticsFactsText(days = 14): string {
  const s = analyticsSnapshot(days);
  const daysLine = s.completionByDay.map((d) => `${d.date}: ${d.count}`).join(", ") || "нет";
  const cats =
    s.categoryLoad
      .slice(0, 8)
      .map((c) => `#${c.categoryId}: активных ${c.active}, просрочено ${c.overdue}`)
      .join("; ") || "нет";
  const repeats =
    s.repeatHistory
      .slice(0, 8)
      .map((r) => `${r.taskTitle} ${r.dueDate ?? ""} — ${r.status}`)
      .join("; ") || "нет";
  return [
    `СТАТИСТИКА (SQL, окно ${s.windowDays} дней; единственный источник чисел о статистике):`,
    `- Выполнено по дням: ${daysLine}.`,
    `- Просрочено сейчас: ${s.overdue.count} (самая старая — ${s.overdue.oldestDaysOverdue} дн.).`,
    `- Выполнение за окно: ${s.completionRate.completedInWindow} из ${s.completionRate.dueInWindow} (${s.completionRate.pct}%).`,
    `- Переносы повторов: ${s.moveShare.moved} из ${s.moveShare.resolved} (${s.moveShare.movePct}%), пропусков ${s.moveShare.skipped}.`,
    `- Регулярность: ${s.regularity.daysActive} из ${s.regularity.daysWindow} дней (${s.regularity.pct}%).`,
    `- Категории: ${cats}.`,
    `- История повторов: ${repeats}.`,
  ].join("\n");
}
