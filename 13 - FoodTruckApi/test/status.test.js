import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { OrderStore } from "../src/store.js";
import {
  allowedNextStatuses,
  canTransition,
  isTerminal,
} from "../src/status.js";

// A movable injected clock, so each status move lands at an
// exact, known time. No test depends on a real date arriving.
let clockMs = Date.parse("2026-01-15T02:00:00.000Z");
function advanceMinutes(minutes) {
  clockMs += minutes * 60 * 1000;
}

async function withServer(options, run) {
  clockMs = Date.parse("2026-01-15T02:00:00.000Z");
  const server = createApp({ now: () => clockMs, apiKey: null, ...options });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function placeOrder(base, customerName, itemId = "lemonade") {
  const res = await fetch(`${base}/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ customerName, items: [{ itemId, qty: 1 }] }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

async function moveStatus(base, id, body) {
  return fetch(`${base}/orders/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("transition map: forward only, cancel only while queued", () => {
  assert.deepEqual(allowedNextStatuses("queued"), ["preparing", "cancelled"]);
  assert.deepEqual(allowedNextStatuses("preparing"), ["ready"]);
  assert.deepEqual(allowedNextStatuses("ready"), ["collected"]);
  assert.deepEqual(allowedNextStatuses("collected"), []);
  assert.deepEqual(allowedNextStatuses("cancelled"), []);
  assert.equal(canTransition("queued", "ready"), false);
  assert.equal(canTransition("preparing", "cancelled"), false);
  assert.equal(canTransition("ready", "queued"), false);
  assert.equal(isTerminal("collected"), true);
  assert.equal(isTerminal("queued"), false);
});

test("happy path: queued -> preparing -> ready -> collected, with history", async () => {
  await withServer({}, async (base) => {
    const order = await placeOrder(base, "Mia", "smashed-burger");
    assert.equal(order.status, "queued");
    assert.deepEqual(order.allowedNextStatuses, ["preparing", "cancelled"]);
    assert.deepEqual(order.statusHistory, [
      { status: "queued", at: "2026-01-15T02:00:00.000Z" },
    ]);
    assert.equal(order.preparingAt, null);

    advanceMinutes(2);
    let res = await moveStatus(base, order.id, { status: "preparing" });
    assert.equal(res.status, 200);
    let body = await res.json();
    assert.equal(body.status, "preparing");
    assert.equal(body.preparingAt, "2026-01-15T02:02:00.000Z");
    assert.equal(body.updatedAt, "2026-01-15T02:02:00.000Z");
    assert.equal(body.queuePosition, null);
    assert.deepEqual(body.allowedNextStatuses, ["ready"]);

    advanceMinutes(8);
    res = await moveStatus(base, order.id, { status: "ready" });
    body = await res.json();
    assert.equal(body.readyAt, "2026-01-15T02:10:00.000Z");
    assert.deepEqual(body.allowedNextStatuses, ["collected"]);

    advanceMinutes(3);
    res = await moveStatus(base, order.id, { status: "collected" });
    body = await res.json();
    assert.equal(body.status, "collected");
    assert.equal(body.collectedAt, "2026-01-15T02:13:00.000Z");
    assert.deepEqual(body.allowedNextStatuses, []);
    assert.deepEqual(
      body.statusHistory.map((entry) => entry.status),
      ["queued", "preparing", "ready", "collected"],
    );
    // The promise made at placement never moved.
    assert.equal(body.estimatedReadyAt, "2026-01-15T02:08:00.000Z");
  });
});

test("skipping, going backwards, repeating and terminal moves are 409", async () => {
  await withServer({}, async (base) => {
    const order = await placeOrder(base, "Sam", "fries");

    // Skip: queued cannot jump straight to ready.
    let res = await moveStatus(base, order.id, { status: "ready" });
    assert.equal(res.status, 409);
    let body = await res.json();
    assert.equal(body.code, "INVALID_TRANSITION");
    assert.match(body.details.join("\n"), /allowed next statuses: preparing, cancelled/);

    // Repeat: queued -> queued is not a move.
    res = await moveStatus(base, order.id, { status: "queued" });
    assert.equal(res.status, 409);

    await moveStatus(base, order.id, { status: "preparing" });

    // Backwards, and cancel once cooking has started.
    res = await moveStatus(base, order.id, { status: "queued" });
    assert.equal(res.status, 409);
    res = await moveStatus(base, order.id, {
      status: "cancelled",
      reason: "changed my mind",
    });
    assert.equal(res.status, 409);
    assert.match((await res.json()).details.join("\n"), /allowed next statuses: ready/);

    await moveStatus(base, order.id, { status: "ready" });
    res = await moveStatus(base, order.id, { status: "cancelled" });
    assert.equal(res.status, 409);

    await moveStatus(base, order.id, { status: "collected" });
    res = await moveStatus(base, order.id, { status: "preparing" });
    assert.equal(res.status, 409);
    assert.match((await res.json()).details.join("\n"), /no further status changes/);

    // None of the refused moves wrote anything.
    const stored = await (await fetch(`${base}/orders/${order.id}`)).json();
    assert.equal(stored.status, "collected");
    assert.equal(stored.statusHistory.length, 4);
    assert.equal(stored.cancelReason, null);
  });
});

test("cancel while queued records the reason and frees the queue slot", async () => {
  await withServer({}, async (base) => {
    const first = await placeOrder(base, "First", "smashed-burger");
    const second = await placeOrder(base, "Second");
    assert.equal(second.queuePosition, 2);
    assert.equal(second.estimatedPrepMinutes, 9);

    advanceMinutes(1);
    const res = await moveStatus(base, first.id, {
      status: "cancelled",
      reason: "  train to catch  ",
    });
    assert.equal(res.status, 200);
    const cancelled = await res.json();
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.cancelReason, "train to catch");
    assert.equal(cancelled.cancelledAt, "2026-01-15T02:01:00.000Z");
    assert.equal(cancelled.queuePosition, null);
    assert.deepEqual(cancelled.allowedNextStatuses, []);

    // Second is now at the front, and a new order is quoted
    // behind Second only — the cancelled burger holds nothing.
    const secondNow = await (await fetch(`${base}/orders/${second.id}`)).json();
    assert.equal(secondNow.queuePosition, 1);
    const third = await placeOrder(base, "Third");
    assert.equal(third.estimatedPrepMinutes, 2);
    assert.equal(third.queuePosition, 2);

    // A cancelled order stays cancelled.
    const again = await moveStatus(base, first.id, { status: "preparing" });
    assert.equal(again.status, 409);
  });
});

test("a preparing order still holds the kitchen; a ready one does not", async () => {
  await withServer({}, async (base) => {
    const burger = await placeOrder(base, "Burger", "smashed-burger");
    const drink = await placeOrder(base, "Drink");
    await moveStatus(base, burger.id, { status: "preparing" });

    // Drink is still behind the burger on the grill.
    const drinkNow = await (await fetch(`${base}/orders/${drink.id}`)).json();
    assert.equal(drinkNow.queuePosition, 2);
    const late = await placeOrder(base, "Late");
    assert.equal(late.estimatedPrepMinutes, 10); // 8 preparing + 1 queued + 1 own

    await moveStatus(base, burger.id, { status: "ready" });
    const drinkAfter = await (await fetch(`${base}/orders/${drink.id}`)).json();
    assert.equal(drinkAfter.queuePosition, 1);
    const later = await placeOrder(base, "Later");
    assert.equal(later.estimatedPrepMinutes, 3); // drink 1 + late 1 + own 1
  });
});

test("status move validation names every problem; 404 and 405 keep the shape", async () => {
  await withServer({}, async (base) => {
    const order = await placeOrder(base, "Val");

    let res = await moveStatus(base, order.id, { status: "done", note: "x" });
    assert.equal(res.status, 422);
    let details = (await res.json()).details.join("\n");
    assert.match(details, /status must be one of: queued, preparing, ready, collected, cancelled/);
    assert.match(details, /unknown field: note/);

    res = await moveStatus(base, order.id, {});
    assert.equal(res.status, 422);

    res = await moveStatus(base, order.id, {
      status: "preparing",
      reason: "not a cancel",
    });
    assert.equal(res.status, 422);
    assert.match((await res.json()).details.join("\n"), /reason is only allowed when cancelling/);

    res = await moveStatus(base, order.id, { status: "cancelled", reason: "  " });
    assert.equal(res.status, 422);

    res = await moveStatus(base, 99, { status: "preparing" });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).code, "NOT_FOUND");

    res = await fetch(`${base}/orders/${order.id}/status`);
    assert.equal(res.status, 405);

    // Still queued: no refused move above changed it.
    const stored = await (await fetch(`${base}/orders/${order.id}`)).json();
    assert.equal(stored.status, "queued");
  });
});

