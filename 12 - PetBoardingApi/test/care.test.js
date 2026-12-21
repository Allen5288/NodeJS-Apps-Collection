import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.js";
import { careSheetFor, careUpdateGuard, validateCareInput } from "../src/care.js";
import { BookingStore } from "../src/store.js";

const care = {
  feeding: { food: "kibble", amount: "1 cup", times: ["17:30", "07:00", "07:00"] },
  medications: [
    { name: "Apoquel", dose: "5mg", times: ["08:00", "20:00"], instructions: "with food" },
  ],
  allergies: ["Chicken", "chicken", "peanuts"],
  careNotes: "Shy with strangers; loves a tennis ball.",
  vetName: "Inner West Vet",
  vetPhone: "02 9555 0100",
  emergencyContactName: "Tom Nguyen",
  emergencyContactPhone: "0412 345 999",
};

test("valid care profile normalises times, allergies and the allergy flag", () => {
  const { errors, value } = validateCareInput(care);
  assert.deepEqual(errors, []);
  assert.deepEqual(value.feeding.times, ["07:00", "17:30"]); // sorted, de-duplicated
  assert.deepEqual(value.allergies, ["Chicken", "peanuts"]);
  assert.equal(value.hasAllergies, true);
  const empty = validateCareInput({});
  assert.deepEqual(empty.errors, []);
  assert.equal(empty.value.hasAllergies, false);
  assert.equal(empty.value.feeding, null);
  assert.deepEqual(empty.value.medications, []);
});

test("medication and feeding times must be strict 24-hour HH:MM", () => {
  for (const bad of ["7am", "7:00", "24:00", "08:60", 800]) {
    const { errors } = validateCareInput({
      medications: [{ name: "Apoquel", dose: "5mg", times: [bad] }],
    });
    assert.equal(errors.length, 1, JSON.stringify(bad));
  }
  assert.ok(validateCareInput({ feeding: { food: "kibble", times: [] } }).errors.length > 0);
  assert.ok(validateCareInput({ feeding: { times: ["07:00"] } }).errors
    .some((error) => error.includes("feeding.food")));
});

test("unknown fields, missing dose and bad phones are collected together", () => {
  const { errors, value } = validateCareInput({
    nickname: "Biscy",
    medications: [{ name: "Apoquel", times: ["08:00"], colour: "pink" }],
    vetPhone: "call me",
    emergencyContactPhone: "0412 345 999",
  });
  assert.equal(value, null);
  assert.ok(errors.some((error) => error.includes("unknown field: nickname")));
  assert.ok(errors.some((error) => error.includes("medications[0].dose")));
  assert.ok(errors.some((error) => error.includes("medications[0].colour")));
  assert.ok(errors.some((error) => error.includes("vetPhone")));
  assert.ok(errors.some((error) => error.includes("emergencyContactName")));
});

test("care edits are allowed booked/checked_in and refused after cancel/check-out", () => {
  assert.equal(careUpdateGuard({ status: "booked" }), null);
  assert.equal(careUpdateGuard({ status: "checked_in" }), null);
  for (const status of ["cancelled", "checked_out"]) {
    const blocked = careUpdateGuard({ status });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.code, "INVALID_TRANSITION");
  }
});

const inHouse = (overrides = {}) => ({
  id: 1, status: "checked_in", petName: "Biscuit", petType: "dog", breed: "Cavoodle",
  ownerName: "Sarah Nguyen", checkInDate: "2026-12-24", checkOutDate: "2026-12-27",
  actualCheckInDate: "2026-12-24", care: validateCareInput(care).value, ...overrides,
});

test("care sheet lists timed tasks in order, allergies flagged, untimed check last", () => {
  const sheet = careSheetFor([inHouse()], "2026-12-25", "2026-12-25");
  assert.equal(sheet.date, "2026-12-25");
  assert.equal(sheet.pets.length, 1);
  const pet = sheet.pets[0];
  assert.equal(pet.hasAllergies, true);
  assert.deepEqual(pet.allergies, ["Chicken", "peanuts"]);
  assert.equal(pet.careDetailsMissing, false);
  assert.deepEqual(
    pet.tasks.map((task) => `${task.time ?? "--:--"} ${task.type}`),
    ["07:00 feeding", "08:00 medication", "17:30 feeding", "20:00 medication", "--:-- check"],
  );
  assert.match(pet.tasks[1].label, /Apoquel 5mg — with food/);
  assert.deepEqual(sheet.summary, {
    petsIn: 1, feedingTasks: 2, medicationTasks: 2,
    petsWithAllergies: 1, petsMissingCareDetails: 0,
  });
});

