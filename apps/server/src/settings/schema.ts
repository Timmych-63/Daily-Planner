import { z } from "zod";

/**
 * Single source of truth for every configuration key of the app.
 *
 * The effective value of a key is resolved as: DB row (saved from the UI) >
 * environment variable > zod default. Environment values are never copied into
 * the DB; only explicit saves from the setup UI write rows.
 */
/** True for an IANA zone the runtime knows ("America/Santiago"), false for typos. */
function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A real clock time, not just two pairs of digits ("99:99" used to pass). */
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** One canonical form, so the OAuth redirect never ends up with a double slash. */
const stripTrailingSlashes = (url: string) => url.replace(/\/+$/, "");

export const settingsSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(10),
  TELEGRAM_ALLOWED_USER_ID: z.coerce.number().int().positive(),
  // Where the bot's HTTP client reaches the Telegram Bot API. Default is the
  // official endpoint; override on hosts whose network blocks Telegram's IP
  // range (relay through a Cloudflare Worker proxying /bot* to api.telegram.org).
  // Env-only (like PORT): it is routing infrastructure, not a user setting.
  TELEGRAM_API_ROOT: z.string().url().transform(stripTrailingSlashes).default("https://api.telegram.org"),
  // Which API the agent talks to. Only the active provider's key is required.
  // gemini = Google AI Studio free tier through the official OpenAI-compatible
  // endpoint (stage 5).
  LLM_PROVIDER: z.enum(["gemini", "openrouter", "openai"]).default("openrouter"),
  // Failover for the everyday model. Empty = none (never auto-switch). Paid
  // providers are allowed here only as an explicit choice, never by default.
  LLM_FALLBACK_PROVIDER: z.enum(["", "gemini", "openrouter", "openai"]).default(""),
  // Master switch: false = the agent answers without calling any model.
  LLM_ENABLED: z.coerce.boolean().default(true),
  LLM_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.2),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(90_000),
  LLM_MAX_TOKENS: z.coerce.number().int().min(256).max(32_000).default(4_000),
  // Daily cap on model requests (all kinds). 0 = unlimited. Beyond the cap the
  // agent degrades gracefully instead of erroring.
  LLM_DAILY_REQUEST_LIMIT: z.coerce.number().int().min(0).max(10_000).default(0),
  GEMINI_API_KEY: z.string().min(10).or(z.literal("")).default(""),
  // Free tier at implementation time: gemini-2.5-flash / gemini-2.5-flash-lite.
  // A setting, not a constant: the model list moves; /diag probes availability.
  GEMINI_MODEL: z.string().default("gemini-2.5-flash"),
  OPENAI_API_KEY: z.string().min(10).or(z.literal("")).default(""),
  OPENAI_MODEL: z.string().default("gpt-6-luna"),
  // Same role as OPENROUTER_MODEL_STRONG. Empty = never escalate.
  OPENAI_MODEL_STRONG: z.string().default(""),
  // Reasoning effort of the everyday model. "none" is the fastest and cheapest,
  // and the only one that still allows a temperature; GPT-6.1 Sol and GPT-6
  // Astra reject it, so pick "low" or above if one of those is the base model.
  OPENAI_REASONING_EFFORT: z.enum(["none", "low", "medium", "high"]).default("none"),
  OPENROUTER_API_KEY: z.string().min(10).or(z.literal("")).default(""),
  OPENROUTER_MODEL: z.string().default("deepseek/deepseek-v4-flash-0731"),
  // Stronger model the agent switches to mid-turn when the cheap one visibly
  // fails (a guard trips, the plan needs a revision). Empty = never escalate.
  OPENROUTER_MODEL_STRONG: z.string().default(""),
  // Lowest endpoint quantization allowed. 4-bit endpoints are the cheapest and
  // the worst at multi-step tool calling, which is what this bot lives on.
  OPENROUTER_QUALITY_FLOOR: z.enum(["any", "6bit", "8bit", "16bit"]).default("8bit"),
  // Price ceiling for the everyday model as "prompt,completion" in USD per
  // million tokens (e.g. "0.2,0.6"). It does not apply to the reinforcement
  // model, which is only reached once a turn has already failed. Empty = none.
  OPENROUTER_MAX_PRICE: z
    .string()
    .regex(/^\d+(\.\d+)?,\d+(\.\d+)?$/, 'Use "prompt,completion" in USD per million tokens')
    .or(z.literal(""))
    .default(""),
  // OpenRouter provider slugs in order of preference (a quantization variant is
  // allowed, e.g. "deepinfra/fp4"). Empty = let OpenRouter choose.
  OPENROUTER_PROVIDER_ORDER: z.string().default(""),
  // "auto" = OpenRouter's own balance (cheapest provider that is actually up).
  // Any other value pins one attribute and switches load balancing off.
  OPENROUTER_SORT: z.enum(["auto", "price", "throughput", "latency"]).default("auto"),
  GOOGLE_CLIENT_ID: z.string().min(5),
  GOOGLE_CLIENT_SECRET: z.string().min(5),
  PUBLIC_URL: z.string().url().transform(stripTrailingSlashes).default("http://localhost:8080"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  // 8+ since stage 2 (H-2): a 4-char password is brute-forceable online even
  // with the login rate limiter. Existing short DB values keep working (loose
  // schema below) until the user saves a new one.
  WEB_PASSWORD: z.string().min(8, "Use at least 8 characters"),
  WEB_SESSION_SECRET: z.string().min(16),
  TIMEZONE: z.string().refine(isTimeZone, "Unknown time zone").default("America/Santiago"),
  // Telegram username (@user) used for CallMeBot phone calls on unacknowledged
  // urgent reminders. Empty = no calls (message retries only).
  CALLMEBOT_USER: z.string().default(""),
  BRIEFING_TIME: z.string().regex(CLOCK_TIME).or(z.literal("")).default("07:30"),
  // Quiet hours (stage 4): non-urgent notifications falling inside the window
  // are moved to QUIET_TO. Empty = disabled. QUIET_TO may be past midnight.
  QUIET_FROM: z.string().regex(CLOCK_TIME).or(z.literal("")).default(""),
  QUIET_TO: z.string().regex(CLOCK_TIME).or(z.literal("")).default(""),
  // Minutes before a task's reminder_at to send a pre-notification. 0 = off.
  PRE_REMIND_MIN: z.coerce.number().int().min(0).max(720).default(0),
  // Evening wrap-up time (tomorrow preview + today's undone tasks). Empty = off.
  EVENING_TIME: z.string().regex(CLOCK_TIME).or(z.literal("")).default(""),
  // Weekly report weekday, ISO number 1..7 (Mon..Sun). Empty = off.
  WEEKLY_DAY: z.string().regex(/^[1-7]$/).or(z.literal("")).default(""),
  DATABASE_PATH: z.string().default("./data/reorganizo.db"),
  // Language of every user-facing string (bot messages, briefing, agent replies).
  // "ru" switches the agent prompt to Russian; infrastructure strings fall back
  // to Spanish until stage 6 (full Russian Telegram UX).
  LANGUAGE: z.enum(["es", "en", "ru"]).default("es"),
}).superRefine((s, ctx) => {
  const key = apiKeyFor(s.LLM_PROVIDER);
  if (s[key].length < 10) ctx.addIssue({ code: "custom", path: [key], message: "Required" });
});

