#!/usr/bin/env node
// Daily Planner — database restore (pairs with backup.mjs).
//
//   node apps/server/scripts/restore.mjs <backup.db.gz> [targetDbPath] [--force]
//
// The app MUST be stopped first (docker compose stop / systemctl stop / Ctrl-C):
// the script replaces the SQLite file and clears stale -wal/-shm sidecars, and
// it refuses to overwrite an existing database without --force. Every restore
// is verified with PRAGMA integrity_check before it touches the target.
import Database from "better-sqlite3";
import { gunzipSync } from "node:zlib";
import fs from "node:fs";
import path from "node:path";

const [, , backupFile, targetArg, ...flags] = process.argv;
const force = flags.includes("--force");

if (!backupFile || !fs.existsSync(backupFile)) {
  console.error(`Backup file not found: ${backupFile ?? "(none)"}`);
  console.error("Usage: node apps/server/scripts/restore.mjs <backup.db.gz> [targetDbPath] [--force]");
  process.exit(1);
}

const dbPath = path.resolve(targetArg || process.env.DATABASE_PATH || "./data/reorganizo.db");
if (fs.existsSync(dbPath) && !force) {
  console.error(`Target exists: ${dbPath}. Stop the app and add --force to overwrite it.`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const tmp = `${dbPath}.restore-tmp`;
fs.writeFileSync(tmp, gunzipSync(fs.readFileSync(backupFile)));

const db = new Database(tmp, { readonly: true });
const integrity = db.pragma("integrity_check", { simple: true });
const tables = db
  .prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN " +
      "('settings','notes','reminders','pending_actions','google_tokens','chat_history','app_state')",
  )
  .get().n;
db.close();

if (integrity !== "ok") {
  fs.rmSync(tmp, { force: true });
  console.error(`Restore aborted: backup is corrupted (integrity_check said "${integrity}")`);
  process.exit(1);
}

// Stale WAL/SHM sidecars from the old database would corrupt the restored one.
for (const suffix of ["-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });
fs.renameSync(tmp, dbPath);

console.log(`Integrity: ok. Tables found: ${tables} of 7 expected.`);
console.log(`Restored into: ${dbPath}`);
console.log("Now start the app (docker compose start / pnpm start).");
