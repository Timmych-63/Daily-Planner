import { unzipSync } from "fflate";
import { db, schema } from "../db/index.js";

// Импорт Google Takeout (этап 3, ТЗ §10).
//
// Из архива читается ТОЛЬКО Tasks.json внутри папки «Задачи»/«Tasks» — все
// прочие файлы игнорируются, распаковка идёт в память (никаких записей на
// диск, zip-slip невозможен). Периодичность из экспорта НЕ выводится, дата в
// названии списка («20.11.26») — просто текст, никогда не срок задачи.
// Импортированные задачи — локальные (source=takeout, google_task_id=NULL):
// они не пушатся в Google, поэтому повторный импорт не создаёт дубликатов
// ни локально, ни в аккаунте.

export interface TakeoutTask {
  title: string;
  notes: string;
  /** YYYY-MM-DD или null («без времени»/«без даты»). */
  dueDate: string | null;
  completed: boolean;
  deleted: boolean;
  /** id из экспорта, если он там есть: ключ дедупликации с живым аккаунтом. */
  googleId: string | null;
}

export interface TakeoutList {
  title: string;
  tasks: TakeoutTask[];
}

export interface TakeoutExport {
  lists: TakeoutList[];
}

interface RawTakeoutItem {
  id?: string;
  title?: string;
  notes?: string;
  due?: string;
  status?: string;
  isCompleted?: boolean;
  completed?: string | boolean;
  isDeleted?: boolean;
  deleted?: boolean;
  subStack?: RawTakeoutItem[];
}

const TASKS_JSON = /(?:^|\/)(?:Задачи|Tasks)\/Tasks\.json$/i;

/** Дата из любого варианта (RFC3339 или чистая дата): первая часть YYYY-MM-DD. */
export function dueDateOf(due: unknown): string | null {
  const s = typeof due === "string" ? due : "";
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1]! : null;
}

export function parseTakeoutZip(zip: Uint8Array): TakeoutExport {
  const files = unzipSync(zip);
  const lists: TakeoutList[] = [];
  for (const [name, content] of Object.entries(files)) {
    if (!TASKS_JSON.test(name)) continue; // посторонние файлы архива игнорируются
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(content));
    } catch {
      continue; // битый JSON — этот файл пропускаем, остальное не трогаем
    }
    lists.push(...normalizeTasksJson(parsed));
  }
  return { lists };
}

function normalizeTasksJson(parsed: unknown): TakeoutList[] {
  const out: TakeoutList[] = [];
  const asRecord = (parsed ?? {}) as Record<string, unknown>;
  const sections: { title: string; items: RawTakeoutItem[] }[] = [];

  if (Array.isArray(asRecord.items)) {
    // Одиночный список: { title?, items: [...] }
    sections.push({ title: String(asRecord.title ?? "Tasks"), items: asRecord.items as RawTakeoutItem[] });
  } else {
    // Современный формат: { "1": { title, items }, "2": {...} }
    for (const value of Object.values(asRecord)) {
      const section = value as Record<string, unknown>;
      if (section && typeof section === "object" && Array.isArray(section.items)) {
        sections.push({
          title: String(section.title ?? "Tasks"),
          items: section.items as RawTakeoutItem[],
        });
      }
    }
  }

  for (const section of sections) {
    const tasks: TakeoutTask[] = [];
    const walk = (items: RawTakeoutItem[], depth = 0) => {
      for (const raw of items) {
        if (!raw || typeof raw !== "object") continue;
        const completed =
          raw.isCompleted === true || raw.status === "completed" || raw.completed === true;
        tasks.push({
          title: String(raw.title ?? "").trim() || "(без названия)",
          notes: String(raw.notes ?? ""),
          dueDate: dueDateOf(raw.due),
          completed,
          deleted: raw.isDeleted === true || raw.deleted === true,
          googleId: raw.id ? String(raw.id) : null,
        });
        // Подзадачи импортируются как обычные задачи (плоско); их вложенность
        // и периодичность из экспорта не восстанавливаются.
        if (depth < 5 && Array.isArray(raw.subStack)) walk(raw.subStack, depth + 1);
      }
    };
    walk(section.items);
    out.push({ title: section.title, tasks });
  }
  return out;
}

// ── Дедупликация и применение ─────────────────────────────────────────────

export interface ImportPreview {
  lists: { title: string; total: number; duplicates: number; toImport: number }[];
  totalTasks: number;
  totalDuplicates: number;
  totalNew: number;
}

/** Ключ существующей строки: «список | название | дата». */
function tripleKey(listTitle: string, title: string, dueDate: string | null): string {
  return `${listTitle}|${title}|${dueDate ?? ""}`;
}

function dedupeSets() {
  const existing = db.select().from(schema.tasks).all();
  const listTitles = new Map(
    db.select().from(schema.taskLists).all().map((l) => [l.id, l.title] as const),
  );
  const byGoogleId = new Set(
    existing.map((t) => t.googleTaskId).filter((id): id is string => Boolean(id)),
  );
  const byTriple = new Set(
    existing.map((t) => tripleKey(listTitles.get(t.listId ?? "") ?? "", t.title, t.dueDate)),
  );
  return { byGoogleId, byTriple };
}

/** Предпросмотр: списки, счётчики, найденные дубликаты — только предложения. */
export function buildImportPreview(exp: TakeoutExport): ImportPreview {
  const { byGoogleId, byTriple } = dedupeSets();
  const preview: ImportPreview = { lists: [], totalTasks: 0, totalDuplicates: 0, totalNew: 0 };
  for (const list of exp.lists) {
    let duplicates = 0;
    let toImport = 0;
    for (const task of list.tasks) {
      preview.totalTasks += 1;
      const dup =
        (task.googleId !== null && byGoogleId.has(task.googleId)) ||
        byTriple.has(tripleKey(list.title, task.title, task.dueDate));
      if (dup) duplicates += 1;
      else toImport += 1;
    }
    preview.lists.push({ title: list.title, total: list.tasks.length, duplicates, toImport });
    preview.totalDuplicates += duplicates;
    preview.totalNew += toImport;
  }
  return preview;
}

/** Вставляет НЕ-дубликаты как локальные задачи. В Google ничего не уходит. */
export function applyImport(exp: TakeoutExport): { inserted: number; skippedDuplicates: number } {
  const { byGoogleId, byTriple } = dedupeSets();
  let inserted = 0;
  let skippedDuplicates = 0;
  for (const list of exp.lists) {
    const t = new Date().toISOString();
    const listId = `takeout:${list.title}`;
    db.insert(schema.taskLists)
      .values({ id: listId, title: list.title, source: "takeout", updatedAt: t })
      .onConflictDoNothing({ target: schema.taskLists.id })
      .run();
    for (const task of list.tasks) {
      const dup =
        (task.googleId !== null && byGoogleId.has(task.googleId)) ||
        byTriple.has(tripleKey(list.title, task.title, task.dueDate));
      if (dup || task.deleted) {
        skippedDuplicates += dup ? 1 : 0;
        continue;
      }
      db.insert(schema.tasks)
        .values({
          listId,
          title: task.title,
          notes: task.notes,
          dueDate: task.dueDate,
          status: task.completed ? "completed" : "needsAction",
          completedAt: task.completed ? t : null,
          source: "takeout",
          dirty: 0,
          updatedAt: t,
        })
        .run();
      // Новый ключ дедупликации виден следующим спискам и повторным импортам.
      byTriple.add(tripleKey(list.title, task.title, task.dueDate));
      inserted += 1;
    }
  }
  return { inserted, skippedDuplicates };
}
