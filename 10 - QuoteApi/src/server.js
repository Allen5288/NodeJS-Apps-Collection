// server.js — QuoteApi: quotes for a Sydney sole-trader plumber.
// Node's built-in http module only (no framework), so the routing
// is visible: one handler, one switch on method + path. Same shape
// as the TaskApi case.
// Day 1 (commit 1 of 5): create/list/get + GST totals. Quotes live
// in data/quotes.json via store.js, so a restart no longer wipes
// the quote book. The server never touches the file directly —
// every mutation goes through the store, which saves on every
// change. Validation lives in src/validate.js; a bad body is a
// 422 with a details array naming every problem. Totals live in
// src/totals.js: subtotal, GST 10% and total, all in integer cents.
// Every error uses the one public shape (code, message,
// correlationId, details) from the BookingApi case, so a client
// can log the correlationId and the plumber can find the request
// in the log. POST /quotes needs the API key in the `x-api-key`
// header (src/auth.js, QUOTE_API_KEY); reads stay public.
// Day 2 (commit 2 of 5): accept/decline + expiry. PATCH
// /quotes/:id moves a quote `draft` -> `accepted` or `declined`
// through the state machine in src/transitions.js — an illegal
// move is a 409, not a silent overwrite. Reads report a draft
// past its expiry date as `expired` (same module), and the server
// runs the expiry sweep once at startup so the stored file
// matches what reads already say. The summary endpoint is day 4,
// CSV export is day 5.
// Day 3 (commit 3 of 5): list filters + line-item breakdown.
// GET /quotes takes `?customerName=` (case-insensitive substring)
// and `?expiringBefore=` (a YYYY-MM-DD date; quotes expiring
// strictly before it), alongside the existing `?status=` — all
// three combine, and a bad filter value is a 400 naming what is
// wrong, the same as a bad status on day 1. Every quote in a
// response now carries a per-line `lineTotalCents` on each line
// item (derived in the store, never stored), so the customer can
// see what each line costs.
// Day 4 (commit 4 of 5): GET /summary + write rate limiting.
// /summary is the book at a glance — counts and value by
// (effective) status, the open pipeline, and live drafts
// expiring within 7 days — aggregated in src/summary.js. It is
// a read, so it stays public like the list it summarises.
// Writes are rate-limited per client IP (src/rateLimit.js,
// fixed window, default 60/minute, QUOTE_RATE_LIMIT_MAX /
// QUOTE_RATE_LIMIT_WINDOW_MS to tune, 0 to disable): each write
// fsyncs the book to disk and is a guess at the API key, so
// the limit is checked before auth, and over the limit is a
// 429 RATE_LIMITED with a Retry-After header. Reads are not
// limited.
// Day 5 (commit 5 of 5): GET /export.csv + gateway mount, case
// finished. The export is the quote book as a CSV file for the
// plumber's accountant (src/csv.js: RFC 4180, formula guard,
// integer cents), taking exactly the same filters — and returning
// exactly the same 400s — as GET /quotes, via the shared
// parseListFilters below, so the file can never quietly leave
// quotes out. QuoteApi is also mounted in the showcase-backend
// gateway at /quotes/* with seeded demo quotes.

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { validateNewQuote, validateStatusChange, isValidDate, STATUSES } from './validate.js';
import { apiKeyFromEnv, isValidKey } from './auth.js';
import { FixedWindowRateLimiter, rateLimiterFromEnv } from './rateLimit.js';
import { quotesToCsv } from './csv.js';

const DATA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'quotes.json');

