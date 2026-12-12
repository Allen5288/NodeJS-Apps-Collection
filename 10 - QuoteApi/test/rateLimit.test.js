import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX,
  DEFAULT_WINDOW_MS,
  FixedWindowRateLimiter,
  rateLimiterFromEnv,
} from '../src/rateLimit.js';

describe('FixedWindowRateLimiter', () => {
  it('allows up to max attempts in a window, then rejects', () => {
    const limiter = new FixedWindowRateLimiter({ max: 3, windowMs: 60_000 });
    const t0 = 1_000_000;
    assert.deepEqual(limiter.check('1.2.3.4', t0), {
      allowed: true, limit: 3, remaining: 2, retryAfterSeconds: 0,
    });
    assert.equal(limiter.check('1.2.3.4', t0 + 1000).remaining, 1);
    assert.equal(limiter.check('1.2.3.4', t0 + 2000).remaining, 0);
    const rejected = limiter.check('1.2.3.4', t0 + 3000);
    assert.equal(rejected.allowed, false);
    assert.equal(rejected.limit, 3);
    assert.equal(rejected.remaining, 0);
    // 57 seconds of the window are left, rounded up.
    assert.equal(rejected.retryAfterSeconds, 57);
  });

  it('limits each key independently — one IP cannot spend another\'s budget', () => {
    const limiter = new FixedWindowRateLimiter({ max: 1, windowMs: 60_000 });
    assert.equal(limiter.check('1.2.3.4', 0).allowed, true);
    assert.equal(limiter.check('1.2.3.4', 1000).allowed, false);
    assert.equal(limiter.check('5.6.7.8', 1000).allowed, true);
  });

  it('a new window starts after windowMs, and rejection does not extend it', () => {
    const limiter = new FixedWindowRateLimiter({ max: 1, windowMs: 10_000 });
    assert.equal(limiter.check('1.2.3.4', 0).allowed, true);
    // Hammering while rejected must not push the reset back.
    assert.equal(limiter.check('1.2.3.4', 9000).retryAfterSeconds, 1);
    assert.equal(limiter.check('1.2.3.4', 9999).allowed, false);
    assert.equal(limiter.check('1.2.3.4', 10_000).allowed, true);
  });

  it('retryAfterSeconds is never 0 while still rejecting', () => {
    const limiter = new FixedWindowRateLimiter({ max: 1, windowMs: 60_000 });
    limiter.check('1.2.3.4', 0);
    // 1ms left in the window still reports a full second.
    assert.equal(limiter.check('1.2.3.4', 59_999).retryAfterSeconds, 1);
  });

  it('sweep drops expired buckets and keeps live ones', () => {
    const limiter = new FixedWindowRateLimiter({ max: 5, windowMs: 10_000 });
    limiter.check('old', 0);
    limiter.check('live', 9000);
    limiter.sweep(10_000);
    assert.equal(limiter.buckets.has('old'), false);
    assert.equal(limiter.buckets.has('live'), true);
  });
});

describe('rateLimiterFromEnv', () => {
  it('defaults to 60 writes per minute when nothing is set', () => {
    const limiter = rateLimiterFromEnv({});
    assert.equal(limiter.max, DEFAULT_MAX);
    assert.equal(limiter.max, 60);
    assert.equal(limiter.windowMs, DEFAULT_WINDOW_MS);
    assert.equal(limiter.windowMs, 60_000);
  });

  it('honours QUOTE_RATE_LIMIT_MAX and QUOTE_RATE_LIMIT_WINDOW_MS', () => {
    const limiter = rateLimiterFromEnv({
      QUOTE_RATE_LIMIT_MAX: '5',
      QUOTE_RATE_LIMIT_WINDOW_MS: '10000',
    });
    assert.equal(limiter.max, 5);
    assert.equal(limiter.windowMs, 10_000);
  });

  it('QUOTE_RATE_LIMIT_MAX=0 disables limiting (null, not a zero limit)', () => {
    assert.equal(rateLimiterFromEnv({ QUOTE_RATE_LIMIT_MAX: '0' }), null);
  });

  it('a typo in the env falls back to the default instead of disabling', () => {
    for (const bad of ['soon', '-5', '1.5', '']) {
      const limiter = rateLimiterFromEnv({ QUOTE_RATE_LIMIT_MAX: bad });
      assert.equal(limiter.max, DEFAULT_MAX, `QUOTE_RATE_LIMIT_MAX=${bad}`);
    }
    // A zero window would limit nothing, so it falls back too.
    const limiter = rateLimiterFromEnv({ QUOTE_RATE_LIMIT_WINDOW_MS: '0' });
    assert.equal(limiter.windowMs, DEFAULT_WINDOW_MS);
  });
});
