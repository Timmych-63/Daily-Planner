import { config } from "../config.js";
import {
  isRetryableStatus,
  LlmError,
  normalizeToolCalls,
  withRetries,
  type ChatMessage,
  type ModelReply,
} from "./llm.js";

/**
 * Google Gemini через официальный OpenAI-совместимый эндпоинт
 * (https://aistudio.google.com/docs/openai): Chat Completions с поддержкой
 * tool-calling. Бесплатный tier Google AI Studio — основной провайдер по ТЗ
 * (§11, этап 5). Модель — настройка GEMINI_MODEL (не константа: список моделей
 * Google двигает; доступность конкретной проверяется пробой /diag).
 */

const ENDPOINT = (process.env.GEMINI_API_ROOT || "https://generativelanguage.googleapis.com") + "/v1beta/openai/chat/completions";

function hintFor(status: number | undefined, message: string, model: string): string {
  switch (status) {
    case 401:
    case 403:
      return "La API key de Gemini no es válida o no tiene permiso. Revisala en la configuración web.";
    case 404:
      return `El modelo "${model}" no existe o no está disponible para tu clave. Cambialo en la configuración web (por ejemplo gemini-2.5-flash-lite).`;
    case 429:
      return /quota|RESOURCE_EXHAUSTED|limit/i.test(message)
        ? "Se agotó la cuota gratuita de Gemini (por día o por minuto). Los datos guardados siguen funcionando; el asistente vuelve cuando la cuota se renueve."
        : "Gemini está limitando los pedidos. Probá de nuevo en un minuto.";
    case 408:
      return "El modelo tardó demasiado en responder.";
    default:
      if (status && status >= 500) return "Gemini está caído ahora mismo.";
      return message;
  }
}

interface CompletionBody {
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; code?: number; status?: string };
}

export async function singleCall(messages: ChatMessage[], tools: unknown, model: string): Promise<ModelReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.LLM_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${config.GEMINI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: messages.map((m) => {
          // Роль tool в Chat Completions идёт с tool_call_id и без tool_calls.
          if (m.role === "tool") {
            return { role: "tool", content: m.content ?? "", tool_call_id: m.tool_call_id };
          }
          return {
            role: m.role,
            ...(m.content !== null ? { content: m.content } : {}),
            ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
          };
        }),
        ...(Array.isArray(tools) && tools.length
          ? { tools, tool_choice: "auto" }
          : {}),
        temperature: config.LLM_TEMPERATURE, // планирование — не творческая задача
        max_tokens: config.LLM_MAX_TOKENS,
      }),
    });
  } catch (err) {
    const aborted = (err as Error).name === "AbortError";
    throw new LlmError(
      aborted ? `timeout after ${config.LLM_TIMEOUT_MS}ms` : `network error: ${(err as Error).message}`,
      aborted ? "El modelo no respondió a tiempo." : "No pude conectarme a Gemini (problema de red).",
      true,
    );
  } finally {
    clearTimeout(timer);
  }

  const retryAfterHeader = Number(res.headers.get("Retry-After"));
  const retryAfter = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader : undefined;
  const bodyText = await res.text();
  let body: CompletionBody;
  try {
    body = JSON.parse(bodyText) as CompletionBody;
  } catch {
    throw new LlmError(
      `non-JSON response (${res.status}): ${bodyText.slice(0, 200)}`,
      "Gemini devolvió una respuesta que no entiendo.",
      isRetryableStatus(res.status),
      res.status,
      retryAfter,
    );
  }

  if (!res.ok || body.error) {
    const status = body.error?.code ?? res.status;
    const message = body.error?.message ?? bodyText.slice(0, 300);
    // RESOURCE_EXHAUSTED (квота дня/минуты) ретраить бессмысленно.
    const retryable = isRetryableStatus(status) && !/RESOURCE_EXHAUSTED|quota/i.test(message);
    throw new LlmError(
      `Gemini ${status}: ${message}`,
      hintFor(status, message, model),
      retryable,
      status,
      retryAfter,
    );
  }

  const choice = body.choices?.[0];
  const text = choice?.message?.content?.trim() ?? "";
  // Chat Completions кладёт имя и аргументы внутрь `function` — разворачиваем
  // в плоскую форму normalizeToolCalls (как openai.ts делает для Responses).
  const toolCalls = normalizeToolCalls(
    (choice?.message?.tool_calls ?? []).map((c) => ({
      id: c.id,
      name: c.function?.name,
      arguments: c.function?.arguments,
    })),
  );
  if (!text && !toolCalls) {
    throw new LlmError(
      `empty response: ${bodyText.slice(0, 200)}`,
      "El modelo devolvió una respuesta vacía.",
      true,
    );
  }

  return {
    message: {
      role: "assistant",
      content: text || null,
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
    },
    finishReason: toolCalls ? "tool_calls" : choice?.finish_reason ?? "stop",
    provider: "gemini",
    usage: body.usage
      ? { prompt: body.usage.prompt_tokens ?? 0, completion: body.usage.completion_tokens ?? 0 }
      : undefined,
  };
}

export function callModel(messages: ChatMessage[], tools: unknown, model: string): Promise<ModelReply> {
  return withRetries(model, () => singleCall(messages, tools, model));
}

/** Одна строка о маршруте запросов, для /diag. */
export function routingSummary(): string {
  return `gemini · ${config.GEMINI_MODEL} (free tier, OpenAI-compat endpoint)`;
}
