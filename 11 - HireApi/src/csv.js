// csv.js — CSV export for the HireApi case.
// Day 5 (commit 5 of 5). The shop's accountant wants the hire
// book as a file, not a JSON API. Same split as the rest of
// the case: formatting lives here, the server only turns HTTP
// into a call on it, so escaping is testable without a server.
//
// Escaping follows RFC 4180: a field containing a comma, a
// double quote, or a line break is wrapped in double quotes,
// and a double quote inside a field is doubled. Customer names
// are free text — "Patel, J." has a comma — so an unescaped
// comma would shift every later column and the spreadsheet
// would silently misread the hire. Fields needing none of
// that stay bare, so the common case reads fine in an editor.
// Rows end CRLF, as RFC 4180 specifies, with a trailing CRLF
// so line-by-line tools see the last row.
//
// A field starting with =, +, - or @ is prefixed with an
// apostrophe: spreadsheets treat a leading = (and friends) as
// a formula, so a customer name typed as "=1+1" would be
// evaluated when the accountant opens the file.
//
// Amounts stay integer cents exactly as stored — the export
// never re-prices a hire, and cents cannot pick up float
// rounding in a spreadsheet sum. The late-return settlement
// columns are blank until a booking is returned, because
// those figures do not exist before then; blank is not zero,
// and a sum over the column should not invent a refund.
// Rows keep the list order (soonest pickup first) because the
// server passes the filtered list straight in.

const COLUMNS = [
  'id',
  'customerName',
  'equipmentName',
  'quantity',
  'startDate',
  'endDate',
  'status',
  'hireDays',
  'dailyRateCents',
  'hireSubtotalCents',
  'gstCents',
  'hireTotalCents',
  'depositTotalCents',
  'amountDueAtPickupCents',
  'returnedDate',
  'lateDays',
  'lateFeeTotalCents',
  'depositRefundCents',
  'balanceOwedCents',
  'createdAt',
  'updatedAt',
];

function escapeCsvField(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text.trimStart())) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function bookingsToCsv(bookings) {
  const lines = [COLUMNS.join(',')];
  for (const booking of bookings) {
    lines.push(COLUMNS.map((column) => escapeCsvField(booking[column])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export { COLUMNS, escapeCsvField, bookingsToCsv };
