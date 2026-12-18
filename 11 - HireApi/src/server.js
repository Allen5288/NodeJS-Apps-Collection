// server.js — HireApi: equipment hire bookings for a Sydney
// tool hire shop. Node's built-in http module only (no
// framework), so the routing is visible: one handler, one switch
// on method + path. Same shape as the QuoteApi case.
// Day 5 (commit 5 of 5): GET /export.csv for the accountant
// (same filters as the list), per-IP write rate limiting
// (src/rateLimit.js, 429 + Retry-After), and mounting in the
// showcase gateway at /hire/* — case finished.
// Day 3 (commit 3 of 5): return/cancel moves with a
// late-return fee settled against the deposit.
// Day 4 (commit 4 of 5): list filters (customer, equipment,
// out-on date) and GET /summary for the counter — equipment
// out today, deposits held, hires due back this week, overdue.
// Day 2 (commit 2 of 5): availability — fleet counts in
// src/availability.js stop double-booking beyond what the shop
// owns; GET /availability advises, POST enforces with a 409.
// Day 1: create/list/get hire bookings. A
// booking prices itself at creation (src/pricing.js: hire days
// counting pickup and return, GST 10% on the hire charge only,
// deposit held separately, one amount due at pickup) and lives
// in data/hire-bookings.json via store.js, so a restart no
// longer wipes the hire book. Validation lives in
// src/validate.js; a bad body is a 422 with a details array
// naming every problem. Every error uses the one public shape
// (code, message, correlationId, details), so a client can log
// the correlationId and the shop can find the request in the
// log. POST /hire-bookings needs the API key in the `x-api-key`
// header (src/auth.js, HIRE_API_KEY); reads stay public.

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { validateNewBooking, validateReturn, validateCancel, STATUSES, isValidDate, todayString } from './validate.js';
import { FLEET, availability, fleetEntry } from './availability.js';
import { apiKeyFromEnv, isValidKey } from './auth.js';
import { FixedWindowRateLimiter, rateLimiterFromEnv } from './rateLimit.js';
import { bookingsToCsv } from './csv.js';

const DATA_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'data',
  'hire-bookings.json',
);

function createServer(store = new Store(DATA_FILE), options = {}) {
  const apiKey = options.apiKey || apiKeyFromEnv();
  // Injectable today so a late return is testable even though
  // creation forbids past start dates.
  const today = () => options.today || todayString();
  // Rate limiting is injectable the same way the key is: tests
  // pass a small { max, windowMs } (or a ready limiter) and an
  // options.now clock, pass `false` to disable it, and
  // production leaves it unset so the environment decides
  // (src/rateLimit.js). The earlier suites make far fewer than
  // the default 60 writes a minute, so they run unchanged.
  const rateLimiter = options.rateLimit === false
    ? null
    : options.rateLimit instanceof FixedWindowRateLimiter
      ? options.rateLimit
      : options.rateLimit
        ? new FixedWindowRateLimiter(options.rateLimit)
        : rateLimiterFromEnv();
  const nowMs = () => (options.now ? options.now() : Date.now());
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
        'Content-Disposition': 'attachment; filename="hire-bookings.csv"',
      });
      res.end(csv);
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

    // Writes need the key in the `x-api-key` header, checked
    // before the body is read: there is no point parsing a
    // request that is not authorised. Reads never call this.
    const requireAuth = () => {
      if (!isValidKey(req.headers['x-api-key'], apiKey)) {
        sendError(401, 'UNAUTHORIZED', 'missing or invalid API key (x-api-key header)');
        return false;
      }
      return true;
    };

    // Writes are rate-limited per client IP, checked before
    // auth: a write with a wrong key still costs a key check
    // (and, if it got through, a disk fsync), and limiting
    // only authorised writes would leave key guessing
    // unlimited. Every write attempt counts. Over the limit
    // is a 429 in the usual error shape, with Retry-After
    // (whole seconds until the window resets). The client
    // address is the socket address only — X-Forwarded-For
    // is not trusted, because any client can send it (see
    // src/rateLimit.js). Reads never call this.
    const checkWriteRateLimit = () => {
      if (!rateLimiter) return true;
      const clientIp = req.socket.remoteAddress || 'unknown';
      const result = rateLimiter.check(clientIp, nowMs());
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
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(200, { status: 'ok' });
      }

