import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { listLocalTasks, getTaskById } from "./model.js";
import { pendingOps } from "./queue.js";
import {
  changeRecurringRule,
  completeTaskById,
  createRecurringTask,
  describeTaskInfo,
  getRuleByTask,
  instancesOfRule,
  moveTaskById,
  skipTaskById,
} from "./recurring.js";
import { drainQueue, type GoogleTask, type TasksApi } from "../google/tasksSync.js";

const clearQueue = () => db.delete(schema.syncQueue).run();

let seq = 0;
function fakeApi() {
  const remote = new Map<string, GoogleTask & { listId: string }>();
  const calls: string[] = [];
  const api: TasksApi = {
    async listLists() {
      return [{ id: "list-1", title: "Мои задачи" }];
    },
    async listTasks(listId) {
      return [...remote.values()].filter((t) => t.listId === listId).map(({ listId: _l, ...t }) => t);
    },
    async insertTask(listId, task) {
      calls.push("insert");
      const id = `g-${++seq}`;
      const item = { id, title: task.title, notes: task.notes, due: task.due, status: task.status ?? "needsAction", updated: "2026-11-20T12:00:00.000Z", listId };
      remote.set(id, item);
      return { ...item };
    },
    async patchTask(_listId, googleId, fields) {
      calls.push(`patch:${Object.keys(fields).join("+")}`);
      const item = remote.get(googleId);
      if (!item) throw new Error("404");
      Object.assign(item, fields);
    },
    async deleteTask(_listId, googleId) {
      calls.push(`delete:${googleId}`);
      remote.delete(googleId);
    },
  };
  return { api, remote, calls };
}

describe("createRecurringTask", () => {
  it("weekly: задача + активное правило + первый экземпляр + push в Google", () => {
    clearQueue();
    const res = createRecurringTask({
      task: { title: "Отчёт руководству", dueDate: "2026-11-20" },
      kind: "weekly",
    });
    if ("error" in res) throw new Error(res.error);
    expect(res.task.repeatRuleId).toBe(res.rule.id);
    expect(res.task.dueDate).toBe("2026-11-20");
    expect(res.rule.active).toBe(1);
    const instances = instancesOfRule(res.rule.id);
    expect(instances).toHaveLength(1);
    expect(instances[0]!.status).toBe("pending");
    expect(pendingOps().map((o) => o.op)).toEqual(["create"]); // обычный push, нативных Google-повторов нет
  });

  it("monthly без anchorDay: якорь фиксируется по первому экземпляру", () => {
    clearQueue();
    const res = createRecurringTask({
      task: { title: "Плата за квартиру", dueDate: "2026-01-31" },
      kind: "monthly",
    });
    if ("error" in res) throw new Error(res.error);
    expect(JSON.parse(res.rule.params).anchorDay).toBe(31);
  });

  it("некорректные параметры отклоняются", () => {
    const res = createRecurringTask({ task: { title: "x" }, kind: "by_days", params: { days: ["XX"] } });
    expect(res).toHaveProperty("error");
  });
});

describe("выполнение экземпляра — стратегия «одна Google-задача»", () => {
  it("завершение генерирует следующий экземпляр и ПАТЧИТ ту же Google-задачу (не создаёт новую)", async () => {
    clearQueue();
    const { api, remote, calls } = fakeApi();
    const created = createRecurringTask({
      task: { title: "Полить цветы", dueDate: "2026-11-20" },
      kind: "weekly",
    });
    if ("error" in created) throw new Error(created.error);
    await drainQueue(api); // Google: одна задача
    expect(remote.size).toBe(1);
    const gid = [...remote.keys()][0]!;

    clearQueue();
    const done = completeTaskById(created.task.id, "2026-11-20");
    if ("error" in done) throw new Error(done.error);
    expect(done.nextDue).toBe("2026-11-27");

    // локально: старая строка в архиве (история), новая — активный экземпляр
    const old = getTaskById(created.task.id)!;
    expect(old.deletedAt).not.toBeNull();
    const next = listLocalTasks({ includeCompleted: false }).find((t) => t.title === "Полить цветы")!;
    expect(next.dueDate).toBe("2026-11-27");
    expect(next.googleTaskId).toBe(gid); // ТОТ ЖЕ google id
    expect(next.repeatRuleId).toBe(created.rule.id);

    await drainQueue(api);
    expect(remote.size).toBe(1); // в Google по-прежнему одна задача — дубликатов нет
    expect(calls.filter((c) => c.startsWith("patch"))).toHaveLength(1);
    expect(remote.get(gid)!.due).toBe("2026-11-27"); // инвариант: задача без времени → чистая дата
    expect(remote.get(gid)!.status).toBe("needsAction");

    // история серии: выполненный + ожидающий экземпляры
    const rows = instancesOfRule(created.rule.id);
    expect(rows.map((r) => r.status).sort()).toEqual(["done", "pending"]);
  });

  it("«31-е число» живёт через короткие месяцы: 31.01 → 28.02 → 31.03", () => {
    clearQueue();
    const created = createRecurringTask({
      task: { title: "Аренда", dueDate: "2026-01-31" },
      kind: "monthly",
    });
    if ("error" in created) throw new Error(created.error);
    const d1 = completeTaskById(created.task.id, "2026-01-31");
    expect(d1).toHaveProperty("nextDue", "2026-02-28");
    const d2 = completeTaskById((d1 as { nextTaskId: number }).nextTaskId, "2026-02-28");
    expect(d2).toHaveProperty("nextDue", "2026-03-31");
  });

  it("лимит count: серия заканчивается честным завершением в Google", async () => {
    clearQueue();
    const { api, remote } = fakeApi();
    const created = createRecurringTask({
      task: { title: "Курс из 2 занятий", dueDate: "2026-11-10" },
      kind: "weekly",
      params: { count: 2 },
    });
    if ("error" in created) throw new Error(created.error);
    await drainQueue(api);
    const gid = [...remote.keys()][0]!;

    clearQueue();
    const d1 = completeTaskById(created.task.id, "2026-11-10");
    expect(d1).toHaveProperty("nextDue", "2026-11-17");
    const d2 = completeTaskById((d1 as { nextTaskId: number }).nextTaskId, "2026-11-17");
    expect(d2).toHaveProperty("nextDue", null);
    expect(getRuleByTask((d2 as { nextTaskId?: number }).nextTaskId ?? created.task.id)?.active ?? 0).toBe(0);

    await drainQueue(api);
    expect(remote.get(gid)!.status).toBe("completed"); // последняя задача завершена, не удалена
  });
});