test("sheet only holds pets in the building that day; overdue stays, missing care flagged", () => {
  const bookings = [
    inHouse(),
    inHouse({ id: 2, petName: "Miso", care: null }),
    inHouse({ id: 3, petName: "Booked", status: "booked", actualCheckInDate: undefined }),
    inHouse({ id: 4, petName: "Gone", status: "checked_out" }),
    inHouse({ id: 5, petName: "Nope", status: "cancelled" }),
  ];
  const sheet = careSheetFor(bookings, "2026-12-28", "2026-12-28"); // past booked check-out
  assert.deepEqual(sheet.pets.map((pet) => pet.petName), ["Biscuit", "Miso"]);
  assert.equal(sheet.pets[0].overdue, true);
  assert.equal(sheet.pets[1].careDetailsMissing, true);
  assert.equal(sheet.summary.petsMissingCareDetails, 1);
  // A future date past check-out expects them home; before arrival nobody is in.
  assert.equal(careSheetFor(bookings, "2026-12-28", "2026-12-25").pets.length, 0);
  assert.equal(careSheetFor(bookings, "2026-12-23", "2026-12-23").pets.length, 0);
});

async function withServer(today, run) {
  const server = createApp({ store: new BookingStore(), apiKey: "test-key", today });
  await new Promise((resolve) => server.listen(0, resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}
const bookingBody = { ownerName: "Sarah Nguyen", ownerEmail: "sarah@example.com", petName: "Biscuit",
  petType: "dog", checkInDate: "2026-12-24", checkOutDate: "2026-12-27", nightlyRateCents: 6500 };
const send = (base, method, path, payload = {}, key = "test-key") => fetch(`${base}${path}`, {
  method, headers: { "Content-Type": "application/json", "x-api-key": key },
  body: JSON.stringify(payload),
});

test("HTTP care update: auth, 404, 422, replace semantics, then the care sheet", async () => {
  let today = "2026-12-22";
  const server = createApp({ store: new BookingStore(), apiKey: "test-key", today: () => today });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const created = await (await send(base, "POST", "/pet-bookings", bookingBody)).json();
    assert.equal(created.care, null);
    assert.equal((await send(base, "PUT", "/pet-bookings/1/care", care, "wrong")).status, 401);
    assert.equal((await send(base, "PUT", "/pet-bookings/99/care", care)).status, 404);
    const invalid = await send(base, "PUT", "/pet-bookings/1/care",
      { medications: [{ name: "Apoquel", dose: "5mg", times: ["8am"] }] });
    assert.equal(invalid.status, 422);
    const saved = await (await send(base, "PUT", "/pet-bookings/1/care", care)).json();
    assert.equal(saved.care.hasAllergies, true);
    assert.equal(saved.care.vetName, "Inner West Vet");
    // Not arrived yet: nobody on the sheet.
    assert.equal((await (await fetch(`${base}/care-sheet?date=2026-12-22`)).json()).pets.length, 0);
    today = "2026-12-24";
    await send(base, "POST", "/pet-bookings/1/check-in");
    const sheet = await (await fetch(`${base}/care-sheet`)).json(); // defaults to today
    assert.equal(sheet.date, "2026-12-24");
    assert.equal(sheet.summary.medicationTasks, 2);
    assert.equal((await fetch(`${base}/care-sheet?date=25-12-2026`)).status, 400);
    // Replace, not merge: an empty profile clears the medication.
    const cleared = await (await send(base, "PUT", "/pet-bookings/1/care", {})).json();
    assert.deepEqual(cleared.care.medications, []);
    assert.equal(cleared.care.hasAllergies, false);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("HTTP care update is 409 once cancelled or checked out", async () => {
  await withServer("2026-12-22", async (base) => {
    await send(base, "POST", "/pet-bookings", bookingBody);
    await send(base, "POST", "/pet-bookings/1/cancel", { reason: "plans changed" });
    const refused = await send(base, "PUT", "/pet-bookings/1/care", care);
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).code, "INVALID_TRANSITION");
    assert.equal((await fetch(`${base}/pet-bookings/1/care`)).status, 405);
  });
});
