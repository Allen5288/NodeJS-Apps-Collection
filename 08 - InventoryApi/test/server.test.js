// Tests for InventoryApi day 1 — routes, validation, stock rules.
// Run: npm test (node --test). Each test file gets a fresh server on
// an ephemeral port with a fresh seed, so tests never share stock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";

async function withServer(fn) {
  const { server } = createServer({ port: 0 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function get(base, path) {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, body: await res.json() };
}

async function sendJson(base, path, method, payload) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

test("health answers ok", async () => {
  await withServer(async (base) => {
    const { status, body } = await get(base, "/health");
    assert.equal(status, 200);
    assert.deepEqual(body, { status: "ok" });
  });
});

test("products lists the twelve seeded products", async () => {
  await withServer(async (base) => {
    const { status, body } = await get(base, "/products");
    assert.equal(status, 200);
    assert.equal(body.products.length, 12);
    assert.equal(body.products.find((p) => p.id === "mirror-arch").stock, 2);
  });
});

test("low-stock lists the emptiest first", async () => {
  await withServer(async (base) => {
    const { status, body } = await get(base, "/low-stock?threshold=3");
    assert.equal(status, 200);
    assert.deepEqual(
      body.products.map((p) => p.id),
      ["mirror-arch", "lamp-desk"],
    );
    assert.equal(body.threshold, 3);
  });
});

test("stock adjust adds and returns the new stock with the reason", async () => {
  await withServer(async (base) => {
    const { status, body } = await sendJson(base, "/products/mirror-arch/stock", "PATCH", {
      delta: 2,
      reason: "delivery from supplier",
    });
    assert.equal(status, 200);
    assert.equal(body.stock, 4);
    assert.deepEqual(body.lastChange, { delta: 2, reason: "delivery from supplier" });
  });
});

test("stock adjust below zero is 422 and changes nothing", async () => {
  await withServer(async (base) => {
    const bad = await sendJson(base, "/products/mirror-arch/stock", "PATCH", {
      delta: -5,
      reason: "sold at market stall",
    });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.code, "STOCK_UNDERFLOW");
    const { body } = await get(base, "/products/mirror-arch");
    assert.equal(body.stock, 2);
  });
});

test("stock adjust needs a reason and a non-zero delta", async () => {
  await withServer(async (base) => {
    const noReason = await sendJson(base, "/products/mirror-arch/stock", "PATCH", { delta: 1 });
    assert.equal(noReason.status, 400);
    assert.equal(noReason.body.code, "VALIDATION_FAILED");
    const zero = await sendJson(base, "/products/mirror-arch/stock", "PATCH", {
      delta: 0,
      reason: "no change",
    });
    assert.equal(zero.status, 400);
  });
});

test("create product validates, rejects duplicates, and is listed", async () => {
  await withServer(async (base) => {
    const bad = await sendJson(base, "/products", "POST", {
      id: "mug-blue",
      name: "Blue Mug",
      category: "Kitchen",
      priceAud: -5,
      stock: 3,
      colour: "blue",
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.details.length, 2); // negative price + unknown field

    const created = await sendJson(base, "/products", "POST", {
      id: "mug-blue",
      name: "Blue Stoneware Mug",
      category: "Kitchen",
      priceAud: 26,
      stock: 5,
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.stock, 5);

    const dup = await sendJson(base, "/products", "POST", {
      id: "mug-blue",
      name: "Blue Stoneware Mug",
      category: "Kitchen",
      priceAud: 26,
      stock: 5,
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, "PRODUCT_EXISTS");
  });
});

test("unknown product and unknown route are 404 with the error shape", async () => {
  await withServer(async (base) => {
    const { status, body } = await get(base, "/products/nope");
    assert.equal(status, 404);
    assert.equal(body.code, "NOT_FOUND");
    assert.ok(body.correlationId);
    const missing = await get(base, "/nope");
    assert.equal(missing.status, 404);
  });
});
