// server.js — InventoryApi: stock list for a small shop.
// Node's built-in http module only (no framework), so the routing
// is visible: one handler, one switch on method + path.
// Persistence (2 Dec note — commit 2 of 5): items and the change
// log live in data/inventory.json via store.js, so a restart no
// longer wipes the stock list. The server never touches the file
// directly — every mutation goes through the store, which saves on
// every change.

const http = require('node:http');
const path = require('node:path');
const { Store } = require('./store');

const DATA_FILE = path.join(__dirname, '..', 'data', 'inventory.json');

function createServer(store = new Store(DATA_FILE)) {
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

    // GET /items — the whole stock list.
    if (req.method === 'GET' && url.pathname === '/items') {
      return send(200, store.list());
    }

    // GET /changes — the audit trail, newest first (commit 2).
    if (req.method === 'GET' && url.pathname === '/changes') {
      return send(200, store.recentChanges());
    }

    // POST /items — add a line of stock. Body: { name, quantity, priceAud }.
    if (req.method === 'POST' && url.pathname === '/items') {
      return readBody()
        .then((body) => {
          if (
            typeof body.name !== 'string' ||
            body.name.trim() === '' ||
            !Number.isInteger(body.quantity) ||
            body.quantity < 0 ||
            typeof body.priceAud !== 'number' ||
            body.priceAud < 0
          ) {
            return send(400, { error: 'name, quantity (>= 0) and priceAud (>= 0) are required' });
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
      const id = Number(adjustMatch[1]);
      return readBody()
        .then((body) => {
          if (!Number.isInteger(body.delta)) {
            return send(400, { error: 'delta (integer) is required' });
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

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const server = createServer();
  server.listen(port, () => {
    console.log(`InventoryApi listening on http://localhost:${port}`);
  });
}

module.exports = { createServer };