function createServer(store = new Store(DATA_FILE), options = {}) {
  // The key can be injected (the tests pass a known key) or read
  // from the environment; when neither is set, auth.js supplies
  // the documented dev default.
  const apiKey = options.apiKey || apiKeyFromEnv();
  // Rate limiting is injectable the same way the key is: tests
  // pass a small { max, windowMs } (or a ready limiter), pass
  // `false` to disable it, and production leaves it unset so
  // the environment decides (src/rateLimit.js). The existing
  // test suites make far fewer than the default 60 writes a
  // minute, so they run against the real default unchanged.
  const rateLimiter = options.rateLimit === false
    ? null
    : options.rateLimit instanceof FixedWindowRateLimiter
      ? options.rateLimit
      : options.rateLimit
        ? new FixedWindowRateLimiter(options.rateLimit)
        : rateLimiterFromEnv();
  const server = http.createServer((req, res) => {
    const correlationId = randomUUID();
    const url = new URL(req.url, `http://${req.headers.host}`);
    console.log(`${req.method} ${url.pathname} [${correlationId}]`);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    const sendError = (status, code, message, details, headers) => {
      const body = { code, message, correlationId };
      if (details) body.details = details;
      send(status, body, headers);
    };
    const sendCsv = (csv) => {
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="quotes.csv"',
      });
      res.end(csv);
    };
    // One filter validation for the list and the CSV export:
    // returns the filters, or null after sending the 400. Sharing
    // it is the point — an export that validated differently
    // could silently leave quotes out of the accountant's file.
    const parseListFilters = () => {
      const status = url.searchParams.get('status') ?? undefined;
      if (status !== undefined && !STATUSES.includes(status)) {
        sendError(
          400,
          'VALIDATION_ERROR',
          `invalid status: ${status} (must be one of: ${STATUSES.join(', ')})`,
        );
        return null;
      }
      const customerName = url.searchParams.get('customerName') ?? undefined;
      if (customerName !== undefined && customerName.trim() === '') {
        sendError(
          400,
          'VALIDATION_ERROR',
          'invalid customerName: must be a non-empty string',
        );
        return null;
      }
      const expiringBefore = url.searchParams.get('expiringBefore') ?? undefined;
      if (expiringBefore !== undefined && !isValidDate(expiringBefore)) {
        sendError(
          400,
          'VALIDATION_ERROR',
          `invalid expiringBefore: ${expiringBefore} (must be a valid date in YYYY-MM-DD format)`,
        );
        return null;
      }
      return { status, customerName, expiringBefore };
    };
    const readBody = () =>
      new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > 1e6) req.destroy(); // cap body size
        });
        req.on('end', () => {
          if (!raw) return resolve({});
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new Error('invalid-json'));
          }
        });
      });

    // Writes need the key in the `x-api-key` header. A missing or
    // wrong key is 401, and the check runs before the body is read —
    // there is no point parsing a request that is not authorised.
    // Reads never call this, so they stay public.
    const requireAuth = () => {
      if (!isValidKey(req.headers['x-api-key'], apiKey)) {
        sendError(401, 'UNAUTHORIZED', 'missing or invalid API key (x-api-key header)');
        return false;
      }
      return true;
    };

    // Writes are rate-limited per client IP, checked before
    // auth: a write with a wrong key still costs a key check
    // (and, if it got through, a disk fsync), and limiting only
    // authorised writes would leave key guessing unlimited.
    // Every write attempt counts, authorised or not. Over the
    // limit is a 429 in the usual error shape, with Retry-After
    // (whole seconds until the window resets) so a well-behaved
    // client backs off instead of hammering. The client address
    // is the socket address only — X-Forwarded-For is not
    // trusted, because any client can send it (see
    // src/rateLimit.js). Reads never call this.
    const checkWriteRateLimit = () => {
      if (!rateLimiter) return true;
      const clientIp = req.socket.remoteAddress || 'unknown';
      const result = rateLimiter.check(clientIp);
      if (result.allowed) return true;
      sendError(
        429,
        'RATE_LIMITED',
        `too many write requests — retry in ${result.retryAfterSeconds} second(s)`,
        undefined,
        { 'Retry-After': String(result.retryAfterSeconds) },
      );
      return false;
    };

    try {
      // GET /health — the liveness check.
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(200, { status: 'ok' });
      }

      // GET /summary — the book at a glance: counts and total
      // value (totalCents, GST included) by effective status,
      // the open pipeline (live drafts), the accepted total,
      // and the chase list of live drafts expiring within the
      // next 7 days. A past-due draft counts as expired here
      // exactly as it reads in the list, so the summary and the
      // list can never disagree. A read, so no API key — it
      // summarises the same book GET /quotes already shows.
      if (req.method === 'GET' && url.pathname === '/summary') {
        return send(200, store.summary());
      }

      // GET /quotes — the quote book, soonest expiry first.
      // ?status= filters by exact (effective) status (draft,
      // accepted, declined, expired). ?customerName= filters by
      // case-insensitive substring of the customer name, so
      // "smi" finds "Smith". ?expiringBefore= takes a YYYY-MM-DD
      // date and lists only quotes expiring strictly before it.
      // The filters combine: ?status=draft&customerName=smi
      // lists Smith's live drafts. An invalid filter value is a
      // 400 naming the bad value and what is allowed, so the
      // client can fix the query instead of getting a silently
      // empty list. A draft past its expiry date reads as
      // `expired` here, so ?status=draft never lists a dead quote.
      if (req.method === 'GET' && url.pathname === '/quotes') {
        const filters = parseListFilters();
        if (!filters) return;
        return send(200, store.list(filters));
      }

      // GET /export.csv — the quote book as a CSV file, same
      // filters and same 400s as GET /quotes (parseListFilters),
      // same order (soonest expiry first), effective status (a
      // past-due draft exports as `expired`). A public read like
      // the list it exports; amounts stay in integer cents.
      if (req.method === 'GET' && url.pathname === '/export.csv') {
        const filters = parseListFilters();
        if (!filters) return;
        return sendCsv(quotesToCsv(store.list(filters)));
      }

      // GET /quotes/:id — one quote, or 404 when the id is unknown.
      // A draft past its expiry date reads as `expired`. Each
      // line item carries its lineTotalCents in the response.
      const getMatch = req.method === 'GET' && url.pathname.match(/^\/quotes\/(\d+)$/);
      if (getMatch) {
        const quote = store.get(Number(getMatch[1]));
        if (!quote) return sendError(404, 'NOT_FOUND', 'quote not found');
        return send(200, quote);
      }

      // POST /quotes — create a quote. Body: { customerName,
      // jobDescription, lineItems, expiryDate }. The server
      // computes subtotal, GST 10% and total (src/totals.js) and
      // stores them on the quote; the status is always "draft".
      // A body that fails validation is a 422 with a details
      // array, so the client can fix the request instead of
      // guessing what was wrong. A write, so the rate limit and
      // then the API key are checked before the body is read.
      if (req.method === 'POST' && url.pathname === '/quotes') {
        if (!checkWriteRateLimit()) return;
        if (!requireAuth()) return;
        return readBody()
          .then((body) => {
            const details = validateNewQuote(body);
            if (details.length > 0) {
              return sendError(422, 'VALIDATION_ERROR', 'validation failed', details);
            }
            try {
              return send(201, store.add({
                customerName: body.customerName,
                jobDescription: body.jobDescription,
                lineItems: body.lineItems,
                expiryDate: body.expiryDate,
              }));
            } catch (err) {
              return sendError(500, 'INTERNAL_ERROR', err.message);
            }
          })
          .catch(() => sendError(400, 'INVALID_JSON', 'body must be valid JSON'));
      }

      // PATCH /quotes/:id — accept or decline a quote. Body:
      // exactly { status: "accepted" } or { status: "declined" }.
      // The state machine (src/transitions.js) only allows
      // draft -> accepted and draft -> declined: a second move,
      // or a move on a quote that has already expired, is a 409
      // with code INVALID_TRANSITION, naming the from and to
      // statuses so the client can see why. A write, so the rate
      // limit and then the API key are checked before the body
      // is read. The totals never change here: accepting a
      // quote does not
      // re-price it.
      const patchMatch = req.method === 'PATCH' && url.pathname.match(/^\/quotes\/(\d+)$/);
      if (patchMatch) {
        if (!checkWriteRateLimit()) return;
        if (!requireAuth()) return;
        const id = Number(patchMatch[1]);
        return readBody()
          .then((body) => {
            const details = validateStatusChange(body);
            if (details.length > 0) {
              return sendError(422, 'VALIDATION_ERROR', 'validation failed', details);
            }
            try {
              const quote = store.updateStatus(id, body.status);
              if (!quote) return sendError(404, 'NOT_FOUND', 'quote not found');
              return send(200, quote);
            } catch (err) {
              if (err.code === 'INVALID_TRANSITION') {
                return sendError(409, 'INVALID_TRANSITION', err.message);
              }
              return sendError(500, 'INTERNAL_ERROR', err.message);
            }
          })
          .catch(() => sendError(400, 'INVALID_JSON', 'body must be valid JSON'));
      }

      return sendError(404, 'NOT_FOUND', 'route not found');
    } catch (err) {
      console.error(`[${correlationId}]`, err);
      return sendError(500, 'INTERNAL_ERROR', 'something went wrong');
    }
  });
  return server;
}

// ESM has no require.main: run the server only when this file is
// the entry point (not when the tests import createServer).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3002);
  const store = new Store(DATA_FILE);
  // Expiry job, once at startup: persist `expired` for drafts
  // whose date has passed. Reads already report them as expired,
  // so this changes no answer — it makes the stored file match.
  // There is no background timer: a single-process quote book
  // for one plumber does not need one, and a scheduler would call
  // store.sweepExpired() on a timer instead.
  const swept = store.sweepExpired();
  if (swept.expiredCount > 0) {
    console.log(`QuoteApi: marked ${swept.expiredCount} expired quote(s) on startup`);
  }
  const server = createServer(store);
  server.listen(port, () => {
    console.log(`QuoteApi listening on http://localhost:${port}`);
  });
}

export { createServer };