// GET /hire-bookings — the hire book, soonest pickup
      // first. Filters combine: ?status= exact status,
      // ?customer= and ?equipment= case-insensitive substrings
      // (the counter types part of a name), ?outOn=YYYY-MM-DD
      // hires covering that date. An invalid status or date is
      // a 400 naming what is allowed, so the client can fix
      // the query instead of getting a silently empty list
      // that looks like an empty yard. Day 5: the parsing
      // lives in filteredBookings() so GET /export.csv reuses
      // exactly the same filters and the same 400s — the file
      // the accountant gets can never disagree with the list
      // the counter saw. Returns null after sending the 400.
      const filteredBookings = () => {
        const status = url.searchParams.get('status') ?? undefined;
        if (status !== undefined && !STATUSES.includes(status)) {
          sendError(
            400,
            'VALIDATION_ERROR',
            `invalid status: ${status} (must be one of: ${STATUSES.join(', ')})`,
          );
          return null;
        }
        const outOn = url.searchParams.get('outOn') ?? undefined;
        if (outOn !== undefined && !isValidDate(outOn)) {
          sendError(400, 'VALIDATION_ERROR', `invalid outOn: ${outOn} (must be a valid YYYY-MM-DD date)`);
          return null;
        }
        const customer = (url.searchParams.get('customer') ?? '').trim().toLowerCase();
        const equipment = (url.searchParams.get('equipment') ?? '').trim().toLowerCase();
        return store.list({ status }).filter((b) =>
          (!customer || b.customerName.toLowerCase().includes(customer)) &&
          (!equipment || b.equipmentName.toLowerCase().includes(equipment)) &&
          (!outOn || (b.startDate <= outOn && outOn <= b.endDate)));
      };
      if (req.method === 'GET' && url.pathname === '/hire-bookings') {
        const rows = filteredBookings();
        if (!rows) return;
        return send(200, rows);
      }

      // GET /export.csv — the hire book as a CSV file for the
      // accountant: same filters, same 400s, same order as
      // the list, amounts in integer cents as stored. A
      // public read like the list it exports.
      if (req.method === 'GET' && url.pathname === '/export.csv') {
        const rows = filteredBookings();
        if (!rows) return;
        return sendCsv(bookingsToCsv(rows));
      }

      // GET /summary — the counter at a glance, computed from
      // booked hires only (returned/cancelled hold nothing):
      // units out today, deposits still held, hires due back
      // in the next seven days including today, and overdue
      // hires still out past their end date.
      if (req.method === 'GET' && url.pathname === '/summary') {
        const day = today();
        const weekEnd = new Date(`${day}T00:00:00Z`);
        weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);
        const weekEndStr = weekEnd.toISOString().slice(0, 10);
        const booked = store.list({ status: 'booked' });
        const brief = (b) => ({
          id: b.id, customerName: b.customerName,
          equipmentName: b.equipmentName, quantity: b.quantity,
          startDate: b.startDate, endDate: b.endDate,
        });
        const dueBack = booked.filter((b) => b.endDate >= day && b.endDate <= weekEndStr);
        const overdue = booked.filter((b) => b.endDate < day);
        return send(200, {
          date: day,
          equipmentOut: booked
            .filter((b) => b.startDate <= day && day <= b.endDate)
            .reduce((sum, b) => sum + b.quantity, 0),
          depositsHeldCents: booked.reduce((sum, b) => sum + b.depositTotalCents, 0),
          hiresDueBackThisWeek: dueBack.length,
          dueBack: dueBack.map(brief),
          overdueHires: overdue.length,
          overdue: overdue.map(brief),
        });
      }

      // GET /availability?equipmentName=&startDate=&endDate= —
      // what can still go out on every day of that window. The
      // counter checks before promising; POST checks again, so
      // this answer is advice, not a reservation.
      if (req.method === 'GET' && url.pathname === '/availability') {
        const equipmentName = url.searchParams.get('equipmentName') ?? '';
        const startDate = url.searchParams.get('startDate') ?? '';
        const endDate = url.searchParams.get('endDate') ?? '';
        if (!isValidDate(startDate) || !isValidDate(endDate) || endDate < startDate) {
          return sendError(400, 'VALIDATION_ERROR', 'startDate and endDate must be valid YYYY-MM-DD dates, endDate on or after startDate');
        }
        const result = availability(store.list({}), equipmentName, startDate, endDate);
        if (!result) {
          return sendError(404, 'NOT_FOUND', `unknown equipment: ${equipmentName} (fleet: ${FLEET.map((e) => e.equipmentName).join(', ')})`);
        }
        return send(200, { ...result, startDate, endDate });
      }

      const getMatch =
        req.method === 'GET' && url.pathname.match(/^\/hire-bookings\/(\d+)$/);
      if (getMatch) {
        const booking = store.get(Number(getMatch[1]));
        if (!booking) return sendError(404, 'NOT_FOUND', 'hire booking not found');
        return send(200, booking);
      }

      // POST /hire-bookings — book equipment out. The server
      // computes hire days, GST, deposit total and the amount
      // due at pickup; the status is always "booked".
      if (req.method === 'POST' && url.pathname === '/hire-bookings') {
        if (!checkWriteRateLimit()) return;
        if (!requireAuth()) return;
        return readBody()
          .then((body) => {
            const details = validateNewBooking(body, today());
            if (details.length > 0) {
              return sendError(422, 'VALIDATION_ERROR', 'validation failed', details);
            }
            // Day 2: the fleet is finite. Unknown equipment is a
            // 422 naming the catalogue; a known tool with none
            // free on the tightest day is a 409 with the numbers,
            // so the counter can offer different dates instead
            // of guessing. Catalogue spelling is stored.
            const entry = fleetEntry(body.equipmentName);
            if (!entry) {
              return sendError(422, 'VALIDATION_ERROR', 'validation failed', [
                `equipmentName must be one the shop owns: ${FLEET.map((e) => e.equipmentName).join(', ')}`,
              ]);
            }
            const check = availability(store.list({}), entry.equipmentName, body.startDate, body.endDate);
            if (body.quantity > check.available) {
              return sendError(409, 'NOT_AVAILABLE',
                `only ${check.available} x ${entry.equipmentName} available ${body.startDate} to ${body.endDate} (tightest day ${check.peakDate}: ${check.peakBooked} of ${check.owned} booked)`,
                [check]);
            }
            try {
              return send(201, store.add({ ...body, equipmentName: entry.equipmentName }));
            } catch (err) {
              return sendError(500, 'INTERNAL_ERROR', err.message);
            }
          })
          .catch(() => sendError(400, 'INVALID_JSON', 'body must be valid JSON'));
      }

      // POST /hire-bookings/:id/return and .../cancel — day 3
      // moves. API key required like every write. Optional
      // returnedDate/cancelledDate defaults to today; a late
      // return prices the fee and the deposit settlement onto
      // the booking. A booking that already moved is a 409,
      // so a double-click at the counter cannot refund twice.
      const moveMatch = req.method === 'POST' &&
        url.pathname.match(/^\/hire-bookings\/(\d+)\/(return|cancel)$/);
      if (moveMatch) {
        if (!checkWriteRateLimit()) return;
        if (!requireAuth()) return;
        const id = Number(moveMatch[1]);
        const action = moveMatch[2];
        return readBody().then((body) => {
          const existing = store.get(id);
          if (!existing) return sendError(404, 'NOT_FOUND', 'hire booking not found');
          const details = action === 'return'
            ? validateReturn(body, existing, today())
            : validateCancel(body, today());
          if (details.length > 0) return sendError(422, 'VALIDATION_ERROR', 'validation failed', details);
          try {
            const result = action === 'return'
              ? store.returnBooking(id, body.returnedDate || today())
              : store.cancelBooking(id, body.cancelledDate || today());
            if (result.error === 'invalid-state') {
              return sendError(409, 'INVALID_STATE', `booking is already ${result.status}`);
            }
            if (result.error) return sendError(404, 'NOT_FOUND', 'hire booking not found');
            return send(200, result.booking);
          } catch (err) { return sendError(500, 'INTERNAL_ERROR', err.message); }
        }).catch(() => sendError(400, 'INVALID_JSON', 'body must be valid JSON'));
      }

      return sendError(404, 'NOT_FOUND', 'route not found');
    } catch (err) {
      console.error(`[${correlationId}]`, err);
      return sendError(500, 'INTERNAL_ERROR', 'something went wrong');
    }
  });
  return server;
}

// ESM has no require.main: run the server only when this file
// is the entry point (not when the tests import createServer).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3003);
  const server = createServer(new Store(DATA_FILE));
  server.listen(port, () => {
    console.log(`HireApi listening on http://localhost:${port}`);
  });
}

export { createServer };
