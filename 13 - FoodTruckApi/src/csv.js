// The day's orders as CSV for the accountant's spreadsheet.
//
// RFC 4180, not "join with commas": a field containing a comma,
// a double quote or a line break is wrapped in double quotes
// with its own quotes doubled, and rows end CRLF. Customer
// names and notes are free text — "Chen, Mia", a note with a
// quote in it, a two-line note — and a naive join would shift
// every column after them, which is exactly the kind of quiet
// corruption that surfaces at tax time.
//
// One row per order, cancelled orders included with their
// status in the row: the export is the complete record of the
// day, and the summary (src/summary.js) is where cancelled
// orders are kept out of the takings. Money is integer cents
// in columns named for it, so the spreadsheet sums exactly
// what the API charged, with no float dollars to round.
//
// Text a customer typed is also spreadsheet-formula guarded: a
// name or note starting with = + - @ (or a tab / carriage
// return before one) gets a leading apostrophe, so opening the
// file cannot run it as a formula. The apostrophe shows in the
// cell; that is the honest price of a safe export.

const COLUMNS = [
  "id",
  "placedAt",
  "customerName",
  "status",
  "items",
  "itemCount",
  "totalCents",
  "gstCents",
  "subtotalExGstCents",
  "notes",
  "cancelReason",
  "collectedAt",
  "cancelledAt",
];

function guardFormula(text) {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

export function csvField(value) {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? guardFormula(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// "2 x Smashed Burger; 1 x Fries" — readable in the sheet, and
// the semicolon keeps it one field without needing quotes
// unless a name itself contains a comma.
function itemsText(order) {
  return (order.items || [])
    .map((line) => `${line.qty} x ${line.name || line.itemId}`)
    .join("; ");
}

export function ordersToCsv(orders) {
  const rows = [...orders]
    .sort((a, b) => a.id - b.id)
    .map((order) =>
      [
        order.id,
        order.placedAt,
        order.customerName,
        order.status,
        itemsText(order),
        order.itemCount,
        order.totalCents,
        order.gstCents,
        order.subtotalExGstCents,
        order.notes,
        order.cancelReason,
        order.collectedAt,
        order.cancelledAt,
      ]
        .map(csvField)
        .join(","),
    );
  return [COLUMNS.join(","), ...rows].join("\r\n") + "\r\n";
}
