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
// src/totals.js: subtotal, GST 10%, total, all in integer cents.
// Every error uses the one public shape (code, message,
// correlationId, details) from the BookingApi case, so a client
// can log the correlationId and the plumber can find the request
// in the log. POST /quotes needs the API key in the `x-api-key`
// header (src/auth.js, QUOTE_API_KEY); reads stay public.

// Day 1 creates quotes as `draft` only — accept/decline is day 2,
// the summary endpoint is day 4, CSV export is day 5.

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { validateNewQuote, STATUSES } from './validate.js';
import { apiKeyFromEnv, isValidKey } from './auth.js';

const DATA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'quotes.json');

function createServer(store = new Store(DATA_FILE), options = {}) {
  // The key can be injected (the tests pass a known key) or read
  // from the environment; when neither is set, auth.js supplies
  // the documented dev default.
  const apiKey = options.apiKey || apiKeyFromEnv();
  const server = http.createServer((req, res) => {
    const correlationId = randomUUID();
    const url = new URL(req.url, `http://${req.headers.host}`);
    console.log(`${req.method} ${url.pathname} [${correlationId}]`);
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const sendError = (status, code, message, details) => {
      const body = { code, message, correlationId };
      if (details) body.details = details;
      send(status, body);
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

    try {
      // GET /health — the liveness check.
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(200, { status: 'ok' });
      }

      // GET /quotes — the quote book, soonest expiry first.
      // ?status= filters by exact status (draft, accepted,
      // declined). An invalid filter value is a 400 naming the
      // bad value and what is allowed, so the client can fix the
      // query instead of getting a silently empty list.
      if (req.method === 'GET' && url.pathname === '/quotes') {
        const status = url.searchParams.get('status') ?? undefined;
        if (status !== undefined && !STATUSES.includes(status)) {
          return sendError(
            400,
            'VALIDATION_ERROR',
            `invalid status: ${status} (must be one of: ${STATUSES.join(', ')})`,
          );
        }
        return send(200, store.list({ status }));
      }

      // GET /quotes/:id — one quote, or 404 when the id is unknown.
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
      // guessing what was wrong. A write, so the API key is
      // checked first — before the body is read.
      if (req.method === 'POST' && url.pathname === '/quotes') {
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
  const server = createServer();
  server.listen(port, () => {
    console.log(`QuoteApi listening on http://localhost:${port}`);
  });
}

export { createServer };
