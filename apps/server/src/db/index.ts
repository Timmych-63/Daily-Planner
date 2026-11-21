import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as fs from "node:fs";
import * as path from "node:path";
import { config } from "../config.js";
import * as schema from "./schema.js";

fs.mkdirSync(path.dirname(path.resolve(config.DATABASE_PATH)), { recursive: true });

const sqlite = new Database(config.DATABASE_PATH);
sqlite.pragma("journal_mode = WAL");

// Idempotent bootstrap: for a single-user app plain DDL is enough, no migration
// pipeline needed.
sqlite.exec(`
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message TEXT NOT NULL,
  fire_at TEXT NOT NULL,
  fired_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pending_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actions_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS google_tokens (
  id INTEGER PRIMARY KEY,
  refresh_token TEXT NOT NULL,
  access_token TEXT,
  access_token_expiry TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_lists (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'google',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  google_task_id TEXT UNIQUE,
  list_id TEXT,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'needsAction',
  due_date TEXT,
  has_time INTEGER NOT NULL DEFAULT 0,
  reminder_at TEXT,
  timezone TEXT,
  duration_min INTEGER,
  priority INTEGER NOT NULL DEFAULT 0,
  category_ids TEXT NOT NULL DEFAULT '[]',
  labels TEXT NOT NULL DEFAULT '[]',
  repeat_rule_id INTEGER,
  deleted_at TEXT,
  completed_at TEXT,
  source TEXT NOT NULL DEFAULT 'google',
  dirty INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  google_updated TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks (due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks (status);
CREATE INDEX IF NOT EXISTS idx_tasks_deleted ON tasks (deleted_at);
CREATE INDEX IF NOT EXISTS idx_tasks_list ON tasks (list_id);
CREATE TABLE IF NOT EXISTS task_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  color TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_labels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sync_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  op TEXT NOT NULL,
  payload TEXT NOT NULL,
  local_id INTEGER,
  google_task_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  last_error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_queue_local ON sync_queue (local_id);
CREATE INDEX IF NOT EXISTS idx_sync_queue_google ON sync_queue (google_task_id);
CREATE TABLE IF NOT EXISTS sync_state (
  list_id TEXT PRIMARY KEY,
  last_sync_at TEXT,
  updated_max TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS repeat_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS repeat_instances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER NOT NULL,
  task_id INTEGER,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  completed_at TEXT,
  moved_to TEXT,
  google_task_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_repeat_instances_rule ON repeat_instances (rule_id);
CREATE INDEX IF NOT EXISTS idx_repeat_instances_task ON repeat_instances (task_id);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  sent_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_due ON notifications (sent_at, scheduled_at);
CREATE TABLE IF NOT EXISTS llm_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_llm_usage_created ON llm_usage (created_at);
`);

// Columns added after the first release: idempotent ALTERs.
for (const ddl of [
  "ALTER TABLE reminders ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE reminders ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE reminders ADD COLUMN last_attempt_at TEXT",
  "ALTER TABLE reminders ADD COLUMN acked_at TEXT",
  "ALTER TABLE chat_history ADD COLUMN payload TEXT",
  "ALTER TABLE pending_actions ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE pending_actions ADD COLUMN chat_id TEXT",
  "ALTER TABLE pending_actions ADD COLUMN message_id INTEGER",
]) {
  try {
    sqlite.exec(ddl);
  } catch {
    // the column already exists
  }
}

export const db = drizzle(sqlite, { schema });
export { schema };
