import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { executeTool, type ToolContext } from "./index.js";

const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({ ...over });

interface TaskSummary {
  id: string;
  title: string;
  completed: boolean;
}

const list = async (showCompleted = false) =>
  (await executeTool("list_tasks", { show_completed: showCompleted }, ctx())) as TaskSummary[];

describe("agent-tools задач поверх локальной модели", () => {
  it("create_task: локальная запись + очередь, id local-N, приоритет из заметки", async () => {
    const res = (await executeTool(
      "create_task",
      { title: "Сдать отчёт", due_date: "2026-11-30", notes: "Prioridad: Alta\nчерновик" },
      ctx(),
    )) as TaskSummary & { queued: boolean };
    expect(res.queued).toBe(true);
    expect(res.id).toMatch(/^local-\d+$/);
    expect(res.completed).toBe(false);
    expect((await list()).find((t) => t.title === "Сдать отчёт")).toBeTruthy();
  });

  it("create_task отвергает дату со временем: Google Tasks хранит только дату", async () => {
    const res = (await executeTool(
      "create_task",
      { title: "x", due_date: "2026-11-30T15:00:00" },
      ctx(),
    )) as { error: string };
    expect(res.error).toContain("YYYY-MM-DD");
  });

  it("complete_task работает и по google id, и по local-N", async () => {
    const created = (await executeTool("create_task", { title: "Оплатить" }, ctx())) as {
      id: string;
    };
    const localId = Number(created.id.replace("local-", ""));
    db.update(schema.tasks)
      .set({ googleTaskId: "tt-google-1", dirty: 0 })
      .where(eq(schema.tasks.id, localId))
      .run();

    expect(await executeTool("complete_task", { task_id: "tt-google-1" }, ctx())).toEqual({
      completed: true,
    });
    // снять и выполнить заново по local-N
    db.update(schema.tasks)
      .set({ status: "needsAction", completedAt: null })
      .where(eq(schema.tasks.id, localId))
      .run();
    expect(await executeTool("complete_task", { task_id: `local-${localId}` }, ctx())).toEqual({
      completed: true,
    });
  });

  it("complete_task с выдуманным id даёт ошибку (read-before-write)", async () => {
    const res = (await executeTool(
      "complete_task",
      { task_id: "unknown-google-id-xyz" },
      ctx(),
    )) as { error: string };
    expect(res.error).toContain("No existe");
  });

  it("delete_task: без подтверждения — карточка, с подтверждением — архивация", async () => {
    const created = (await executeTool("create_task", { title: "Удалить меня" }, ctx())) as {
      id: string;
      title: string;
    };
    const staged = (await executeTool(
      "delete_task",
      { task_id: created.id, title: created.title },
      ctx(),
    )) as { staged: boolean };
    expect(staged.staged).toBe(true);

    const done = await executeTool("delete_task", { task_id: created.id }, ctx({ confirmed: true }));
    expect(done).toEqual({ deleted: true });
    expect((await list(true)).find((t) => t.id === created.id)).toBeUndefined();
  });
});
