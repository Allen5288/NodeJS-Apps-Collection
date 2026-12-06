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
// Low-stock webhooks + CSV export (commit 5 of 5): POST /webhooks
// registers a supplier URL that is called the moment an item
// crosses its threshold, and GET /export.csv downloads the shelf
// as a spreadsheet. The case is finished after this commit.

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { validateNewItem, validateAdjust, validateWebhook } from './validate.js';
import { apiKeyFromEnv, isValidKey } from './auth.js';
import { toCsv } from './export.js';
import { lowStockPayload, postWebhook } from './webhooks.js';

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
    const sendText = (status, text, contentType, disposition) => {
      res.writeHead(status, {
        'Content-Type': contentType,
        'Content-Disposition': disposition,
      });
      res.end(text);
    };
    const MAX_BODY_BYTES = 64 * 1024;
    const readBody = () =>
      new Promise((resolve, reject) => {
        let raw = '';
        let bytes = 0;
        req.on('data', (chunk) => {
          bytes += Buffer.byteLength(chunk);
          if (bytes > MAX_BODY_BYTES) {
            req.destroy();
            reject(new Error('body-too-large'));
            return;
          }
          raw += chunk;
        });
        req.on('end', () => {
          if (!raw) return resolve({});
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new Error('invalid-json'));
          }
        });
        req.on('error', reject);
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

    // Fire a webhook after a stock change, without blocking the
    // response that caused it: the customer at the counter does
    // not wait for the supplier's server. The delivery outcome is
    // recorded on the webhook (lastDelivery) so the owner can see
    // whether the supplier got it. A failure here never fails the
    // PATCH — the stock change already happened and already
    // returned 200; the webhook is a notification, not part of
    // the sale.
    const fireWebhook = (webhook, items) => {
      postWebhook(webhook.url, lowStockPayload(items, webhook.threshold))
        .then((result) => {
          try {
            store.recordDelivery(webhook.id, {
              at: new Date().toISOString(),
              ok: result.ok,
              status: result.status ?? null,
              error: result.error ?? null,
            });
          } catch (err) {
            console.error(`failed to record webhook delivery ${webhook.id}: ${err.message}`);
          }
        })
        .catch((err) => {
          // postWebhook never throws, but a fire must never take
          // the server down if that ever changes.
          console.error(`webhook ${webhook.id} failed: ${err.message}`);
        });
    };

    // After a stock change, check every webhook for items that
    // crossed its threshold in this change: at or under the
    // threshold now, above it before. Only a crossing fires — an
    // item that was already low stays silent, so the supplier
    // gets one message per crossing, not one per sale. The
    // payload carries the full low-stock list at that threshold,
    // so one message is the whole reorder.
    const fireCrossedWebhooks = (beforeQuantities) => {
      for (const webhook of store.listWebhooks()) {
        const low = store.lowStock(webhook.threshold);
        const newlyLow = low.filter(
          (item) => (beforeQuantities.get(item.id) ?? Infinity) > webhook.threshold,
        );
        if (newlyLow.length > 0) fireWebhook(webhook, low);
      }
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

    // GET /export.csv — the shelf as a spreadsheet: one row per
    // item, header first, line values included. A read, so it stays
    // public like the other GETs. Content-Disposition: attachment
    // makes the browser download inventory.csv instead of showing
    // the text. The CSV is built from the store on every call, so
    // it can never disagree with the list.
    if (req.method === 'GET' && url.pathname === '/export.csv') {
      return sendText(
        200,
        toCsv(store.list()),
        'text/csv; charset=utf-8',
        'attachment; filename="inventory.csv"',
      );
    }

    // GET /webhooks — the registered low-stock webhooks, with each
    // one's threshold and last delivery outcome. A read, so public.
    if (req.method === 'GET' && url.pathname === '/webhooks') {
      return send(200, store.listWebhooks());
    }

    // POST /webhooks — register a low-stock webhook. Body:
    // { url, threshold? } (threshold defaults to 5). The URL is
    // validated now — a URL that cannot be POSTed to is a 400 here,
    // not a failed delivery discovered on the first low-stock day.
    if (req.method === 'POST' && url.pathname === '/webhooks') {
      if (!requireAuth()) return;
      return readBody()
        .then((body) => {
          const details = validateWebhook(body);
          if (details.length > 0) {
            return send(400, { error: 'validation failed', details });
          }
          try {
            return send(
              201,
              store.addWebhook(body.url, body.threshold === undefined ? 5 : body.threshold),
            );
          } catch (err) {
            return send(500, { error: err.message });
          }
        })
        .catch(() => send(400, { error: 'body must be valid JSON' }));
    }

    // DELETE /webhooks/:id — stop notifying a supplier.
    const webhookDeleteMatch =
      req.method === 'DELETE' && url.pathname.match(/^\/webhooks\/(\d+)$/);
    if (webhookDeleteMatch) {
      if (!requireAuth()) return;
      const id = Number(webhookDeleteMatch[1]);
      try {
        if (!store.removeWebhook(id)) return send(404, { error: 'webhook not found' });
        return send(204, null);
      } catch (err) {
        return send(500, { error: err.message });
      }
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
      // Snapshot quantities before the change: the webhook rule
      // needs "above the threshold before, at or under it after",
      // and after the adjust the "before" is gone.
      const beforeQuantities = new Map(
        store.list().map((item) => [item.id, item.quantity]),
      );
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
            // The sale is saved and the 200 goes out now; the
            // webhook fires in the background, it never blocks
            // the response.
            fireCrossedWebhooks(beforeQuantities);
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
