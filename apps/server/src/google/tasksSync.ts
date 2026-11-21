import { eq } from "drizzle-orm";
import { google } from "googleapis";
import { db, schema } from "../db/index.js";
import { getAuthedClient, isGoogleConnected } from "./auth.js";
import {
  archiveLocal,
  buildDuePayload,
  getTaskById,
  upsertFromGoogle,
  type GoogleTask,
  type PullCounts,
  type TaskRow,
} from "../tasks/model.js";
import { backoffMs, dueOps } from "../tasks/queue.js";

// Two-way sync engine (stage 3). Pull: every Google list is fetched in full
// (deletions included) and merged into the local table. Push: queued local
// edits are applied to Google in order. Google being unreachable never throws
// out of here — the caller gets a report, the queue keeps retrying.

export interface TasksApi {
  listLists(): Promise<{ id: string; title: string }[]>;
  listTasks(listId: string): Promise<GoogleTask[]>;
  insertTask(listId: string, task: GoogleTask): Promise<GoogleTask>;
  patchTask(listId: string, googleId: string, fields: Partial<GoogleTask>): Promise<void>;
  deleteTask(listId: string, googleId: string): Promise<void>;
}

export type { GoogleTask } from "../tasks/model.js";

interface RawTask {
  id?: string | null;
  title?: string | null;
  notes?: string | null;
  due?: string | null;
  status?: string | null;
  deleted?: boolean | null;
  completed?: string | null;
  updated?: string | null;
}

function mapItem(t: RawTask): GoogleTask {
  return {
    id: t.id ?? undefined,
    title: t.title ?? undefined,
    notes: t.notes ?? undefined,
    due: t.due ?? undefined,
    status: t.status ?? undefined,
    deleted: t.deleted ?? undefined,
    completed: t.completed ?? undefined,
    updated: t.updated ?? undefined,
  };
}

function rawApi() {
  return google.tasks({ version: "v1", auth: getAuthedClient() });
}

/** The real Google Tasks API; tests inject a fake TasksApi instead. */
export function googleTasksApi(): TasksApi {
  return {
    async listLists() {
      const res = await rawApi().tasklists.list({ maxResults: 100 });
      return (res.data.items ?? [])
        .map((l) => ({ id: l.id ?? "", title: l.title ?? "" }))
        .filter((l) => l.id !== "");
    },

    async listTasks(listId) {
      const items: GoogleTask[] = [];
      let pageToken: string | undefined;
      do {
        const res = await rawApi().tasks.list({
          tasklist: listId,
          maxResults: 100,
          showCompleted: true,
          showHidden: true,
          showDeleted: true,
          ...(pageToken ? { pageToken } : {}),
        });
        for (const t of res.data.items ?? []) items.push(mapItem(t));
        pageToken = res.data.nextPageToken ?? undefined;
      } while (pageToken);
      return items;
    },

    async insertTask(listId, task) {
      const res = await rawApi().tasks.insert({ tasklist: listId, requestBody: task });
      return mapItem(res.data);
    },

    async patchTask(listId, googleId, fields) {
      await rawApi().tasks.patch({ tasklist: listId, task: googleId, requestBody: fields });
    },

    async deleteTask(listId, googleId) {
      await rawApi().tasks.delete({ tasklist: listId, task: googleId });
    },
  };
}

// ── Push side ─────────────────────────────────────────────────────────────

export interface DrainReport {
  applied: number;
  failed: number;
  dropped: number;
  errors: string[];
}

/**
 * Applies every queued op whose backoff expired. Each op carries only the
 * local id: the current row state is what actually reaches Google, so retries
 * after failures push the freshest values. Failures get exponential backoff;
 * ops pointing at tasks that vanished meanwhile are dropped.
 */
