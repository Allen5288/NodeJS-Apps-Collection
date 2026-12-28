import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createShowcaseServer } from "../server.js";

function startTestServer(overrides = {}) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nodejs-showcase-test-"));
  const server = createShowcaseServer({
    dataRoot,
    rateLimitMax: 500,
    writeRateLimitMax: 500,
    globalRateLimitMax: 1000,
    ...overrides,
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((res) => {
            server.close(() => {
              fs.rmSync(dataRoot, { recursive: true, force: true });
              res();
            });
          }),
      });
    });
  });
}

test("GET /health, /api/meta, and CORS preflight", async () => {
  const ctx = await startTestServer();
  try {
    const pre = await fetch(`${ctx.baseUrl}/booking/services`, {
      method: "OPTIONS",
      headers: { Origin: "https://allen5288.github.io" },
    });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "https://allen5288.github.io");

    const health = await fetch(`${ctx.baseUrl}/health`, {
      headers: { Origin: "https://allen5288.github.io" },
    });
    assert.equal(health.status, 200);
    assert.equal(health.headers.get("access-control-allow-origin"), "https://allen5288.github.io");
    const body = await health.json();
    assert.equal(body.status, "ok");

    const untrusted = await fetch(`${ctx.baseUrl}/health`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(untrusted.status, 200);
    assert.equal(untrusted.headers.get("access-control-allow-origin"), null);

    const meta = await (await fetch(`${ctx.baseUrl}/api/meta`)).json();
    assert.ok(meta.demoApiKey);
  } finally {
    await ctx.close();
  }
});

test("Mounted 07 BookingApi supports slots + booking flow with CORS headers", async () => {
  const ctx = await startTestServer();
  try {
    const svcRes = await fetch(`${ctx.baseUrl}/booking/services`, {
      headers: { Origin: "https://allen5288.github.io" },
    });
    assert.equal(svcRes.status, 200);
    assert.equal(svcRes.headers.get("access-control-allow-origin"), "https://allen5288.github.io");
    const { services } = await svcRes.json();
    assert.ok(services.length >= 3);

    // A week ahead, so the booking is never in the past as the calendar moves.
    const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const slotsBefore = await (await fetch(`${ctx.baseUrl}/booking/slots?service=haircut&date=${date}`)).json();
    assert.ok(slotsBefore.slots.includes("09:00"));

    const bookRes = await fetch(`${ctx.baseUrl}/booking/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceId: "haircut",
        date,
        time: "09:00",
        customerName: "Test Client",
        phone: "0411111222",
      }),
    });
    assert.equal(bookRes.status, 201);

    const slotsAfter = await (await fetch(`${ctx.baseUrl}/booking/slots?service=haircut&date=${date}`)).json();
    assert.equal(slotsAfter.slots.includes("09:00"), false);
  } finally {
    await ctx.close();
  }
});

test("Mounted 08 InventoryApi serves items, CSV export, and authenticated adjust", async () => {
  const ctx = await startTestServer();
  try {
    const itemsRes = await fetch(`${ctx.baseUrl}/inventory/items`);
    assert.equal(itemsRes.status, 200);
    const itemsBody = await itemsRes.json();
    assert.ok(Array.isArray(itemsBody) && itemsBody.length >= 3);

    const csvRes = await fetch(`${ctx.baseUrl}/inventory/export.csv`);
    assert.equal(csvRes.status, 200);
    const csv = await csvRes.text();
    assert.match(csv, /Stoneware Mug/);

    const unauth = await fetch(`${ctx.baseUrl}/inventory/items/1`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delta: -1 }),
    });
    assert.equal(unauth.status, 401);

    const meta = await (await fetch(`${ctx.baseUrl}/api/meta`)).json();
    const okPatch = await fetch(`${ctx.baseUrl}/inventory/items/1`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-api-key": meta.demoApiKey },
      body: JSON.stringify({ delta: -1 }),
    });
    assert.equal(okPatch.status, 200);
    const updated = await okPatch.json();
    assert.equal(updated.quantity, 13);
  } finally {
    await ctx.close();
  }
});

test("Mounted 09 TaskApi lists seeded tasks and validates new task", async () => {
  const ctx = await startTestServer();
  try {
    const listRes = await fetch(`${ctx.baseUrl}/tasks/tasks`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.ok(Array.isArray(listBody) && listBody.length >= 3);

    // Writes need the demo key (the gateway mounts TaskApi with
    // the same DEMO_KEY as InventoryApi, via /api/meta). A keyless
    // write is 401 before the body is even read — that is the
    // TaskApi auth from day 4, not a validation failure — so the
    // 422 check below sends the key to reach validation.
    const meta = await (await fetch(`${ctx.baseUrl}/api/meta`)).json();
    const keylessRes = await fetch(`${ctx.baseUrl}/tasks/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "No key job", dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10), priority: "high" }),
    });
    assert.equal(keylessRes.status, 401);

    const badRes = await fetch(`${ctx.baseUrl}/tasks/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": meta.demoApiKey },
      body: JSON.stringify({ title: "Bad date job", dueDate: "2026-02-30", priority: "high" }),
    });
    assert.equal(badRes.status, 422);

    const goodRes = await fetch(`${ctx.baseUrl}/tasks/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": meta.demoApiKey },
      body: JSON.stringify({ title: "Test switchboard job", dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10), priority: "high" }),
    });
    assert.equal(goodRes.status, 201);
  } finally {
    await ctx.close();
  }
});

