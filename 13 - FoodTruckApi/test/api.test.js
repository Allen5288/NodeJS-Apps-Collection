import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { OrderStore } from "../src/store.js";

// A fixed clock so placedAt / estimatedReadyAt are exact. It is
// injected, not a date the suite depends on arriving.
const NOW = Date.parse("2026-01-15T02:00:00.000Z");

async function withServer(options, run) {
  const server = createApp({ now: () => NOW, apiKey: null, ...options });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function postOrder(base, body) {
  return fetch(`${base}/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("menu lists GST-inclusive prices in cents", async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/menu`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.pricesIncludeGst, true);
    const burger = body.items.find((item) => item.id === "smashed-burger");
    assert.equal(burger.priceCents, 1890);
    assert.ok(body.items.every((item) => Number.isInteger(item.priceCents)));
  });
});

test("place an order: server prices it, GST backed out, queue quoted", async () => {
  await withServer({}, async (base) => {
    const res = await postOrder(base, {
      customerName: "  Mia   Chen ",
      items: [
        { itemId: "smashed-burger", qty: 2 },
        { itemId: "fries", qty: 1 },
      ],
      notes: "no pickles",
    });
    assert.equal(res.status, 201);
    const order = await res.json();
    assert.equal(order.id, 1);
    assert.equal(order.customerName, "Mia Chen");
    assert.equal(order.status, "queued");
    assert.equal(order.itemCount, 3);
    // 2 x 1890 + 800 = 4580, GST-inclusive; GST is 4580 / 11.
    assert.equal(order.totalCents, 4580);
    assert.equal(order.gstCents, 416);
    assert.equal(order.subtotalExGstCents, 4164);
    assert.equal(order.items[0].lineTotalCents, 3780);
    // Own prep: 2 x 8 + 4 = 20 minutes, nobody ahead.
    assert.equal(order.prepMinutes, 20);
    assert.equal(order.estimatedPrepMinutes, 20);
    assert.equal(order.queuePosition, 1);
    assert.equal(order.placedAt, "2026-01-15T02:00:00.000Z");
    assert.equal(order.estimatedReadyAt, "2026-01-15T02:20:00.000Z");
  });
});

test("second order waits behind the first; list is kitchen order", async () => {
  await withServer({}, async (base) => {
    await postOrder(base, {
      customerName: "First",
      items: [{ itemId: "smashed-burger", qty: 1 }],
    });
    const second = await (
      await postOrder(base, {
        customerName: "Second",
        items: [{ itemId: "lemonade", qty: 1 }],
      })
    ).json();
    // 8 minutes of burger ahead + 1 minute of lemonade.
    assert.equal(second.estimatedPrepMinutes, 9);
    assert.equal(second.queuePosition, 2);

    const list = await (await fetch(`${base}/orders`)).json();
    assert.deepEqual(list.orders.map((o) => o.customerName), ["First", "Second"]);
    assert.deepEqual(list.orders.map((o) => o.queuePosition), [1, 2]);

    const one = await fetch(`${base}/orders/${second.id}`);
    assert.equal(one.status, 200);
    assert.equal((await one.json()).customerName, "Second");
  });
});

test("duplicate itemIds merge into one line", async () => {
  await withServer({}, async (base) => {
    const order = await (
      await postOrder(base, {
        customerName: "Sam",
        items: [
          { itemId: "fries", qty: 1 },
          { itemId: "fries", qty: 2 },
        ],
      })
    ).json();
    assert.equal(order.items.length, 1);
    assert.equal(order.items[0].qty, 3);
    assert.equal(order.totalCents, 2400);
  });
});

test("validation names every problem at once", async () => {
  await withServer({}, async (base) => {
    const res = await postOrder(base, {
      customerName: " ",
      items: [
        { itemId: "lobster", qty: 1 },
        { itemId: "fries", qty: 0 },
        { itemId: "fries", qty: 2.5, priceCents: 1 },
      ],
      tableNumber: 4,
    });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.code, "VALIDATION_FAILED");
    assert.ok(body.correlationId);
    const details = body.details.join("\n");
    assert.match(details, /customerName is required/);
    assert.match(details, /not on the menu: lobster/);
    assert.match(details, /items\[1\]\.qty/);
    assert.match(details, /items\[2\] unknown field: priceCents/);
    assert.match(details, /unknown field: tableNumber/);

    const empty = await postOrder(base, { customerName: "Sam", items: [] });
    assert.equal(empty.status, 422);
  });
});

test("merged quantity over the per-item cap is refused", async () => {
  await withServer({}, async (base) => {
    const res = await postOrder(base, {
      customerName: "Catering",
      items: [
        { itemId: "brownie", qty: 15 },
        { itemId: "brownie", qty: 15 },
      ],
    });
    assert.equal(res.status, 422);
    assert.match((await res.json()).details.join("\n"), /at most 20 in total/);
  });
});

test("404, 405, unknown query and bad JSON use the one error shape", async () => {
  await withServer({}, async (base) => {
    const missing = await fetch(`${base}/orders/99`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, "NOT_FOUND");

    const wrongMethod = await fetch(`${base}/menu`, { method: "POST" });
    assert.equal(wrongMethod.status, 405);

    const badQuery = await fetch(`${base}/orders?sort=oldest`);
    assert.equal(badQuery.status, 400);
    assert.match((await badQuery.json()).details.join("\n"), /unknown query parameter: sort/);

    const badJson = await fetch(`${base}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).code, "INVALID_JSON");

    const health = await fetch(`${base}/health`);
    assert.deepEqual(await health.json(), { status: "ok" });
  });
});

test("orders survive a restart through the JSON file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "food-truck-"));
  const file = join(dir, "orders.json");
  try {
    await withServer({ store: new OrderStore(file) }, async (base) => {
      const res = await postOrder(base, {
        customerName: "Persisted",
        items: [{ itemId: "brownie", qty: 1 }],
      });
      assert.equal(res.status, 201);
    });
    await withServer({ store: new OrderStore(file) }, async (base) => {
      const list = await (await fetch(`${base}/orders`)).json();
      assert.equal(list.orders.length, 1);
      assert.equal(list.orders[0].customerName, "Persisted");
      const next = await (
        await postOrder(base, {
          customerName: "Next",
          items: [{ itemId: "brownie", qty: 1 }],
        })
      ).json();
      assert.equal(next.id, 2);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