describe("пропуск, перенос и изменение серии", () => {
  it("пропуск: экземпляр skipped, следующий создаётся от прежней даты", () => {
    clearQueue();
    const created = createRecurringTask({
      task: { title: "Уборка", dueDate: "2026-11-20" },
      kind: "weekly",
    });
    if ("error" in created) throw new Error(created.error);
    const res = skipTaskById(created.task.id, "2026-11-20");
    expect(res).toHaveProperty("nextDue", "2026-11-27");
    const rows = instancesOfRule(created.rule.id);
    expect(rows.map((r) => r.status).sort()).toEqual(["pending", "skipped"]);
    // пропущенная задача архивирована, новая активна (считаем только «Уборка»)
    expect(getTaskById(created.task.id)!.deletedAt).not.toBeNull();
    expect(
      listLocalTasks({ includeCompleted: false }).filter((t) => t.title === "Уборка"),
    ).toHaveLength(1);
  });

  it("перенос экземпляра: история moved + следующий считается от перенесённой даты", () => {
    clearQueue();
    const created = createRecurringTask({
      task: { title: "Созвон", dueDate: "2026-11-20" },
      kind: "weekly",
    });
    if ("error" in created) throw new Error(created.error);
    const moved = moveTaskById(created.task.id, "2026-11-22");
    expect(moved).toHaveProperty("dueDate", "2026-11-22");
    const rows = instancesOfRule(created.rule.id);
    expect(rows.map((r) => r.status).sort()).toEqual(["moved", "pending"]);

    const done = completeTaskById(created.task.id, "2026-11-22");
    expect(done).toHaveProperty("nextDue", "2026-11-29"); // от ПЕРЕНЕСЁННОЙ даты
  });

  it("изменение правила действует на будущие экземпляры: weekly → biweekly", () => {
    clearQueue();
    const created = createRecurringTask({
      task: { title: "Ревизия", dueDate: "2026-11-20" },
      kind: "weekly",
    });
    if ("error" in created) throw new Error(created.error);
    const changed = changeRecurringRule(created.task.id, { kind: "biweekly" });
    expect(changed).toHaveProperty("kind", "biweekly");
    const done = completeTaskById(created.task.id, "2026-11-20");
    expect(done).toHaveProperty("nextDue", "2026-12-04"); // +14, а не +7
  });

  it("обычная задача через completeTaskById — обычное завершение", async () => {
    clearQueue();
    const { api, remote } = fakeApi();
    const { localCreate } = await import("./model.js");
    const row = localCreate({ title: "Разовая" });
    await drainQueue(api);
    const gid = [...remote.keys()][0]!;
    clearQueue();
    const done = completeTaskById(row.id);
    expect(done).toHaveProperty("done", true);
    expect(done).toHaveProperty("nextDue", null);
    await drainQueue(api);
    expect(remote.get(gid)!.status).toBe("completed");
  });
});

describe("describeTaskInfo (кнопка «Подробнее»)", () => {
  it("описание правила и история серии", () => {
    clearQueue();
    const created = createRecurringTask({
      task: { title: "Отчёт", dueDate: "2026-11-20", priority: 3 },
      kind: "weekly",
    });
    if ("error" in created) throw new Error(created.error);
    completeTaskById(created.task.id, "2026-11-20");
    const info = describeTaskInfo((completeTaskById((created.task.id + 1), "2026-11-27") as { nextTaskId?: number }).nextTaskId ?? 0);
    // инфо по любой из строк серии
    const info2 = describeTaskInfo(created.task.id);
    if ("error" in info2) throw new Error(info2.error);
    expect(info2.rule?.kind).toBe("weekly");
    expect(info2.rule?.description).toContain("каждую неделю");
    expect(info2.instanceCount).toBeGreaterThanOrEqual(2);
    expect(info2.history.some((h) => h.status === "done")).toBe(true);
    void info;
  });
});
