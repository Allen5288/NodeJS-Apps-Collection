import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.js";
import { DEV_KEY, apiKeyFromEnv, isValidKey } from "../src/auth.js";
import {
  DEFAULT_MAX,
  DEFAULT_WINDOW_MS,
  FixedWindowRateLimiter,
  rateLimiterFromEnv,
} from "../src/rateLimit.js";

// Day 5: the staff API key and write rate limiting. A movable
// injected clock, like the status suite, so rate-limit windows
// reset exactly when the test says they do.
let clockMs = Date.parse("2026-01-15T02:00:00.000Z");

async function withServer(options, run) {
  clockMs = Date.parse("2026-01-15T02:00:00.000Z");
  const server = createApp({ now: () => clockMs, apiKey: "staff-key", ...options });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function send(base, method, path, { body, key } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (key !== undefined) headers["x-api-key"] = key;
  return fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function placeOrder(base) {
  const res = await send(base, "POST", "/orders", {
    body: { customerName: "Mia Chen", items: [{ itemId: "lemonade", qty: 1 }] },
  });
  assert.equal(res.status, 201);
  return res.json();
}

test("key check: exact match only, env key wins over the dev default", () => {
  assert.equal(isValidKey("staff-key", "staff-key"), true);
  assert.equal(isValidKey("staff-ke", "staff-key"), false);
  assert.equal(isValidKey("staff-keyx", "staff-key"), false);
  assert.equal(isValidKey(undefined, "staff-key"), false);
  assert.equal(apiKeyFromEnv({}), DEV_KEY);
  assert.equal(apiKeyFromEnv({ FOOD_TRUCK_API_KEY: "real-key" }), "real-key");
});

test("customer side stays open; staff writes and reads need the key", async () => {
  await withServer({}, async (base) => {
    // No key: menu, placing an order and the queue all work.
    assert.equal((await send(base, "GET", "/menu")).status, 200);
    const order = await placeOrder(base);
    assert.equal((await send(base, "GET", "/orders")).status, 200);

    // No key and wrong key: status move, stock adjustment,
    // summary and CSV are all 401 in the usual error shape,
    // and nothing changes behind them.
    for (const key of [undefined, "wrong-key"]) {
      const move = await send(base, "PATCH", `/orders/${order.id}/status`, {
        body: { status: "preparing" },
        key,
      });
      assert.equal(move.status, 401);
      assert.equal((await move.json()).code, "UNAUTHORISED");

      const adjust = await send(base, "POST", "/menu/brownie/stock-adjustments", {
        body: { delta: 12 },
        key,
      });
      assert.equal(adjust.status, 401);

      assert.equal((await send(base, "GET", "/summary", { key })).status, 401);
      assert.equal((await send(base, "GET", "/orders.csv", { key })).status, 401);
    }
    const stored = await (await send(base, "GET", `/orders/${order.id}`)).json();
    assert.equal(stored.status, "queued");

    // The staff key opens all four.
    const move = await send(base, "PATCH", `/orders/${order.id}/status`, {
      body: { status: "preparing" },
      key: "staff-key",
    });
    assert.equal(move.status, 200);
    const adjust = await send(base, "POST", "/menu/brownie/stock-adjustments", {
      body: { delta: 12, reason: "second tray" },
      key: "staff-key",
    });
    assert.equal(adjust.status, 201);
    assert.equal(
      (await send(base, "GET", "/summary", { key: "staff-key" })).status,
      200,
    );
    const csv = await send(base, "GET", "/orders.csv", { key: "staff-key" });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type"), /text\/csv/);
  });
});

test("wrong method on a staff route is still 405, before auth", async () => {
  await withServer({}, async (base) => {
    assert.equal((await send(base, "POST", "/summary")).status, 405);
    assert.equal((await send(base, "GET", "/orders/1/status")).status, 405);
  });
});

test("writes are rate-limited per IP, wrong-key attempts count", async () => {
  await withServer({ rateLimit: { max: 3, windowMs: 60_000 } }, async (base) => {
    // Three attempts, all refused by auth, still spend the
    // budget: key guessing is exactly what is being limited.
    for (let i = 0; i < 3; i += 1) {
      const res = await send(base, "GET", "/summary", { key: "guess" });
      assert.equal(res.status, 401);
    }
    const limited = await send(base, "GET", "/summary", { key: "staff-key" });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).code, "RATE_LIMITED");
    assert.equal(limited.headers.get("retry-after"), "60");

    // Public reads are not limited, even over the write limit.
    assert.equal((await send(base, "GET", "/menu")).status, 200);

    // The window resets on the injected clock; retrying early
    // did not push the reset back.
    clockMs += 60_000;
    assert.equal(
      (await send(base, "GET", "/summary", { key: "staff-key" })).status,
      200,
    );
  });
});

test("placing orders is rate-limited too, then recovers", async () => {
  await withServer({ rateLimit: { max: 2, windowMs: 60_000 } }, async (base) => {
    await placeOrder(base);
    await placeOrder(base);
    const limited = await send(base, "POST", "/orders", {
      body: { customerName: "Third", items: [{ itemId: "fries", qty: 1 }] },
    });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    // The refused order was not written.
    const list = await (await send(base, "GET", "/orders")).json();
    assert.equal(list.orders.length, 2);

    clockMs += 61_000;
    await placeOrder(base);
  });
});

test("limiter unit behaviour and env parsing", () => {
  const limiter = new FixedWindowRateLimiter({ max: 2, windowMs: 1000 });
  assert.equal(limiter.check("1.2.3.4", 0).allowed, true);
  assert.equal(limiter.check("1.2.3.4", 100).allowed, true);
  const refused = limiter.check("1.2.3.4", 200);
  assert.equal(refused.allowed, false);
  assert.equal(refused.retryAfterSeconds, 1);
  // A different address has its own bucket.
  assert.equal(limiter.check("5.6.7.8", 200).allowed, true);
  assert.equal(limiter.check("1.2.3.4", 1000).allowed, true);

  assert.equal(rateLimiterFromEnv({}).max, DEFAULT_MAX);
  assert.equal(rateLimiterFromEnv({}).windowMs, DEFAULT_WINDOW_MS);
  assert.equal(rateLimiterFromEnv({ FOOD_TRUCK_RATE_LIMIT_MAX: "0" }), null);
  // A typo falls back to the default, never to "disabled".
  assert.equal(
    rateLimiterFromEnv({ FOOD_TRUCK_RATE_LIMIT_MAX: "lots" }).max,
    DEFAULT_MAX,
  );
  assert.equal(
    rateLimiterFromEnv({ FOOD_TRUCK_RATE_LIMIT_WINDOW_MS: "0" }).windowMs,
    DEFAULT_WINDOW_MS,
  );
});
