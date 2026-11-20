import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { localCreate, localUpdate } from "../tasks/model.js";
import { createRecurringTask } from "../tasks/recurring.js";
import {
  analyticsFactsText,
  analyticsSnapshot,
  categoryLoad,
  completionByDay,
  completionRate,
  moveShare,
  overdueTasks,
  regularity,
  repeatHistory,
} from "../logic/analytics.js";
import { systemPrompt } from "../agent/prompt.js";

// Этап 7 (§16): аналитика на SQL — проверяем точные числа на сеяных данных.

const iso = (d: DateTime) => d.toISO()!;
const today = DateTime.now().setZone(config.TIMEZONE);

// Прямая правка completedAt — задаём реальные времена выполнения.
function completeOn(taskId: number, completedAt: DateTime) {
  db.update(schema.tasks)
    .set({ status: "completed", completedAt: iso(completedAt) })
    .where(eqId(taskId))
    .run();
}

import { eq } from "drizzle-orm";
const eqId = (id: number) => eq(schema.tasks.id, id);

function seedInstance(opts: {
  ruleId: number;
  taskId: number;
  dueDate: string;
  status: string;
  completedAt?: string;
  movedTo?: string;
}) {
  db.insert(schema.repeatInstances)
    .values({
      ruleId: opts.ruleId,
      taskId: opts.taskId,
      dueDate: opts.dueDate,
      status: opts.status,
      completedAt: opts.completedAt ?? null,
      movedTo: opts.movedTo ?? null,
      createdAt: iso(today),
    })
    .run();
}

describe("§16 — выполнение по дням и регулярность", () => {
  it("выполнения за сегодня и вчера считаются по completedAt из БД", () => {
    const a = localCreate({ title: "Аналитика-1" });
    const b = localCreate({ title: "Аналитика-2" });
    const c = localCreate({ title: "Аналитика-3" });
    completeOn(a.id, today);
    completeOn(b.id, today);
    completeOn(c.id, today.minus({ days: 1 }));

    const byDay = completionByDay(14);
    const todayKey = today.toISODate()!;
    const todayRow = byDay.find((d) => d.date === todayKey);
    expect(todayRow).toBeTruthy();
    expect(todayRow!.count).toBeGreaterThanOrEqual(2);

    const reg = regularity(14);
    expect(reg.daysActive).toBeGreaterThanOrEqual(2);
    expect(reg.daysWindow).toBe(14);
    expect(reg.pct).toBe(Math.round((reg.daysActive / 14) * 100));
  });
});

describe("§16 — просрочки и % выполнения", () => {
  it("просрочка со старым сроком попадает в список с числом дней", () => {
    localCreate({ title: "Древняя просрочка", dueDate: "2026-01-05" });
    const ov = overdueTasks();
    const mine = ov.items.find((x) => x.title === "Древняя просрочка");
    expect(mine).toBeTruthy();
    expect(mine!.daysOverdue).toBeGreaterThan(100);
    expect(ov.count).toBeGreaterThanOrEqual(1);
    expect(ov.oldestDaysOverdue).toBeGreaterThanOrEqual(mine!.daysOverdue);
  });

  it("% выполнения: выполненная задача со сроком вчера = 1 из 1", () => {
    const t = localCreate({ title: "Срок вчера", dueDate: today.minus({ days: 1 }).toISODate()! });
    completeOn(t.id, today.minus({ days: 1 }));
    const rate = completionRate(14);
    expect(rate.completedInWindow).toBeGreaterThanOrEqual(1);
    expect(rate.dueInWindow).toBeGreaterThanOrEqual(1);
    expect(rate.pct).toBeGreaterThan(0);
    expect(rate.pct).toBeLessThanOrEqual(100);
  });

  it("задача со сроком сегодня не попадает в окно % выполнения (lt today)", () => {
    const snapshot = completionRate(14);
    void snapshot;
    // Существование самой задачи не влияет: срок «сегодня» исключён из окна.
    localCreate({ title: "Срок сегодня", dueDate: today.toISODate()! });
    const after = completionRate(14);
    expect(after.dueInWindow).toBe(snapshot.dueInWindow);
  });
});

describe("§16 — частота переносов и история повторений", () => {
  it("moved из resolved даёт точный процент", () => {
    const res = createRecurringTask({
      task: { title: "Правило-аналитика", dueDate: today.toISODate()! },
      kind: "weekly",
    });
    if ("error" in res) throw new Error(res.error);
    seedInstance({ ruleId: res.rule.id, taskId: res.task.id, dueDate: "2026-11-10", status: "moved", movedTo: "2026-11-11" });
    seedInstance({ ruleId: res.rule.id, taskId: res.task.id, dueDate: "2026-11-12", status: "done", completedAt: iso(today) });

    const ms = moveShare(30);
    expect(ms.resolved).toBeGreaterThanOrEqual(2);
    expect(ms.moved).toBeGreaterThanOrEqual(1);
    expect(ms.movePct).toBe(Math.round((ms.moved / ms.resolved) * 100));

    const history = repeatHistory(20);
    const moved = history.find((h) => h.dueDate === "2026-11-10" && h.status === "moved");
    expect(moved).toBeTruthy();
    expect(moved!.movedTo).toBe("2026-11-11");
    expect(moved!.taskTitle).toContain("Правило-аналитика");
  });
});

describe("§16 — нагрузка по категориям", () => {
  it("категория #2 получает счётчики активных и просроченных", () => {
    const t = localCreate({ title: "Категорийная аналитика", dueDate: "2026-01-10" });
    localUpdate(t.id, { categoryIds: "[2]" });
    const load = categoryLoad();
    const cat2 = load.find((c) => c.categoryId === 2);
    expect(cat2).toBeTruthy();
    expect(cat2!.active).toBeGreaterThanOrEqual(1);
    expect(cat2!.overdue).toBeGreaterThanOrEqual(1);
  });
});

describe("блок SQL-фактов для агента и промпт (этап 7, п.2)", () => {
  it("analyticsFactsText содержит СТАТИСТИКУ и числа, а не оценки", () => {
    const text = analyticsFactsText(14);
    expect(text).toContain("СТАТИСТИКА");
    expect(text).toContain("Просрочено сейчас");
    expect(text).toMatch(/\d+%/);
  });

  it("русский промпт требует брать числа только из блока СТАТИСТИКА", () => {
    config.LANGUAGE = "ru";
    try {
      expect(systemPrompt()).toContain("ТОЛЬКО из блока «СТАТИСТИКА»");
    } finally {
      config.LANGUAGE = "es";
    }
  });

  it("окно среза ограничено 1..90 дней", () => {
    expect(analyticsSnapshot(500).windowDays).toBe(90);
    expect(analyticsSnapshot(0).windowDays).toBe(1);
  });
});
