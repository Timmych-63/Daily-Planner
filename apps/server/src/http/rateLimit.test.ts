import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginRateLimiter } from "./rateLimit.js";

describe("LoginRateLimiter", () => {
  let limiter: LoginRateLimiter;

  beforeEach(() => {
    limiter = new LoginRateLimiter();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets a handful of failures through without blocking", () => {
    for (let i = 0; i < 5; i += 1) {
      expect(limiter.fail("1.2.3.4")).toBe(0);
    }
    expect(limiter.check("1.2.3.4")).toBe(0);
  });

  it("blocks the 6th failure for 30s, then doubles on every further one", () => {
    for (let i = 0; i < 5; i += 1) limiter.fail("1.2.3.4");
    expect(limiter.fail("1.2.3.4")).toBe(30);
    expect(limiter.check("1.2.3.4")).toBe(30);
    vi.advanceTimersByTime(31_000);
    expect(limiter.check("1.2.3.4")).toBe(0); // block expired…
    expect(limiter.fail("1.2.3.4")).toBe(60); // …but consecutive failures keep growing
    vi.advanceTimersByTime(61_000);
    expect(limiter.fail("1.2.3.4")).toBe(120);
  });

  it("caps the block at 15 minutes", () => {
    // 30s, 60s, 120s, 240s, 480s, then min(960s, 900s) — the cap.
    for (let i = 0; i < 11; i += 1) limiter.fail("1.2.3.4");
    expect(limiter.check("1.2.3.4")).toBe(900);
  });

  it("success clears the IP history", () => {
    for (let i = 0; i < 5; i += 1) limiter.fail("1.2.3.4");
    limiter.success("1.2.3.4");
    expect(limiter.check("1.2.3.4")).toBe(0);
    expect(limiter.fail("1.2.3.4")).toBe(0);
  });

  it("tracks IPs independently", () => {
    for (let i = 0; i < 6; i += 1) limiter.fail("1.2.3.4");
    expect(limiter.check("5.6.7.8")).toBe(0);
  });
});
