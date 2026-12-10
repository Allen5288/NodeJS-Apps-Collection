// validate.js — validation at the boundary for the QuoteApi case.
// Why a separate module: the server's job is HTTP, not knowing
// what a valid quote looks like. Every check lives here, so the
// routes stay short and the rules can be tested without starting
// a server. The rule is strict: a body with a field the API does
// not know is a 422, not a silent ignore — silently dropping a
// field the client thought it sent (say, a line item's price)
// is how a customer gets quoted the wrong amount.
// The validator returns an array of detail strings; empty means
// valid. The server returns those details in the 422 body, so
// the client can fix the request instead of guessing what was
// wrong.

const QUOTE_FIELDS = ['customerName', 'jobDescription', 'lineItems', 'expiryDate'];
// Every status a read can report. `expired` is in the list
// because GET /quotes?status=expired must work — but it is a
// read-time status (derived from the expiry date, see
// src/transitions.js), never one a client can create or set:
// POST always creates `draft`, and PATCH only accepts
// `accepted` or `declined` (SETTABLE_STATUSES below).
const STATUSES = ['draft', 'accepted', 'declined', 'expired'];

// Today as a UTC calendar date, YYYY-MM-DD. All date comparisons
// in this case are calendar dates, never instants: a quote
// expiring "today" is already too late to accept, and comparing
// instants would make the answer depend on the time of day the
// request arrived. `today` is an optional override so the tests
// can pin a date instead of depending on the real calendar.
function todayString(today = new Date()) {
  return today.toISOString().slice(0, 10);
}

function isPlainObject(body) {
  return body !== null && typeof body === 'object' && !Array.isArray(body);
}

function unknownFields(body, allowed) {
  return Object.keys(body).filter((field) => !allowed.includes(field));
}

// An expiry date must be a real calendar date in YYYY-MM-DD form.
// "2026-02-30" matches the shape but is not a date, and
// "next week" is not a date at all — both are caller mistakes
// worth a 422, not dates to store and discover later when the
// customer asks why the quote has no expiry.
function isValidDate(value) {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// The expiry must be strictly after today: a quote expiring
// today is already unusable, and one expiring in the past was
// never usable. Plain string comparison works because validated
// YYYY-MM-DD dates sort chronologically.
function isFutureDate(value, today = todayString()) {
  return isValidDate(value) && value > today;
}

// One line item: { description, qty, unitPriceCents }.
// - description: a string that is not blank once trimmed — a
//   line with no description is a price the customer cannot
//   understand, so it is rejected rather than stored blank.
// - qty: a positive integer — zero or a fraction of a tap washer
//   is not a quantity the plumber can quote.
// - unitPriceCents: a non-negative integer in cents — zero is
//   allowed (a free call-out, or a part supplied by the
//   customer), but a negative price or a float is not.
function validateLineItem(item, index) {
  const details = [];
  const label = `lineItems[${index}]`;
  if (!isPlainObject(item)) return [`${label} must be an object`];
  for (const field of unknownFields(item, ['description', 'qty', 'unitPriceCents'])) {
    details.push(`${label} has unknown field: ${field}`);
  }
  if (typeof item.description !== 'string' || item.description.trim() === '') {
    details.push(`${label}.description must be a non-empty string`);
  }
  if (!Number.isInteger(item.qty) || item.qty <= 0) {
    details.push(`${label}.qty must be a positive integer`);
  }
  if (!Number.isInteger(item.unitPriceCents) || item.unitPriceCents < 0) {
    details.push(`${label}.unitPriceCents must be a non-negative integer (cents)`);
  }
  return details;
}

// POST /quotes body:
// { customerName, jobDescription, lineItems, expiryDate }.
// - customerName: a string that is not blank once trimmed (the
//   store keeps the trimmed name, so "  Smith  " and "Smith"
//   are the same customer).
// - jobDescription: a string that is not blank once trimmed —
//   the quote has to say what work it covers, or the customer
//   cannot accept it with confidence.
// - lineItems: a non-empty array — a quote with no priced lines
//   is a quote for $0, which is a mistake, not a quote.
// - expiryDate: required, a real YYYY-MM-DD date strictly in
//   the future — a quote that has already expired at creation
//   is a quote that can never be accepted.
function validateNewQuote(body, today = todayString()) {
  const details = [];
  if (!isPlainObject(body)) return ['body must be a JSON object'];
  for (const field of unknownFields(body, QUOTE_FIELDS)) {
    details.push(`unknown field: ${field}`);
  }
  if (typeof body.customerName !== 'string' || body.customerName.trim() === '') {
    details.push('customerName must be a non-empty string');
  }
  if (typeof body.jobDescription !== 'string' || body.jobDescription.trim() === '') {
    details.push('jobDescription must be a non-empty string');
  }
  if (!Array.isArray(body.lineItems) || body.lineItems.length === 0) {
    details.push('lineItems must be a non-empty array');
  } else {
    body.lineItems.forEach((item, index) => {
      details.push(...validateLineItem(item, index));
    });
  }
  if (body.expiryDate === undefined) {
    details.push('expiryDate is required');
  } else if (!isValidDate(body.expiryDate)) {
    details.push('expiryDate must be a valid date in YYYY-MM-DD format');
  } else if (!isFutureDate(body.expiryDate, today)) {
    details.push('expiryDate must be in the future');
  }
  return details;
}

// The only statuses PATCH /quotes/:id may set. `draft` is not
// settable — a quote is born draft and never goes back — and
// `expired` is not settable either: expiry is derived from the
// expiry date (src/transitions.js), not something the plumber
// types in. So the only legal PATCH body is exactly
// { status: "accepted" } or { status: "declined" }, and anything
// else — a missing status, an extra field, a status the machine
// does not allow as a target — is a 422.
const SETTABLE_STATUSES = ['accepted', 'declined'];

function validateStatusChange(body) {
  const details = [];
  if (!isPlainObject(body)) return ['body must be a JSON object'];
  for (const field of unknownFields(body, ['status'])) {
    details.push(`unknown field: ${field}`);
  }
  if (body.status === undefined) {
    details.push('status is required');
  } else if (!SETTABLE_STATUSES.includes(body.status)) {
    details.push(`status must be one of: ${SETTABLE_STATUSES.join(', ')}`);
  }
  return details;
}

// Exported so the server can validate the GET /quotes query
// filter against the same list — one source of truth, so a
// status the validator accepts is never one the filter rejects.
export { validateNewQuote, validateStatusChange, isValidDate, isFutureDate, todayString, STATUSES, SETTABLE_STATUSES };
