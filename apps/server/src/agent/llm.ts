import { and, eq, gte } from "drizzle-orm";
import { DateTime } from "luxon";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import * as gemini from "./gemini.js";
import * as openai from "./openai.js";
import * as openrouter from "./openrouter.js";

/**
 * Provider-agnostic model layer. The agent speaks the Chat Completions message
 * shape (it is what the history table stores); each provider module translates
 * to and from its own wire format and owns its failure hints.
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ModelReply {
  message: ChatMessage;
  finishReason: string | null;
  /** Provider that actually served the request (OpenRouter routes per call). */
  provider?: string;
  usage?: { prompt: number; completion: number; cost?: number };
}

const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 20_000;

/** Failure with a message meant for the user, not a raw stack trace. */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly userHint: string,
    readonly retryable: boolean,
    readonly status?: number,
    /** Seconds requested by the server through the Retry-After header. */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "LlmError";
  }

  /** The routing filters left OpenRouter with no endpoint to send this to. */
  get noEndpoints(): boolean {
    return this.status === 404 || /no (?:allowed )?(?:endpoints?|providers?)/i.test(this.message);
  }
}

/** Status codes worth trying again: transient by definition. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function backoffMs(attempt: number, retryAfterSeconds: number | undefined): number {
  if (retryAfterSeconds && retryAfterSeconds > 0) {
    return Math.min(retryAfterSeconds * 1000, MAX_BACKOFF_MS);
  }
  const exponential = Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
  return exponential + Math.random() * 250; // jitter
}

/**
 * Drops tool calls the loop could not execute anyway (missing name, duplicated
 * id). A malformed call left in the history breaks every later request, because
 * the API demands one tool result per tool call.
 */
