import { test } from "node:test";
import assert from "node:assert/strict";
import { csvCell, jobsToCsv, summariseJobs } from "../src/report.js";

function job(overrides = {}) {
  return {
    id: "job-1",
    createdAt: "2027-01-02T00:00:00.000Z",
    updatedAt: "2027-01-02T00:00:00.000Z",
    status: "received",
    customerName: "Sam Lee",
    phone: "0412 345 678",
    bikeDescription: "Giant Escape, blue",
    serviceId: "full-service",
    totalCents: 23800,
    gstCents: 2164,
    subtotalExGstCents: 21636,
    depositCents: 11900,
    balanceCents: 11900,
    benchMinutes: 165,
    notes: null,
    extraWork: [],
    ...overrides,
  };
}

const PARTS = [
  { id: "inner-tube-700c", name: "Inner tube 700c", stock: 24 },
  { id: "cassette-11-speed", name: "Cassette, 11-speed", stock: 2 },
  { id: "derailleur-hanger", name: "Derailleur hanger", stock: 0 },
  { id: "chain-11-speed", name: "Chain, 11-speed", stock: 3 },
];

test("summary of an empty job book is zero-filled, with the reorder list", () => {
  const summary = summariseJobs([], PARTS);
  assert.equal(summary.totalJobs, 0);
  assert.deepEqual(summary.jobsByStatus, {
    received: 0,
    "in-progress": 0,
    ready: 0,
    collected: 0,
    cancelled: 0,
  });
  assert.equal(summary.openJobs, 0);
  assert.equal(summary.awaitingPickup, 0);
  assert.equal(summary.benchMinutesOpen, 0);
  assert.deepEqual(summary.pendingExtraWork, { count: 0, totalCents: 0 });
  assert.deepEqual(summary.moneyCents, {
    collectedTotal: 0,
    collectedGst: 0,
    collectedExGst: 0,
    depositsHeld: 0,
    outstandingBalance: 0,
  });
  // At or below two on the shelf, emptiest first; three is fine.
  assert.deepEqual(summary.lowStockParts, [
    { id: "derailleur-hanger", name: "Derailleur hanger", stock: 0 },
    { id: "cassette-11-speed", name: "Cassette, 11-speed", stock: 2 },
  ]);
});

test("summary separates collected revenue from money still in the workshop", () => {
  const jobs = [
    job({ id: "a", status: "collected" }),
    job({
      id: "b",
      status: "ready",
      totalCents: 8900,
      gstCents: 809,
      subtotalExGstCents: 8091,
      depositCents: 4500,
      balanceCents: 4400,
      benchMinutes: 60,
    }),
    job({
      id: "c",
      status: "in-progress",
      totalCents: 3500,
      gstCents: 318,
      subtotalExGstCents: 3182,
      depositCents: 0,
      balanceCents: 3500,
      benchMinutes: 20,
      extraWork: [
        { id: "x1", status: "pending", totalCents: 2000 },
        { id: "x2", status: "rejected", totalCents: 9900 },
      ],
    }),
    // Cancelled: counted in the tally, excluded from every dollar.
    job({ id: "d", status: "cancelled" }),
  ];

  const summary = summariseJobs(jobs, PARTS);
  assert.equal(summary.totalJobs, 4);
  assert.equal(summary.jobsByStatus.collected, 1);
  assert.equal(summary.jobsByStatus.cancelled, 1);
  assert.equal(summary.openJobs, 2);
  assert.equal(summary.awaitingPickup, 1);
  // Only the in-progress bike still needs bench time; ready is done.
  assert.equal(summary.benchMinutesOpen, 20);
  assert.deepEqual(summary.pendingExtraWork, { count: 1, totalCents: 2000 });
  assert.deepEqual(summary.moneyCents, {
    collectedTotal: 23800,
    collectedGst: 2164,
    collectedExGst: 21636,
    depositsHeld: 4500,
    outstandingBalance: 4400 + 3500,
  });
});

test("csv of an empty job book is the header row with a CRLF ending", () => {
  const csv = jobsToCsv([]);
  assert.equal(
    csv,
    "id,createdAt,updatedAt,status,customerName,phone,bikeDescription," +
      "serviceId,totalCents,gstCents,subtotalExGstCents,depositCents," +
      "balanceCents,benchMinutes,notes\r\n",
  );
});

test("csv rows are oldest first with integer cents unquoted", () => {
  const csv = jobsToCsv([
    job({ id: "later", createdAt: "2027-01-02T02:00:00.000Z" }),
    job({ id: "earlier", createdAt: "2027-01-02T01:00:00.000Z" }),
  ]);
  const lines = csv.split("\r\n");
  assert.equal(lines.length, 4); // header, two rows, trailing empty
  assert.ok(lines[1].startsWith("earlier,"));
  assert.ok(lines[2].startsWith("later,"));
  assert.ok(lines[1].includes(",23800,2164,21636,11900,11900,165,"));
  // The comma in the bike description forces RFC 4180 quoting.
  assert.ok(lines[1].includes('"Giant Escape, blue"'));
});

test("csv quotes commas, quotes and line breaks, doubling inner quotes", () => {
  const csv = jobsToCsv([
    job({
      bikeDescription: 'Trek "Domane", red',
      notes: "First line\nSecond line",
    }),
  ]);
  assert.ok(csv.includes('"Trek ""Domane"", red"'));
  assert.ok(csv.includes('"First line\nSecond line"'));
  assert.ok(csv.endsWith("\r\n"));
});

test("csv neutralises spreadsheet formulas in customer text", () => {
  assert.equal(csvCell('=HYPERLINK("http://example.invalid")'), `"'=HYPERLINK(""http://example.invalid"")"`);
  assert.equal(csvCell("@SUM(A1:A2)"), "'@SUM(A1:A2)");
  assert.equal(csvCell("-2+3"), "'-2+3");
  assert.equal(csvCell("  =1+1"), "'  =1+1");
  // A +61 phone number opens as text, not as an addition.
  assert.equal(csvCell("+61 412 345 678"), "'+61 412 345 678");
  // Plain text and real numbers are untouched.
  assert.equal(csvCell("Sam Lee"), "Sam Lee");
  assert.equal(csvCell(23800), "23800");
  assert.equal(csvCell(-500), "-500");
  assert.equal(csvCell(null), "");
});
