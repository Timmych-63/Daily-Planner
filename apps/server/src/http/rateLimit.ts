// In-memory brute-force wall for POST /login (SECURITY_AUDIT.md H-2): the
// first 5 consecutive failures are free, every further one blocks the IP with
// an exponentially growing delay (30s → 60s → 120s → … capped at 15 min). A
// successful login clears the history. Process-local state is fine: the panel
// is single-user and the limiter only has to make online guessing slow.

const MAX_ATTEMPTS = 5;
const BASE_BLOCK_MS = 30_000;
const MAX_BLOCK_MS = 15 * 60_000;

interface AttemptEntry {
  failures: number; // consecutive failures since the last success
  blockedUntil: number;
}

export class LoginRateLimiter {
  private entries = new Map<string, AttemptEntry>();

  /** Seconds still to wait before the next attempt is accepted; 0 when allowed. */
  check(ip: string): number {
    const entry = this.entries.get(ip);
    if (!entry) return 0;
    const now = Date.now();
    if (entry.blockedUntil > now) return Math.ceil((entry.blockedUntil - now) / 1000);
    return 0;
  }

  /** Records a failure; returns how long the IP is now blocked (0 = not blocked). */
  fail(ip: string): number {
    const now = Date.now();
    const entry = this.entries.get(ip) ?? { failures: 0, blockedUntil: 0 };
    entry.failures += 1;
    if (entry.failures > MAX_ATTEMPTS) {
      const overflows = entry.failures - MAX_ATTEMPTS; // 1st → 30s, next → 60s, …
      entry.blockedUntil = Math.max(
        entry.blockedUntil,
        now + Math.min(BASE_BLOCK_MS * 2 ** (overflows - 1), MAX_BLOCK_MS),
      );
    }
    this.entries.set(ip, entry);
    return this.check(ip);
  }

  /** A successful login clears the IP's history. */
  success(ip: string): void {
    this.entries.delete(ip);
  }
}