export function normalizeToolCalls(
  raw: { id?: string; name?: string; arguments?: unknown }[],
): ToolCall[] | undefined {
  if (raw.length === 0) return undefined;
  const seen = new Set<string>();
  const calls: ToolCall[] = [];
  for (const [i, call] of raw.entries()) {
    const name = call.name;
    if (!name) continue;
    const id = call.id && !seen.has(call.id) ? call.id : `call_${i}_${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    calls.push({
      id,
      type: "function",
      function: {
        name,
        arguments: typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments ?? {}),
      },
    });
  }
  return calls.length ? calls : undefined;
}

/** Transient failures only: the caller decides about the routing ones. */
export async function withRetries(model: string, call: () => Promise<ModelReply>): Promise<ModelReply> {
  let last: LlmError | undefined;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const started = Date.now();
      const reply = await call();
      const { usage } = reply;
      console.log(
        `[llm] ${model} via ${reply.provider ?? "?"} in ${Date.now() - started}ms` +
          (usage ? ` — ${usage.prompt}+${usage.completion} tok` : "") +
          (usage?.cost !== undefined ? ` — $${usage.cost.toFixed(6)}` : "") +
          ` — finish=${reply.finishReason ?? "?"}`,
      );
      return reply;
    } catch (err) {
      if (!(err instanceof LlmError) || !err.retryable) throw err;
      last = err;
      if (attempt < MAX_ATTEMPTS - 1) {
        const wait = backoffMs(attempt, err.retryAfter);
        console.warn(`[llm] attempt ${attempt + 1}/${MAX_ATTEMPTS} failed (${err.message}); retrying in ${Math.round(wait)}ms`);
        await sleep(wait);
      }
    }
  }
  throw last ?? new LlmError("unknown failure", "Fallo desconocido llamando al modelo.", false);
}

type ProviderModule = typeof openai;
type ProviderId = "gemini" | "openrouter" | "openai";

const providerModule = (id: ProviderId): ProviderModule =>
  id === "openai" ? openai : id === "gemini" ? (gemini as unknown as ProviderModule) : openrouter;

const baseModelOf = (id: ProviderId): string =>
  id === "openai" ? config.OPENAI_MODEL : id === "gemini" ? config.GEMINI_MODEL : config.OPENROUTER_MODEL;

const provider = (): ProviderModule => providerModule(config.LLM_PROVIDER as ProviderId);

/** Human name of the active provider, for /diag. */
export function providerName(): string {
  return { gemini: "Gemini", openai: "OpenAI", openrouter: "OpenRouter" }[config.LLM_PROVIDER as ProviderId];
}

/** The everyday model of the active provider. */
export function baseModel(): string {
  return baseModelOf(config.LLM_PROVIDER as ProviderId);
}

/** Reinforcement model of the active provider; empty = never escalate. */
export function strongModel(): string {
  switch (config.LLM_PROVIDER as ProviderId) {
    case "openai":
      return config.OPENAI_MODEL_STRONG;
    case "openrouter":
      return config.OPENROUTER_MODEL_STRONG;
    default:
      return ""; // бесплатный tier Gemini: усиление не настроено
  }
}

// ── Потребление LLM (этап 5, §7 плана) ────────────────────────────────────

export type LlmCallKind = "chat" | "plan_day" | "probe";

function recordUsage(
  kind: LlmCallKind,
  providerId: string,
  model: string,
  ok: boolean,
  promptTokens: number,
  completionTokens: number,
  latencyMs: number,
  error: string | null,
): void {
  db.insert(schema.llmUsage)
    .values({
      kind,
      provider: providerId,
      model,
      ok: ok ? 1 : 0,
      promptTokens,
      completionTokens,
      latencyMs,
      error,
      createdAt: new Date().toISOString(),
    })
    .run();
}

const localDayStart = (): string =>
  DateTime.now().setZone(config.TIMEZONE).startOf("day").toISO()!;

/** Сколько успешных запросов к модели сделано сегодня (для дневного лимита). */
export function todayUsageCount(): number {
  return db
    .select()
    .from(schema.llmUsage)
    .where(and(gte(schema.llmUsage.createdAt, localDayStart()), eq(schema.llmUsage.ok, 1)))
    .all().length;
}

function enforceDailyLimit(): void {
  const limit = config.LLM_DAILY_REQUEST_LIMIT;
  if (limit <= 0) return;
  if (todayUsageCount() >= limit) {
    throw new LlmError(
      `daily request limit reached (${limit})`,
      "Дневной лимит запросов к ИИ исчерпан. Кнопки, напоминания и синхронизация работают без ИИ; лимит сбрасывается в полночь или меняется в настройках.",
      false,
    );
  }
}

/** Сводка за сегодня для /diag и панели. */
export function usageSummary(): { calls: number; ok: number; errors: number; promptTokens: number; completionTokens: number } {
  const rows = db
    .select()
    .from(schema.llmUsage)
    .where(gte(schema.llmUsage.createdAt, localDayStart()))
    .all();
  return {
    calls: rows.length,
    ok: rows.filter((r) => r.ok === 1).length,
    errors: rows.filter((r) => r.ok === 0).length,
    promptTokens: rows.reduce((s, r) => s + r.promptTokens, 0),
    completionTokens: rows.reduce((s, r) => s + r.completionTokens, 0),
  };
}

/**
 * Один ход модели. `model` — повседневная модель по умолчанию; агент передаёт
 * усиленную модель, когда обычная не справилась. При неудаче — прозрачный
 * failover ТОЛЬКО на явно настроенного резервного провайдера (§11: никаких
 * платных автопереключений; каждый вызов попадает в llm_usage).
 */
export async function callModel(
  messages: ChatMessage[],
  tools: unknown,
  model: string = baseModel(),
  kind: LlmCallKind = "chat",
): Promise<ModelReply> {
  if (!config.LLM_ENABLED) {
    throw new LlmError("llm disabled", "ИИ выключен в настройках.", false);
  }
  enforceDailyLimit();
  const started = Date.now();
  try {
    const reply = await provider().callModel(messages, tools, model);
    recordUsage(
      kind,
      reply.provider ?? config.LLM_PROVIDER,
      model,
      true,
      reply.usage?.prompt ?? 0,
      reply.usage?.completion ?? 0,
      Date.now() - started,
      null,
    );
    return reply;
  } catch (err) {
    const failure = err instanceof LlmError ? err : new LlmError(String((err as Error).message), "Неизвестная ошибка модели.", false);
    recordUsage(
      kind,
      config.LLM_PROVIDER,
      model,
      false,
      0,
      0,
      Date.now() - started,
      failure.message.slice(0, 300),
    );
    const fallback = config.LLM_FALLBACK_PROVIDER as ProviderId | "";
    if (!fallback || fallback === config.LLM_PROVIDER) throw failure;
    console.warn(`[llm] failover: ${config.LLM_PROVIDER} → ${fallback}`);
    const fbStarted = Date.now();
    try {
      const reply = await providerModule(fallback).callModel(messages, tools, baseModelOf(fallback));
      recordUsage(
        kind,
        fallback,
        baseModelOf(fallback),
        true,
        reply.usage?.prompt ?? 0,
        reply.usage?.completion ?? 0,
        Date.now() - fbStarted,
        null,
      );
      return reply;
    } catch (fallbackErr) {
      const fbFailure = fallbackErr instanceof LlmError
        ? fallbackErr
        : new LlmError(String((fallbackErr as Error).message), "Неизвестная ошибка модели.", false);
      recordUsage(
        kind,
        fallback,
        baseModelOf(fallback),
        false,
        0,
        0,
        Date.now() - fbStarted,
        fbFailure.message.slice(0, 300),
      );
      throw fallbackErr;
    }
  }
}

/** One line describing where a request would be routed, for /diag. */
export function routingSummary(): string {
  return provider().routingSummary();
}

export interface DiagnosticsResult {
  ok: boolean;
  model: string;
  provider?: string;
  latencyMs: number;
  cost?: number;
  error?: string;
}

/**
 * One throwaway tool. Sending it makes the check fail the way a real turn
 * would on a model or endpoint that cannot call tools, which is all this bot does.
 */
const PROBE_TOOLS = [
  {
    type: "function",
    function: {
      name: "ping",
      description: "Connectivity probe. Never needs to be called.",
      parameters: { type: "object", properties: {} },
    },
  },
];

/** Minimal round trip used by /diag and setup: proves key, model, routing and tool support. */
export async function checkModel(model: string = baseModel()): Promise<DiagnosticsResult> {
  const started = Date.now();
  try {
    const reply = await provider().singleCall([{ role: "user", content: "Reply with: ok" }], PROBE_TOOLS, model);
    recordUsage(
      "probe",
      reply.provider ?? config.LLM_PROVIDER,
      model,
      true,
      reply.usage?.prompt ?? 0,
      reply.usage?.completion ?? 0,
      Date.now() - started,
      null,
    );
    return {
      ok: true,
      model,
      provider: reply.provider,
      latencyMs: Date.now() - started,
      cost: reply.usage?.cost,
    };
  } catch (err) {
    recordUsage(
      "probe",
      config.LLM_PROVIDER,
      model,
      false,
      0,
      0,
      Date.now() - started,
      err instanceof Error ? err.message.slice(0, 300) : "unknown",
    );
    return {
      ok: false,
      model,
      latencyMs: Date.now() - started,
      error: err instanceof LlmError ? err.userHint : (err as Error).message,
    };
  }
}