export type Settings = z.infer<typeof settingsSchema>;
export type SettingKey = keyof Settings;

/**
 * Same shape as `settingsSchema`, but it can never fail: required fields fall
 * back to an "empty" value and invalid input is caught instead of thrown. The
 * app always boots — an incomplete config lands in browser setup mode.
 */
export const looseSettingsSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().default("").catch(""),
  TELEGRAM_ALLOWED_USER_ID: z.coerce.number().int().positive().default(0).catch(0),
  TELEGRAM_API_ROOT: z
    .string()
    .url()
    .transform(stripTrailingSlashes)
    .default("https://api.telegram.org")
    .catch("https://api.telegram.org"),
  LLM_PROVIDER: z.enum(["gemini", "openrouter", "openai"]).default("openrouter").catch("openrouter"),
  LLM_FALLBACK_PROVIDER: z.enum(["", "gemini", "openrouter", "openai"]).default("").catch(""),
  LLM_ENABLED: z.coerce.boolean().default(true).catch(true),
  LLM_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.2).catch(0.2),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(90_000).catch(90_000),
  LLM_MAX_TOKENS: z.coerce.number().int().min(256).max(32_000).default(4_000).catch(4_000),
  LLM_DAILY_REQUEST_LIMIT: z.coerce.number().int().min(0).max(10_000).default(0).catch(0),
  GEMINI_API_KEY: z.string().default("").catch(""),
  GEMINI_MODEL: z.string().default("gemini-2.5-flash").catch("gemini-2.5-flash"),
  OPENAI_API_KEY: z.string().default("").catch(""),
  OPENAI_MODEL: z.string().default("gpt-6-luna").catch("gpt-6-luna"),
  OPENAI_MODEL_STRONG: z.string().default("").catch(""),
  OPENAI_REASONING_EFFORT: z.enum(["none", "low", "medium", "high"]).default("none").catch("none"),
  OPENROUTER_API_KEY: z.string().default("").catch(""),
  OPENROUTER_MODEL: z
    .string()
    .default("deepseek/deepseek-v4-flash-0731")
    .catch("deepseek/deepseek-v4-flash-0731"),
  OPENROUTER_MODEL_STRONG: z.string().default("").catch(""),
  OPENROUTER_QUALITY_FLOOR: z
    .enum(["any", "6bit", "8bit", "16bit"])
    .default("8bit")
    .catch("8bit"),
  OPENROUTER_MAX_PRICE: z
    .string()
    .regex(/^\d+(\.\d+)?,\d+(\.\d+)?$/)
    .or(z.literal(""))
    .default("")
    .catch(""),
  OPENROUTER_PROVIDER_ORDER: z.string().default("").catch(""),
  OPENROUTER_SORT: z
    .enum(["auto", "price", "throughput", "latency"])
    .default("auto")
    .catch("auto"),
  GOOGLE_CLIENT_ID: z.string().default("").catch(""),
  GOOGLE_CLIENT_SECRET: z.string().default("").catch(""),
  PUBLIC_URL: z
    .string()
    .url()
    .transform(stripTrailingSlashes)
    .default("http://localhost:8080")
    .catch("http://localhost:8080"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080).catch(8080),
  WEB_PASSWORD: z.string().default("").catch(""),
  WEB_SESSION_SECRET: z.string().default("").catch(""),
  TIMEZONE: z
    .string()
    .refine(isTimeZone)
    .default("America/Santiago")
    .catch("America/Santiago"),
  CALLMEBOT_USER: z.string().default("").catch(""),
  BRIEFING_TIME: z.string().regex(CLOCK_TIME).or(z.literal("")).default("07:30").catch("07:30"),
  QUIET_FROM: z.string().regex(CLOCK_TIME).or(z.literal("")).default("").catch(""),
  QUIET_TO: z.string().regex(CLOCK_TIME).or(z.literal("")).default("").catch(""),
  PRE_REMIND_MIN: z.coerce.number().int().min(0).max(720).default(0).catch(0),
  EVENING_TIME: z.string().regex(CLOCK_TIME).or(z.literal("")).default("").catch(""),
  WEEKLY_DAY: z.string().regex(/^[1-7]$/).or(z.literal("")).default("").catch(""),
  DATABASE_PATH: z.string().default("./data/reorganizo.db").catch("./data/reorganizo.db"),
  LANGUAGE: z.enum(["es", "en", "ru"]).default("es").catch("es"),
});

