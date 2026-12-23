// CSV export for the boarding book. Day 5 (commit 5 of 5).
// The accountant wants the book as a file, not a JSON API.
// Same split as the rest of the case: formatting lives here,
// the HTTP layer only turns a request into a call on it, so
// escaping is testable without a server.
//
// Escaping follows RFC 4180: a field containing a comma, a
// double quote, or a line break is wrapped in double quotes,
// and a double quote inside a field is doubled. Owner and
// pet names are free text — "Patel, J." has a comma — so an
// unescaped comma would shift every later column and the
// spreadsheet would silently misread the stay. Fields
// needing none of that stay bare, so the common case reads
// fine in an editor. Rows end CRLF, as RFC 4180 specifies,
// with a trailing CRLF so line-by-line tools see the last row.
//
// A text field starting with =, +, - or @ is prefixed with
// an apostrophe: spreadsheets treat a leading = (and
// friends) as a formula, so an owner name typed as "=1+1"
// would be evaluated when the accountant opens the file.
// Numbers are exempt: adjustmentCents is legitimately
// negative on an early collection, and prefixing it would
// turn money back into text a spreadsheet sum skips.
//
// Amounts stay integer cents exactly as stored — the export
// never re-prices a stay, and cents cannot pick up float
// rounding in a spreadsheet sum. The actual-stay and
// settlement columns are blank until the pet is checked in
// or collected, because those figures do not exist before
// then; blank is not zero, and a sum over the column should
// not invent a refund. The care profile is deliberately
// left out: feeding and medication schedules are nested
// staff data, not accountant columns — the care sheet is
// the file for that. Rows keep the list order (soonest
// check-in first) because the HTTP layer passes the
// filtered list straight in.

const COLUMNS = [
  "id",
  "ownerName",
  "ownerPhone",
  "ownerEmail",
  "petName",
  "petType",
  "breed",
  "checkInDate",
  "checkOutDate",
  "status",
  "nights",
  "nightlyRateCents",
  "staySubtotalCents",
  "gstCents",
  "totalCents",
  "actualCheckInDate",
  "actualCheckOutDate",
  "actualNights",
  "extraNights",
  "unusedNights",
  "finalSubtotalCents",
  "finalGstCents",
  "finalTotalCents",
  "adjustmentCents",
  "cancelledDate",
  "cancellationReason",
  "createdAt",
];

function escapeCsvField(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value !== "number" && /^[=+\-@]/.test(text.trimStart())) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function bookingsToCsv(bookings) {
  const lines = [COLUMNS.join(",")];
  for (const booking of bookings) {
    lines.push(COLUMNS.map((column) => escapeCsvField(booking[column])).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export { COLUMNS, bookingsToCsv, escapeCsvField };
