import { JOB_STATUSES } from "./status.js";

// Day 4 reporting: the counter summary and the accountant's CSV.
// Both read the same job book the rest of the API writes, so the
// numbers can never disagree with GET /jobs. Cancelled jobs count
// in the status tally (the workshop did take the booking) but are
// excluded from every money figure — no work was done and no money
// changed hands. Collected jobs are completed revenue; jobs still
// in the workshop (received, in-progress, ready) carry the deposit
// held and the balance still to collect at pickup.

// A part at or below this count goes on the reorder list. Two is
// the point where one busy Saturday can empty the shelf.
export const LOW_STOCK_THRESHOLD = 2;

const OPEN_STATUSES = new Set(["received", "in-progress", "ready"]);
// Bench work still to do: a ready bike needs no more minutes.
const BENCH_STATUSES = new Set(["received", "in-progress"]);

function cents(job, field) {
  return Number.isInteger(job[field]) ? job[field] : 0;
}

export function summariseJobs(jobs, parts) {
  const jobsByStatus = Object.fromEntries(JOB_STATUSES.map((status) => [status, 0]));
  let openJobs = 0;
  let benchMinutesOpen = 0;
  let pendingCount = 0;
  let pendingTotalCents = 0;
  const moneyCents = {
    collectedTotal: 0,
    collectedGst: 0,
    collectedExGst: 0,
    depositsHeld: 0,
    outstandingBalance: 0,
  };

  for (const job of jobs) {
    if (job.status in jobsByStatus) jobsByStatus[job.status] += 1;

    if (OPEN_STATUSES.has(job.status)) {
      openJobs += 1;
      moneyCents.depositsHeld += cents(job, "depositCents");
      moneyCents.outstandingBalance += cents(job, "balanceCents");
    }
    if (BENCH_STATUSES.has(job.status)) {
      benchMinutesOpen += cents(job, "benchMinutes");
    }
    if (job.status === "collected") {
      moneyCents.collectedTotal += cents(job, "totalCents");
      moneyCents.collectedGst += cents(job, "gstCents");
      moneyCents.collectedExGst += cents(job, "subtotalExGstCents");
    }
    for (const approval of job.extraWork ?? []) {
      if (approval.status === "pending") {
        pendingCount += 1;
        pendingTotalCents += cents(approval, "totalCents");
      }
    }
  }

  const lowStockParts = parts
    .filter((part) => part.stock <= LOW_STOCK_THRESHOLD)
    .map((part) => ({ id: part.id, name: part.name, stock: part.stock }))
    .sort((a, b) => a.stock - b.stock || a.name.localeCompare(b.name));

  return {
    totalJobs: jobs.length,
    jobsByStatus,
    openJobs,
    awaitingPickup: jobsByStatus.ready,
    benchMinutesOpen,
    pendingExtraWork: { count: pendingCount, totalCents: pendingTotalCents },
    moneyCents,
    lowStockParts,
  };
}

// CSV for the accountant, RFC 4180: CRLF line endings, fields
// containing a comma, quote or line break wrapped in double quotes
// with inner quotes doubled. Money stays integer cents, exactly as
// stored, so the export reconciles with the job book to the cent.
export const CSV_COLUMNS = Object.freeze([
  "id",
  "createdAt",
  "updatedAt",
  "status",
  "customerName",
  "phone",
  "bikeDescription",
  "serviceId",
  "totalCents",
  "gstCents",
  "subtotalExGstCents",
  "depositCents",
  "balanceCents",
  "benchMinutes",
  "notes",
]);

export function csvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);

  let text = String(value);
  // Formula-injection guard: a spreadsheet treats a cell starting
  // with =, +, - or @ as a formula, and customer-supplied text
  // (name, bike, notes — even a +61 phone number) must open as
  // text, not execute. A leading apostrophe forces text in Excel
  // and Sheets. Leading spaces/tabs are skipped for the check
  // because spreadsheets trim them before deciding.
  if (/^[ \t]*[=+\-@]/.test(text)) text = `'${text}`;

  if (/[",\r\n]/.test(text) || text !== text.trim()) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

export function jobsToCsv(jobs) {
  const rows = [...jobs]
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .map((job) => CSV_COLUMNS.map((column) => csvCell(job[column])).join(","));
  return [CSV_COLUMNS.join(","), ...rows].join("\r\n") + "\r\n";
}