export type LooseSettings = z.infer<typeof looseSettingsSchema>;

// Compile-time guard: both schemas must produce exactly the same value shape,
// otherwise `config.X` would change type depending on which one parsed.
type SameShape<A, B> = A extends B ? (B extends A ? true : never) : never;
const _shapesMatch: SameShape<Settings, LooseSettings> = true;
void _shapesMatch;

/** Every key the app knows about, in UI display order. */
export const SETTING_KEYS = Object.keys(settingsSchema.shape) as SettingKey[];

/** Values that must never travel back to the browser. */
export const SECRET_KEYS = [
  "TELEGRAM_BOT_TOKEN",
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "GOOGLE_CLIENT_SECRET",
  "WEB_PASSWORD",
] as const;

/**
 * Configurable through the environment only. DATABASE_PATH locates the DB
 * itself; PORT has to match the container/PaaS port mapping, so changing it from
 * a page served on that very port could only ever take the page down;
 * TELEGRAM_API_ROOT is the bot's upstream routing (same reasoning).
 */
export const ENV_ONLY_KEYS = ["DATABASE_PATH", "PORT", "TELEGRAM_API_ROOT"] as const;

/** Managed by the app, never shown nor editable in the UI. */
export const HIDDEN_KEYS = ["WEB_SESSION_SECRET"] as const;

