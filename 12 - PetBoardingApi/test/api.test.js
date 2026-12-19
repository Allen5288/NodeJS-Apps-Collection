import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { BookingStore } from "../src/store.js";

const API_KEY = "test-key";

async function withServer(options, run) {
  const server = createApp({
    apiKey: API_KEY,
    today: "2026-12-20",
    ...options,
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const booking = (overrides = {}) => ({
  ownerName: "Sarah Nguyen",
  ownerEmail: "sarah@example.com",
  petName: "Biscuit",
  petType: "dog",
  breed: "Cavoodle",
  checkInDate: "2026-12-24",
  checkOutDate: "2026-12-27",
  nightlyRateCents: 6500,
  ...overrides,
});

async function post(base, body, key = API_KEY) {
  return fetch(`${base}/pet-bookings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": key },
    body: JSON.stringify(body),
  });
}

test("create, list soonest check-in first, and get one booking", async () => {
  await withServer({}, async (base) => {
    const later = await post(base, booking());
    assert.equal(later.status, 201);
    const created = await later.json();
    assert.equal(created.id, 1);
    assert.equal(created.status, "booked");
    assert.equal(created.nights, 3);
    assert.equal(created.staySubtotalCents, 19500);
    assert.equal(created.gstCents, 1950);
    assert.equal(created.totalCents, 21450);

    const sooner = await post(
      base,
      booking({ petName: "Miso", petType: "cat", checkInDate: "2026-12-21", checkOutDate: "2026-12-22" }),
    );
    assert.equal(sooner.status, 201);

    const list = await (await fetch(`${base}/pet-bookings?status=booked`)).json();
    assert.deepEqual(list.bookings.map((b) => b.petName), ["Miso", "Biscuit"]);

    const one = await fetch(`${base}/pet-bookings/${created.id}`);
    assert.equal(one.status, 200);
    assert.equal((await one.json()).petName, "Biscuit");

    const missing = await fetch(`${base}/pet-bookings/999`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, "NOT_FOUND");

    const health = await fetch(`${base}/health`);
    assert.deepEqual(await health.json(), { status: "ok" });
  });
});

test("writes need the API key and valid input", async () => {
  await withServer({}, async (base) => {
    const noKey = await post(base, booking(), "wrong-key");
    assert.equal(noKey.status, 401);

    const invalid = await post(base, booking({ nightlyRateCents: -1, petType: "fish" }));
    assert.equal(invalid.status, 422);
    const body = await invalid.json();
    assert.equal(body.code, "VALIDATION_FAILED");
    assert.ok(body.correlationId);
    assert.ok(body.details.length >= 2);

    const badStatus = await fetch(`${base}/pet-bookings?status=checked-out`);
    assert.equal(badStatus.status, 400);
  });
});

test("a full night rejects with 409 and availability agrees", async () => {
  await withServer({ capacityPerNight: 2 }, async (base) => {
    assert.equal((await post(base, booking({ petName: "A" }))).status, 201);
    assert.equal((await post(base, booking({ petName: "B" }))).status, 201);

    const third = await post(base, booking({ petName: "C" }));
    assert.equal(third.status, 409);
    const body = await third.json();
    assert.equal(body.code, "NO_CAPACITY");
    assert.equal(body.details.available, 0);
    assert.equal(body.details.tightestNight, "2026-12-24");

    const availability = await (
      await fetch(`${base}/availability?checkInDate=2026-12-24&checkOutDate=2026-12-27`)
    ).json();
    assert.equal(availability.capacityPerNight, 2);
    assert.equal(availability.peakBooked, 2);
    assert.equal(availability.available, 0);

    // Collection day onwards is free again.
    const after = await (
      await fetch(`${base}/availability?checkInDate=2026-12-27&checkOutDate=2026-12-28`)
    ).json();
    assert.equal(after.available, 2);

    const badQuery = await fetch(`${base}/availability?checkInDate=2026-12-27`);
    assert.equal(badQuery.status, 400);
  });
});

test("bookings survive a restart through the JSON store", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pet-boarding-"));
  const file = join(dir, "pet-bookings.json");
  try {
    await withServer({ store: new BookingStore(file) }, async (base) => {
      assert.equal((await post(base, booking())).status, 201);
    });
    const reopened = new BookingStore(file);
    assert.equal(reopened.all().length, 1);
    assert.equal(reopened.get(1).petName, "Biscuit");
    assert.equal(reopened.insert({ petName: "Next" }).id, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
