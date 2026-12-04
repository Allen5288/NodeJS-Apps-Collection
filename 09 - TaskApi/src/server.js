// server.js — TaskApi: job list for a sole-trader electrician.
// Node's built-in http module only (no framework), so the routing
// is visible: one handler, one switch on method + path. Same shape
// as the InventoryApi case.
// Day 1 (commit 1 of 5): routes + JSON file store. Tasks live in
// data/tasks.json via store.js, so a restart no longer wipes the
// job list. The server never touches the file directly — every
// mutation goes through the store, which saves on every change.
// Validation lives in src/validate.js; a bad body is a 422 with a
// details array naming every problem.

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { validateNewTask } from './validate.js';

const DATA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'tasks.json');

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

    // GET /health — the liveness check.
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(200, { status: 'ok' });
    }

    // GET /tasks — the whole job list.
    if (req.method === 'GET' && url.pathname === '/tasks') {
      return send(200, store.list());
    }

    // GET /tasks/:id — one job, or 404 when the id is unknown.
    const getMatch = req.method === 'GET' && url.pathname.match(/^\/tasks\/(\d+)$/);
    if (getMatch) {
      const task = store.get(Number(getMatch[1]));
      if (!task) return send(404, { error: 'task not found' });
      return send(200, task);
    }

    // POST /tasks — add a job. Body: { title, dueDate?, priority?, status? }.
    // dueDate defaults to null (no deadline), priority to "medium",
    // status to "todo". A body that fails validation is a 422 with
    // a details array, so the client can fix the request instead
    // of guessing what was wrong.
    if (req.method === 'POST' && url.pathname === '/tasks') {
      return readBody()
        .then((body) => {
          const details = validateNewTask(body);
          if (details.length > 0) {
            return send(422, { error: 'validation failed', details });
          }
          try {
            return send(201, store.add({
              title: body.title.trim(),
              dueDate: body.dueDate === undefined ? null : body.dueDate,
              priority: body.priority,
              status: body.status,
            }));
          } catch (err) {
            return send(500, { error: err.message });
          }
        })
        .catch(() => send(400, { error: 'body must be valid JSON' }));
    }

    return send(404, { error: 'not found' });
  });
  return server;
}

// ESM has no require.main: run the server only when this file is
// the entry point (not when the tests import createServer).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3001);
  const server = createServer();
  server.listen(port, () => {
    console.log(`TaskApi listening on http://localhost:${port}`);
  });
}

export { createServer };
