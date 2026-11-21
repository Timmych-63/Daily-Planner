import { eq, isNull } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { enqueueTaskOp } from "./queue.js";

// Local task model (stage 3). The local table is the source of truth for the
// user; Google Tasks is a mirror. Pull-side merge (upsertFromGoogle) never
// touches local-only fields (priority, reminder, category...) and never
// overwrites a row that has unsynced local edits (dirty). Push-side, every
// mirrored change is queued (see ./queue.js) with an idempotency key.

export type TaskRow = typeof schema.tasks.$inferSelect;

/** The subset of a Google Tasks API item the merge logic cares about. */
export interface GoogleTask {
  id?: string;
  title?: string;
  notes?: string;
  due?: string; // RFC 3339; Google keeps only the date part
  status?: string; // "needsAction" | "completed"
  deleted?: boolean;
  completed?: string;
  updated?: string;
}

export interface TaskInput {
  title: string;
  notes?: string;
  /** Local calendar date YYYY-MM-DD. */
  dueDate?: string | null;
  hasTime?: boolean;
  priority?: number;
  reminderAt?: string | null;
  durationMin?: number | null;
  listId?: string;
  /** Set when the task is the current instance of a recurring series (stage 4). */
  repeatRuleId?: number;
}

const now = () => new Date().toISOString();

// ── The Google date invariant (ТЗ §6) ────────────────────────────────────
// Google Tasks only keeps the calendar date of `due`. We never write midnight:
// date-only tasks send the bare date, timed tasks send noon UTC — the date
// part survives the round-trip in every timezone, and the real time of day
// lives locally in reminder_at.

export function buildDuePayload(dueDate: string, hasTime: boolean): string {
  return hasTime ? `${dueDate}T12:00:00.000Z` : dueDate;
}

/** The date Google shows for its `due` value: the UTC date part, verbatim.
 * Never timezone-convert — 00:00Z shifted to a UTC-3 zone would lose a day. */
export function localDateOfGoogleDue(due: string | undefined | null): string | null {
  if (!due || due.length < 10) return null;
  const date = due.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

// "Prioridad: Alta|Media|Baja" — the legacy convention from the agent prompt,
// now parsed into the structured priority field instead of living in notes.
const PRIORITY_WORDS: Record<string, number> = {
  baja: 1,
  low: 1,
  media: 2,
  medium: 2,
  alta: 3,
  high: 3,
};

export function parsePriorityNotes(notes: string): { priority: number; notes: string } {
  const first = notes.split("\n")[0] ?? "";
  const m = first.match(/^\s*(?:Prioridad|Priority)\s*:\s*(\w+)\s*$/i);
  if (m) {
    const priority = PRIORITY_WORDS[m[1]!.toLowerCase()];
    if (priority) {
      return { priority, notes: notes.slice(first.length).trimStart() };
    }
  }
  return { priority: 0, notes };
}

// ── Pull side ─────────────────────────────────────────────────────────────

export interface PullCounts {
  created: number;
  updated: number;
  archived: number;
  keptDirty: number;
}

/** Merges one Google item into the local table. Counts land in `counts`. */
export function upsertFromGoogle(listId: string, g: GoogleTask, counts: PullCounts): void {
  const gid = g.id ?? "";
  if (!gid) return;
  const existing = db.select().from(schema.tasks).where(eq(schema.tasks.googleTaskId, gid)).get();
  const remoteDate = localDateOfGoogleDue(g.due);

  // Deletion in Google → archive locally (keep the row and its history),
  // never a physical delete.
  if (g.deleted) {
    if (existing && !existing.deletedAt) {
      archiveLocal(existing.id, { skipQueue: true });
      counts.archived += 1;
    }
    return;
  }

  const t = now();
  if (!existing) {
    const completed = g.status === "completed";
    db.insert(schema.tasks)
      .values({
        googleTaskId: gid,
        listId,
        title: g.title ?? "(без названия)",
        notes: g.notes ?? "",
        status: completed ? "completed" : "needsAction",
        dueDate: remoteDate,
        completedAt: completed ? (g.completed ?? t) : null,
        source: "google",
        dirty: 0,
        updatedAt: g.updated ?? t,
        googleUpdated: g.updated ?? null,
      })
      .run();
    counts.created += 1;
    return;
  }

  if (existing.dirty) {
    // Local edits are waiting in the queue: keep them, just note Google's clock.
    db.update(schema.tasks)
      .set({ googleUpdated: g.updated ?? null, updatedAt: t })
      .where(eq(schema.tasks.id, existing.id))
      .run();
    counts.keptDirty += 1;
    return;
  }

  const completed = g.status === "completed";
  // hasTime survives only when the date itself did not change: Google never
  // has a time of day, so a moved date invalidates the local time.
  const hasTime = remoteDate !== null && remoteDate === existing.dueDate ? existing.hasTime : 0;
  db.update(schema.tasks)
    .set({
      listId,
      title: g.title ?? existing.title,
      notes: g.notes ?? "",
      status: completed ? "completed" : "needsAction",
      dueDate: remoteDate,
      hasTime,
      completedAt: completed ? (g.completed ?? existing.completedAt ?? t) : null,
      deletedAt: null, // a live remote task un-archives its local shadow
      googleUpdated: g.updated ?? null,
      updatedAt: t,
    })
    .where(eq(schema.tasks.id, existing.id))
    .run();
  counts.updated += 1;
}

// ── Push side ─────────────────────────────────────────────────────────────

/** Creates a local task and queues the Google create. Never touches the network. */
export function localCreate(input: TaskInput): TaskRow {
  const t = now();
  const parsed = parsePriorityNotes(input.notes ?? "");
  const row = db
    .insert(schema.tasks)
    .values({
      listId: input.listId ?? "@default",
      title: input.title,
      notes: parsed.notes,
      dueDate: input.dueDate ?? null,
      hasTime: input.hasTime ? 1 : 0,
      reminderAt: input.reminderAt ?? null,
      durationMin: input.durationMin ?? null,
      priority: input.priority ?? parsed.priority,
      timezone: config.TIMEZONE,
      status: "needsAction",
      source: "local",
      dirty: 1,
      repeatRuleId: input.repeatRuleId ?? null,
      updatedAt: t,
    })
    .returning()
    .get();
  enqueueTaskOp({ op: "create", localId: row.id, idempotencyKey: `task:${row.id}:create` });
  return row;
}

// Fields Google mirrors; everything else (priority, reminder, duration,
// category, labels) is local-only and never needs a push.
const MIRRORED = new Set(["title", "notes", "dueDate", "hasTime", "status"]);

/** Updates a local task. Mirrored changes mark the row dirty and queue a push. */
export function localUpdate(
  localId: number,
  patch: Record<string, unknown>,
): TaskRow | { error: string } {
  const row = getTaskById(localId);
  if (!row || row.deletedAt) return { error: "Нет такой задачи" };
  const set: Record<string, unknown> = { updatedAt: now() };
  let touchesGoogle = false;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    set[key] = value;
    if (MIRRORED.has(key)) touchesGoogle = true;
  }
  if (touchesGoogle) set.dirty = 1;
  db.update(schema.tasks).set(set).where(eq(schema.tasks.id, localId)).run();

  if (touchesGoogle && row.googleTaskId) {
    const updated = getTaskById(localId)!;
    enqueueTaskOp({
      op: "update",
      localId,
      idempotencyKey: `task:${localId}:update:${updated.updatedAt}`,
    });
  }
  return getTaskById(localId)!;
}

