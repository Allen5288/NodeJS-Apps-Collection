import { test } from "node:test";
import assert from "node:assert/strict";
import { depositCents, gstInsideCents, priceJob } from "../src/pricing.js";
import { validateJobInput } from "../src/validate.js";

test("GST inside a GST-inclusive total is one eleventh", () => {
  assert.equal(gstInsideCents(11000), 1000);
  assert.equal(gstInsideCents(8900), 809);
  assert.equal(gstInsideCents(0), 0);
});

test("deposit is half rounded up to a dollar, waived under $50", () => {
  assert.equal(depositCents(3500), 0);
  assert.equal(depositCents(8900), 4500);
  assert.equal(depositCents(18900), 9500);
});

test("priceJob prices from the catalogue and snapshots lines", () => {
  const priced = priceJob("basic-tune", ["new-chain", "safety-check"]);
  assert.equal(priced.totalCents, 8900 + 4900);
  assert.equal(priced.gstCents, gstInsideCents(13800));
  assert.equal(priced.subtotalExGstCents, 13800 - priced.gstCents);
  assert.equal(priced.depositCents + priced.balanceCents, priced.totalCents);
  assert.equal(priced.benchMinutes, 60 + 15 + 10);
  assert.deepEqual(
    priced.lines.map((l) => l.id),
    ["basic-tune", "new-chain", "safety-check"],
  );
});

test("validation names every problem at once", () => {
  const errors = validateJobInput({
    customerName: " ",
    bikeDescription: "Trek FX",
    serviceId: "gold-plating",
    addOnIds: ["new-chain", "new-chain", "rocket"],
    priceCents: 1,
  });
  assert.ok(errors.some((e) => e.includes("customerName")));
  assert.ok(errors.some((e) => e.includes("phone is required")));
  assert.ok(errors.some((e) => e.includes("gold-plating")));
  assert.ok(errors.some((e) => e.includes("duplicate")));
  assert.ok(errors.some((e) => e.includes("rocket")));
  assert.ok(errors.some((e) => e.includes("unknown field: priceCents")));
});

test("a well-formed job passes validation", () => {
  assert.deepEqual(
    validateJobInput({
      customerName: "Sam Lee",
      phone: "0412 345 678",
      bikeDescription: "Giant Escape, blue",
      serviceId: "puncture-repair",
    }),
    [],
  );
});