export async function drainQueue(api: TasksApi = googleTasksApi()): Promise<DrainReport> {
  const report: DrainReport = { applied: 0, failed: 0, dropped: 0, errors: [] };
  for (const op of dueOps(new Date().toISOString())) {
    // A delete op carries the google id snapshot in the queue row itself: the
    // local row is normally archived by now, and that is expected, not an error.
    if (op.op === "delete") {
      const gid = op.googleTaskId ?? (op.localId ? getTaskById(op.localId)?.googleTaskId : undefined);
      if (gid) {
        try {
          await api.deleteTask(getTaskById(op.localId ?? -1)?.listId ?? "@default", gid);
          report.applied += 1;
        } catch (err) {
          const message = (err as Error).message.slice(0, 300);
          db.update(schema.syncQueue)
            .set({
              attempts: op.attempts + 1,
              nextRunAt: new Date(Date.now() + backoffMs(op.attempts)).toISOString(),
              lastError: message,
            })
            .where(eq(schema.syncQueue.id, op.id))
            .run();
          report.failed += 1;
          report.errors.push(`delete #${op.localId}: ${message}`);
          continue;
        }
      } else {
        report.dropped += 1;
      }
      db.delete(schema.syncQueue).where(eq(schema.syncQueue.id, op.id)).run();
      continue;
    }

    const row: TaskRow | undefined = op.localId ? getTaskById(op.localId) : undefined;
    if (!row || row.deletedAt) {
      // The task was archived or is gone while this op waited — nothing to push.
      db.delete(schema.syncQueue).where(eq(schema.syncQueue.id, op.id)).run();
      report.dropped += 1;
      continue;
    }
    const listId = row.listId ?? "@default";
    const duePayload = row.dueDate
      ? buildDuePayload(row.dueDate, row.hasTime === 1)
      : undefined;
    try {
      switch (op.op) {
        case "create": {
          if (row.googleTaskId) {
            // A previous attempt created it but the response got lost: keep the id.
            db.delete(schema.syncQueue).where(eq(schema.syncQueue.id, op.id)).run();
            report.applied += 1;
            break;
          }
          const created = await api.insertTask(listId, {
            title: row.title,
            notes: row.notes || undefined,
            due: duePayload,
          });
          db.update(schema.tasks)
            .set({
              googleTaskId: created.id ?? null,
              googleUpdated: created.updated ?? null,
              dirty: 0,
              updatedAt: new Date().toISOString(),
            })
            .where(eq(schema.tasks.id, row.id))
            .run();
          db.delete(schema.syncQueue).where(eq(schema.syncQueue.id, op.id)).run();
          report.applied += 1;
          break;
        }
        case "update": {
          if (!row.googleTaskId) throw new Error("нет google_task_id для update");
          await api.patchTask(listId, row.googleTaskId, {
            title: row.title,
            notes: row.notes || undefined,
            due: duePayload,
            // Recycled recurring instances reuse the same Google task: if the
            // user completed it in Google meanwhile, the patch brings it back.
            status: row.status === "completed" ? "completed" : "needsAction",
          });
          db.update(schema.tasks).set({ dirty: 0, updatedAt: new Date().toISOString() })
            .where(eq(schema.tasks.id, row.id)).run();
          db.delete(schema.syncQueue).where(eq(schema.syncQueue.id, op.id)).run();
          report.applied += 1;
          break;
        }
        case "complete": {
          if (!row.googleTaskId) throw new Error("нет google_task_id для complete");
          await api.patchTask(listId, row.googleTaskId, { status: "completed" });
          db.update(schema.tasks).set({ dirty: 0, updatedAt: new Date().toISOString() })
            .where(eq(schema.tasks.id, row.id)).run();
          db.delete(schema.syncQueue).where(eq(schema.syncQueue.id, op.id)).run();
          report.applied += 1;
          break;
        }
        default:
          db.delete(schema.syncQueue).where(eq(schema.syncQueue.id, op.id)).run();
          report.dropped += 1;
      }
    } catch (err) {
      const message = (err as Error).message.slice(0, 300);
      db.update(schema.syncQueue)
        .set({
          attempts: op.attempts + 1,
          nextRunAt: new Date(Date.now() + backoffMs(op.attempts)).toISOString(),
          lastError: message,
        })
        .where(eq(schema.syncQueue.id, op.id))
        .run();
      report.failed += 1;
      report.errors.push(`${op.op} #${op.localId}: ${message}`);
    }
  }
  return report;
}

// ── Pull side ─────────────────────────────────────────────────────────────