export function localComplete(localId: number): TaskRow | { error: string } {
  const row = getTaskById(localId);
  if (!row || row.deletedAt) return { error: "Нет такой задачи" };
  if (row.status === "completed") return row;
  const t = now();
  db.update(schema.tasks)
    .set({
      status: "completed",
      completedAt: t,
      updatedAt: t,
      dirty: row.googleTaskId ? 1 : 0,
    })
    .where(eq(schema.tasks.id, localId))
    .run();
  if (row.googleTaskId) {
    enqueueTaskOp({
      op: "complete",
      localId,
      idempotencyKey: `task:${localId}:complete:${t}`,
    });
  }
  return getTaskById(localId)!;
}

/** Archives a task (history kept) and cancels its pending pushes. */
export function archiveLocal(localId: number, opts: { skipQueue?: boolean } = {}): void {
  const row = getTaskById(localId);
  if (!row || row.deletedAt) return;
  const t = now();
  db.update(schema.tasks).set({ deletedAt: t, updatedAt: t }).where(eq(schema.tasks.id, localId)).run();
  // A pending create/update/complete would resurrect or fight a dead task.
  db.delete(schema.syncQueue).where(eq(schema.syncQueue.localId, localId)).run();
  if (!opts.skipQueue && row.googleTaskId) {
    enqueueTaskOp({
      op: "delete",
      localId,
      googleTaskId: row.googleTaskId,
      idempotencyKey: `task:${localId}:delete:${t}`,
    });
  }
}

// ── Reads ─────────────────────────────────────────────────────────────────

export function getTaskById(localId: number): TaskRow | undefined {
  return db.select().from(schema.tasks).where(eq(schema.tasks.id, localId)).get();
}

export function findTaskByGoogleId(googleId: string): TaskRow | undefined {
  return db.select().from(schema.tasks).where(eq(schema.tasks.googleTaskId, googleId)).get();
}

/** Accepts a google id, a bare local id, or "local-<id>" (what list tools return
 * for tasks that have not been pushed to Google yet). */
export function resolveTaskRef(ref: string): TaskRow | undefined {
  const trimmed = ref.trim();
  const localMatch = trimmed.match(/^(?:local-)?(\d+)$/);
  if (localMatch) return getTaskById(Number(localMatch[1]));
  return findTaskByGoogleId(trimmed);
}

/** Active tasks, soonest due first; dateless ones at the end. */
export function listLocalTasks(opts: { includeCompleted?: boolean } = {}): TaskRow[] {
  const rows = db.select().from(schema.tasks).where(isNull(schema.tasks.deletedAt)).all();
  const filtered = opts.includeCompleted ? rows : rows.filter((r) => r.status !== "completed");
  return filtered.sort((a, b) => {
    if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate) || a.id - b.id;
    if (a.dueDate) return -1;
    if (b.dueDate) return 1;
    return a.id - b.id;
  });
}
