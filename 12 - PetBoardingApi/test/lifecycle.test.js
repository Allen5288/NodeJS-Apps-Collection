import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.js";
import { capacityFor } from "../src/capacity.js";
import { cancel, checkIn, checkOut } from "../src/lifecycle.js";
import { settleStay } from "../src/pricing.js";
import { BookingStore } from "../src/store.js";

const booked = (overrides = {}) => ({
  id: 1, status: "booked", checkInDate: "2026-12-24", checkOutDate: "2026-12-27",
  nights: 3, nightlyRateCents: 6500, totalCents: 21450, ...overrides,
});

test("happy path booked -> checked_in -> checked_out on time", () => {
  const inResult = checkIn(booked(), { today: "2026-12-24" });
  assert.equal(inResult.booking.status, "checked_in");
  assert.equal(inResult.booking.actualCheckInDate, "2026-12-24");
  const out = checkOut(inResult.booking, { today: "2026-12-27" });
  assert.equal(out.booking.status, "checked_out");
  assert.equal(out.booking.actualNights, 3);
  assert.equal(out.booking.extraNights, 0);
  assert.equal(out.booking.adjustmentCents, 0);
  assert.equal(out.booking.finalTotalCents, 21450);
});

test("late collection charges extra nights at the booked rate plus GST", () => {
  const stay = booked({ status: "checked_in", actualCheckInDate: "2026-12-24" });
  const out = checkOut(stay, { date: "2026-12-29", today: "2026-12-29" }).booking;
  assert.equal(out.actualNights, 5);
  assert.equal(out.extraNights, 2);
  assert.equal(out.finalSubtotalCents, 32500);
  assert.equal(out.finalGstCents, 3250);
  assert.equal(out.adjustmentCents, 14300);
});

test("early collection takes unused nights off the final total", () => {
  const stay = booked({ status: "checked_in", actualCheckInDate: "2026-12-24" });
  const out = checkOut(stay, { date: "2026-12-26", today: "2026-12-26" }).booking;
  assert.equal(out.actualNights, 2);
  assert.equal(out.unusedNights, 1);
  assert.equal(out.finalTotalCents, 14300);
  assert.equal(out.adjustmentCents, -7150);
  // Booked figures stay for audit.
  assert.equal(out.totalCents, 21450);
});

test("invalid transitions are 409, including repeats and cancel after check-in", () => {
  for (const [fn, booking] of [
    [checkOut, booked()],
    [checkIn, booked({ status: "checked_in", actualCheckInDate: "2026-12-24" })],
    [cancel, booked({ status: "checked_in", actualCheckInDate: "2026-12-24" })],
    [checkIn, booked({ status: "cancelled" })],
    [cancel, booked({ status: "checked_out" })],
  ]) {
    const result = fn(booking, { today: "2026-12-24" });
    assert.equal(result.status, 409);
    assert.equal(result.code, "INVALID_TRANSITION");
  }
});

test("date guards: early/late check-in, future and same-day check-out", () => {
  assert.equal(checkIn(booked(), { date: "2026-12-23", today: "2026-12-23" }).status, 422);
  assert.equal(checkIn(booked(), { date: "2026-12-27", today: "2026-12-27" }).status, 422);
  assert.equal(checkIn(booked(), { date: "2026-12-25", today: "2026-12-24" }).status, 422);
  assert.equal(checkIn(booked(), { date: "24/12/2026", today: "2026-12-24" }).status, 422);
  const stay = booked({ status: "checked_in", actualCheckInDate: "2026-12-24" });
  assert.equal(checkOut(stay, { date: "2026-12-24", today: "2026-12-24" }).status, 422);
});

test("cancel records date and reason; checked_in still holds capacity, cancelled frees it", () => {
  const cancelled = cancel(booked(), { today: "2026-12-21", reason: "  owner   changed plans " }).booking;
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.cancelledDate, "2026-12-21");
  assert.equal(cancelled.cancellationReason, "owner changed plans");
  const window = ["2026-12-24", "2026-12-27", 1];
  assert.equal(capacityFor([booked({ status: "checked_in" })], ...window).available, 0);
  assert.equal(capacityFor([cancelled], ...window).available, 1);
  assert.equal(capacityFor([booked({ status: "checked_out" })], ...window).available, 1);
});

test("settleStay arithmetic", () => {
  assert.deepEqual(settleStay(6500, 3, 3, 21450), {
    actualNights: 3, extraNights: 0, unusedNights: 0,
    finalSubtotalCents: 19500, finalGstCents: 1950,
    finalTotalCents: 21450, adjustmentCents: 0,
  });
});

async function withServer(today, run) {
  const server = createApp({ store: new BookingStore(), apiKey: "test-key", capacityPerNight: 1, today });
  await new Promise((resolve) => server.listen(0, resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}
const body = { ownerName: "Sarah Nguyen", ownerEmail: "sarah@example.com", petName: "Biscuit",
  petType: "dog", checkInDate: "2026-12-24", checkOutDate: "2026-12-27", nightlyRateCents: 6500 };
const post = (base, path, payload = {}, key = "test-key") => fetch(`${base}${path}`, {
  method: "POST", headers: { "Content-Type": "application/json", "x-api-key": key },
  body: JSON.stringify(payload),
});

test("HTTP moves: auth, 404, 409, unknown field, cancel frees the only place", async () => {
  await withServer("2026-12-21", async (base) => {
    assert.equal((await post(base, "/pet-bookings", body)).status, 201);
    assert.equal((await post(base, "/pet-bookings", body)).status, 409); // full
    assert.equal((await post(base, "/pet-bookings/1/cancel", {}, "wrong")).status, 401);
    assert.equal((await post(base, "/pet-bookings/99/cancel")).status, 404);
    assert.equal((await post(base, "/pet-bookings/1/check-out")).status, 409);
    assert.equal((await post(base, "/pet-bookings/1/cancel", { note: "x" })).status, 422);
    const cancelled = await post(base, "/pet-bookings/1/cancel", { reason: "plans changed" });
    assert.equal(cancelled.status, 200);
    assert.equal((await cancelled.json()).status, "cancelled");
    assert.equal((await post(base, "/pet-bookings", body)).status, 201); // place freed
    const list = await (await fetch(`${base}/pet-bookings?status=cancelled`)).json();
    assert.equal(list.bookings.length, 1);
    assert.equal((await fetch(`${base}/pet-bookings?status=nope`)).status, 400);
  });
});

test("HTTP check-in then late check-out settles extra nights", async () => {
  let today = "2026-12-24";
  const server = createApp({ store: new BookingStore(), apiKey: "test-key", today: () => today });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await post(base, "/pet-bookings", body);
    const checkedIn = await (await post(base, "/pet-bookings/1/check-in")).json();
    assert.equal(checkedIn.actualCheckInDate, "2026-12-24");
    today = "2026-12-28";
    const out = await (await post(base, "/pet-bookings/1/check-out")).json();
    assert.equal(out.extraNights, 1);
    assert.equal(out.adjustmentCents, 7150);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
