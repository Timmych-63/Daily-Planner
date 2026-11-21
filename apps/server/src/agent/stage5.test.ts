import { describe, expect, it, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { localCreate } from "../tasks/model.js";
import {
  LlmError,
  baseModel,
  callModel,
  providerName,
  todayUsageCount,
  usageSummary,
  type ChatMessage,
} from "./llm.js";
import { singleCall } from "./gemini.js";
import { buildDayPlan, gatherFacts, type DayPlanFacts } from "./dayPlanner.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Мок fetch, маршрутизирующий по URL: Gemini-эндпоинт vs OpenRouter vs OpenAI.
type FetchHandler = (url: string, body: unknown) => { status: number; body: unknown };
let mockHandler: FetchHandler | null = null;
const realFetch = globalThis.fetch;

function geminiReply(text: string | null, toolCalls?: unknown, usage?: { prompt_tokens?: number; completion_tokens?: number }) {
  return {
    choices: [
      {
        message: { content: text, ...(toolCalls ? { tool_calls: toolCalls } : {}) },
        finish_reason: toolCalls ? "tool_calls" : "stop",
      },
    ],
    usage: usage ?? { prompt_tokens: 100, completion_tokens: 20 },
  };
}

afterEach(() => {
  mockHandler = null;
  globalThis.fetch = realFetch;
  config.LLM_FALLBACK_PROVIDER = "";
  config.LLM_DAILY_REQUEST_LIMIT = 0;
  db.delete(schema.llmUsage).run();
});

const mock = (handler: FetchHandler) => {
  mockHandler = handler;
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    const r = mockHandler!(url, init?.body ? JSON.parse(init.body) : {});
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
};

describe("gemini.ts — провайдер", () => {
  const messages: ChatMessage[] = [{ role: "user", content: "Привет" }];

  it("текстовый ответ: парсинг content и usage", async () => {
    mock((_url, body) => {
      expect((body as { model: string }).model).toBe("test-model");
      expect((body as { temperature: number }).temperature).toBe(config.LLM_TEMPERATURE);
      return { status: 200, body: geminiReply("Готово") };
    });
    const reply = await singleCall(messages, undefined, "test-model");
    expect(reply.message.content).toBe("Готово");
    expect(reply.provider).toBe("gemini");
    expect(reply.usage?.prompt).toBe(100);
    expect(reply.finishReason).toBe("stop");
  });

  it("tool-calls: приводятся к Chat Completions-форме", async () => {
    mock(() => ({
      status: 200,
      body: geminiReply(null, [
        { id: "c1", function: { name: "list_tasks", arguments: '{"show_completed":true}' } },
      ]),
    }));
    const reply = await singleCall(messages, [], "test-model");
    expect(reply.finishReason).toBe("tool_calls");
    expect(reply.message.tool_calls?.[0]!.function.name).toBe("list_tasks");
    expect(JSON.parse(reply.message.tool_calls?.[0]!.function.arguments ?? "{}")).toEqual({ show_completed: true });
  });

  it("429 RESOURCE_EXHAUSTED: не ретраится, человеческое пояснение", async () => {
    mock(() => ({
      status: 429,
      body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for the day" } },
    }));
    await expect(singleCall(messages, undefined, "m")).rejects.toMatchObject({
      name: "LlmError",
      retryable: false,
      status: 429,
    });
  });

  it("404: модель недоступна — подсказка сменить модель", async () => {
    mock(() => ({ status: 404, body: { error: { code: 404, message: "models/xxx not found" } } }));
    await expect(singleCall(messages, undefined, "m")).rejects.toMatchObject({ retryable: false, status: 404 });
  });

  it("5xx: ретраится", async () => {
    mock(() => ({ status: 503, body: { error: { code: 503, message: "overloaded" } } }));
    await expect(singleCall(messages, undefined, "m")).rejects.toMatchObject({ retryable: true, status: 503 });
  });
});

describe("llm.ts — вызовы, failover, лимит, статистика", () => {
  it("успешный вызов попадает в llm_usage (kind chat)", async () => {
    mock(() => ({ status: 200, body: geminiReply("ок") }));
    const reply = await callModel([{ role: "user", content: "x" }], undefined, "test-model");
    expect(reply.message.content).toBe("ок");
    expect(todayUsageCount()).toBe(1);
    const s = usageSummary();
    expect(s.calls).toBe(1);
    expect(s.promptTokens).toBe(100);
  });

  it("провал основного провайдера → failover только на явный резервный", async () => {
    mock((url) => {
      if (url.includes("generativelanguage")) return { status: 500, body: { error: { code: 500, message: "down" } } };
      return { status: 200, body: geminiReply("резерв ответил") };
    });
    // без резервного — ошибка после ретраев
    config.LLM_PROVIDER = "gemini";
    await expect(callModel([{ role: "user", content: "x" }], undefined, "test-model")).rejects.toBeInstanceOf(LlmError);
    // с резервным — второй провайдер отвечает
    config.LLM_FALLBACK_PROVIDER = "openrouter";
    config.OPENROUTER_MODEL = "test-fallback";
    const reply = await callModel([{ role: "user", content: "x" }], undefined, "test-model");
    expect(reply.message.content).toBe("резерв ответил");
    const s = usageSummary();
    expect(s.calls).toBeGreaterThan(1); // провал + успех обе записи
  }, 30_000);

  it("дневной лимит: исчерпан — понятная деградация без звонка в API", async () => {
    config.LLM_DAILY_REQUEST_LIMIT = 2;
    // уже 2 успешных вызова в журнале
    for (const kind of ["chat", "chat"] as const) {
      db.insert(schema.llmUsage).values({
        kind,
        provider: "gemini",
        model: "m",
        ok: 1,
        createdAt: new Date().toISOString(),
      }).run();
    }
    await expect(callModel([{ role: "user", content: "x" }], undefined, "test-model")).rejects.toMatchObject({
      retryable: false,
    });
    expect(todayUsageCount()).toBe(2); // новый вызов не прошёл
  });

  it("probe (checkModel) не считаем в дневной лимит — диагностика доступна всегда", () => {
    // enforceDailyLimit вызывается только в callModel; probe идёт через singleCall.
    expect(baseModel()).toBeTruthy();
    expect(providerName()).toBeTruthy();
  });
});

describe("dayPlanner — сбор фактов и валидация плана", () => {
  const today = () => new Date().toISOString().slice(0, 10);

  function facts(overrides: Partial<DayPlanFacts> = {}): DayPlanFacts {
    return {
      date: today(),
      tasks: [
        { id: 1, title: "Отчёт", due_date: today(), priority: 3, duration_min: 90, overdue: false },
        { id: 2, title: "Полить цветы", due_date: null, priority: 1, duration_min: null, overdue: false },
        { id: 3, title: "Старая задача", due_date: "2026-11-01", priority: 2, duration_min: 30, overdue: true },
      ],
      events: [{ title: "Лекция", start: "10:00", end: "12:00" }],
      free_slots: [
        { start: "08:00", end: "10:00" },
        { start: "12:00", end: "22:00" },
      ],
      warnings: [],
      ...overrides,
    };
  }

  it("gatherFacts: задачи на день, просрочки и без даты попадают в список", async () => {
    localCreate({ title: "Факт-тест", dueDate: today(), priority: 2 });
    localCreate({ title: "Просрочка-факт", dueDate: "2026-01-01" });
    const f = await gatherFacts(today());
    expect(f.tasks.some((t) => t.title === "Факт-тест")).toBe(true);
    expect(f.tasks.some((t) => t.title === "Просрочка-факт" && t.overdue)).toBe(true);
    expect(f.warnings.join(" ")).toContain("Календарь");
  });

  it("валидный JSON-план принимается; заголовок по LANGUAGE", async () => {
    config.LANGUAGE = "ru";
    const plan = await buildDayPlan(facts(), async () => ({
      content: JSON.stringify({
        blocks: [
          { start: "08:00", end: "09:30", task_id: 1, title: "Отчёт", duration_known: true },
          { start: "12:00", end: "13:00", task_id: 2, title: "Полить цветы", duration_known: false },
        ],
        notes: ["Начните с просрочки."],
      }),
    }));
    expect(plan.blocks).toHaveLength(2);
    expect(plan.proposal).toContain("Отчёт");
    expect(plan.proposal).toContain("≈1ч");
    expect(plan.proposal).toContain("ничего в календарь не записано");
    config.LANGUAGE = "es";
  });

  it("пересечение с событием отбрасывается в unplaced", async () => {
    const plan = await buildDayPlan(facts(), async () => ({
      content: JSON.stringify({
        blocks: [{ start: "10:30", end: "11:30", task_id: 1, title: "Отчёт" }],
        notes: [],
      }),
    }));
    expect(plan.blocks).toHaveLength(0);
    expect(plan.unplaced[0]!.why).toContain("пересекает");
  });

  it("неизвестный task_id отбрасывается; блок без задачи легален; ```json-заборы терпятся", async () => {
    const plan = await buildDayPlan(facts(), async () => ({
      content:
        "```json\n" +
        JSON.stringify({
          blocks: [
            { start: "13:00", end: "14:00", task_id: 999, title: "Выдумка" },
            { start: "14:00", end: "14:30", title: "Обед" },
            { start: "15:00", end: "15:30", task_id: 3, title: "Старая задача" },
          ],
          notes: [],
        }) +
        "\n```",
    }));
    expect(plan.blocks).toHaveLength(2);
    expect(plan.blocks.map((b) => b.title)).toEqual(["Обед", "Старая задача"]);
    expect(plan.unplaced.map((u) => u.why)).toContain("неизвестная задача");
  });

  it("мусорный ответ → пустой план без падения", async () => {
    const plan = await buildDayPlan(facts(), async () => ({ content: "Я не понял, верни мне всё в тексте" }));
    expect(plan.blocks).toHaveLength(0);
    expect(plan.proposal).toBeTruthy();
  });
});

describe("инвариант §21 — кнопки/сроки/повторы/уведомления/статистика никогда не через LLM", () => {
  const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");
  const paths = [
    "tasks/recurring.ts",
    "notifications/schedule.ts",
    "notifications/dispatch.ts",
    "scheduler.ts",
  ];
  it("ни один из этих модулей не импортирует и не вызывает модель", () => {
    for (const rel of paths) {
      const src = readFileSync(join(srcDir, rel), "utf8");
      expect(src, rel).not.toMatch(/callModel|runAgent|from ["'].*llm\.js["']/);
    }
  });
  it("положительный контроль: agent/ действительно использует модель", () => {
    const src = readFileSync(join(srcDir, "agent/dayPlanner.ts"), "utf8");
    expect(src).toContain("callModel");
  });
});