test("Movies, Products, and Safe Error Demo endpoints", async () => {
  const ctx = await startTestServer();
  try {
    const moviesRes = await fetch(`${ctx.baseUrl}/movies`);
    assert.equal(moviesRes.status, 200);

    const prodsRes = await fetch(`${ctx.baseUrl}/api/products`);
    assert.equal(prodsRes.status, 200);
    const prods = await prodsRes.json();
    assert.equal(prods.success, true);

    const errRes = await fetch(`${ctx.baseUrl}/best-practices/error-demo?type=internal`);
    assert.equal(errRes.status, 500);
    const errBody = await errRes.json();
    assert.equal(errBody.code, "INTERNAL_ERROR");
    assert.ok(errBody.correlationId);
  } finally {
    await ctx.close();
  }
});

test("Security guardrails: SSRF block, 413 payload limit, rightmost-XFF rate limit, headers, and safe image URLs", async () => {
  const ctx = await startTestServer({ rateLimitMax: 3, writeRateLimitMax: 3, globalRateLimitMax: 50 });
  try {
    // Security headers on /health (and /health exempt from rate limit)
    for (let i = 0; i < 4; i += 1) {
      const h = await fetch(`${ctx.baseUrl}/health`);
      assert.equal(h.status, 200);
      assert.equal(h.headers.get("x-content-type-options"), "nosniff");
      assert.equal(h.headers.get("x-frame-options"), "DENY");
    }

    // SSRF guard blocks outbound webhook creation even with valid key
    const wh = await fetch(`${ctx.baseUrl}/inventory/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": "showcase-demo-key" },
      body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data/" }),
    });
    assert.equal(wh.status, 403);
    const whBody = await wh.json();
    assert.equal(whBody.code, "SHOWCASE_DISABLED");

    // Reject javascript: image URL on product create
    const badImg = await fetch(`${ctx.baseUrl}/api/products`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Test", price: 10, image: "javascript:alert(1)" }),
    });
    assert.equal(badImg.status, 400);

    // Oversized body (> 32 KB) -> 413
    const bigRes = await fetch(`${ctx.baseUrl}/movies`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "x".repeat(40_000) }),
    });
    assert.equal(bigRes.status, 413);

    // Rotating leftmost XFF still hits per-IP rate limit on 198.51.100.7
    for (let i = 0; i < 3; i += 1) {
      const ok = await fetch(`${ctx.baseUrl}/movies`, {
        headers: { "X-Forwarded-For": `1.1.1.${i}, 198.51.100.7` },
      });
      assert.equal(ok.status, 200);
    }
    const blocked = await fetch(`${ctx.baseUrl}/movies`, {
      headers: { "X-Forwarded-For": "9.9.9.9, 198.51.100.7" },
    });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after"), "60");
  } finally {
    await ctx.close();
  }
});

test("mounted QuoteApi: seeded quotes, summary, CSV export, demo-key write", async () => {
  const ctx = await startTestServer();
  try {
    const list = await (await fetch(`${ctx.baseUrl}/quotes/quotes`)).json();
    assert.ok(Array.isArray(list) && list.length >= 3);
    assert.ok(list.some((q) => q.customerName === "Smith"));

    const summary = await fetch(`${ctx.baseUrl}/quotes/summary`);
    assert.equal(summary.status, 200);

    const csv = await fetch(`${ctx.baseUrl}/quotes/export.csv`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.match(await csv.text(), /Smith/);

    const body = {
      customerName: "Taylor",
      jobDescription: "Install dishwasher",
      lineItems: [{ description: "Install + test", qty: 1, unitPriceCents: 35000 }],
      expiryDate: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
    };
    const keyless = await fetch(`${ctx.baseUrl}/quotes/quotes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(keyless.status, 401);

    const meta = await (await fetch(`${ctx.baseUrl}/api/meta`)).json();
    const created = await fetch(`${ctx.baseUrl}/quotes/quotes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": meta.demoApiKey },
      body: JSON.stringify(body),
    });
    assert.equal(created.status, 201);
    const quote = await created.json();
    assert.equal(quote.status, "draft");
    assert.equal(quote.subtotalCents, 35000);
    assert.equal(quote.gstCents, 3500);
    assert.equal(quote.totalCents, 38500);
  } finally {
    await ctx.close();
  }
});

test("mounted HireApi: seeded hires, summary, CSV export, demo-key write", async () => {
  const ctx = await startTestServer();
  try {
    const list = await (await fetch(`${ctx.baseUrl}/hire/hire-bookings`)).json();
    assert.ok(Array.isArray(list) && list.length >= 3);
    assert.ok(list.some((b) => b.customerName === "Patel Constructions"));

    const summary = await fetch(`${ctx.baseUrl}/hire/summary`);
    assert.equal(summary.status, 200);

    const csv = await fetch(`${ctx.baseUrl}/hire/export.csv`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.match(await csv.text(), /Patel Constructions/);

    const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const body = {
      customerName: "Taylor Landscaping",
      equipmentName: "Wheelbarrow",
      quantity: 2,
      startDate: inDays(1),
      endDate: inDays(2),
      dailyRateCents: 1500,
      depositCents: 5000,
    };
    const keyless = await fetch(`${ctx.baseUrl}/hire/hire-bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(keyless.status, 401);

    const meta = await (await fetch(`${ctx.baseUrl}/api/meta`)).json();
    const created = await fetch(`${ctx.baseUrl}/hire/hire-bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": meta.demoApiKey },
      body: JSON.stringify(body),
    });
    assert.equal(created.status, 201);
    const booking = await created.json();
    assert.equal(booking.status, "booked");
    assert.equal(booking.hireDays, 2);
    // 2 days x 2 units x 1500c = 6000c, GST 600c, deposit 10000c.
    assert.equal(booking.hireTotalCents, 6600);
    assert.equal(booking.amountDueAtPickupCents, 16600);
  } finally {
    await ctx.close();
  }
});

test("mounted PetBoardingApi: seeded stays, summary, CSV export, demo-key write", async () => {
  const ctx = await startTestServer();
  try {
    const health = await (await fetch(`${ctx.baseUrl}/health`)).json();
    assert.ok(health.mounted.includes("/pet-boarding/*"));

    const list = await (await fetch(`${ctx.baseUrl}/pet-boarding/pet-bookings`)).json();
    assert.ok(Array.isArray(list.bookings) && list.bookings.length >= 3);
    assert.ok(list.bookings.some((b) => b.petName === "Biscuit"));

    const summary = await fetch(`${ctx.baseUrl}/pet-boarding/summary`);
    assert.equal(summary.status, 200);
    assert.equal((await summary.json()).capacityPerNight, 20);

    const csv = await fetch(`${ctx.baseUrl}/pet-boarding/export.csv`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.match(await csv.text(), /Biscuit/);

    // Dates a week ahead, computed at run time: a hardcoded
    // future check-in becomes a past one and the create
    // starts failing with 422 as the calendar moves.
    const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const body = {
      ownerName: "Taylor Smith",
      ownerEmail: "taylor@example.com",
      petName: "Pepper",
      petType: "dog",
      checkInDate: inDays(7),
      checkOutDate: inDays(9),
      nightlyRateCents: 6000,
    };
    const keyless = await fetch(`${ctx.baseUrl}/pet-boarding/pet-bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(keyless.status, 401);

    const meta = await (await fetch(`${ctx.baseUrl}/api/meta`)).json();
    const created = await fetch(`${ctx.baseUrl}/pet-boarding/pet-bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": meta.demoApiKey },
      body: JSON.stringify(body),
    });
    assert.equal(created.status, 201);
    const booking = await created.json();
    assert.equal(booking.status, "booked");
    assert.equal(booking.nights, 2);
    // 2 nights x 6000c = 12000c, GST 1200c.
    assert.equal(booking.totalCents, 13200);
  } finally {
    await ctx.close();
  }
});

test("mounted FoodTruckApi: seeded queue, staff key, summary, CSV, order", async () => {
  const ctx = await startTestServer();
  try {
    const health = await (await fetch(`${ctx.baseUrl}/health`)).json();
    assert.ok(health.mounted.includes("/food-truck/*"));

    // Customer side is open: menu with stock, and the queue.
    const menu = await (await fetch(`${ctx.baseUrl}/food-truck/menu`)).json();
    assert.ok(menu.items.some((item) => item.id === "smashed-burger"));
    const list = await (await fetch(`${ctx.baseUrl}/food-truck/orders`)).json();
    assert.ok(Array.isArray(list.orders) && list.orders.length >= 3);
    assert.ok(list.orders.some((order) => order.customerName === "Mia Chen"));

    // Staff reads need the demo key; without it they are 401.
    assert.equal((await fetch(`${ctx.baseUrl}/food-truck/summary`)).status, 401);
    assert.equal((await fetch(`${ctx.baseUrl}/food-truck/orders.csv`)).status, 401);

    const meta = await (await fetch(`${ctx.baseUrl}/api/meta`)).json();
    const staff = { "x-api-key": meta.demoApiKey };
    const summary = await fetch(`${ctx.baseUrl}/food-truck/summary`, { headers: staff });
    assert.equal(summary.status, 200);
    const summaryBody = await summary.json();
    assert.ok(summaryBody.takingsCents > 0);
    assert.ok(summaryBody.gstCents > 0);

    const csv = await fetch(`${ctx.baseUrl}/food-truck/orders.csv`, { headers: staff });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.match(await csv.text(), /Mia Chen/);

    // Placing an order is open and priced on the server:
    // 2 x fries at 800c = 1600c, GST-inclusive.
    const created = await fetch(`${ctx.baseUrl}/food-truck/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerName: "Taylor Smith",
        items: [{ itemId: "fries", qty: 2 }],
      }),
    });
    assert.equal(created.status, 201);
    const order = await created.json();
    assert.equal(order.status, "queued");
    assert.equal(order.totalCents, 1600);

    // Moving it is a staff write: keyless 401, demo key 200.
    const keyless = await fetch(`${ctx.baseUrl}/food-truck/orders/${order.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "preparing" }),
    });
    assert.equal(keyless.status, 401);
    const moved = await fetch(`${ctx.baseUrl}/food-truck/orders/${order.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...staff },
      body: JSON.stringify({ status: "preparing" }),
    });
    assert.equal(moved.status, 200);
    assert.equal((await moved.json()).status, "preparing");
  } finally {
    await ctx.close();
  }
});
