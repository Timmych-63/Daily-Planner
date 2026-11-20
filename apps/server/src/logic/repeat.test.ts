import { describe, expect, it } from "vitest";
import {
  describeRepeat,
  firstDue,
  isValidRepeatParams,
  nextDue,
  type RepeatParams,
} from "./repeat.js";

describe("nextDue — виды правил", () => {
  it("daily: следующий день", () => {
    expect(nextDue("daily", {}, "2026-11-20")).toBe("2026-11-21");
  });

  it("weekdays: пятница → понедельник, суббота → понедельник", () => {
    expect(nextDue("weekdays", {}, "2026-11-20")).toBe("2026-11-23"); // пт → пн
    expect(nextDue("weekdays", {}, "2026-11-21")).toBe("2026-11-23"); // сб → пн
  });

  it("weekends: пятница → суббота, воскресенье → суббота", () => {
    expect(nextDue("weekends", {}, "2026-11-20")).toBe("2026-11-21");
    expect(nextDue("weekends", {}, "2026-11-22")).toBe("2026-11-28");
  });

  it("by_days: только указанные дни недели", () => {
    const p: RepeatParams = { days: ["MO", "WE"] };
    expect(nextDue("by_days", p, "2026-11-20")).toBe("2026-11-23"); // пт → пн
    expect(nextDue("by_days", p, "2026-11-25")).toBe("2026-11-30"); // ср → пн
    expect(isValidRepeatParams("by_days", { days: ["XX"] })).toBe(false);
    expect(isValidRepeatParams("by_days", { days: [] })).toBe(false);
  });

  it("every_n_days: интервал от текущего экземпляра", () => {
    expect(nextDue("every_n_days", { n: 3 }, "2026-11-20")).toBe("2026-11-23");
    expect(nextDue("every_n_days", { n: 1 }, "2026-11-20")).toBe("2026-11-21");
    expect(nextDue("every_n_days", { n: 0 }, "2026-11-20")).toBe("2026-11-21"); // 0 → 1
    expect(isValidRepeatParams("every_n_days", { n: 0 })).toBe(false);
  });

  it("weekly/biweekly: +7 и +14 дней", () => {
    expect(nextDue("weekly", {}, "2026-11-20")).toBe("2026-11-27");
    expect(nextDue("biweekly", {}, "2026-11-20")).toBe("2026-12-04");
  });

  it("monthly: «31 число» в коротких месяцах → последнее число месяца", () => {
    // якорь 31: 31.01 → 28.02 (2026 не високосный) → 31.03 → 30.04
    const p: RepeatParams = { anchorDay: 31 };
    expect(nextDue("monthly", p, "2026-01-31")).toBe("2026-02-28");
    expect(nextDue("monthly", p, "2026-02-28")).toBe("2026-03-31");
    expect(nextDue("monthly", p, "2026-03-31")).toBe("2026-04-30");
    // якорь 15 — обычный случай
    expect(nextDue("monthly", { anchorDay: 15 }, "2026-01-15")).toBe("2026-02-15");
  });

  it("monthly без anchorDay берёт день текущего экземпляра", () => {
    expect(nextDue("monthly", {}, "2026-01-15")).toBe("2026-02-15");
  });

  it("yearly: 29 февраля → 28 февраля в невисокосный год", () => {
    expect(nextDue("yearly", {}, "2024-02-29")).toBe("2025-02-28");
    expect(nextDue("yearly", { anchorMonth: 3, anchorDay: 10 }, "2026-03-10")).toBe("2027-03-10");
  });

  it("after_completion: интервал от даты выполнения", () => {
    expect(nextDue("after_completion", { n: 2 }, "2026-11-20")).toBe("2026-11-22");
  });

  it("мусорная дата даёт null", () => {
    expect(nextDue("daily", {}, "не дата")).toBeNull();
    expect(nextDue("daily", {}, "2026-11-20T10:00:00")).toBeNull();
  });
});

describe("nextDue — границы серии", () => {
  it("untilDate: следующий экземпляр за границей — серия закончилась", () => {
    expect(nextDue("daily", { untilDate: "2026-11-21" }, "2026-11-21")).toBeNull();
    expect(nextDue("daily", { untilDate: "2026-11-22" }, "2026-11-21")).toBe("2026-11-22");
  });

  it("count: лимит экземпляров", () => {
    expect(nextDue("weekly", { count: 4 }, "2026-11-20", 4)).toBeNull();
    expect(nextDue("weekly", { count: 4 }, "2026-11-20", 3)).toBe("2026-11-27");
  });
});

describe("firstDue — граница «не раньше fromDate»", () => {
  it("берёт максимум(preferred, fromDate)", () => {
    expect(firstDue("weekly", { fromDate: "2026-12-01" }, "2026-11-20")).toBe("2026-12-01");
    expect(firstDue("weekly", { fromDate: "2026-11-01" }, "2026-11-20")).toBe("2026-11-20");
  });

  it("fromDate позже untilDate — серия невозможна", () => {
    expect(firstDue("daily", { fromDate: "2026-12-10", untilDate: "2026-12-01" }, "2026-11-20")).toBeNull();
  });
});

describe("describeRepeat", () => {
  it("описания на обоих языках", () => {
    expect(describeRepeat("daily", {})).toBe("каждый день");
    expect(describeRepeat("by_days", { days: ["MO", "WE"] })).toContain("MO");
    expect(describeRepeat("every_n_days", { n: 3 }, "en")).toContain("3");
    expect(describeRepeat("after_completion", { n: 2 }, "en")).toContain("2 days after");
  });
});
