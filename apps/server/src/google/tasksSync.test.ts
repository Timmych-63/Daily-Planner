import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { localCreate, localUpdate, localComplete, archiveLocal, listLocalTasks } from "../tasks/model.js";
import { pendingOps } from "../tasks/queue.js";
import { drainQueue, syncAllLists, syncStatus, type GoogleTask, type TasksApi } from "./tasksSync.js";

// Полный fake Google Tasks API: состояние живёт в памяти, каждый вызов записывается.
// Счётчик id общий на файл: тесты делят одну БД, и google_task_id должен быть
// уникальным между ними.
const seq = { n: 0 };

function fakeApi(listId = "list-1") {
  const calls: string[] = [];
  const remote = new Map<string, GoogleTask & { listId: string }>();
  let failInserts = 0;

  const api: TasksApi = {
    async listLists() {
      calls.push("listLists");
      return [{ id: listId, title: "Мои задачи" }];
    },
    async listTasks(wantListId) {
      calls.push(`list:${wantListId}`);
      return [...remote.values()].filter((t) => t.listId === wantListId).map(({ listId: _l, ...t }) => t);
    },
    async insertTask(wantListId, task) {
      if (failInserts > 0) {
        failInserts -= 1;
        calls.push("insert:FAIL");
        throw new Error("ENETUNREACH: сеть недоступна");
      }
      calls.push("insert");
      const id = `s-${++seq.n}`;
      const item: GoogleTask & { listId: string } = {
        id,
        title: task.title,
        notes: task.notes,
        due: task.due,
        status: "needsAction",
        updated: "2026-11-20T11:00:00.000Z",
        listId: wantListId,
      };
      remote.set(id, item);
      return { ...item };
    },
    async patchTask(_listId, googleId, fields) {
      calls.push(`patch:${googleId}:${Object.keys(fields).join("+")}`);
      const item = remote.get(googleId);
      if (!item) throw new Error("404 task not found");
      Object.assign(item, fields);
    },
    async deleteTask(_listId, googleId) {
      calls.push(`delete:${googleId}`);
      remote.delete(googleId);
    },
  };
  return { api, remote, calls, listId, failNextInserts: (n: number) => (failInserts = n) };
}

const clearQueue = () => db.delete(schema.syncQueue).run();
const rows = () => db.select().from(schema.tasks).all();

describe("pull: полная синхронизация", () => {
  it("первый sync создаёт локальные задачи, второй — ничего не меняет (идемпотентность)", async () => {
    clearQueue();
    const { api, remote } = fakeApi();
    remote.set("s-pre", { id: "s-pre", title: "Из Google", due: "2026-11-25T00:00:00.000Z", status: "needsAction", updated: "2026-11-20T10:00:00.000Z", listId: "list-1" });

    const r1 = await syncAllLists(api);
    expect(r1.ok).toBe(true);
    expect(r1.lists).toBe(1);
    expect(r1.created).toBe(1);
    const local = rows().find((t) => t.googleTaskId === "s-pre")!;
    expect(local.dueDate).toBe("2026-11-25");
    expect(local.listId).toBe("list-1");

    const r2 = await syncAllLists(api);
    expect(r2.created).toBe(0);
    expect(r2.updated).toBe(1); // та же запись перепроверена, дублей нет
    expect(rows().filter((t) => t.googleTaskId === "s-pre")).toHaveLength(1);
  });

  it("локальная строка, пропавшая из pull, архивируется (удаление в Google → архив)", async () => {
    clearQueue();
    const { api } = fakeApi("list-2"); // свой список — чужие строки не цепляются
    const row = localCreate({ title: "Только локально создана" });
    // прикидываемся синхронизированной Google-задачей из list-2
    db.update(schema.tasks)
      .set({ googleTaskId: "s-gone", listId: "list-2", dirty: 0 })
      .where(eq(schema.tasks.id, row.id))
      .run();

    const r = await syncAllLists(api);
    expect(r.archived).toBe(1);
    const archived = rows().find((t) => t.googleTaskId === "s-gone")!;
    expect(archived.deletedAt).not.toBeNull(); // история сохранена
  });
});

