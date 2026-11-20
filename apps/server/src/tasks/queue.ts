import { asc, lte } from "drizzle-orm";
import { db, schema } from "../db/index.js";

// Sync queue for task changes (stage 3): local edits land here first and are
// applied to Google in order, with exponential backoff. Google being down
// never blocks a local operation — the queue simply waits and retries.
//
// Ops carry only the local task id; the drain step resolves the current row
// state at apply time, so retries always push the freshest values.

const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 15 * 60_000;

export type TaskOp = "create" | "update" | "complete" | "delete";

export function backoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** attempts, MAX_BACKOFF_MS);
}

export function enqueueTaskOp(input: {
  op: TaskOp;
  localId: number;
  idempotencyKey: string;
  /** Snapshot for delete ops: the row may be archived before the drain runs. */
  googleTaskId?: string | null;
}): boolean {
  const now = new Date().toISOString();
  const res = db
    .insert(schema.syncQueue)
    .values({
      op: input.op,
      payload: JSON.stringify({ localId: input.localId }),
      localId: input.localId,
      googleTaskId: input.googleTaskId ?? null,
      idempotencyKey: input.idempotencyKey,
      nextRunAt: now,
      createdAt: now,
    })
    .onConflictDoNothing({ target: schema.syncQueue.idempotencyKey })
    .run();
  return res.changes > 0;
}

/** All queued ops, oldest first (the order Google will see them in). */
export function pendingOps() {
  return db.select().from(schema.syncQueue).orderBy(asc(schema.syncQueue.id)).all();
}

export function pendingCount(): number {
  return pendingOps().length;
}

/** Ops whose backoff has expired, oldest first. */
export function dueOps(nowISO: string) {
  return db
    .select()
    .from(schema.syncQueue)
    .where(lte(schema.syncQueue.nextRunAt, nowISO))
    .orderBy(asc(schema.syncQueue.id))
    .all();
}