export interface SyncReport {
  ok: boolean;
  error?: string;
  lists: number;
  pulled: number;
  created: number;
  updated: number;
  archived: number;
  keptDirty: number;
  queue: DrainReport;
  startedAt: string;
  finishedAt: string;
}

/**
 * Full sync of every Google list, then a queue drain. Idempotent: running it
 * twice changes nothing the second time. Keyed by google_task_id — titles are
 * never compared, so different tasks with the same name stay separate.
 */
export async function syncAllLists(api: TasksApi = googleTasksApi()): Promise<SyncReport> {
  const startedAt = new Date().toISOString();
  const counts: PullCounts = { created: 0, updated: 0, archived: 0, keptDirty: 0 };
  let pulled = 0;
  let lists = 0;
  let error: string | undefined;

  try {
    const remoteLists = await api.listLists();
    for (const list of remoteLists) {
      lists += 1;
      const t = new Date().toISOString();
      db.insert(schema.taskLists)
        .values({ id: list.id, title: list.title, source: "google", updatedAt: t })
        .onConflictDoUpdate({ target: schema.taskLists.id, set: { title: list.title, updatedAt: t } })
        .run();

      const items = await api.listTasks(list.id);
      const remoteIds = new Set<string>();
      for (const g of items) {
        pulled += 1;
        if (g.id) remoteIds.add(g.id);
        upsertFromGoogle(list.id, g, counts);
      }

      // Bound to this list, absent from a pull that includes deletions:
      // Google no longer knows the task → archive it (never a hard delete).
      for (const local of db.select().from(schema.tasks).where(eq(schema.tasks.listId, list.id)).all()) {
        if (!local.googleTaskId || local.deletedAt) continue;
        if (!remoteIds.has(local.googleTaskId)) {
          archiveLocal(local.id, { skipQueue: true });
          counts.archived += 1;
        }
      }

      const maxUpdated = items.reduce<string | null>(
        (max, g) => (g.updated && (!max || g.updated > max) ? g.updated : max),
        null,
      );
      db.insert(schema.syncState)
        .values({ listId: list.id, lastSyncAt: new Date().toISOString(), updatedMax: maxUpdated, lastError: null })
        .onConflictDoUpdate({
          target: schema.syncState.listId,
          set: { lastSyncAt: new Date().toISOString(), updatedMax: maxUpdated, lastError: null },
        })
        .run();
    }
  } catch (err) {
    error = (err as Error).message;
  }

  const queue = await drainQueue(api);
  return {
    ok: !error,
    error,
    lists,
    pulled,
    created: counts.created,
    updated: counts.updated,
    archived: counts.archived,
    keptDirty: counts.keptDirty,
    queue,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

// ── Diagnostics ───────────────────────────────────────────────────────────

/** Read-only snapshot for /api/sync/status and the /sync bot command. */
export function syncStatus() {
  const queue = db.select().from(schema.syncQueue).all();
  const nextAttemptAt =
    queue
      .map((q) => q.nextRunAt)
      .sort()[0] ?? null;
  return {
    connected: isGoogleConnected(),
    lists: db.select().from(schema.taskLists).all(),
    syncState: db.select().from(schema.syncState).all(),
    queue: {
      pending: queue.length,
      withErrors: queue.filter((q) => q.attempts > 0).length,
      nextAttemptAt,
    },
  };
}

// ── Fire-and-forget background refresh ───────────────────────────────────

let syncInFlight: Promise<SyncReport> | null = null;

/**
 * Kicks a background sync when the last pull is older than maxAgeMs. Never
 * blocks the caller and never throws: failures only leave a trace in
 * sync_state. Concurrent calls collapse into one in-flight sync.
 */
export function syncIfStale(maxAgeMs = 10 * 60_000, api: TasksApi = googleTasksApi()): void {
  if (syncInFlight || !isGoogleConnected()) return;
  const last = db
    .select()
    .from(schema.syncState)
    .all()
    .map((s) => s.lastSyncAt)
    .filter((x): x is string => Boolean(x))
    .sort()
    .at(-1);
  if (last && Date.now() - new Date(last).getTime() < maxAgeMs) return;
  syncInFlight = syncAllLists(api).finally(() => {
    syncInFlight = null;
  });
  syncInFlight.catch(() => {});
}
