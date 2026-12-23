import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.js";
import { bookingsToCsv, COLUMNS, escapeCsvField } from "../src/csv.js";
import {
  DEFAULT_MAX,
  DEFAULT_WINDOW_MS,
  FixedWindowRateLimiter,
  rateLimiterFromEnv,
} from "../src/rateLimit.js";

const API_KEY = "test-key";
const DAY_MS = 24 * 60 * 60 * 1000;
// Dates are computed relative to the run, never hardcoded:
// a fixed future check-in becomes a past check-in as the
// calendar moves and the suite starts failing on its own.
// `today` is injected into the app, so the booking window
// is always ahead of it whatever the real date is.
const isoInDays = (days) =>
  new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
const TODAY = isoInDays(0);

async function withServer(options, run) {
  const server = createApp({ apiKey: API_KEY, today: TODAY, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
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
  checkInDate: isoInDays(7),
  checkOutDate: isoInDays(10),
  nightlyRateCents: 6500,
  ...overrides,
});

const post = (base, body, key = API_KEY) =>
  fetch(`${base}/pet-bookings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": key },
    body: JSON.stringify(body),
  });

test("csv escaping: commas, quotes, line breaks and formulas", () => {
  assert.equal(escapeCsvField("Biscuit"), "Biscuit");
  assert.equal(escapeCsvField("Patel, J."), '"Patel, J."');
  assert.equal(escapeCsvField('the "good" boy'), '"the ""good"" boy"');
  assert.equal(escapeCsvField("line one\nline two"), '"line one\nline two"');
  // A leading = would be evaluated as a formula on open.
  assert.equal(escapeCsvField("=1+1"), "'=1+1");
  assert.equal(escapeCsvField("@owner"), "'@owner");
  // But a negative adjustment is money, not a formula: it
  // must stay a bare number a spreadsheet sum can read.
  assert.equal(escapeCsvField(-7150), "-7150");
  assert.equal(escapeCsvField(null), "");
  assert.equal(escapeCsvField(undefined), "");
  assert.equal(escapeCsvField(0), "0");
});

test("csv rows: header, CRLF, blank settlement until collected", () => {
  const csv = bookingsToCsv([
    {
      id: 1,
      ownerName: "Patel, J.",
      petName: "Biscuit",
      status: "booked",
      totalCents: 21450,
    },
    {
      id: 2,
      ownerName: "Sarah Nguyen",
      petName: "Miso",
      status: "checked_out",
      totalCents: 21450,
      finalTotalCents: 14300,
      adjustmentCents: -7150,
    },
  ]);
  const lines = csv.split("\r\n");
  assert.equal(lines[0], COLUMNS.join(","));
  assert.ok(csv.endsWith("\r\n"));
  assert.equal(lines.length, 4); // header, 2 rows, trailing ""
  assert.match(lines[1], /"Patel, J\."/);
  // Booked stay: settlement columns blank, not zero.
  const bookedCells = lines[1].split(",");
  assert.equal(bookedCells[COLUMNS.indexOf("finalTotalCents")], "");
  assert.equal(bookedCells[COLUMNS.indexOf("adjustmentCents")], "");
  // Early collection: the negative adjustment survives bare.
  assert.match(lines[2], /,-7150,/);
  // Empty book is still a valid file: header only.
  assert.equal(bookingsToCsv([]), `${COLUMNS.join(",")}\r\n`);
});

test("GET /export.csv reuses the list filters, order and 400s", async () => {
  await withServer({ rateLimit: false }, async (base) => {
    assert.equal((await post(base, booking())).status, 201);
    assert.equal(
      (await post(
        base,
        booking({
          ownerName: "Patel, J.",
          ownerEmail: "patel@example.com",
          petName: "Miso",
          petType: "cat",
          checkInDate: isoInDays(3),
          checkOutDate: isoInDays(5),
        }),
      )).status,
      201,
    );

    const res = await fetch(`${base}/export.csv`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/csv/);
    assert.match(
      res.headers.get("content-disposition"),
      /attachment; filename="pet-bookings\.csv"/,
    );
    const rows = (await res.text()).trimEnd().split("\r\n");
    assert.equal(rows[0], COLUMNS.join(","));
    assert.equal(rows.length, 3);
    // Soonest check-in first, same as the list: Miso, then Biscuit.
    assert.match(rows[1], /Miso/);
    assert.match(rows[1], /"Patel, J\."/);
    assert.match(rows[2], /Biscuit/);
    assert.match(rows[2], /,21450,/);

    const filtered = await fetch(`${base}/export.csv?petType=cat`);
    const filteredRows = (await filtered.text()).trimEnd().split("\r\n");
    assert.equal(filteredRows.length, 2);
    assert.match(filteredRows[1], /Miso/);

    // Same filter validation as the list: a typo is a 400,
    // not a silently unfiltered file.
    const bad = await fetch(`${base}/export.csv?onwer=patel`);
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).code, "INVALID_QUERY");

    const wrongMethod = await fetch(`${base}/export.csv`, { method: "POST" });
    assert.equal(wrongMethod.status, 405);
  });
});

test("write rate limit: 429 with Retry-After, reads unlimited", async () => {
  await withServer({ rateLimit: { max: 2, windowMs: 60_000 } }, async (base) => {
    assert.equal((await post(base, booking())).status, 201);
    assert.equal((await post(base, booking({ petName: "Miso" }))).status, 201);

    const limited = await post(base, booking({ petName: "Coco" }));
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).code, "RATE_LIMITED");
    const retryAfter = Number(limited.headers.get("retry-after"));
    assert.ok(retryAfter >= 1 && retryAfter <= 60);

    // Reads never spend the write budget.
    assert.equal((await fetch(`${base}/pet-bookings`)).status, 200);
    assert.equal((await fetch(`${base}/export.csv`)).status, 200);
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
});

test("wrong-key writes count, and the window resets", async () => {
  let nowMs = 1_000_000;
  await withServer(
    { rateLimit: { max: 2, windowMs: 60_000 }, now: () => nowMs },
    async (base) => {
      // Key guessing is exactly what the limit is for: a
      // 401 still spends budget, checked before auth.
      assert.equal((await post(base, booking(), "wrong-key")).status, 401);
      assert.equal((await post(base, booking(), "wrong-key")).status, 401);
      assert.equal((await post(base, booking())).status, 429);

      // Retrying early does not push the reset back; once
      // the window passes, writes work again.
      nowMs += 30_000;
      assert.equal((await post(base, booking())).status, 429);
      nowMs += 30_001;
      assert.equal((await post(base, booking())).status, 201);
    },
  );
});

test("care updates and lifecycle moves are writes too", async () => {
  await withServer({ rateLimit: { max: 2, windowMs: 60_000 } }, async (base) => {
    const created = await (await post(base, booking())).json();
    const care = await fetch(`${base}/pet-bookings/${created.id}/care`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-api-key": API_KEY },
      body: JSON.stringify({ allergies: ["chicken"] }),
    });
    assert.equal(care.status, 200);

    const cancel = await fetch(`${base}/pet-bookings/${created.id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": API_KEY },
      body: "{}",
    });
    assert.equal(cancel.status, 429);
  });
});

