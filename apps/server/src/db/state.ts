import { eq } from "drizzle-orm";
import { db, schema } from "./index.js";

/**
 * Tiny KV for bookkeeping that must survive restarts (last briefing date,
 * web session version). Deliberately outside the typed settings layer: these
 * are internal state, never shown in the UI and never asked for in setup.
 */
export function getState(key: string): string | null {
  const row = db.select().from(schema.appState).where(eq(schema.appState.key, key)).get();
  return row?.value ?? null;
}

export function setState(key: string, value: string): void {
  const now = new Date().toISOString();
  db.insert(schema.appState)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: schema.appState.key, set: { value, updatedAt: now } })
    .run();
}