describe("push: очередь операций", () => {
  it("create: в Google уходит чистая дата для задачи без времени", async () => {
    clearQueue();
    const { api, remote, calls } = fakeApi();
    localCreate({ title: "Сдать отчёт", dueDate: "2026-11-27", notes: "черновик" });

    const r = await drainQueue(api);
    expect(r.applied).toBe(1);
    expect(r.failed).toBe(0);
    expect(calls).toContain("insert");
    const item = [...remote.values()].find((t) => t.title === "Сдать отчёт")!;
    expect(item.due).toBe("2026-11-27"); // инвариант: без 00:00
    expect(item.notes).toBe("черновик");
    const local = rows().find((t) => t.title === "Сдать отчёт")!;
    expect(local.googleTaskId).toBe(item.id);
    expect(local.dirty).toBe(0);
    expect(pendingOps()).toHaveLength(0);
  });

  it("недоступность Google не ломает локальные операции: op ждёт с backoff и доезжает позже", async () => {
    clearQueue();
    const { api, remote, failNextInserts } = fakeApi();
    const row = localCreate({ title: "Не теряется при сбое", dueDate: "2026-11-28" });
    failNextInserts(1); // первая попытка вставки упадёт: сеть недоступна

    const r1 = await drainQueue(api);
    expect(r1.failed).toBe(1);
    expect(r1.applied).toBe(0);
    const op = pendingOps()[0]!;
    expect(op.attempts).toBe(1);
    expect(op.lastError).toContain("ENETUNREACH");
    expect(new Date(op.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    // локально задача видна и после сбоя
    expect(listLocalTasks({ includeCompleted: true }).find((t) => t.id === row.id)).toBeTruthy();

    // backoff истёк → вторая попытка доезжает
    db.update(schema.syncQueue)
      .set({ nextRunAt: new Date(Date.now() - 1000).toISOString() })
      .where(eq(schema.syncQueue.id, op.id))
      .run();
    const r2 = await drainQueue(api);
    expect(r2.applied).toBe(1);
    const local = rows().find((t) => t.id === row.id)!;
    expect(local.googleTaskId).toBe([...remote.values()][0]!.id);
    expect(local.dirty).toBe(0);
    expect(pendingOps()).toHaveLength(0);
  });

  it("complete и update доходят до Google; повторный drain idempotentен (нет повторных вызовов)", async () => {
    clearQueue();
    const { api, remote, calls } = fakeApi();
    const row = localCreate({ title: "Позвонить" });
    await drainQueue(api);
    const gid = [...remote.values()][0]!.id!;

    localUpdate(row.id, { title: "Позвонить врачу" });
    localComplete(row.id);
    calls.length = 0;
    const r = await drainQueue(api);
    expect(r.applied).toBe(2);
    expect(calls).toContain(`patch:${gid}:title+notes+due+status`);
    expect(calls).toContain(`patch:${gid}:status`);
    expect([...remote.values()][0]!.title).toBe("Позвонить врачу");
    expect([...remote.values()][0]!.status).toBe("completed");

    calls.length = 0;
    await drainQueue(api);
    expect(calls.filter((c) => c.startsWith("patch"))).toHaveLength(0); // очередь пуста
  });

  it("архивация с google id ставит delete; op удалённой задачи не падает после её исчезновения", async () => {
    clearQueue();
    const { api, remote } = fakeApi();
    const row = localCreate({ title: "Будет удалена" });
    await drainQueue(api);
    const gid = [...remote.values()][0]!.id!;
    expect(remote.has(gid)).toBe(true);

    archiveLocal(row.id);
    const r = await drainQueue(api);
    expect(r.applied).toBe(1);
    expect(remote.has(gid)).toBe(false); // из Google удалена
    // повторный drain — тихо, без ошибок
    const r2 = await drainQueue(api);
    expect(r2.failed).toBe(0);
  });

  it("op для архивированной задачи отбрасывается без похода в Google", async () => {
    clearQueue();
    const { api, calls } = fakeApi();
    const row = localCreate({ title: "Создана и тут же удалена" });
    archiveLocal(row.id); // create-оп отменён ещё на месте
    const r = await drainQueue(api);
    expect(r.applied).toBe(0);
    expect(r.dropped).toBe(0);
    expect(calls.filter((c) => c.startsWith("insert"))).toHaveLength(0);
  });
});

describe("диагностика", () => {
  it("syncStatus показывает состояние списков и очереди", async () => {
    clearQueue();
    const { api } = fakeApi("list-3"); // свой список: общая БД копит чужие списки
    await syncAllLists(api);
    localCreate({ title: "Что-то в очереди" });

    const status = syncStatus();
    expect(status.lists.find((l) => l.id === "list-3")).toBeTruthy();
    const state = status.syncState.find((s) => s.listId === "list-3")!;
    expect(state.lastSyncAt).not.toBeNull();
    expect(status.queue.pending).toBe(1);
    expect(status.queue.withErrors).toBe(0);
  });
});
