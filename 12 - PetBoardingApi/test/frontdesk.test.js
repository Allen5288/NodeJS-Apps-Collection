import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.js";
import {
  filterBookings,
  frontDeskSummary,
  parseListFilters,
} from "../src/frontdesk.js";
import { BookingStore } from "../src/store.js";

// Fixed dates are safe here: every function takes its date as
// an argument, and the HTTP test pins `today` by injection, so
// nothing depends on the day the suite runs.
const booking = (overrides = {}) => ({
  id: 1, status: "booked", petName: "Biscuit", petType: "dog",
  ownerName: "Sarah Nguyen", checkInDate: "2026-12-24",
  checkOutDate: "2026-12-27", ...overrides,
});
const book = [
  booking(),
  booking({ id: 2, petName: "Miso", petType: "cat", ownerName: "Tom Nguyen",
    status: "checked_in", checkInDate: "2026-12-22", checkOutDate: "2026-12-25" }),
  booking({ id: 3, petName: "Pepper", ownerName: "Amy Chen",
    status: "cancelled", checkInDate: "2026-12-24", checkOutDate: "2026-12-26" }),
  booking({ id: 4, petName: "Biscotti", ownerName: "Amy Chen",
    status: "checked_out", checkInDate: "2026-12-20", checkOutDate: "2026-12-23" }),
];
const ids = (list) => list.map((b) => b.id);
const filters = (query) => {
  const { errors, value } = parseListFilters(new URLSearchParams(query));
  assert.deepEqual(errors, [], query);
  return value;
};

test("owner and pet filters are case-insensitive substrings", () => {
  assert.deepEqual(ids(filterBookings(book, filters("owner=NGUYEN"))), [1, 2]);
  assert.deepEqual(ids(filterBookings(book, filters("pet=bisc"))), [1, 4]);
  assert.deepEqual(ids(filterBookings(book, filters("owner=chen&petType=dog"))), [3, 4]);
  assert.deepEqual(ids(filterBookings(book, filters("status=booked&owner=nguyen"))), [1]);
});

test("inOn matches nights stayed, never a cancelled stay", () => {
  // Christmas night: Biscuit (booked) and Miso (in) hold kennels;
  // Pepper's cancelled stay does not count, Biscotti left on the 23rd.
  assert.deepEqual(ids(filterBookings(book, filters("inOn=2026-12-24"))), [1, 2]);
  // Collection day is not a night stayed.
  assert.deepEqual(ids(filterBookings(book, filters("inOn=2026-12-27"))), []);
  // A past checked-out stay is still findable on its nights.
  assert.deepEqual(ids(filterBookings(book, filters("inOn=2026-12-22"))), [2, 4]);
});

test("bad list filters are refused, not ignored", () => {
  for (const query of [
    "onwer=nguyen", "status=pending", "petType=fish",
    "inOn=2026-02-30", "inOn=24-12-2026", "owner=%20%20", "pet=",
  ]) {
    const { errors, value } = parseListFilters(new URLSearchParams(query));
    assert.ok(errors.length > 0, query);
    assert.equal(value, null, query);
  }
  // Every problem is named at once.
  const { errors } = parseListFilters(new URLSearchParams("status=x&petType=y&inOn=z"));
  assert.equal(errors.length, 3);
});

test("summary: arrivals, collections, overdue and tonight", () => {
  const summary = frontDeskSummary([
    ...book,
    booking({ id: 5, petName: "NoShow", checkInDate: "2026-12-23", checkOutDate: "2026-12-26" }),
    booking({ id: 6, petName: "Late", status: "checked_in",
      checkInDate: "2026-12-21", checkOutDate: "2026-12-23" }),
  ], "2026-12-24", 3);
  assert.deepEqual(ids(summary.arrivals), [1]);
  assert.deepEqual(ids(summary.overdueArrivals), [5]);
  assert.deepEqual(ids(summary.collections), []);
  assert.deepEqual(ids(summary.overdueCollections), [6]);
  assert.equal(summary.petsInBuilding, 2); // Miso + Late
  // Tonight (24th): Biscuit, Miso, NoShow hold kennels of 3.
  assert.deepEqual(summary.tonight, { date: "2026-12-24", booked: 3, placesFree: 0 });
  assert.deepEqual(summary.countsByStatus,
    { booked: 2, checked_in: 2, checked_out: 1, cancelled: 1 });
  // Briefs carry what the desk needs, not the whole record.
  assert.equal(summary.arrivals[0].petName, "Biscuit");
  assert.equal(summary.arrivals[0].care, undefined);
});

test("summary week names the tightest of the next 7 nights", () => {
  const summary = frontDeskSummary(book, "2026-12-24", 20);
  assert.equal(summary.week.length, 7);
  assert.equal(summary.week[0].date, "2026-12-24");
  assert.equal(summary.week[6].date, "2026-12-30");
  // 24th is fullest (Biscuit + Miso); the cancelled and
  // checked-out stays never hold a kennel.
  assert.equal(summary.tightestNight, "2026-12-24");
  assert.equal(summary.minPlacesFreeThisWeek, 18);
  assert.deepEqual(summary.week[3], { date: "2026-12-27", booked: 0, placesFree: 20 });
});

test("HTTP: filtered list and summary, bad query is a 400", async () => {
  const server = createApp({
    store: new BookingStore(), apiKey: "test-key",
    today: "2026-12-23", capacityPerNight: 2,
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (payload) => fetch(`${base}/pet-bookings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": "test-key" },
    body: JSON.stringify(payload),
  });
  try {
    const stay = {
      ownerName: "Sarah Nguyen", ownerPhone: "0412 345 678",
      petName: "Biscuit", petType: "dog",
      checkInDate: "2026-12-24", checkOutDate: "2026-12-27",
      nightlyRateCents: 6500,
    };
    assert.equal((await post(stay)).status, 201);
    assert.equal((await post({ ...stay, ownerName: "Amy Chen", petName: "Miso",
      petType: "cat" })).status, 201);

    const byOwner = await (await fetch(`${base}/pet-bookings?owner=nguyen`)).json();
    assert.deepEqual(byOwner.bookings.map((b) => b.petName), ["Biscuit"]);
    const inOn = await (await fetch(`${base}/pet-bookings?inOn=2026-12-25`)).json();
    assert.equal(inOn.bookings.length, 2);
    assert.equal((await fetch(`${base}/pet-bookings?onwer=nguyen`)).status, 400);
    assert.equal((await fetch(`${base}/pet-bookings?inOn=2026-02-30`)).status, 400);

    const summary = await (await fetch(`${base}/summary?date=2026-12-24`)).json();
    assert.equal(summary.arrivals.length, 2);
    assert.deepEqual(summary.tonight, { date: "2026-12-24", booked: 2, placesFree: 0 });
    assert.equal(summary.week.length, 7);
    // Defaults to the pinned today; bad dates and methods refused.
    assert.equal((await (await fetch(`${base}/summary`)).json()).date, "2026-12-23");
    assert.equal((await fetch(`${base}/summary?date=24-12-2026`)).status, 400);
    assert.equal((await fetch(`${base}/summary`, { method: "POST" })).status, 405);
  } finally {
    server.close();
  }
});