test("kitchen board filter: ?status= lists one status, oldest first", async () => {
  await withServer({}, async (base) => {
    const a = await placeOrder(base, "A");
    const b = await placeOrder(base, "B");
    const c = await placeOrder(base, "C");
    await moveStatus(base, a.id, { status: "preparing" });
    await moveStatus(base, a.id, { status: "ready" });
    await moveStatus(base, c.id, { status: "cancelled" });

    const ready = await (await fetch(`${base}/orders?status=ready`)).json();
    assert.deepEqual(ready.orders.map((o) => o.customerName), ["A"]);
    const queued = await (await fetch(`${base}/orders?status=queued`)).json();
    assert.deepEqual(queued.orders.map((o) => o.id), [b.id]);
    const all = await (await fetch(`${base}/orders`)).json();
    assert.equal(all.orders.length, 3);

    let res = await fetch(`${base}/orders?status=done`);
    assert.equal(res.status, 400);
    assert.match((await res.json()).details.join("\n"), /status must be one of/);

    res = await fetch(`${base}/orders?status=queued&status=ready`);
    assert.equal(res.status, 400);

    res = await fetch(`${base}/orders?status=queued&sort=oldest`);
    assert.equal(res.status, 400);
    assert.match((await res.json()).details.join("\n"), /unknown query parameter: sort/);
  });
});

test("status moves survive a restart; pre-flow orders gain a history", async () => {
  const dir = mkdtempSync(join(tmpdir(), "food-truck-status-"));
  const file = join(dir, "orders.json");
  try {
    // An order written before the status flow existed: no
    // history, no per-status timestamps.
    const seed = new OrderStore(file);
    seed.insert({
      customerName: "Legacy",
      status: "queued",
      prepMinutes: 4,
      placedAt: "2026-01-15T01:55:00.000Z",
    });

    await withServer({ store: new OrderStore(file) }, async (base) => {
      const res = await moveStatus(base, 1, { status: "preparing" });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body.statusHistory, [
        { status: "queued", at: "2026-01-15T01:55:00.000Z" },
        { status: "preparing", at: "2026-01-15T02:00:00.000Z" },
      ]);
    });
    await withServer({ store: new OrderStore(file) }, async (base) => {
      const stored = await (await fetch(`${base}/orders/1`)).json();
      assert.equal(stored.status, "preparing");
      assert.equal(stored.statusHistory.length, 2);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
