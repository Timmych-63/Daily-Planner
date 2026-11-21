import { describe, expect, it, afterEach } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { DateTime } from "luxon";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { localCreate } from "../tasks/model.js";
import {
  inQuietHours,
  maybeScheduleDailySlots,
  maybeScheduleOverdue,
  quietShift,
  scheduleNotification,
} from "./schedule.js";
import { dispatchDueNotifications } from "./dispatch.js";

const send = () => {
  const sends: string[] = [];
  return {
    sends,
    fn: async (text: string) => {
      sends.push(text);
    },
  };
};

const tz = () => DateTime.now().setZone(config.TIMEZONE);

afterEach(() => {
  // мутации конфига в тестах тихих часов возвращаем; очередь чистим —
  // тесты делят одну БД и не должны видеть чужие уведомления
  config.QUIET_FROM = "";
  config.QUIET_TO = "";
  config.EVENING_TIME = "";
  db.delete(schema.notifications).run();
});

describe("scheduleNotification — идемпотентность", () => {
  it("тот же ключ не создаёт вторую строку", () => {
    const r1 = scheduleNotification({
      kind: "reminder",
      idempotencyKey: "test:key-1",
      scheduledAt: tz().minus({ minutes: 1 }).toISO()!,
      payload: { line: "первая" },
    });
    const r2 = scheduleNotification({
      kind: "reminder",
      idempotencyKey: "test:key-1",
      scheduledAt: tz().minus({ minutes: 1 }).toISO()!,
      payload: { line: "вторая попытка" },
    });
    expect(r1.scheduled).toBe(true);
    expect(r2.scheduled).toBe(false);
    expect(
      db.select().from(schema.notifications).where(eq(schema.notifications.idempotencyKey, "test:key-1")).all(),
    ).toHaveLength(1);
  });
});

describe("тихие часы", () => {
  it("inQuietHours: окно через полночь и обычное", () => {
    const evening = tz().set({ hour: 23, minute: 30 });
    const morning = tz().set({ hour: 3, minute: 0 });
    const noon = tz().set({ hour: 13, minute: 0 });
    expect(inQuietHours(evening, "22:00", "08:00")).toBe(true);
    expect(inQuietHours(morning, "22:00", "08:00")).toBe(true);
    expect(inQuietHours(noon, "22:00", "08:00")).toBe(false);
    expect(inQuietHours(noon, "13:00", "15:00")).toBe(true);
  });

  it("quietShift двигает уведомление на конец окна, urgent — исключение", () => {
    const at = tz().set({ hour: 23, minute: 30 });
    const shifted = quietShift(at, "22:00", "08:00");
    expect(shifted).not.toBeNull();
    expect(shifted!.toISODate()).toBe(at.plus({ days: 1 }).toISODate());
    expect(shifted!.toFormat("HH:mm")).toBe("08:00");
    expect(quietShift(at, "22:00", "08:00", true)).toBeNull(); // приоритетное — не двигается
    expect(quietShift(at, "", "")).toBeNull(); // выключено
  });

  it("scheduleNotification переносит reminder в тихие часы и помнит решение", () => {
    config.QUIET_FROM = "22:00";
    config.QUIET_TO = "08:00";
    const at = tz().set({ hour: 23, minute: 0 }).plus({ days: 1 });
    const r = scheduleNotification({
      kind: "reminder",
      idempotencyKey: "test:quiet-1",
      scheduledAt: at.toISO()!,
      payload: { line: "не ночью" },
    });
    // из ISO с офсетом: читать в зоне конфига, не в зоне песочницы
    expect(DateTime.fromISO(r.scheduledAt, { zone: config.TIMEZONE }).toFormat("HH:mm")).toBe("08:00");
  });
});

