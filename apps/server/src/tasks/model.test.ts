import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import {
  archiveLocal,
  buildDuePayload,
  listLocalTasks,
  localComplete,
  localCreate,
  localUpdate,
  localDateOfGoogleDue,
  parsePriorityNotes,
  upsertFromGoogle,
  type GoogleTask,
  type PullCounts,
} from "./model.js";
import { pendingOps } from "./queue.js";

const counts = (): PullCounts => ({ created: 0, updated: 0, archived: 0, keptDirty: 0 });

const gt = (id: string, over: Partial<GoogleTask> = {}): GoogleTask => ({
  id,
  title: `Задача ${id}`,
  notes: "",
  status: "needsAction",
  updated: "2026-11-20T10:00:00.000Z",
  ...over,
});

const clearQueue = () => db.delete(schema.syncQueue).run();
const byGoogle = (gid: string) =>
  db.select().from(schema.tasks).where(eq(schema.tasks.googleTaskId, gid)).get()!;

describe("инвариант даты в Google (ТЗ §6)", () => {
  it("задача без времени уходит в Google как чистая дата — без 00:00", () => {
    expect(buildDuePayload("2026-11-25", false)).toBe("2026-11-25");
  });

  it("задача со временем уходит как полдень UTC — дата не съезжает ни в одном поясе", () => {
    expect(buildDuePayload("2026-11-25", true)).toBe("2026-11-25T12:00:00.000Z");
  });

  it("дата из Google берётся из строки UTC без конверсии пояса", () => {
    // 00:00Z в Америке/Santiago — это ещё 24-е число: конверсия потеряла бы день.
    expect(localDateOfGoogleDue("2026-11-25T00:00:00.000Z")).toBe("2026-11-25");
    expect(localDateOfGoogleDue("2026-11-25")).toBe("2026-11-25");
    expect(localDateOfGoogleDue(undefined)).toBeNull();
    expect(localDateOfGoogleDue("мусор")).toBeNull();
  });
});

describe("parsePriorityNotes", () => {
  it("разбирает «Prioridad: Alta» первой строкой и убирает её из notes", () => {
    const r = parsePriorityNotes("Prioridad: Alta\nСдать отчёт до вечера");
    expect(r.priority).toBe(3);
    expect(r.notes).toBe("Сдать отчёт до вечера");
  });

  it("не ломается на обычных заметках", () => {
    expect(parsePriorityNotes("Просто текст")).toEqual({ priority: 0, notes: "Просто текст" });
  });
});

describe("локальные операции и очередь", () => {
  it("localCreate ставит dirty и создаёт op create; архивация отменяет его (в Google ничего не попадёт)", () => {
    const row = localCreate({ title: "Купить хлеб", dueDate: "2026-11-21" });
    expect(row.dirty).toBe(1);
    expect(row.hasTime).toBe(0);
    expect(pendingOps().map((o) => o.op)).toEqual(["create"]);

    archiveLocal(row.id);
    expect(listLocalTasks({ includeCompleted: true }).find((t) => t.id === row.id)).toBeUndefined();
    expect(pendingOps()).toHaveLength(0); // create отменён, delete не нужен: googleTaskId пуст
  });

  it("обновление зеркалируемых полей ставит op update, локальных — нет", () => {
    const row = localCreate({ title: "Позвонить" });
    clearQueue();

    localUpdate(row.id, { priority: 3, reminderAt: "2026-11-21T09:00:00" });
    expect(pendingOps()).toHaveLength(0); // приоритет и напоминание — только локально

    // притворимся, что задача уже в Google
    db.update(schema.tasks)
      .set({ googleTaskId: "g-1", dirty: 0 })
      .where(eq(schema.tasks.id, row.id))
      .run();

    localUpdate(row.id, { title: "Позвонить маме" });
    expect(pendingOps().map((o) => o.op)).toEqual(["update"]);
    const fresh = listLocalTasks({ includeCompleted: true }).find((t) => t.id === row.id)!;
    expect(fresh.dirty).toBe(1);
    expect(fresh.priority).toBe(3); // локальные метаданные на месте
  });

  it("выполнение → op complete; выполнить-снять-выполнить даёт два op complete (ключ по времени)", () => {
    const row = localCreate({ title: "Оплатить" });
    db.update(schema.tasks)
      .set({ googleTaskId: "g-2", dirty: 0 })
      .where(eq(schema.tasks.id, row.id))
      .run();
    clearQueue();

    localComplete(row.id);
    expect(pendingOps().filter((o) => o.op === "complete")).toHaveLength(1);

    localUpdate(row.id, { status: "needsAction" });
    localComplete(row.id);
    expect(pendingOps().filter((o) => o.op === "complete")).toHaveLength(2);
  });
});

