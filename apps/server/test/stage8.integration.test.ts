import { afterAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { DateTime } from "luxon";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.js";
import { config } from "../src/config.js";
import { apiRoutes } from "../src/http/api.js";
import { makeSessionToken } from "../src/http/auth.js";
import {
  consumeState,
  getAuthUrl,
  handleOAuthCallback,
  isGoogleConnected,
} from "../src/google/auth.js";
import { dispatchDueNotifications } from "../src/notifications/dispatch.js";
import { scheduleNotification } from "../src/notifications/schedule.js";
import { applyTaskDone, renderTaskScreen } from "../src/bot/menu.js";
import { localCreate } from "../src/tasks/model.js";
import { nextDue } from "../src/logic/repeat.js";
import { describeAgentError, runAgent } from "../src/agent/agent.js";

// Этап 8: интеграционные сценарии ТЗ §20 на реальном HTTP-стеке и БД,
// без сети (Google/Telegram/LLM подменяются на границе fetch / колбэка).
// Живой прогон против тестового Google-аккаунта — ручные шаги из
// docs/audit/INTEGRATION_CHECKLIST.md.

const COOKIE = "reorganizo_session"; // имя из http/auth.ts

// googleapis подменяется целиком: транспорт OAuth недоступен в песочнице,
// а контракт handleOAuthCallback (хранение/перепривязка) не зависит от него.
// vi.mock хойстится в начало файла, поэтому счётчик — через vi.hoisted.
const bindCounter = vi.hoisted(() => ({ n: 0 }));
vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: class {
        // generateAuthUrl в реальном API синхронный — getAuthUrl не делает await.
        generateAuthUrl(opts: { scope?: string[]; state?: string }) {
          return `https://accounts.google.com/o/oauth2/v2/auth?scope=${(opts.scope ?? []).join(" ")}&state=${opts.state}`;
        }
        async getToken() {
          bindCounter.n += 1;
          return { tokens: { refresh_token: `rt-${bindCounter.n}`, access_token: "a" } };
        }
      },
    },
  },
}));

function mount() {
  const app = new Hono();
  app.route("/", apiRoutes);
  return app;
}

const tzBefore = config.TIMEZONE;
afterAll(() => {
  config.TIMEZONE = tzBefore;
});

describe("интеграция: HTTP-стек и сессии (безопасность)", () => {
  it("аналитика без сессии — 401, с валидной cookie — срез §16", async () => {
    const app = mount();
    const denied = await app.request("/api/analytics?days=14");
    expect(denied.status).toBe(401);

    const res = await app.request("/api/analytics?days=14", {
      headers: { cookie: `${COOKIE}=${makeSessionToken()}` },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    for (const key of [
      "windowDays",
      "completionByDay",
      "overdue",
      "completionRate",
      "moveShare",
      "regularity",
      "categoryLoad",
      "repeatHistory",
    ]) {
      expect(json).toHaveProperty(key);
    }
  });

  it("подделанный или истёкший токен сессии не проходит", async () => {
    const app = mount();
    const forged = await app.request("/api/tasks", {
      headers: { cookie: `${COOKIE}=${makeSessionToken()}.extra` },
    });
    expect(forged.status).toBe(401);
    const garbage = await app.request("/api/tasks", {
      headers: { cookie: `${COOKIE}=1.0.deadbeef` },
    });
    expect(garbage.status).toBe(401);
  });
});

describe("интеграция: OAuth — scoped-зоны и перепривязка", () => {
  it("auth-URL несёт обе зоны (Calendar+Tasks), state одноразовый", () => {
    const url = getAuthUrl("setup");
    expect(url).toContain("calendar");
    expect(url).toContain("tasks");
    const state = new URL(url).searchParams.get("state")!;
    expect(consumeState(state)).toBe("setup");
    expect(consumeState(state)).toBeUndefined(); // второй раз нельзя
  });

  it("callback кладёт refresh_token, повторная привязка перезаписывает его", async () => {
    bindCounter.n = 0;
    await handleOAuthCallback("first-code"); // первая привязка
    expect(isGoogleConnected()).toBe(true);

    await handleOAuthCallback("second-code"); // перепривязка: тот же id=1
    const rows = db.select().from(schema.googleTokens).all();
    expect(rows).toHaveLength(1);
    expect(rows[0].refreshToken).toBe("rt-2");
    expect(isGoogleConnected()).toBe(true);
  });
});

describe("интеграция: уведомления — рестарт до/после и без дублей", () => {
  it("уведомление переживает «рестарт» (перечитывается из БД) и отправляется ровно раз", async () => {
    const sent: string[] = [];
    const send = async (text: string) => {
      sent.push(text);
    };

    const at = DateTime.now().setZone(config.TIMEZONE).minus({ minutes: 2 });
    const { scheduled } = scheduleNotification({
      kind: "reminder",
      idempotencyKey: "stage8-restart-1",
      scheduledAt: at.toISO()!,
      payload: { line: "Напоминание после рестарта" },
    });
    expect(scheduled).toBe(true);

    // «Рестарт»: тот же ряд читается из БД заново и уходит через новый send.
    const report1 = await dispatchDueNotifications(send);
    expect(report1.sent).toBeGreaterThanOrEqual(1);
    expect(sent.join("\n")).toContain("Напоминание после рестарта");

    const row = db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.idempotencyKey, "stage8-restart-1"))
      .get();
    expect(row?.sentAt).toBeTruthy();

    // Повторный тик (после рестарта) не дублирует.
    const report2 = await dispatchDueNotifications(send);
    expect(report2.sent).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("уведомление, назначенное далеко в прошлом, помечается missed, а не штормит", async () => {
    scheduleNotification({
      kind: "reminder",
      idempotencyKey: "stage8-missed-1",
      // Вне 12-часового catchup-окна dispatch.ts.
      scheduledAt: DateTime.now().setZone(config.TIMEZONE).minus({ hours: 48 }).toISO()!,
      payload: { line: "Устаревшее" },
    });
    const report = await dispatchDueNotifications(async () => {});
    expect(report.missed).toBeGreaterThanOrEqual(1);
    const row = db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.idempotencyKey, "stage8-missed-1"))
      .get();
    expect(row?.lastError).toContain("missed");
    expect(row?.sentAt).toBeTruthy();
  });
});

