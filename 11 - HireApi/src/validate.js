// validate.js — validation at the boundary for the HireApi case.
// The server's job is HTTP, not knowing what a valid hire booking
// looks like. Every check lives here so the routes stay short and
// the rules can be tested without starting a server. A body with
// a field the API does not know is a 422, not a silent ignore —
// silently dropping a field the client thought it sent (say, the
// deposit) is how a tool leaves the shop unsecured.
// The validator returns an array of detail strings; empty means
// valid. The server returns those details in the 422 body.

const BOOKING_FIELDS = [
  'customerName',
  'equipmentName',
  'quantity',
  'startDate',
  'endDate',
  'dailyRateCents',
  'depositCents',
];
// Day 1 creates every booking as `booked`. The list is defined
// here so GET /hire-bookings?status= validates against the same
// names the store writes; later days add the return/cancel moves.
const STATUSES = ['booked'];
const MAX_HIRE_DAYS = 90;
const MAX_QUANTITY = 100;

function todayString(today = new Date()) {
  return today.toISOString().slice(0, 10);
}

function isPlainObject(body) {
  return body !== null && typeof body === 'object' && !Array.isArray(body);
}

function unknownFields(body, allowed) {
  return Object.keys(body).filter((field) => !allowed.includes(field));
}

// A hire date must be a real calendar date in YYYY-MM-DD form.
// "2026-02-30" matches the shape but is not a date, and a tool
// cannot be booked out on a day that does not exist.
function isValidDate(value) {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function daysBetween(startDate, endDate) {
  return Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000) + 1;
}

// POST /hire-bookings body: { customerName, equipmentName,
// quantity, startDate, endDate, dailyRateCents, depositCents }.
// - customerName / equipmentName: non-empty once trimmed, so the
//   book always says who has what.
// - quantity: a positive integer, capped so a typo cannot book
//   the whole yard.
// - startDate: today or later — a hire cannot start in the past.
//   Same-day pickup is allowed; the counter takes walk-ins.
// - endDate: on or after startDate, and the whole hire is at
//   most 90 days, so a swapped year cannot tie a tool up for a
//   decade. Dates are calendar dates, compared as strings, which
//   sorts correctly for validated YYYY-MM-DD values.
// - dailyRateCents: a positive integer in cents (per unit, per
//   day). Zero would give the tool away, so it is rejected.
// - depositCents: a non-negative integer in cents (per unit).
//   Zero is allowed for a trusted trade account with no deposit.
function validateNewBooking(body, today = todayString()) {
  const details = [];
  if (!isPlainObject(body)) return ['body must be a JSON object'];
  for (const field of unknownFields(body, BOOKING_FIELDS)) {
    details.push(`unknown field: ${field}`);
  }
  if (typeof body.customerName !== 'string' || body.customerName.trim() === '') {
    details.push('customerName must be a non-empty string');
  }
  if (typeof body.equipmentName !== 'string' || body.equipmentName.trim() === '') {
    details.push('equipmentName must be a non-empty string');
  }
  if (!Number.isInteger(body.quantity) || body.quantity <= 0 || body.quantity > MAX_QUANTITY) {
    details.push(`quantity must be an integer between 1 and ${MAX_QUANTITY}`);
  }
  const startOk = isValidDate(body.startDate);
  const endOk = isValidDate(body.endDate);
  if (body.startDate === undefined) {
    details.push('startDate is required');
  } else if (!startOk) {
    details.push('startDate must be a valid date in YYYY-MM-DD format');
  } else if (body.startDate < today) {
    details.push('startDate must not be in the past');
  }
  if (body.endDate === undefined) {
    details.push('endDate is required');
  } else if (!endOk) {
    details.push('endDate must be a valid date in YYYY-MM-DD format');
  } else if (startOk && body.endDate < body.startDate) {
    details.push('endDate must be on or after startDate');
  } else if (startOk && daysBetween(body.startDate, body.endDate) > MAX_HIRE_DAYS) {
    details.push(`hire period must be at most ${MAX_HIRE_DAYS} days`);
  }
  if (!Number.isInteger(body.dailyRateCents) || body.dailyRateCents <= 0) {
    details.push('dailyRateCents must be a positive integer (cents)');
  }
  if (!Number.isInteger(body.depositCents) || body.depositCents < 0) {
    details.push('depositCents must be a non-negative integer (cents)');
  }
  return details;
}

export { STATUSES, MAX_HIRE_DAYS, MAX_QUANTITY, todayString, isValidDate, validateNewBooking };