/** The API key the given provider needs; the other provider's key is optional. */
export function apiKeyFor(
  provider: "gemini" | "openrouter" | "openai",
): "GEMINI_API_KEY" | "OPENAI_API_KEY" | "OPENROUTER_API_KEY" {
  return provider === "openai" ? "OPENAI_API_KEY" : provider === "gemini" ? "GEMINI_API_KEY" : "OPENROUTER_API_KEY";
}

/**
 * Keys with no usable default: until the user provides them the UI must show an
 * empty input, not the loose-schema placeholder (0, ""). The active provider's
 * API key is required too, but that depends on LLM_PROVIDER (see apiKeyFor).
 */
export const REQUIRED_KEYS = [
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_ALLOWED_USER_ID",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "WEB_PASSWORD",
] as const;

export function isRequiredKey(key: string): boolean {
  return (REQUIRED_KEYS as readonly string[]).includes(key);
}

/**
 * Keys where an empty string is a meaningful value ("disabled") rather than
 * "not set"; every other empty value falls through to the next layer.
 */
export const EMPTY_ALLOWED_KEYS = [
  "CALLMEBOT_USER",
  "BRIEFING_TIME",
  // Empty is a real choice here: no reinforcement model (either provider), no
  // price ceiling, and "let OpenRouter pick the provider" respectively.
  "OPENAI_MODEL_STRONG",
  "OPENROUTER_MODEL_STRONG",
  "OPENROUTER_MAX_PRICE",
  "OPENROUTER_PROVIDER_ORDER",
  // Notification settings (stage 4): empty = the feature is disabled.
  "QUIET_FROM",
  "QUIET_TO",
  "EVENING_TIME",
  "WEEKLY_DAY",
] as const;

export type SettingGroup = "telegram" | "model" | "google" | "server" | "web" | "preferences";

export interface SettingMeta {
  group: SettingGroup;
  secret: boolean;
  envOnly: boolean;
}

