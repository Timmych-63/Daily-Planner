import { describe, expect, it } from "vitest";
import { findOverlaps, freeSlotsFor, type EventInterval, type IntervalItem } from "./overlap.js";

const item = (index: number, title: string, startISO: string, durationMin?: number): IntervalItem => ({
  index,
  title,
  startISO,
  durationMin,
});

const event = (title: string, startISO: string, endISO: string): EventInterval => ({
  title,
  startISO,
  endISO,
});

describe("freeSlotsFor", () => {
  it("пустой день — один большой слот 08:00–22:00", () => {
    expect(freeSlotsFor([], "2026-11-25")).toHaveLength(1);
    expect(freeSlotsFor([], "2026-11-25")[0]).toContain("T08:00:00");
  });

  it("событие делит день на два слота", () => {
    const slots = freeSlotsFor([event("Лекция", "2026-11-25T10:00:00", "2026-11-25T12:00:00")], "2026-11-25");
    expect(slots).toHaveLength(2);
    expect(slots[0]).toContain("T08:00:00");
    expect(slots[1]).toContain("T12:00:00");
  });

  it("минимальная длительность отсекает короткие щели", () => {
    const slots = freeSlotsFor(
      [
        event("A", "2026-11-25T10:00:00", "2026-11-25T10:20:00"),
        event("B", "2026-11-25T10:40:00", "2026-11-25T11:00:00"),
      ],
      "2026-11-25",
      30,
    );
    expect(slots.every((s) => !s.includes("T10:20"))).toBe(true);
    expect(slots.find((s) => s.includes("T10:00"))).toBeUndefined(); // 20-минутная щель отфильтрована
  });
});

describe("findOverlaps (ТЗ §7)", () => {
  it("точное совпадение времени двух задач разрешено — обе сохраняются", () => {
    const issues = findOverlaps(
      [item(0, "Звонок", "2026-11-25T10:00:00", 30), item(1, "Будильник", "2026-11-25T10:00:00")],
      [],
      "2026-11-25",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.kind).toBe("exact_match");
    expect(issues[0]!.index).toBe(1);
  });

  it("точное совпадение с началом события тоже разрешено", () => {
    const issues = findOverlaps(
      [item(0, "Напоминание", "2026-11-25T10:00:00")],
      [event("Пара", "2026-11-25T10:00:00", "2026-11-25T12:00:00")],
      "2026-11-25",
    );
    expect(issues[0]!.kind).toBe("exact_match");
  });

  it("задача с длительностью, налезающая на событие, — предупреждение с альтернативными слотами", () => {
    const issues = findOverlaps(
      [item(0, "Учёба", "2026-11-25T11:00:00", 60)],
      [event("Пара", "2026-11-25T10:00:00", "2026-11-25T12:00:00")],
      "2026-11-25",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.kind).toBe("overlap");
    expect(issues[0]!.with).toBe("Пара");
    expect(issues[0]!.alternativeSlots.length).toBeGreaterThan(0);
  });

  it("напоминание-точка внутри события предупреждения не создаёт", () => {
    const issues = findOverlaps(
      [item(0, "Напоминание", "2026-11-25T11:00:00")],
      [event("Пара", "2026-11-25T10:00:00", "2026-11-25T12:00:00")],
      "2026-11-25",
    );
    expect(issues).toHaveLength(0);
  });

  it("стык впритык (конец события = начало задачи) — не наложение", () => {
    const issues = findOverlaps(
      [item(0, "Учёба", "2026-11-25T12:00:00", 60)],
      [event("Пара", "2026-11-25T10:00:00", "2026-11-25T12:00:00")],
      "2026-11-25",
    );
    expect(issues).toHaveLength(0);
  });

  it("две задачи с длительностью, налезающие друг на друга, — взаимное предупреждение", () => {
    const issues = findOverlaps(
      [item(0, "A", "2026-11-25T10:00:00", 60), item(1, "B", "2026-11-25T10:30:00", 60)],
      [],
      "2026-11-25",
    );
    expect(issues).toHaveLength(2);
    expect(issues.map((i) => i.with).sort()).toEqual(["A", "B"]);
  });
});
