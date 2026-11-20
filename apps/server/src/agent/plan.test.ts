import { describe, expect, it } from "vitest";
import type { EventSummary } from "../google/calendar.js";
import { hasErrors, sortPlan, validatePlan, type CalendarReader, type PlanAction } from "./plan.js";

// Deterministic checks of validatePlan against a fake calendar: this is exactly
// the safety net that keeps "the AI did something wrong" from reaching Google.

const ev = (id: string, title: string, start: string, end: string, seriesId?: string) =>
  ({ id, title, start, end, seriesId }) as unknown as EventSummary;

function readerWith(events: EventSummary[]): CalendarReader {
  return {
    async listEvents() {
      return events;
    },
    async getEvent(id: string) {
      return events.find((e) => e.id === id) ?? null;
    },
  };
}

const create = (title: string, start: string, end: string): PlanAction => ({
  tool: "create_event",
  args: { title, start, end },
});

describe("validatePlan — times", () => {
  it("end before start is an error", async () => {
    const issues = await validatePlan([create("Встреча", "2026-11-25T10:00:00", "2026-11-25T09:00:00")], readerWith([]));
    expect(issues).toHaveLength(1);
    expect(issues[0]!.level).toBe("error");
    expect(hasErrors(issues)).toBe(true);
  });

  it("invalid dates are an error", async () => {
    const issues = await validatePlan([create("Встреча", "не дата", "2026-11-25T09:00:00")], readerWith([]));
    expect(hasErrors(issues)).toBe(true);
  });

  it("a valid plan against an empty calendar is clean", async () => {
    const issues = await validatePlan(
      [create("Встреча", "2026-11-25T10:00:00", "2026-11-25T11:00:00")],
      readerWith([]),
    );
    expect(issues).toHaveLength(0);
  });
});

describe("validatePlan — consistency inside the plan", () => {
  it("the same event twice in one plan is an error", async () => {
    const issues = await validatePlan(
      [
        create("Доктор", "2026-11-25T10:00:00", "2026-11-25T11:00:00"),
        create("Доктор", "2026-11-25T10:00:00", "2026-11-25T11:00:00"),
      ],
      readerWith([]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.index).toBe(1);
    expect(issues[0]!.level).toBe("error");
  });

  it("two different events overlapping each other are a warning", async () => {
    const issues = await validatePlan(
      [
        create("Завтрак", "2026-11-25T10:00:00", "2026-11-25T11:00:00"),
        create("Встреча", "2026-11-25T10:30:00", "2026-11-25T11:30:00"),
      ],
      readerWith([]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.level).toBe("warning");
  });

  it("touching events (end == start) do not overlap", async () => {
    const issues = await validatePlan(
      [
        create("Завтрак", "2026-11-25T10:00:00", "2026-11-25T11:00:00"),
        create("Встреча", "2026-11-25T11:00:00", "2026-11-25T12:00:00"),
      ],
      readerWith([]),
    );
    expect(issues).toHaveLength(0);
  });
});

describe("validatePlan — against the real calendar", () => {
  it("an exact duplicate of an existing event is a warning", async () => {
    const issues = await validatePlan(
      [create("Спорт", "2026-11-25T08:00:00", "2026-11-25T09:00:00")],
      readerWith([ev("e1", "Спорт", "2026-11-25T08:00:00", "2026-11-25T09:00:00")]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.level).toBe("warning");
  });

  it("an overlap with an existing event is a warning", async () => {
    const issues = await validatePlan(
      [create("Встреча", "2026-11-25T08:30:00", "2026-11-25T09:30:00")],
      readerWith([ev("e1", "Спорт", "2026-11-25T08:00:00", "2026-11-25T09:00:00")]),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.level).toBe("warning");
  });

  it("deleting a non-existent event is an error", async () => {
    const issues = await validatePlan(
      [{ tool: "delete_event", args: { event_id: "gone" } }],
      readerWith([]),
    );
    expect(hasErrors(issues)).toBe(true);
  });

  it("a create that replaces a deleted event does not warn about the same slot", async () => {
    const issues = await validatePlan(
      [
        { tool: "delete_event", args: { event_id: "e1", title: "Спорт" } },
        create("Спорт", "2026-11-25T08:00:00", "2026-11-25T09:30:00"),
      ],
      readerWith([ev("e1", "Спорт", "2026-11-25T08:00:00", "2026-11-25T09:00:00")]),
    );
    expect(issues).toHaveLength(0);
  });
});

describe("sortPlan", () => {
  it("dated actions sort chronologically, dateless ones go last", () => {
    const actions: PlanAction[] = [
      { tool: "delete_note", args: { note_id: 1 } },
      create("Поздно", "2026-11-25T15:00:00", "2026-11-25T16:00:00"),
      create("Рано", "2026-11-25T09:00:00", "2026-11-25T10:00:00"),
      create("Другой день", "2026-11-24T10:00:00", "2026-11-24T11:00:00"),
    ];
    const sorted = sortPlan(actions);
    expect(sorted.map((a) => String(a.args.title ?? ""))).toEqual([
      "Другой день",
      "Рано",
      "Поздно",
      "",
    ]);
  });
});
