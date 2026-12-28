import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { MENU, getMenuItem } from "../src/menu.js";
import {
  findShortages,
  soldCount,
  stockRemaining,
} from "../src/stock.js";
import { OrderStore } from "../src/store.js";

// A fixed clock, injected like the other suites; stock counts
// do not depend on the date.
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

function postJson(base, path, body) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function postOrder(base, items, customerName = "Mia Chen") {
  return postJson(base, "/orders", { customerName, items });
}

async function menuItem(base, id) {
  const body = await (await fetch(`${base}/menu`)).json();
  return body.items.find((item) => item.id === id);
}

test("remaining stock is derived: cancelled gives back, collected does not", () => {
  const brownie = getMenuItem("brownie");
  const orders = [
    { status: "queued", items: [{ itemId: "brownie", qty: 2 }] },
    { status: "preparing", items: [{ itemId: "brownie", qty: 1 }] },
    { status: "collected", items: [{ itemId: "brownie", qty: 3 }] },
    { status: "cancelled", items: [{ itemId: "brownie", qty: 5 }] },
    { status: "queued", items: [{ itemId: "fries", qty: 4 }] },
  ];
  assert.equal(soldCount("brownie", orders), 6);
  assert.equal(stockRemaining(brownie, orders), brownie.dailyStock - 6);
  // A fresh batch adds, a dropped tray subtracts.
  const adjustments = [
    { itemId: "brownie", delta: 12 },
    { itemId: "brownie", delta: -2 },
    { itemId: "fries", delta: -9 },
  ];
  assert.equal(
    stockRemaining(brownie, orders, adjustments),
    brownie.dailyStock + 10 - 6,
  );
  // Never negative, even if the starting count is edited down.
  assert.equal(
    stockRemaining({ ...brownie, dailyStock: 1 }, orders),
    0,
  );
  const shortages = findShortages(
    [{ itemId: "brownie", qty: 7 }],
    MENU,
    orders,
  );
  assert.deepEqual(shortages, [
    {
      itemId: "brownie",
      name: "Brownie",
      requested: 7,
      stockRemaining: brownie.dailyStock - 6,
    },
  ]);
});

test("menu shows what is left; placing an order takes portions off", async () => {
  await withServer({}, async (base) => {
    const before = await menuItem(base, "brownie");
    assert.equal(before.dailyStock, 12);
    assert.equal(before.stockRemaining, 12);
    assert.equal(before.soldOut, false);

    const res = await postOrder(base, [{ itemId: "brownie", qty: 5 }]);
    assert.equal(res.status, 201);

    const after = await menuItem(base, "brownie");
    assert.equal(after.stockRemaining, 7);
    assert.equal(after.soldOut, false);
  });
});

test("the last brownie sells once; the next order is a 409, nothing written", async () => {
  await withServer({}, async (base) => {
    // Take 10 of 12, then ask for 3: refused whole, and the
    // fries in the same order are not held either.
    assert.equal(
      (await postOrder(base, [{ itemId: "brownie", qty: 10 }])).status,
      201,
    );
    const refused = await postOrder(base, [
      { itemId: "brownie", qty: 3 },
      { itemId: "fries", qty: 2 },
    ]);
    assert.equal(refused.status, 409);
    const refusedBody = await refused.json();
    assert.equal(refusedBody.code, "INSUFFICIENT_STOCK");
    assert.match(refusedBody.details.join(" "), /Brownie \(brownie\): requested 3, only 2 left/);

    assert.equal((await menuItem(base, "brownie")).stockRemaining, 2);
    assert.equal((await menuItem(base, "fries")).stockRemaining, 60);
    const orders = await (await fetch(`${base}/orders`)).json();
    assert.equal(orders.orders.length, 1);

    // Exactly what is left still sells, then it is sold out.
    assert.equal(
      (await postOrder(base, [{ itemId: "brownie", qty: 2 }])).status,
      201,
    );
    const soldOut = await menuItem(base, "brownie");
    assert.equal(soldOut.stockRemaining, 0);
    assert.equal(soldOut.soldOut, true);

    const tooLate = await postOrder(base, [{ itemId: "brownie", qty: 1 }]);
    assert.equal(tooLate.status, 409);
    assert.match(
      (await tooLate.json()).details.join(" "),
      /Brownie \(brownie\) is sold out/,
    );
  });
});

