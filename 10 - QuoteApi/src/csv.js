// csv.js — CSV export for the QuoteApi case.
// The plumber's accountant (or a spreadsheet) wants the quote
// book as a file, not a JSON API. Same split as the rest of the
// case: the formatting lives here, the server only turns HTTP
// into a call on it, so the escaping can be tested without
// starting a server.
//
// Escaping follows RFC 4180: a field that contains a comma, a
// double quote, or a line break is wrapped in double quotes, and
// a double quote inside a field is doubled. Customer names and
// job descriptions are free text — "Smith, J." has a comma, and
// a quoted note has quotes — so escaping is not optional: an
// unescaped comma would shift every later column in that row
// and the spreadsheet would silently misread the quote. Fields
// that need none of that are left bare, so the common case stays
// readable in a text editor.
//
// A field that starts with =, +, - or @ is prefixed with an
// apostrophe: spreadsheets treat a leading = (and friends) as a
// formula, so a customer name typed as "=1+1" would be evaluated
// when the accountant opens the file. The apostrophe keeps it
// text. Amounts stay integer cents (subtotalCents, gstCents,
// totalCents) exactly as stored — the export never re-prices a
// quote, and cents cannot pick up float rounding in a
// spreadsheet sum. lineItemCount stands in for the line items
// themselves: one row per quote keeps the file summable, and
// the per-line breakdown stays in the JSON response.
//
// Rows come out in the same read order as GET /quotes (expiry
// date ascending, then id), because the server passes
// store.list() straight in — and list() reports the effective
// status, so a past-due draft exports as `expired`, never as
// live work. The file ends with a trailing CRLF, so it is a
// well-formed text file and tools that read it line by line see
// the last row.

const COLUMNS = [
  'id',
  'customerName',
  'jobDescription',
  'status',
  'expiryDate',
  'subtotalCents',
  'gstCents',
  'totalCents',
  'lineItemCount',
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

function quotesToCsv(quotes) {
  const lines = [COLUMNS.join(',')];
  for (const quote of quotes) {
    const row = { ...quote, lineItemCount: quote.lineItems.length };
    lines.push(COLUMNS.map((column) => escapeCsvField(row[column])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export { COLUMNS, escapeCsvField, quotesToCsv };
