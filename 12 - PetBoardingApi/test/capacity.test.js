import assert from "node:assert/strict";
import test from "node:test";
import { capacityFor } from "../src/capacity.js";

const booked = (checkInDate, checkOutDate, status = "booked") => ({
  checkInDate,
  checkOutDate,
  status,
});

test("capacity counts pets per night, collection day is free", () => {
  const bookings = [booked("2026-12-24", "2026-12-27")];
  // The night of the 27th is free: that pet is collected that day.
  const after = capacityFor(bookings, "2026-12-27", "2026-12-28", 1);
  assert.equal(after.peakBooked, 0);
  assert.equal(after.available, 1);
  // The night of the 26th is taken.
  const during = capacityFor(bookings, "2026-12-26", "2026-12-27", 1);
  assert.equal(during.peakBooked, 1);
  assert.equal(during.available, 0);
  assert.equal(during.tightestNight, "2026-12-26");
});

test("stays that overlap the window but not each other do not stack", () => {
  const bookings = [
    booked("2026-12-24", "2026-12-25"),
    booked("2026-12-26", "2026-12-27"),
  ];
  const result = capacityFor(bookings, "2026-12-24", "2026-12-27", 2);
  assert.equal(result.peakBooked, 1);
  assert.equal(result.available, 1);
});

test("booked and checked_in stays hold a kennel; cancelled frees it", () => {
  assert.equal(capacityFor([booked("2026-12-24", "2026-12-27", "checked_in")], "2026-12-24", "2026-12-27", 1).available, 0);
  const bookings = [booked("2026-12-24", "2026-12-27", "cancelled")];
  const result = capacityFor(bookings, "2026-12-24", "2026-12-27", 1);
  assert.equal(result.peakBooked, 0);
  assert.equal(result.available, 1);
});