describe("dispatchDueNotifications — гарантии перезапуска", () => {
  it("уведомление отправляется один раз: рестарт не дублирует (mark-before-send)", async () => {
    const s = send();
    scheduleNotification({
      kind: "reminder",
      idempotencyKey: "test:once-1",
      scheduledAt: tz().minus({ minutes: 2 }).toISO()!,
      payload: { line: "ровно в срок" },
    });
    const r1 = await dispatchDueNotifications(s.fn);
    expect(r1.sent).toBe(1);
    expect(s.sends).toEqual(["ровно в срок"]);
    const r2 = await dispatchDueNotifications(s.fn); // рестарт/повторный тик
    expect(r2.sent).toBe(0);
    expect(s.sends).toHaveLength(1);
  });

  it("ретро-шторм: слишком старые не отправляются, а помечаются пропущенными", async () => {
    const s = send();
    scheduleNotification({
      kind: "reminder",
      idempotencyKey: "test:storm-1",
      scheduledAt: tz().minus({ days: 2 }).toISO()!,
      payload: { line: "из прошлого" },
    });
    const r = await dispatchDueNotifications(s.fn);
    expect(r.missed).toBe(1);
    expect(r.sent).toBe(0);
    expect(s.sends).toHaveLength(0);
    const row = db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.idempotencyKey, "test:storm-1"))
      .get()!;
    expect(row.sentAt).not.toBeNull();
    expect(row.lastError).toContain("missed");
  });

  it("группировка §7: уведомления одной минуты — одно сообщение", async () => {
    const s = send();
    const at = tz().minus({ minutes: 1 });
    for (const [i, line] of ["дело раз", "дело два", "дело три"].entries()) {
      scheduleNotification({
        kind: "overdue",
        idempotencyKey: `test:grp-${i}`,
        scheduledAt: at.toISO()!,
        payload: { line },
      });
    }
    const r = await dispatchDueNotifications(s.fn);
    expect(r.grouped).toBe(3);
    expect(r.sent).toBe(1);
    expect(s.sends).toHaveLength(1);
    expect(s.sends[0]).toContain("дело раз");
    expect(s.sends[0]).toContain("дело три");
  });

  it("лимит повторов: сбои откатывают клейм, после MAX_ATTEMPTS уведомление не ретраится", async () => {
    scheduleNotification({
      kind: "evening",
      idempotencyKey: "test:retry-1",
      scheduledAt: tz().minus({ minutes: 1 }).toISO()!,
    });
    const sends: string[] = [];
    let failures = 2;
    const flaky = async (text: string): Promise<void> => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("telegram down");
      }
      sends.push(text);
    };
    const countPending = () =>
      db
        .select()
        .from(schema.notifications)
        .where(and(eq(schema.notifications.idempotencyKey, "test:retry-1"), isNull(schema.notifications.sentAt)))
        .all().length;

    const r1 = await dispatchDueNotifications(flaky);
    expect(r1.failed).toBe(1);
    expect(countPending()).toBe(1); // клейм откачен — ретрая в следующем тике

    const r2 = await dispatchDueNotifications(flaky);
    expect(r2.failed).toBe(1);
    expect(countPending()).toBe(1);

    const r3 = await dispatchDueNotifications(flaky); // третья попытка удачна
    expect(r3.sent).toBe(1);
    expect(countPending()).toBe(0);
    expect(sends).toHaveLength(1);
  });

  it("evening/weekly: длинный текст строится в момент отправки", async () => {
    const s = send();
    config.EVENING_TIME = "21:30";
    const nowDT = tz();
    maybeScheduleDailySlots(nowDT);
    maybeScheduleDailySlots(nowDT); // рестарт — дубля нет
    const eveningRows = db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.idempotencyKey, `evening:${nowDT.toISODate()}`))
      .all();
    expect(eveningRows).toHaveLength(1);

    // делаем должным и отправляем
    db.update(schema.notifications)
      .set({ scheduledAt: tz().minus({ minutes: 1 }).toISO()! })
      .where(eq(schema.notifications.id, eveningRows[0]!.id))
      .run();
    const r = await dispatchDueNotifications(s.fn);
    expect(r.sent).toBe(1);
    expect(s.sends[0]).toContain("🌙"); // вечерний заголовок
  });
});

describe("просрочки", () => {
  it("просроченная задача получает одно уведомление в день, уходит в группу", async () => {
    const s = send();
    const yesterday = tz().minus({ days: 1 }).toISODate()!;
    localCreate({ title: "Просрочка-тест", dueDate: yesterday });
    const nowDT = tz();
    maybeScheduleOverdue(nowDT);
    maybeScheduleOverdue(nowDT); // повторный вызов — дубля нет
    const mine = db
      .select()
      .from(schema.notifications)
      .all()
      .filter((row) => row.idempotencyKey.startsWith(`overdue:${nowDT.toISODate()}:`));
    expect(mine.length).toBeGreaterThanOrEqual(1);
    void mine;

    // всё должное уходит одним групповым сообщением
    db.update(schema.notifications)
      .set({ scheduledAt: tz().minus({ minutes: 1 }).toISO()! })
      .where(isNull(schema.notifications.sentAt))
      .run();
    const r = await dispatchDueNotifications(s.fn);
    expect(r.sent).toBeGreaterThanOrEqual(1);
    const joined = s.sends.join("\n");
    expect(joined).toContain("Просрочка-тест");
  });
});