/** UI metadata. WEB_SESSION_SECRET is deliberately absent: it is never exposed. */
export const SETTINGS_META: Record<Exclude<SettingKey, "WEB_SESSION_SECRET">, SettingMeta> = {
  TELEGRAM_BOT_TOKEN: { group: "telegram", secret: true, envOnly: false },
  TELEGRAM_ALLOWED_USER_ID: { group: "telegram", secret: false, envOnly: false },
  CALLMEBOT_USER: { group: "telegram", secret: false, envOnly: false },
  LLM_PROVIDER: { group: "model", secret: false, envOnly: false },
  LLM_FALLBACK_PROVIDER: { group: "model", secret: false, envOnly: false },
  LLM_ENABLED: { group: "model", secret: false, envOnly: false },
  LLM_TEMPERATURE: { group: "model", secret: false, envOnly: false },
  LLM_TIMEOUT_MS: { group: "model", secret: false, envOnly: false },
  LLM_MAX_TOKENS: { group: "model", secret: false, envOnly: false },
  LLM_DAILY_REQUEST_LIMIT: { group: "model", secret: false, envOnly: false },
  GEMINI_API_KEY: { group: "model", secret: true, envOnly: false },
  GEMINI_MODEL: { group: "model", secret: false, envOnly: false },
  OPENAI_API_KEY: { group: "model", secret: true, envOnly: false },
  OPENAI_MODEL: { group: "model", secret: false, envOnly: false },
  OPENAI_MODEL_STRONG: { group: "model", secret: false, envOnly: false },
  OPENAI_REASONING_EFFORT: { group: "model", secret: false, envOnly: false },
  OPENROUTER_API_KEY: { group: "model", secret: true, envOnly: false },
  OPENROUTER_MODEL: { group: "model", secret: false, envOnly: false },
  OPENROUTER_MODEL_STRONG: { group: "model", secret: false, envOnly: false },
  OPENROUTER_QUALITY_FLOOR: { group: "model", secret: false, envOnly: false },
  OPENROUTER_MAX_PRICE: { group: "model", secret: false, envOnly: false },
  OPENROUTER_PROVIDER_ORDER: { group: "model", secret: false, envOnly: false },
  OPENROUTER_SORT: { group: "model", secret: false, envOnly: false },
  GOOGLE_CLIENT_ID: { group: "google", secret: false, envOnly: false },
  GOOGLE_CLIENT_SECRET: { group: "google", secret: true, envOnly: false },
  PUBLIC_URL: { group: "server", secret: false, envOnly: false },
  PORT: { group: "server", secret: false, envOnly: true },
  DATABASE_PATH: { group: "server", secret: false, envOnly: true },
  TELEGRAM_API_ROOT: { group: "server", secret: false, envOnly: true },
  WEB_PASSWORD: { group: "web", secret: true, envOnly: false },
  TIMEZONE: { group: "preferences", secret: false, envOnly: false },
  LANGUAGE: { group: "preferences", secret: false, envOnly: false },
  BRIEFING_TIME: { group: "preferences", secret: false, envOnly: false },
  QUIET_FROM: { group: "preferences", secret: false, envOnly: false },
  QUIET_TO: { group: "preferences", secret: false, envOnly: false },
  PRE_REMIND_MIN: { group: "preferences", secret: false, envOnly: false },
  EVENING_TIME: { group: "preferences", secret: false, envOnly: false },
  WEEKLY_DAY: { group: "preferences", secret: false, envOnly: false },
};

/** Keys exposed to the UI, grouped-display order included. */
export const UI_KEYS = Object.keys(SETTINGS_META) as Exclude<SettingKey, "WEB_SESSION_SECRET">[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(settingsSchema.shape, key);
}

export function isSecretKey(key: string): boolean {
  return (SECRET_KEYS as readonly string[]).includes(key);
}

export function isEnvOnlyKey(key: string): boolean {
  return (ENV_ONLY_KEYS as readonly string[]).includes(key);
}

export function isHiddenKey(key: string): boolean {
  return (HIDDEN_KEYS as readonly string[]).includes(key);
}

/**
 * Whether a raw value counts as "provided" by a layer. An empty string means
 * "not set" for everything except the keys where empty is a real choice.
 */
export function isValueSet(key: string, value: string | undefined): value is string {
  if (value === undefined) return false;
  if (value !== "") return true;
  return (EMPTY_ALLOWED_KEYS as readonly string[]).includes(key);
}

/** Validates one submitted value against the strict shape of its key. */
export function validateOne(
  key: SettingKey,
  value: string,
): { ok: true } | { ok: false; message: string } {
  const field = settingsSchema.shape[key] as z.ZodTypeAny;
  const result = field.safeParse(value);
  if (result.success) return { ok: true };
  return { ok: false, message: result.error.issues[0]?.message ?? "Invalid value" };
}
