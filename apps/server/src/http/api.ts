import { Hono } from "hono";
import type { Context } from "hono";
import { timingSafeEqual } from "node:crypto";
import { desc, isNotNull, isNull } from "drizzle-orm";
import { DateTime } from "luxon";
import { db, schema } from "../db/index.js";
import { config, isPasswordConfigured, reloadConfig, sourceOf } from "../config.js";
import { hashPassword, isPasswordHash, verifyPassword } from "../crypto/secrets.js";
import { writeMany } from "../settings/store.js";
import { isGoogleConnected } from "../google/auth.js";
import { isBotRunning } from "../bot/bot.js";
import { getEvent, listEvents } from "../google/calendar.js";
import { listLocalTasks } from "../tasks/model.js";
import { analyticsSnapshot } from "../logic/analytics.js";
import { describeRepeat, type RepeatKind, type RepeatParams } from "../logic/repeat.js";
import { eq } from "drizzle-orm";
import { syncIfStale, syncStatus } from "../google/tasksSync.js";
import { requireSession, setSessionCookie } from "./auth.js";
import { LoginRateLimiter } from "./rateLimit.js";

export const apiRoutes = new Hono();

// H-2: online brute force needs a wall — 5 failures per minute per IP, then an
// exponentially growing lockout. In-memory is fine: the panel is single-user.
const loginLimiter = new LoginRateLimiter();

