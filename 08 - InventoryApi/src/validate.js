// validate.js — validation at the boundary for the InventoryApi case.
// Why a separate module: the server's job is HTTP, not knowing what a
// valid stock line looks like. Every check lives here, so the routes
// stay short and the rules can be tested without starting a server.
// The rule is strict: a body with a field the API does not know is a
// 400, not a silent ignore — silently dropping a field the client
// thought it sent (say, a "reason" for a stock change) is how stock
// changes lose their explanation and the audit trail goes quiet.
// Each validator returns an array of detail strings; empty means valid.
// The server returns those details in the 400 body, so the client can
// fix the request instead of guessing what was wrong.

const ITEM_FIELDS = ['name', 'quantity', 'priceAud'];
const ADJUST_FIELDS = ['delta'];
const WEBHOOK_FIELDS = ['url', 'threshold'];

function isPlainObject(body) {
  return body !== null && typeof body === 'object' && !Array.isArray(body);
}

function unknownFields(body, allowed) {
  return Object.keys(body).filter((field) => !allowed.includes(field));
}

// POST /items body: { name, quantity, priceAud }.
// - name: a string that is not blank once trimmed (the store keeps the
//   trimmed name, so "  Mug  " and "Mug" are the same line).
// - quantity: an integer >= 0. A fractional quantity (1.5 mugs) is a
//   caller mistake, not a stock level.
// - priceAud: a finite number >= 0. Infinity and NaN are numbers in
//   JavaScript but not prices; JSON cannot carry them anyway, so a
//   client sending one has a bug worth a 400.
function validateNewItem(body) {
  const details = [];
  if (!isPlainObject(body)) return ['body must be a JSON object'];
  for (const field of unknownFields(body, ITEM_FIELDS)) {
    details.push(`unknown field: ${field}`);
  }
  if (typeof body.name !== 'string' || body.name.trim() === '') {
    details.push('name must be a non-empty string');
  }
  if (!Number.isInteger(body.quantity) || body.quantity < 0) {
    details.push('quantity must be an integer >= 0');
  }
  if (typeof body.priceAud !== 'number' || !Number.isFinite(body.priceAud) || body.priceAud < 0) {
    details.push('priceAud must be a finite number >= 0');
  }
  return details;
}

// PATCH /items/:id body: { delta } only. The delta can be negative (a
// sale) or positive (a restock) — the store refuses a delta that would
// take stock below zero, so this validator only checks the shape.
function validateAdjust(body) {
  const details = [];
  if (!isPlainObject(body)) return ['body must be a JSON object'];
  for (const field of unknownFields(body, ADJUST_FIELDS)) {
    details.push(`unknown field: ${field}`);
  }
  if (!Number.isInteger(body.delta)) {
    details.push('delta must be an integer');
  }
  return details;
}

// POST /webhooks body: { url, threshold? }.
// - url: a valid http:// or https:// URL. Anything else cannot be
//   POSTed to, so it is rejected now, not discovered when the first
//   low-stock event fires and the delivery fails. An ftp:// URL or
//   a bare hostname is a caller mistake, not a webhook.
// - threshold: optional, defaults to 5 in the route; when given it
//   must be an integer >= 0, the same rule as the ?threshold=
//   query on GET /low-stock.
function validateWebhook(body) {
  const details = [];
  if (!isPlainObject(body)) return ['body must be a JSON object'];
  for (const field of unknownFields(body, WEBHOOK_FIELDS)) {
    details.push(`unknown field: ${field}`);
  }
  if (typeof body.url !== 'string' || body.url.trim() === '') {
    details.push('url must be a non-empty string');
  } else {
    try {
      const parsed = new URL(body.url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        details.push('url must use http:// or https://');
      }
    } catch {
      details.push('url must be a valid URL');
    }
  }
  if (body.threshold !== undefined) {
    if (!Number.isInteger(body.threshold) || body.threshold < 0) {
      details.push('threshold must be an integer >= 0');
    }
  }
  return details;
}

export { validateNewItem, validateAdjust, validateWebhook };
