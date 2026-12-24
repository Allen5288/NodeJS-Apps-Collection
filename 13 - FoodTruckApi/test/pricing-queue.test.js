import assert from "node:assert/strict";
import test from "node:test";
import { priceOrder } from "../src/pricing.js";
import { estimateWaitMinutes, orderPrepMinutes, queuePosition } from "../src/queue.js";

test("GST is one eleventh of the inclusive total, rounded", () => {
  const priced = priceOrder([
    { itemId: "a", name: "A", unitPriceCents: 1100, prepMinutes: 1, qty: 1 },
  ]);
  assert.equal(priced.totalCents, 1100);
  assert.equal(priced.gstCents, 100);
  assert.equal(priced.subtotalExGstCents, 1000);
});

test("only queued orders hold the kitchen", () => {
  const orders = [
    { id: 1, status: "collected", prepMinutes: 30 },
    { id: 2, status: "queued", prepMinutes: 8 },
    { id: 3, status: "ready", prepMinutes: 12 },
  ];
  assert.equal(estimateWaitMinutes(orders, 4), 12);
  assert.equal(queuePosition(orders, orders[1]), 1);
  assert.equal(queuePosition(orders, orders[0]), null);
});

test("prep time sums per item and quantity", () => {
  assert.equal(
    orderPrepMinutes([
      { prepMinutes: 8, qty: 2 },
      { prepMinutes: 1, qty: 3 },
    ]),
    19,
  );
});
