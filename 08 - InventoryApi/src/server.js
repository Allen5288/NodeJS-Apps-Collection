// server.js — InventoryApi: stock list for a small shop.
// Node's built-in http module only (no framework), so the routing
// is visible: one handler, one switch on method + path.
// Persistence (2 Dec note — commit 2 of 5): items and the change
// log live in data/inventory.json via store.js, so a restart no
// longer wipes the stock list. The server never touches the file
// directly — every mutation goes through the store, which saves on
// every change.
// Low-stock alerts + stock value (commit 3 of 5): GET /low-stock
// (emptiest first, ?threshold=) and GET /summary (total value,
// item count, total units) are derived from the store, so they can
// never disagree with the list.
// Validation + API key auth (commit 4 of 5): the checks moved into
// src/validate.js (unknown-field rejection, quantity an integer
// >= 0, name trimmed non-empty, price a finite number >= 0) and
// the write endpoints need an API key (src/auth.js). Reads stay
// public — the shelf is shown on the shop's site.

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { validateNewItem, validateAdjust } from './validate.js';
import { apiKeyFromEnv, isValidKey } from './auth.js';

const DATA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'inventory.json');

function createServer(store = new Store(DATA_FILE), options = {}) {
  // The key can be injected (the tests pass a known key) or read
  // from the environment; when neither is set, auth.js supplies
  // the documented dev default.
  const apiKey = options.apiKey || apiKeyFromEnv();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const readBody = () =>
      new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', (chunk) => (raw += chunk));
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
        send(401, { error: 'missing or invalid API key (x-api-key header)' });
        return false;
      }
      return true;
    };

    // GET /items — the whole stock list.
    if (req.method === 'GET' && url.pathname === '/items') {
      return send(200, store.list());
    }

    // GET /changes — the audit trail, newest first (commit 2).
    if (req.method === 'GET' && url.pathname === '/changes') {
      return send(200, store.recentChanges());
    }

    // GET /low-stock — what needs reordering, emptiest first.
    // ?threshold=N, default 5; a threshold below zero is a 400,
    // because "reorder when stock is below -1" is a request the
    // caller got wrong, not a list the shop can use.
    if (req.method === 'GET' && url.pathname === '/low-stock') {
      const raw = url.searchParams.get('threshold');
      const threshold = raw === null ? 5 : Number(raw);
      if (!Number.isInteger(threshold) || threshold < 0) {
        return send(400, { error: 'threshold must be an integer >= 0' });
      }
      return send(200, store.lowStock(threshold));
    }

    // GET /summary — what the shelf is worth: total value, how many
    // lines, how many units. Derived from the items on every call,
    // so it can never go stale.
    if (req.method === 'GET' && url.pathname === '/summary') {
      return send(200, store.stockValue());
    }

    // POST /items — add a line of stock. Body: { name, quantity, priceAud }.
    if (req.method === 'POST' && url.pathname === '/items') {
      if (!requireAuth()) return;
      return readBody()
        .then((body) => {
          const details = validateNewItem(body);
          if (details.length > 0) {
            return send(400, { error: 'validation failed', details });
          }
          try {
            return send(201, store.add(body.name.trim(), body.quantity, body.priceAud));
          } catch (err) {
            return send(500, { error: err.message });
          }
        })
        .catch(() => send(400, { error: 'body must be valid JSON' }));
    }

    // PATCH /items/:id — adjust stock by a delta (sale or restock).
    const adjustMatch = req.method === 'PATCH' && url.pathname.match(/^\/items\/(\d+)$/);
    if (adjustMatch) {
      if (!requireAuth()) return;
      const id = Number(adjustMatch[1]);
      return readBody()
        .then((body) => {
          const details = validateAdjust(body);
          if (details.length > 0) {
            return send(400, { error: 'validation failed', details });
          }
          try {
            const result = store.adjust(id, body.delta);
            if (result === null) return send(404, { error: 'item not found' });
            if (result.error) return send(409, { error: result.error });
            return send(200, result);
          } catch (err) {
            return send(500, { error: err.message });
          }
        })
        .catch(() => send(400, { error: 'body must be valid JSON' }));
    }

    // DELETE /items/:id — remove a line of stock.
    const deleteMatch = req.method === 'DELETE' && url.pathname.match(/^\/items\/(\d+)$/);
    if (deleteMatch) {
      if (!requireAuth()) return;
      const id = Number(deleteMatch[1]);
      try {
        if (!store.remove(id)) return send(404, { error: 'item not found' });
        return send(204, null);
      } catch (err) {
        return send(500, { error: err.message });
      }
    }

    return send(404, { error: 'not found' });
  });
  return server;
}

// ESM has no require.main: run the server only when this file is
// the entry point (not when the tests import createServer).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const server = createServer();
  server.listen(port, () => {
    console.log(`InventoryApi listening on http://localhost:${port}`);
  });
}

export { createServer };
