import { createHmac, timingSafeEqual } from "node:crypto";
import type { Context, Next } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { config } from "../config.js";
import { getState } from "../db/state.js";

const COOKIE = "reorganizo_session";
const MAX_AGE_DAYS = 30;

function sign(payload: string): string {
  return createHmac("sha256", config.WEB_SESSION_SECRET).update(payload).digest("hex");
}

/**
 * Which password generation issued the session (M-3): saving a new
 * WEB_PASSWORD bumps web_session_version, and every cookie minted under an
 * older version stops validating.
 */
function sessionVersion(): number {
  const raw = getState("web_session_version");
  const version = raw === null ? 0 : Number(raw);
  return Number.isFinite(version) ? version : 0;
}

export function makeSessionToken(): string {
  const payload = `${Date.now()}.${sessionVersion()}`;
  return `${payload}.${sign(payload)}`;
}

export function isValidToken(token: string | undefined): boolean {
  if (!token) return false;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = sign(payload);
  if (sig.length !== expected.length) return false;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  // payload = "<issued-at ms>.<session version>"
  const split = payload.lastIndexOf(".");
  if (split < 1) return false;
  const issuedAt = Number(payload.slice(0, split));
  const version = Number(payload.slice(split + 1));
  if (!Number.isFinite(issuedAt) || !Number.isFinite(version)) return false;
  if (version !== sessionVersion()) return false;
  const age = Date.now() - issuedAt;
  return age >= 0 && age < MAX_AGE_DAYS * 24 * 3600 * 1000;
}

export function setSessionCookie(c: Context) {
  setCookie(c, COOKIE, makeSessionToken(), {
    httpOnly: true,
    sameSite: "Lax",
    secure: config.PUBLIC_URL.startsWith("https"),
    maxAge: MAX_AGE_DAYS * 24 * 3600,
    path: "/",
  });
}

/** Whether the request carries a valid session cookie. */
export function hasSession(c: Context): boolean {
  return isValidToken(getCookie(c, COOKIE));
}

export async function requireSession(c: Context, next: Next) {
  if (!hasSession(c)) {
    return c.json({ error: "unauthorized" }, 401);
  }
  await next();
}
