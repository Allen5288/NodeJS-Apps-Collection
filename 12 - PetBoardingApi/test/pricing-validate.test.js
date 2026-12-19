import assert from "node:assert/strict";
import test from "node:test";
import { computeStay } from "../src/pricing.js";
import { nightsBetween, parseDate, validateBookingInput } from "../src/validate.js";

const TODAY = "2026-12-20";

const valid = {
  ownerName: "Sarah Nguyen",
  ownerPhone: "0412 345 678",
  petName: "Biscuit",
  petType: "dog",
  breed: "Cavoodle",
  checkInDate: "2026-12-24",
  checkOutDate: "2026-12-27",
  nightlyRateCents: 6500,
};

test("nights count nights stayed, not calendar days touched", () => {
  // Friday check-in, Sunday collection: 2 nights, not 3 days.
  assert.equal(nightsBetween(parseDate("2026-12-25"), parseDate("2026-12-27")), 2);
  assert.equal(nightsBetween(parseDate("2026-12-24"), parseDate("2026-12-27")), 3);
});

test("pricing: subtotal, 10% GST and total in integer cents", () => {
  assert.deepEqual(computeStay(6500, 3), {
    nights: 3,
    staySubtotalCents: 19500,
    gstCents: 1950,
    totalCents: 21450,
  });
  // GST rounds to the nearest cent.
  assert.equal(computeStay(3333, 1).gstCents, 333);
});

test("parseDate rejects unreal and misformatted dates", () => {
  assert.equal(parseDate("2026-02-30"), null);
  assert.equal(parseDate("24/12/2026"), null);
  assert.equal(parseDate("2026-12-24T00:00:00Z"), null);
  assert.notEqual(parseDate("2026-12-24"), null);
});

test("valid input is normalised", () => {
  const { errors, value } = validateBookingInput(
    { ...valid, ownerName: "  Sarah   Nguyen ", petType: " Dog " },
    TODAY,
  );
  assert.deepEqual(errors, []);
  assert.equal(value.ownerName, "Sarah Nguyen");
  assert.equal(value.petType, "dog");
  assert.equal(value.nights, 3);
  assert.equal(value.ownerEmail, null);
});

test("validation names every problem at once", () => {
  const { errors, value } = validateBookingInput(
    {
      ownerName: " ",
      petName: "",
      petType: "fish",
      checkInDate: "2026-12-19",
      checkOutDate: "2026-12-19",
      nightlyRateCents: 65.5,
      discount: 10,
    },
    TODAY,
  );
  assert.equal(value, null);
  assert.ok(errors.some((e) => e.includes("unknown field: discount")));
  assert.ok(errors.some((e) => e.includes("ownerName")));
  assert.ok(errors.some((e) => e.includes("petName")));
  assert.ok(errors.some((e) => e.includes("petType")));
  assert.ok(errors.some((e) => e.includes("ownerPhone or ownerEmail")));
  assert.ok(errors.some((e) => e.includes("at least 1 night")));
  assert.ok(errors.some((e) => e.includes("in the past")));
  assert.ok(errors.some((e) => e.includes("nightlyRateCents")));
});

test("same-day collection and over-long stays are rejected", () => {
  const sameDay = validateBookingInput(
    { ...valid, checkOutDate: valid.checkInDate },
    TODAY,
  );
  assert.ok(sameDay.errors.some((e) => e.includes("at least 1 night")));

  const tooLong = validateBookingInput(
    { ...valid, checkInDate: "2026-12-20", checkOutDate: "2027-03-01" },
    TODAY,
  );
  assert.ok(tooLong.errors.some((e) => e.includes("60 nights")));
});

test("check-in today is allowed, yesterday is not", () => {
  assert.deepEqual(
    validateBookingInput({ ...valid, checkInDate: TODAY, checkOutDate: "2026-12-21" }, TODAY)
      .errors,
    [],
  );
  const yesterday = validateBookingInput(
    { ...valid, checkInDate: "2026-12-19", checkOutDate: "2026-12-21" },
    TODAY,
  );
  assert.ok(yesterday.errors.some((e) => e.includes("in the past")));
});