function clientIp(c: Context): string {
  // compose.yaml binds the port to loopback; the documented deployment puts an
  // HTTPS reverse proxy in front, which sets X-Forwarded-For.
  return c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

function safeEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

apiRoutes.post("/login", async (c) => {
  // With no password yet there is nothing to log into: the SPA must run setup.
  if (!isPasswordConfigured()) return c.json({ setupRequired: true }, 409);
  const ip = clientIp(c);
  const waitSeconds = loginLimiter.check(ip);
  if (waitSeconds > 0) {
    return c.json({ error: "Too many attempts, try later", retryAfterSeconds: waitSeconds }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as { password?: string };
  const password = typeof body.password === "string" ? body.password : "";
  const stored = config.WEB_PASSWORD; // scrypt hash (new) or legacy plaintext
  const ok = password
    ? isPasswordHash(stored)
      ? verifyPassword(password, stored)
      : safeEquals(password, stored)
    : false;
  if (!ok) {
    const blockedForSeconds = loginLimiter.fail(ip);
    // The attempt that trips the lockout is told about it right away (429),
    // not only from the next one on.
    if (blockedForSeconds > 0) {
      return c.json({ error: "Too many attempts, try later", retryAfterSeconds: blockedForSeconds }, 429);
    }
    return c.json({ error: "Wrong password" }, 401);
  }
  loginLimiter.success(ip);
  // C-1 smooth migration: the first successful login re-hashes a plaintext
  // password stored in the DB. Env-provided passwords stay in the env.
  if (!isPasswordHash(stored) && sourceOf("WEB_PASSWORD") === "db") {
    writeMany({ WEB_PASSWORD: hashPassword(password) });
    reloadConfig();
  }
  setSessionCookie(c);
  return c.json({ ok: true });
});

// Everything below is READ-ONLY and requires a session. /api/settings and the
// setup checks (/api/setup) are the exceptions: they carry their own guard so
// that they stay reachable during setup.
// The only write endpoint of the API lives in http/calendar.ts, mounted first.
apiRoutes.use("/api/*", (c, next) =>
  c.req.path.startsWith("/api/settings") || c.req.path.startsWith("/api/setup/")
    ? next()
    : requireSession(c, next),
);

apiRoutes.get("/api/status", (c) =>
  c.json({
    ok: isBotRunning(),
    google: isGoogleConnected(),
    timezone: config.TIMEZONE,
    now: DateTime.now().setZone(config.TIMEZONE).toISO(),
  }),
);

apiRoutes.get("/api/events", async (c) => {
  const from = c.req.query("from");
  const to = c.req.query("to");
  if (!from || !to) return c.json({ error: "from and to are required" }, 400);
  return c.json(await listEvents(from, to));
});

// One event by id. Passing a seriesId returns the master of a recurring event,
// whose start is the anchor the whole series is generated from — needed before
// changing the time of a series, so the anchor is preserved instead of moved.
apiRoutes.get("/api/events/:id", async (c) => {
  const event = await getEvent(c.req.param("id"));
  return event ? c.json(event) : c.json({ error: "not found" }, 404);
});

apiRoutes.get("/api/tasks", (c) => {
  // Refresh the local mirror in the background when it is stale; the read
  // itself answers from SQLite and never waits for Google.
  syncIfStale();
  const includeCompleted = c.req.query("completed") !== "false";
  return c.json(
    listLocalTasks({ includeCompleted }).map((row) => ({
      id: row.googleTaskId ?? `local-${row.id}`,
      title: row.title,
      notes: row.notes || undefined,
      due: row.dueDate ?? undefined,
      completed: row.status === "completed",
      // Extras the panel may use; unknown to the old SPA shape, safe to add.
      priority: row.priority,
      hasTime: row.hasTime === 1,
      reminderAt: row.reminderAt ?? undefined,
      source: row.source,
      // Этап 7: категории для группировки в панели.
      categoryIds: JSON.parse(row.categoryIds || "[]") as number[],
    })),
  );
});

apiRoutes.get("/api/sync/status", (c) => c.json(syncStatus()));

// Этап 7 (§16): аналитика одним срезом — SQL-факты, реальные времена.
apiRoutes.get("/api/analytics", (c) => {
  const days = Number(c.req.query("days") ?? 14);
  return c.json(analyticsSnapshot(Number.isFinite(days) ? days : 14));
});

// Этап 7: активные правила повторений для панели (текст правила — на языке бота).
apiRoutes.get("/api/repeats", (c) => {
  const rules = db
    .select()
    .from(schema.repeatRules)
    .where(eq(schema.repeatRules.active, 1))
    .all();
  return c.json(
    rules
      .map((rule) => ({
        id: rule.id,
        ruleText: describeRepeat(
          rule.kind as RepeatKind,
          JSON.parse(rule.params || "{}") as RepeatParams,
          config.LANGUAGE,
        ),
        tasks: db
          .select()
          .from(schema.tasks)
          .where(eq(schema.tasks.repeatRuleId, rule.id))
          .all()
          .filter((x) => !x.deletedAt)
          .map((x) => ({ id: x.id, title: x.title, dueDate: x.dueDate, hasTime: x.hasTime === 1 })),
      }))
      .filter((group) => group.tasks.length > 0),
  );
});

apiRoutes.get("/api/notes", (c) =>
  c.json(db.select().from(schema.notes).orderBy(desc(schema.notes.updatedAt)).all()),
);

/** Sent reminders stay visible this long, so one never vanishes the moment it fires. */
const SENT_REMINDERS_DAYS = 7;

// Pending first (soonest on top), then the ones sent lately (newest on top).
apiRoutes.get("/api/reminders", (c) => {
  const pending = db
    .select()
    .from(schema.reminders)
    .where(isNull(schema.reminders.firedAt))
    .orderBy(schema.reminders.fireAt)
    .all();
  const since = DateTime.now().minus({ days: SENT_REMINDERS_DAYS });
  const sent = db
    .select()
    .from(schema.reminders)
    .where(isNotNull(schema.reminders.firedAt))
    .orderBy(desc(schema.reminders.fireAt))
    .all()
    .filter((r) => DateTime.fromISO(r.firedAt!) >= since);
  return c.json([...pending, ...sent]);
});

apiRoutes.get("/api/stats", async (c) => {
  const weekOf = c.req.query("week"); // any date inside the target week
  const ref = weekOf
    ? DateTime.fromISO(weekOf, { zone: config.TIMEZONE })
    : DateTime.now().setZone(config.TIMEZONE);
  const start = ref.startOf("week");
  const end = ref.endOf("week");

  const events = await listEvents(start.toISO()!, end.toISO()!);
  const tasks = listLocalTasks({ includeCompleted: true });

  const hoursByTitle = new Map<string, number>();
  for (const e of events) {
    const mins = DateTime.fromISO(e.end).diff(DateTime.fromISO(e.start), "minutes").minutes;
    if (!Number.isFinite(mins) || mins <= 0) continue;
    hoursByTitle.set(e.title, (hoursByTitle.get(e.title) ?? 0) + mins / 60);
  }
  const byActivity = [...hoursByTitle.entries()]
    .map(([title, hours]) => ({ title, hours: Math.round(hours * 10) / 10 }))
    .sort((a, b) => b.hours - a.hours);

  const completed = tasks.filter((t) => t.status === "completed").length;

  return c.json({
    weekStart: start.toISODate(),
    weekEnd: end.toISODate(),
    byActivity,
    totalHours: Math.round(byActivity.reduce((a, x) => a + x.hours, 0) * 10) / 10,
    tasks: { total: tasks.length, completed },
  });
});
