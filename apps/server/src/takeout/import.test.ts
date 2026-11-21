import { describe, expect, it } from "vitest";
import { zipSync, strToU8, type Zippable } from "fflate";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import {
  applyImport,
  buildImportPreview,
  dueDateOf,
  parseTakeoutZip,
  type TakeoutExport,
} from "./import.js";
import { pendingOps } from "../tasks/queue.js";

const TASKS_JSON_RU = JSON.stringify({
  "1": {
    title: "Мои задачи",
    schemaVersion: "v1.0.0",
    items: [
      { id: "gid-1", title: "Купить продукты", due: "2026-12-01T00:00:00.000Z", isCompleted: false },
      { id: "gid-2", title: "Сдать курсовую", notes: "черновик в облаке", due: "2026-12-15T00:00:00.000Z", isCompleted: true, completed: "2026-12-10T10:00:00.000Z" },
      { title: "Идея проекта", subStack: [{ title: "Набросать план" }] },
    ],
  },
  "2": {
    title: "20.11.26",
    items: [{ title: "Из списка с датой в имени" }],
  },
});

const makeZip = (entries: Record<string, string | Uint8Array>): Uint8Array => {
  // fflate принимает в zip-дереве только Uint8Array: строки конвертируем.
  const tree: Zippable = {};
  for (const [name, value] of Object.entries(entries)) {
    tree[name] = typeof value === "string" ? strToU8(value) : value;
  }
  return zipSync(tree);
};

const zipRu = () =>
  makeZip({
    "Takeout/Задачи/Tasks.json": TASKS_JSON_RU,
    "Takeout/Photos/photo.jpg": new Uint8Array([1, 2, 3]),
    "Takeout/Chrome/Bookmarks.html": "<html></html>",
  });

const importAll = (exp: TakeoutExport) => applyImport(exp);

describe("parseTakeoutZip", () => {
  it("читает только Tasks.json из папки «Задачи», посторонние файлы игнорирует", () => {
    const exp = parseTakeoutZip(zipRu());
    expect(exp.lists).toHaveLength(2);
    expect(exp.lists[0]!.title).toBe("Мои задачи");
    expect(exp.lists[0]!.tasks).toHaveLength(4); // 3 задачи + подзадача (плоско)
  });

  it("подзадачи импортируются плоско, периодичность из экспорта не выводится", () => {
    const exp = parseTakeoutZip(zipRu());
    const titles = exp.lists[0]!.tasks.map((t) => t.title);
    expect(titles).toContain("Набросать план");
  });

  it("дата в названии списка «20.11.26» не становится сроком задачи", () => {
    const exp = parseTakeoutZip(zipRu());
    const list = exp.lists.find((l) => l.title === "20.11.26")!;
    expect(list.tasks[0]!.dueDate).toBeNull();
    expect(list.tasks[0]!.title).toBe("Из списка с датой в имени");
  });

  it("dueDateOf берёт чистую дату и не выдумывает её из мусора", () => {
    expect(dueDateOf("2026-12-01T00:00:00.000Z")).toBe("2026-12-01");
    expect(dueDateOf("2026-12-01")).toBe("2026-12-01");
    expect(dueDateOf(undefined)).toBeNull();
    expect(dueDateOf("не дата")).toBeNull();
  });

  it("битый JSON внутри архива не роняет разбор", () => {
    const zip = makeZip({
      "Takeout/Задачи/Tasks.json": "{ это не json",
      "Takeout/Tasks/Tasks.json": TASKS_JSON_RU.replace("Купить продукты", "Из англ. папки"),
    });
    const exp = parseTakeoutZip(zip);
    // битый файл пропущен, валидный разобран (в нём два списка)
    expect(exp.lists).toHaveLength(2);
    expect(exp.lists[0]!.tasks[0]!.title).toBe("Из англ. папки");
  });
});

describe("applyImport + дедупликация", () => {
  it("импорт создаёт локальные задачи: source=takeout, google id пуст, очередь молчит", () => {
    const exp = parseTakeoutZip(zipRu());
    const res = importAll(exp);
    expect(res.inserted).toBe(5);
    const row = db
      .select()
      .from(schema.tasks)
      .where(eq(schema.tasks.title, "Купить продукты"))
      .get()!;
    expect(row.source).toBe("takeout");
    expect(row.googleTaskId).toBeNull();
    expect(row.dirty).toBe(0);
    expect(row.dueDate).toBe("2026-12-01");
    const completedRow = db
      .select()
      .from(schema.tasks)
      .where(eq(schema.tasks.title, "Сдать курсовую"))
      .get()!;
    expect(completedRow.status).toBe("completed");
    expect(completedRow.completedAt).not.toBeNull();
    expect(pendingOps()).toHaveLength(0); // в Google ничего не уходит
  });

  it("повторный импорт того же архива не создаёт дубликатов", () => {
    const exp = parseTakeoutZip(zipRu());
    const preview = buildImportPreview(exp);
    expect(preview.totalNew).toBe(0);
    expect(preview.totalDuplicates).toBe(5);
    const res = importAll(exp);
    expect(res.inserted).toBe(0);
    expect(res.skippedDuplicates).toBe(5);
    const count = db
      .select()
      .from(schema.tasks)
      .where(eq(schema.tasks.title, "Купить продукты"))
      .all().length;
    expect(count).toBe(1);
  });

  it("дедупликация против подключённого аккаунта: по google_task_id и по (список, название, дата)", () => {
    // Живая синхронизированная задача того же аккаунта
    const t = new Date().toISOString();
    db.insert(schema.taskLists)
      .values({ id: "list-live", title: "Работа", source: "google", updatedAt: t })
      .onConflictDoNothing()
      .run();
    db.insert(schema.tasks)
      .values({
        googleTaskId: "live-google-1",
        listId: "list-live",
        title: "Созвон с командой",
        dueDate: "2026-12-05",
        source: "google",
        dirty: 0,
        updatedAt: t,
      })
      .run();

    const exp: TakeoutExport = {
      lists: [
        {
          title: "Работа",
          tasks: [
            { title: "Созвон с командой", notes: "", dueDate: "2026-12-05", completed: false, deleted: false, googleId: "live-google-1" },
            { title: "Созвон с командой", notes: "", dueDate: "2026-12-05", completed: false, deleted: false, googleId: null },
            { title: "Другая задача", notes: "", dueDate: null, completed: false, deleted: false, googleId: null },
          ],
        },
      ],
    };
    const preview = buildImportPreview(exp);
    expect(preview.totalDuplicates).toBe(2); // по id и по (список, название, дата)
    expect(preview.totalNew).toBe(1);
    const res = importAll(exp);
    expect(res.inserted).toBe(1);
    expect(
      db.select().from(schema.tasks).where(eq(schema.tasks.title, "Созвон с командой")).all().length,
    ).toBe(1); // дубль не создался
  });

  it("удалённые в экспорте задачи не импортируются", () => {
    const exp: TakeoutExport = {
      lists: [
        {
          title: "Корзина",
          tasks: [
            { title: "Выброшенное", notes: "", dueDate: null, completed: false, deleted: true, googleId: null },
          ],
        },
      ],
    };
    const res = importAll(exp);
    expect(res.inserted).toBe(0);
    expect(
      db.select().from(schema.tasks).where(eq(schema.tasks.title, "Выброшенное")).all().length,
    ).toBe(0);
  });
});