test("two orders racing for the last brownie: one wins, one gets 409", async () => {
  await withServer({}, async (base) => {
    assert.equal(
      (await postOrder(base, [{ itemId: "brownie", qty: 11 }])).status,
      201,
    );
    const [a, b] = await Promise.all([
      postOrder(base, [{ itemId: "brownie", qty: 1 }], "First"),
      postOrder(base, [{ itemId: "brownie", qty: 1 }], "Second"),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    assert.equal((await menuItem(base, "brownie")).stockRemaining, 0);
  });
});

test("cancelling a queued order returns its portions to the board", async () => {
  await withServer({}, async (base) => {
    const order = await (
      await postOrder(base, [{ itemId: "brownie", qty: 12 }])
    ).json();
    assert.equal((await menuItem(base, "brownie")).soldOut, true);

    const cancelled = await fetch(`${base}/orders/${order.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "cancelled", reason: "train to catch" }),
    });
    assert.equal(cancelled.status, 200);
    const brownie = await menuItem(base, "brownie");
    assert.equal(brownie.stockRemaining, 12);
    assert.equal(brownie.soldOut, false);

    // And the returned portions can be sold again.
    assert.equal(
      (await postOrder(base, [{ itemId: "brownie", qty: 12 }])).status,
      201,
    );
  });
});

test("staff adjustments: fresh batch, sold-out marking, never below zero", async () => {
  await withServer({}, async (base) => {
    const batch = await postJson(base, "/menu/brownie/stock-adjustments", {
      delta: 12,
      reason: "second tray out of the oven",
    });
    assert.equal(batch.status, 201);
    const batchBody = await batch.json();
    assert.equal(batchBody.adjustment.itemId, "brownie");
    assert.equal(batchBody.adjustment.delta, 12);
    assert.equal(batchBody.adjustment.at, "2026-01-15T02:00:00.000Z");
    assert.equal(batchBody.item.stockRemaining, 24);

    // Marking sold out is adjusting away exactly what is left.
    const soldOut = await postJson(base, "/menu/brownie/stock-adjustments", {
      delta: -24,
      reason: "oven fault",
    });
    assert.equal(soldOut.status, 201);
    assert.equal((await soldOut.json()).item.soldOut, true);
    assert.equal(
      (await postOrder(base, [{ itemId: "brownie", qty: 1 }])).status,
      409,
    );

    // Below zero is refused and nothing is recorded.
    const below = await postJson(base, "/menu/brownie/stock-adjustments", {
      delta: -1,
    });
    assert.equal(below.status, 409);
    assert.equal((await below.json()).code, "INSUFFICIENT_STOCK");
    assert.equal((await menuItem(base, "brownie")).stockRemaining, 0);
  });
});

test("stock adjustment validation, unknown item and wrong method keep the shape", async () => {
  await withServer({}, async (base) => {
    const bad = await postJson(base, "/menu/brownie/stock-adjustments", {
      delta: 0,
      reason: "   ",
      extra: true,
    });
    assert.equal(bad.status, 422);
    const details = (await bad.json()).details.join(" ");
    assert.match(details, /unknown field: extra/);
    assert.match(details, /delta must be a whole number/);
    assert.match(details, /reason must not be blank/);

    const fractional = await postJson(base, "/menu/brownie/stock-adjustments", {
      delta: 1.5,
    });
    assert.equal(fractional.status, 422);

    const unknown = await postJson(base, "/menu/lobster/stock-adjustments", {
      delta: 5,
    });
    assert.equal(unknown.status, 404);

    const wrongMethod = await fetch(`${base}/menu/brownie/stock-adjustments`);
    assert.equal(wrongMethod.status, 405);
  });
});

test("stock survives a restart; pre-stock order files still load", async () => {
  const dir = mkdtempSync(join(tmpdir(), "food-truck-stock-"));
  const file = join(dir, "orders.json");
  try {
    await withServer({ store: new OrderStore(file) }, async (base) => {
      assert.equal(
        (await postOrder(base, [{ itemId: "brownie", qty: 4 }])).status,
        201,
      );
      assert.equal(
        (
          await postJson(base, "/menu/brownie/stock-adjustments", {
            delta: -3,
            reason: "dropped tray",
          })
        ).status,
        201,
      );
    });
    // A fresh store over the same file recounts the same board.
    await withServer({ store: new OrderStore(file) }, async (base) => {
      assert.equal((await menuItem(base, "brownie")).stockRemaining, 5);
    });

    // A file written before stock counts existed (no
    // stockAdjustments key) loads, and its orders still count.
    writeFileSync(
      file,
      JSON.stringify({
        nextId: 2,
        orders: [
          {
            id: 1,
            customerName: "Old Order",
            status: "collected",
            items: [{ itemId: "brownie", qty: 2 }],
          },
        ],
      }),
    );
    await withServer({ store: new OrderStore(file) }, async (base) => {
      assert.equal((await menuItem(base, "brownie")).stockRemaining, 10);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