describe("слияние pull-стороны", () => {
  it("новая Google-задача создаётся чистой, повторный pull не дублирует", () => {
    const c = counts();
    upsertFromGoogle("@default", gt("r-1", { due: "2026-11-25T00:00:00.000Z" }), c);
    expect(c.created).toBe(1);
    const task = byGoogle("r-1");
    expect(task.dueDate).toBe("2026-11-25");
    expect(task.hasTime).toBe(0);
    expect(task.dirty).toBe(0);

    const c2 = counts();
    upsertFromGoogle("@default", gt("r-1"), c2);
    expect(c2.created).toBe(0);
    expect(c2.updated).toBe(1);
    expect(db.select().from(schema.tasks).where(eq(schema.tasks.googleTaskId, "r-1")).all()).toHaveLength(1);
  });

  it("обновление заголовка в Google не затирает локальные метаданные", () => {
    upsertFromGoogle("@default", gt("r-2"), counts());
    const task = byGoogle("r-2");
    db.update(schema.tasks)
      .set({ priority: 2, reminderAt: "2026-11-25T09:30:00" })
      .where(eq(schema.tasks.id, task.id))
      .run();

    upsertFromGoogle("@default", gt("r-2", { title: "Новое имя из Google" }), counts());
    const merged = byGoogle("r-2");
    expect(merged.title).toBe("Новое имя из Google");
    expect(merged.priority).toBe(2);
    expect(merged.reminderAt).toBe("2026-11-25T09:30:00");
  });

  it("dirty-строка не перезаписывается Google — локальная правка победит при push", () => {
    upsertFromGoogle("@default", gt("r-3"), counts());
    const task = byGoogle("r-3");
    localUpdate(task.id, { title: "Локальная правка" });

    const c = counts();
    upsertFromGoogle("@default", gt("r-3", { title: "Правка из Google" }), c);
    expect(c.keptDirty).toBe(1);
    expect(byGoogle("r-3").title).toBe("Локальная правка");
  });

  it("удаление в Google архивирует локальную задачу, а не удаляет её; отложенные ops сбрасываются", () => {
    upsertFromGoogle("@default", gt("r-4"), counts());
    const task = byGoogle("r-4");
    localUpdate(task.id, { title: "правка" }); // отложенный update в очереди
    clearQueue(); // сбрасываем мусор от прошлых тестов; localUpdate-оп r-4 создадим заново
    localUpdate(task.id, { title: "правка ещё раз" });

    const c = counts();
    upsertFromGoogle("@default", gt("r-4", { deleted: true }), c);
    expect(c.archived).toBe(1);
    expect(listLocalTasks({ includeCompleted: true }).find((t) => t.googleTaskId === "r-4")).toBeUndefined();
    // история сохранена: строка есть, но в архиве
    const archived = db.select().from(schema.tasks).where(eq(schema.tasks.googleTaskId, "r-4")).get()!;
    expect(archived.deletedAt).not.toBeNull();
    expect(pendingOps()).toHaveLength(0); // update отменён, delete не нужен
  });
});
