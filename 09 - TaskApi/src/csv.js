// csv.js — CSV export for the TaskApi case.
// The trader's accountant (or a spreadsheet) wants the week's
// jobs as a file, not a JSON API. Same split as the rest of the
// case: the formatting lives here, the server only turns HTTP
// into a call on it, so the escaping can be tested without
// starting a server.
//
// Escaping follows RFC 4180: a field that contains a comma, a
// double quote, or a line break is wrapped in double quotes, and
// a double quote inside a field is doubled. A job title is free
// text — "Rewire kitchen, incl. oven circuit" has a comma, and
// a quoted note has quotes — so escaping is not optional: an
// unescaped comma would shift every later column in that row
// and the spreadsheet would silently misread the job. Fields
// that need none of that are left bare, so the common case stays
// readable in a text editor. A null due date (no deadline)
// exports as an empty field, not the word "null".
// Rows come out in the same read order as GET /tasks (due date
// ascending, no deadline last, then priority high first, then
// id), because the server passes store.list() straight in.
// The file ends with a trailing newline, so it is a well-formed
// text file and tools that read it line by line see the last row.

const COLUMNS = [
  'id',
  'title',
  'dueDate',
  'priority',
  'status',
  'overdue',
  'daysOverdue',
  'createdAt',
  'updatedAt',
];

function escapeCsvField(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && (/^[\t\r]/.test(text) || /^[=+\-@]/.test(text.trimStart()))) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function tasksToCsv(tasks) {
  const lines = [COLUMNS.join(',')];
  for (const task of tasks) {
    lines.push(COLUMNS.map((column) => escapeCsvField(task[column])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export { COLUMNS, escapeCsvField, tasksToCsv };