test("rateLimiterFromEnv: defaults, disable, and typo fallbacks", () => {
  const fallback = rateLimiterFromEnv({});
  assert.equal(fallback.max, DEFAULT_MAX);
  assert.equal(fallback.windowMs, DEFAULT_WINDOW_MS);

  assert.equal(rateLimiterFromEnv({ PET_BOARDING_RATE_LIMIT_MAX: "0" }), null);

  const custom = rateLimiterFromEnv({
    PET_BOARDING_RATE_LIMIT_MAX: "5",
    PET_BOARDING_RATE_LIMIT_WINDOW_MS: "1000",
  });
  assert.equal(custom.max, 5);
  assert.equal(custom.windowMs, 1000);

  // A typo must not silently disable or crash the limit.
  const typo = rateLimiterFromEnv({
    PET_BOARDING_RATE_LIMIT_MAX: "sixty",
    PET_BOARDING_RATE_LIMIT_WINDOW_MS: "",
  });
  assert.equal(typo.max, DEFAULT_MAX);
  assert.equal(typo.windowMs, DEFAULT_WINDOW_MS);
});

test("limiter buckets are per key and sweep expired windows", () => {
  const limiter = new FixedWindowRateLimiter({ max: 1, windowMs: 1000 });
  assert.equal(limiter.check("10.0.0.1", 0).allowed, true);
  assert.equal(limiter.check("10.0.0.1", 100).allowed, false);
  // A different address has its own bucket.
  assert.equal(limiter.check("10.0.0.2", 100).allowed, true);
  assert.equal(limiter.check("10.0.0.1", 1001).allowed, true);
});