describe("интеграция: CRUD жив при недоступном LLM", () => {
  it("меню-действия бота работают, когда Gemini не отвечает; ошибка агента — человеческим текстом", async () => {
    const deadFetch = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", deadFetch);
    try {
      const task = localCreate({ title: "Живая задача при мёртвом LLM" });

      // MenuView — это { text, keyboard }: заголовок внутри текста экрана.
      const screen = renderTaskScreen(task.id);
      expect(screen.text).toContain("Живая задача при мёртвом LLM");

      const done = applyTaskDone(task.id);
      expect("error" in done).toBe(false);
      const after = db
        .select()
        .from(schema.tasks)
        .where(eq(schema.tasks.id, task.id))
        .get();
      expect(after?.status).toBe("completed");

      // Путь бота: runAgent падает → describeAgentError даёт понятный текст.
      let agentError: unknown = null;
      try {
        await runAgent("привет");
      } catch (err) {
        agentError = err;
      }
      expect(agentError).not.toBeNull();
      expect(describeAgentError(agentError).length).toBeGreaterThan(5);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("интеграция: часовой пояс и DST-переход", () => {
  it("даты экземпляров повторов идут по календарю через DST (America/New_York)", () => {
    config.TIMEZONE = "America/New_York";
    try {
      // 2026: DST США стартует 8 марта; календарные даты идут подряд без сдвигов.
      expect(nextDue("daily", {}, "2026-03-07")).toBe("2026-03-08");
      expect(nextDue("daily", {}, "2026-03-08")).toBe("2026-03-09");
      expect(nextDue("daily", {}, "2026-11-01")).toBe("2026-11-02"); // конец DST

      // Инвариант §6: срок — календарная дата, не мигрирует при смене зоны.
      const task = localCreate({ title: "DST-задача", dueDate: "2026-03-08" });
      const row = db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id)).get();
      expect(row?.dueDate).toBe("2026-03-08");
    } finally {
      config.TIMEZONE = tzBefore;
    }
  });
});

describe("интеграция: бэкап → восстановление", () => {
  it("backup.mjs делает архив, restore.mjs восстанавливает с integrity_check", () => {
    const marker = localCreate({ title: "Бэкап-маркер этапа 8" });

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dp-backup-"));
    const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const backupDir = path.join(tmp, "backups");
    fs.mkdirSync(backupDir, { recursive: true });

    execFileSync("node", [path.join(serverDir, "scripts", "backup.mjs"), backupDir], {
      env: { ...process.env, DATABASE_PATH: process.env.DATABASE_PATH },
      stdio: "pipe",
    });
    const archives = fs.readdirSync(backupDir).filter((f) => f.endsWith(".db.gz"));
    expect(archives.length).toBeGreaterThanOrEqual(1);
    const archive = path.join(backupDir, archives[archives.length - 1]);

    const target = path.join(tmp, "restored.db");
    execFileSync(
      "node",
      [path.join(serverDir, "scripts", "restore.mjs"), archive, target, "--force"],
      { env: { ...process.env }, stdio: "pipe" },
    );

    // Маркерная задача жива в восстановленной базе.
    const restored = new Database(target, { readonly: true });
    try {
      const ok = restored.pragma("integrity_check", { simple: true });
      expect(ok).toBe("ok");
      const found = restored
        .prepare("SELECT title FROM tasks WHERE id = ?")
        .get(marker.id) as { title: string } | undefined;
      expect(found?.title).toBe("Бэкап-маркер этапа 8");
    } finally {
      restored.close();
    }
  });
});
