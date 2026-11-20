#!/usr/bin/env node
// Daily Planner — database backup (SECURITY_AUDIT.md, stage 2: "backups + verified restore").
//
//   node apps/server/scripts/backup.mjs [backupDir]
//
// DATABASE_PATH selects the database (./data/reorganizo.db by default,
// /data/reorganizo.db inside Docker); BACKUP_DIR overrides the target folder
// (<db folder>/backups by default). Rotation: the newest 7 backups are always
// kept, plus the first-of-month ones (up to 30 months).
import Database from "better-sqlite3";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import fs from "node:fs";
import path from "node:path";

const dbPath = path.resolve(
  process.env.DATABASE_PATH || "./data/reorganizo.db",
);
const backupDir = path.resolve(
  process.argv[2] || process.env.BACKUP_DIR || path.join(path.dirname(dbPath), "backups"),
);

if (!fs.existsSync(dbPath)) {
  console.error(`Database not found: ${dbPath} (set DATABASE_PATH)`);
  process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true });

// Snapshot via the built-in .backup() — safe while the app is running (WAL).
const tmp = `${dbPath}.backup-tmp`;
const source = new Database(dbPath, { readonly: true });
try {
  await source.backup(tmp);
} finally {
  source.close();
}

// Refuse to keep a broken snapshot: verify the copy before storing it.
const verify = new Database(tmp, { readonly: true });
const integrity = verify.pragma("integrity_check", { simple: true });
verify.close();
if (integrity !== "ok") {
  fs.rmSync(tmp, { force: true });
  console.error(`Backup aborted: integrity_check said "${integrity}"`);
  process.exit(1);
}

// YYYYMMDD-HHMMSS: toISO() is "2026-11-20T05:24:49.482Z" — strip separators,
// cut the milliseconds, keep one hyphen between date and time (readable, and
// it is exactly what the rotation pattern below expects).
const stamp = new Date()
  .toISOString()
  .replace(/[-:T]/g, "")
  .slice(0, 14)
  .replace(/^(\d{8})(\d{6})$/, "$1-$2");
const dest = path.join(backupDir, `daily-planner-${stamp}.db.gz`);
await pipeline(
  fs.createReadStream(tmp),
  createGzip({ level: 9 }),
  fs.createWriteStream(dest),
);
fs.rmSync(tmp, { force: true });

// ── Rotation ─────────────────────────────────────────────────────────────
const pattern = /^daily-planner-\d{8}-\d{6}\.db\.gz$/;
const all = fs
  .readdirSync(backupDir)
  .filter((f) => pattern.test(f))
  .sort()
  .reverse(); // newest first

const keep = new Set(all.slice(0, 7));
let monthly = 0;
for (const file of all) {
  const date = file.slice("daily-planner-".length, "daily-planner-YYYYMMDD".length);
  if (date.endsWith("01") && monthly < 30) {
    keep.add(file);
    monthly += 1;
  }
}
let removed = 0;
for (const file of all) {
  if (!keep.has(file)) {
    fs.unlinkSync(path.join(backupDir, file));
    removed += 1;
  }
}

const size = (fs.statSync(dest).size / 1024).toFixed(1);
console.log(`Backup created: ${dest} (${size} KiB). Kept ${keep.size}, removed ${removed}.`);
