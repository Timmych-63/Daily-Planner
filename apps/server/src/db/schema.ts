import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const notes = sqliteTable("notes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const reminders = sqliteTable("reminders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  message: text("message").notNull(),
  // ISO 8601 with offset; the scheduler compares it against "now"
  fireAt: text("fire_at").notNull(),
  firedAt: text("fired_at"),
  createdAt: text("created_at").notNull(),
  // Urgent escalation: retries every 5 min and a phone call if unacknowledged
  urgent: integer("urgent").notNull().default(0),
  attempts: integer("attempts").notNull().default(0),
  lastAttemptAt: text("last_attempt_at"),
  ackedAt: text("acked_at"),
});

// Changes waiting for Confirm/Cancel through inline buttons. At most one row is
// "pending" at a time: proposing a new plan supersedes the previous one, so the
// user can never confirm two versions of the same schedule.
export const pendingActions = sqliteTable("pending_actions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // JSON: [{ tool, args }, ...]
  actionsJson: text("actions_json").notNull(),
  summary: text("summary").notNull(),
  // pending | confirmed | cancelled | superseded | expired
  status: text("status").notNull().default("pending"),
  createdAt: text("created_at").notNull(),
  // 1 when validation found errors: the card is shown but cannot be confirmed.
  blocked: integer("blocked").notNull().default(0),
  // Telegram message showing this card, so an outdated one can be edited.
  chatId: text("chat_id"),
  messageId: integer("message_id"),
});

export const googleTokens = sqliteTable("google_tokens", {
  id: integer("id").primaryKey(), // always 1: single-user app
  refreshToken: text("refresh_token").notNull(),
  accessToken: text("access_token"),
  accessTokenExpiry: text("access_token_expiry"),
  updatedAt: text("updated_at").notNull(),
});

export const chatHistory = sqliteTable("chat_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  role: text("role").notNull(), // user | assistant | tool
  content: text("content").notNull(),
  createdAt: text("created_at").notNull(),
  // Full message in OpenAI format (including tool_calls and their results).
  // Without it the model only saw "request -> success text" and learned to skip
  // the tools while claiming it had already run them.
  payload: text("payload"),
});

// Settings saved from the web UI. They win over environment variables; keys
// absent here fall back to env and then to the zod defaults.
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Internal bookkeeping that must survive restarts (last briefing date, session
// version). Managed by the app: never shown in the UI, never part of setup.
export const appState = sqliteTable("app_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// ── Stage 3: local task model ────────────────────────────────────────────
// Tasks live locally first; Google Tasks is a mirror kept in sync by
// google/tasksSync.ts. Local-only fields (priority, category, reminder time,
// duration) are never overwritten by Google pulls, and every local change
// goes through sync_queue so a Google outage never blocks the user.

export const taskLists = sqliteTable("task_lists", {
  id: text("id").primaryKey(), // Google list id ("@default" before the first sync)
  title: text("title").notNull(),
  // google | takeout | local — where the list came from
  source: text("source").notNull().default("google"),
  updatedAt: text("updated_at").notNull(),
});

export const tasks = sqliteTable("tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }), // local_id
  // Google's task id. NULL = local-only (imported or not yet pushed). UNIQUE
  // because the merge logic keys on it, never on the title.
  googleTaskId: text("google_task_id").unique(),
  listId: text("list_id"),
  title: text("title").notNull(),
  notes: text("notes").notNull().default(""),
  // Google's own vocabulary: "needsAction" | "completed"
  status: text("status").notNull().default("needsAction"),
  // Local calendar date YYYY-MM-DD. For has_time=0 this is ALL the user sees.
  dueDate: text("due_date"),
  hasTime: integer("has_time").notNull().default(0),
  // Local-only exact reminder time (ISO). Google never sees it.
  reminderAt: text("reminder_at"),
  timezone: text("timezone"),
  durationMin: integer("duration_min"),
  // 0 = none, 1 = low, 2 = medium, 3 = high
  priority: integer("priority").notNull().default(0),
  categoryIds: text("category_ids").notNull().default("[]"), // JSON array
  labels: text("labels").notNull().default("[]"), // JSON array
  // Filled in at stage 4 (repeat_rules); exists here so pulls never trip over it.
  repeatRuleId: integer("repeat_rule_id"),
  // Archival flag: deletions keep the row and its history, nothing is
  // physically removed locally.
  deletedAt: text("deleted_at"),
  completedAt: text("completed_at"),
  // google | local | takeout
  source: text("source").notNull().default("google"),
  // 1 = local fields changed and not yet pushed to Google
  dirty: integer("dirty").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
  // Google's `updated` timestamp, for diagnostics and future conflict checks.
  googleUpdated: text("google_updated"),
});

export const taskCategories = sqliteTable("task_categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  color: text("color"),
  createdAt: text("created_at").notNull(),
});

export const taskLabels = sqliteTable("task_labels", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
});

// One row per local change not yet applied to Google. The idempotency key makes
// retries safe (the same edit never lands twice); backoff lives in next_run_at.
// local_id / google_task_id are queryable copies of what is inside payload, so
// pending ops for a task can be found and dropped without JSON parsing.
export const syncQueue = sqliteTable("sync_queue", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  op: text("op").notNull(), // create | update | complete | delete
  payload: text("payload").notNull(), // JSON
  localId: integer("local_id"),
  googleTaskId: text("google_task_id"),
  attempts: integer("attempts").notNull().default(0),
  nextRunAt: text("next_run_at").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  lastError: text("last_error"),
  createdAt: text("created_at").notNull(),
});

// Per-list sync bookkeeping (updatedMax / last error) for the diagnostics view.
export const syncState = sqliteTable("sync_state", {
  listId: text("list_id").primaryKey(),
  lastSyncAt: text("last_sync_at"),
  updatedMax: text("updated_max"),
  lastError: text("last_error"),
});
