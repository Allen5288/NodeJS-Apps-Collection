// Per-IP fixed-window rate limiting for writes and staff reads.
// Day 5 (commit 5 of 5), same shape as the earlier cases. Every
// write is covered — placing an order (open to customers, so the
// obvious flood target), status moves and stock adjustments —
// and so are the two staff reads (summary, CSV export), because
// they check the API key and key guessing should not be
// unlimited. Public reads (menu, queue, health) stay unlimited:
// the board is read all day and a read costs no write. Each
// write fsyncs the order book to disk, which is what makes an
// unbounded write rate expensive as well as abusable.
//
// Why per-IP and not per-key: there is exactly one staff key, so
// a per-key bucket is a single global bucket — one runaway
// script would lock the kitchen out of its own queue, and key
// guessing from one address would spend the same budget as
// legitimate writes from another. Per-IP separates clients. The
// honest limit of per-IP: people behind one NAT or office
// connection share a bucket, so a busy shared connection at a
// market can throttle itself; 60 a minute is set well above a
// real lunch rush from one address. Mounted in the showcase
// gateway the forwarded request keeps the client's socket, so
// the bucket is still per client; the gateway's own stricter
// write limit applies first there. X-Forwarded-For is
// deliberately not trusted here: any client can send that
// header, so trusting it would let a caller mint a fresh bucket
// per request by changing one header.
//
// Why a fixed window and not a token bucket: the window is
// simple to reason about and to test ("60 writes a minute, then
// 429 until the window resets"), which is all a single-process
// order book needs. The known fixed-window edge — up to 2x the
// limit across a window boundary — does not matter at this
// scale. The limiter is in-memory and per-process, like the
// store: a restart resets the windows, which is fine for abuse
// damping, not a billing quota.
//
// Configuration (environment):
// - FOOD_TRUCK_RATE_LIMIT_MAX: writes/staff reads allowed per
//   window per IP. Default 60. Set to 0 to disable (local dev).
// - FOOD_TRUCK_RATE_LIMIT_WINDOW_MS: window length in
//   milliseconds. Default 60000 (one minute).
// A value that is not a non-negative integer falls back to the
// default rather than crashing the server or silently disabling
// the limit — a typo in an env var should not open the API up.

const DEFAULT_MAX = 60;
const DEFAULT_WINDOW_MS = 60_000;

// Above this many tracked addresses, expired windows are
// swept on the next check, so a long-running server does
// not keep a bucket for every address it has ever seen.
const SWEEP_THRESHOLD = 1024;

class FixedWindowRateLimiter {
  constructor({ max = DEFAULT_MAX, windowMs = DEFAULT_WINDOW_MS } = {}) {
    this.max = max;
    this.windowMs = windowMs;
    this.buckets = new Map(); // key -> { count, windowStart }
  }

  // Record one attempt for `key` at `now` (milliseconds)
  // and say whether it may proceed. `now` is injectable so
  // tests can pin time instead of waiting out a real
  // window. Returns { allowed, limit, remaining,
  // retryAfterSeconds }. A rejected attempt does not extend
  // the window: the client is told exactly when the current
  // window resets, and retrying early cannot push that
  // time back.
  check(key, now = Date.now()) {
    if (this.buckets.size >= SWEEP_THRESHOLD) this.sweep(now);
    let bucket = this.buckets.get(key);
    if (!bucket || now - bucket.windowStart >= this.windowMs) {
      bucket = { count: 0, windowStart: now };
      this.buckets.set(key, bucket);
    }
    if (bucket.count >= this.max) {
      const retryAfterMs = bucket.windowStart + this.windowMs - now;
      return {
        allowed: false,
        limit: this.max,
        remaining: 0,
        // Retry-After is whole seconds, rounded up, never
        // 0: telling a client to retry "in 0 seconds" while
        // still rejecting it would just spin it.
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }
    bucket.count += 1;
    return {
      allowed: true,
      limit: this.max,
      remaining: this.max - bucket.count,
      retryAfterSeconds: 0,
    };
  }

  sweep(now = Date.now()) {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.windowStart >= this.windowMs) {
        this.buckets.delete(key);
      }
    }
  }
}

function parseNonNegativeInt(value, fallback) {
  // Number("") is 0, which would read as "disable" — an
  // empty env var is a typo, not an instruction, so it
  // falls back.
  if (value === undefined || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

// Build the limiter the app should use, from the
// environment. Returns null when limiting is disabled
// (FOOD_TRUCK_RATE_LIMIT_MAX=0), so the app can skip the
// check entirely instead of checking against a limit of
// zero.
function rateLimiterFromEnv(env = process.env) {
  const max = parseNonNegativeInt(env.FOOD_TRUCK_RATE_LIMIT_MAX, DEFAULT_MAX);
  if (max === 0) return null;
  const windowMs = parseNonNegativeInt(
    env.FOOD_TRUCK_RATE_LIMIT_WINDOW_MS,
    DEFAULT_WINDOW_MS,
  );
  return new FixedWindowRateLimiter({
    max,
    // A window of 0 would reset on every request and limit
    // nothing; treat it as "not set" rather than disabling.
    windowMs: windowMs === 0 ? DEFAULT_WINDOW_MS : windowMs,
  });
}

export { DEFAULT_MAX, DEFAULT_WINDOW_MS, FixedWindowRateLimiter, rateLimiterFromEnv };
