import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.js";
import { csvField, ordersToCsv } from "../src/csv.js";
import { MENU } from "../src/menu.js";
import { summariseDay } from "../src/summary.js";

// A fixed clock, injected like the other suites; the summary
// and the export do not depend on the date.
const NOW = Date.parse("2026-01-15T02:00:00.000Z");

async function withServer(run) {
  const server = createApp({ now: () => NOW, apiKey: null });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function sendJson(base, method, path, body) {
  return fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function order(overrides) {
  return {
    id: 1,
    placedAt: "2026-01-15T02:00:00.000Z",
    customerName: "Mia Chen",
    status: "collected",
    items: [
      {
        itemId: "smashed-burger",
        name: "Smashed Burger",
        qty: 2,
        unitPriceCents: 1890,
        lineTotalCents: 3780,
      },
      {
        itemId: "fries",
        name: "Fries",
        qty: 1,
        unitPriceCents: 800,
        lineTotalCents: 800,
      },
    ],
    itemCount: 3,
    totalCents: 4580,
    gstCents: 416,
    subtotalExGstCents: 4164,
    notes: null,
    cancelReason: null,
    collectedAt: "2026-01-15T02:30:00.000Z",
    cancelledAt: null,
    ...overrides,
  };
}

test("summary: takings exclude cancelled, GST sums the snapshots", () => {
  const orders = [
    order({ id: 1 }),
    order({
      id: 2,
      status: "queued",
      items: [
        {
          itemId: "lemonade",
          name: "Lemonade",
          qty: 1,
          unitPriceCents: 600,
          lineTotalCents: 600,
        },
      ],
      itemCount: 1,
      totalCents: 600,
      gstCents: 55,
      subtotalExGstCents: 545,
      collectedAt: null,
    }),
    order({
      id: 3,
      status: "cancelled",
      items: [
        {
          itemId: "brownie",
          name: "Brownie",
          qty: 2,
          unitPriceCents: 650,
          lineTotalCents: 1300,
        },
      ],
      itemCount: 2,
      totalCents: 1300,
      gstCents: 118,
      subtotalExGstCents: 1182,
      collectedAt: null,
      cancelledAt: "2026-01-15T02:05:00.000Z",
    }),
  ];
  const summary = summariseDay(orders, MENU);
  assert.equal(summary.totalOrders, 3);
  assert.equal(summary.countedOrders, 2);
  assert.equal(summary.cancelledOrders, 1);
  assert.equal(summary.cancelledCents, 1300);
  // 4580 + 600: the cancelled 1300 is not takings.
  assert.equal(summary.takingsCents, 5180);
  assert.equal(summary.gstCents, 471);
  assert.equal(summary.subtotalExGstCents, 4709);
  assert.equal(summary.collectedCents, 4580);
  assert.equal(summary.inProgressCents, 600);
  assert.equal(summary.averageOrderCents, 2590);
  assert.equal(summary.itemsSold, 4);
  assert.deepEqual(summary.byStatus.collected, { orders: 1, totalCents: 4580 });
  assert.deepEqual(summary.byStatus.ready, { orders: 0, totalCents: 0 });
});

test("best sellers: portions first, then revenue, cancelled left out", () => {
  const orders = [
    order({ id: 1 }),
    order({
      id: 2,
      status: "preparing",
      items: [
        {
          itemId: "lemonade",
          name: "Lemonade",
          qty: 1,
          unitPriceCents: 600,
          lineTotalCents: 600,
        },
        {
          itemId: "fries",
          name: "Fries",
          qty: 1,
          unitPriceCents: 800,
          lineTotalCents: 800,
        },
      ],
      itemCount: 2,
      totalCents: 1400,
      gstCents: 127,
      subtotalExGstCents: 1273,
      collectedAt: null,
    }),
    // A cancelled pile of brownies must not top the list.
    order({
      id: 3,
      status: "cancelled",
      items: [
        {
          itemId: "brownie",
          name: "Brownie",
          qty: 9,
          unitPriceCents: 650,
          lineTotalCents: 5850,
        },
      ],
      itemCount: 9,
      totalCents: 5850,
      gstCents: 532,
      subtotalExGstCents: 5318,
      collectedAt: null,
    }),
  ];
  const { bestSellers } = summariseDay(orders, MENU);
  assert.deepEqual(bestSellers, [
    { itemId: "smashed-burger", name: "Smashed Burger", qty: 2, revenueCents: 3780 },
    { itemId: "fries", name: "Fries", qty: 2, revenueCents: 1600 },
    { itemId: "lemonade", name: "Lemonade", qty: 1, revenueCents: 600 },
  ]);
});

test("summary of an empty day is zeroes, and stock still reports", () => {
  const summary = summariseDay([], MENU);
  assert.equal(summary.totalOrders, 0);
  assert.equal(summary.takingsCents, 0);
  assert.equal(summary.averageOrderCents, 0);
  assert.deepEqual(summary.bestSellers, []);
  assert.equal(summary.soldOutCount, 0);
  assert.equal(summary.stock.length, MENU.length);
  assert.equal(
    summary.stock.find((item) => item.itemId === "brownie").stockRemaining,
    12,
  );
});

test("summary names what sold out, from the same derived stock", () => {
  // Staff adjust the brownies away: sold out, nothing sold.
  const summary = summariseDay([], MENU, [{ itemId: "brownie", delta: -12 }]);
  assert.equal(summary.soldOutCount, 1);
  assert.deepEqual(summary.soldOutItems, ["Brownie"]);
});

test("csv fields: RFC 4180 quoting, doubled quotes, formula guard", () => {
  assert.equal(csvField("Mia Chen"), "Mia Chen");
  assert.equal(csvField("Chen, Mia"), '"Chen, Mia"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField("line one\nline two"), '"line one\nline two"');
  assert.equal(csvField("a\rb"), '"a\rb"');
  assert.equal(csvField(null), "");
  assert.equal(csvField(4580), "4580");
  // Customer-typed text cannot open as a spreadsheet formula.
  assert.equal(csvField("=SUM(A1:A2)"), "'=SUM(A1:A2)");
  assert.equal(csvField("+61 400 000 000"), "'+61 400 000 000");
  assert.equal(csvField("@mia"), "'@mia");
});

test("csv export: header, CRLF rows, cancelled orders included", () => {
  const csv = ordersToCsv([
    order({ id: 2, customerName: 'Chen, "Mia"', notes: "no pickles, extra sauce" }),
    order({
      id: 1,
      status: "cancelled",
      cancelReason: "train to catch",
      collectedAt: null,
      cancelledAt: "2026-01-15T02:05:00.000Z",
    }),
  ]);
  const lines = csv.split("\r\n");
  assert.equal(
    lines[0],
    "id,placedAt,customerName,status,items,itemCount,totalCents," +
      "gstCents,subtotalExGstCents,notes,cancelReason,collectedAt,cancelledAt",
  );
  // Oldest first, whatever order the book handed over.
  assert.match(lines[1], /^1,2026-01-15T02:00:00\.000Z,Mia Chen,cancelled,/);
  assert.match(lines[1], /,train to catch,,2026-01-15T02:05:00\.000Z$/);
  assert.equal(
    lines[2],
    '2,2026-01-15T02:00:00.000Z,"Chen, ""Mia""",collected,' +
      '2 x Smashed Burger; 1 x Fries,3,4580,416,4164,' +
      '"no pickles, extra sauce",,2026-01-15T02:30:00.000Z,',
  );
  // Trailing CRLF after the last row, no bare LF anywhere.
  assert.equal(lines[3], "");
  assert.equal(csv.replaceAll("\r\n", "").includes("\n"), false);
  // An empty day is the header alone, still a valid file.
  assert.equal(ordersToCsv([]).split("\r\n").length, 2);
});

test("GET /summary and /orders.csv over a real day of orders", async () => {
  await withServer(async (base) => {
    const first = await (
      await sendJson(base, "POST", "/orders", {
        customerName: 'Chen, "Mia"',
        items: [
          { itemId: "smashed-burger", qty: 2 },
          { itemId: "fries", qty: 1 },
        ],
        notes: "=not a formula, just a note",
      })
    ).json();
    const second = await (
      await sendJson(base, "POST", "/orders", {
        customerName: "Sam",
        items: [{ itemId: "brownie", qty: 2 }],
      })
    ).json();
    await sendJson(base, "POST", "/orders", {
      customerName: "Jo",
      items: [{ itemId: "lemonade", qty: 1 }],
    });
    for (const status of ["preparing", "ready", "collected"]) {
      const moved = await sendJson(base, "PATCH", `/orders/${first.id}/status`, {
        status,
      });
      assert.equal(moved.status, 200);
    }
    const cancelled = await sendJson(
      base,
      "PATCH",
      `/orders/${second.id}/status`,
      { status: "cancelled", reason: "train to catch" },
    );
    assert.equal(cancelled.status, 200);

    const summary = await (await fetch(`${base}/summary`)).json();
    assert.equal(summary.totalOrders, 3);
    assert.equal(summary.takingsCents, 5180);
    assert.equal(summary.gstCents, 471);
    assert.equal(summary.collectedCents, 4580);
    assert.equal(summary.inProgressCents, 600);
    assert.equal(summary.cancelledCents, 1300);
    assert.equal(summary.bestSellers[0].itemId, "smashed-burger");
    assert.equal(summary.soldOutCount, 0);

    const csvResponse = await fetch(`${base}/orders.csv`);
    assert.equal(csvResponse.status, 200);
    assert.match(csvResponse.headers.get("content-type"), /^text\/csv/);
    assert.match(
      csvResponse.headers.get("content-disposition"),
      /attachment; filename="food-truck-orders\.csv"/,
    );
    const csv = await csvResponse.text();
    assert.match(csv, /"Chen, ""Mia"""/);
    // The note is quoted for its comma and guarded for its =.
    assert.match(csv, /"'=not a formula, just a note"/);
    assert.match(csv, /,cancelled,2 x Brownie,2,1300,/);
  });
});

test("summary and export keep the error shape: 405 and 400", async () => {
  await withServer(async (base) => {
    for (const path of ["/summary", "/orders.csv"]) {
      const wrongMethod = await fetch(`${base}${path}`, { method: "POST" });
      assert.equal(wrongMethod.status, 405);
      assert.equal((await wrongMethod.json()).code, "METHOD_NOT_ALLOWED");

      const badQuery = await fetch(`${base}${path}?date=2026-01-15`);
      assert.equal(badQuery.status, 400);
      const body = await badQuery.json();
      assert.equal(body.code, "INVALID_QUERY");
      assert.match(body.details[0], /unknown query parameter: date/);
    }
  });
});
