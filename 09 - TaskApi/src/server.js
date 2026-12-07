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

// Day 3 (commit 3 of 5): PATCH /tasks/:id moves a task through
// the status state machine (src/transitions.js), GET
// /tasks/overdue lists jobs past their due date, and every task
// response carries the derived overdue / daysOverdue fields.

// Day 4 (commit 4 of 5): API key auth (src/auth.js) — POST /tasks
// and PATCH /tasks/:id need the key in the `x-api-key` header
// (401 when it is missing or wrong, checked before the body is
// read). Reads stay public, same pattern as the InventoryApi case.

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { validateNewTask, validateStatusChange, PRIORITIES, STATUSES } from './validate.js';
import { apiKeyFromEnv, isValidKey } from './auth.js';

const DATA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'tasks.json');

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

    // GET /health — the liveness check.
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(200, { status: 'ok' });
    }

    // GET /tasks — the job list, sorted by due date (no deadline
    // last), then priority high first, then id. ?status= and
    // ?priority= filter by exact match against the same lists the
    // validator uses; ?overdue=true lists only jobs past their
    // due date (and not done), ?overdue=false the rest. An
    // invalid filter value is a 400 naming the bad value and what
    // is allowed, so the client can fix the query instead of
    // getting a silently empty list. Every task carries the
    // derived overdue / daysOverdue fields.
    if (req.method === 'GET' && url.pathname === '/tasks') {
      const status = url.searchParams.get('status') ?? undefined;
      const priority = url.searchParams.get('priority') ?? undefined;
      const overdueRaw = url.searchParams.get('overdue') ?? undefined;
      if (status !== undefined && !STATUSES.includes(status)) {
        return send(400, {
          error: `invalid status: ${status} (must be one of: ${STATUSES.join(', ')})`,
        });
      }
      if (priority !== undefined && !PRIORITIES.includes(priority)) {
        return send(400, {
          error: `invalid priority: ${priority} (must be one of: ${PRIORITIES.join(', ')})`,
        });
      }
      if (overdueRaw !== undefined && overdueRaw !== 'true' && overdueRaw !== 'false') {
        return send(400, {
          error: `invalid overdue: ${overdueRaw} (must be true or false)`,
        });
      }
      const overdue = overdueRaw === undefined ? undefined : overdueRaw === 'true';
      return send(200, store.list({ status, priority, overdue }));
    }

    // GET /tasks/overdue — the morning "what am I late on" list:
    // jobs with a due date before today that are not done, in the
    // same read order as GET /tasks. Checked before /tasks/:id
    // below (whose regex only matches numbers, so "overdue" would
    // never match it — the order is belt and braces).
    if (req.method === 'GET' && url.pathname === '/tasks/overdue') {
      return send(200, store.list({ overdue: true }));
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
    // of guessing what was wrong. A write, so the API key is
    // checked first — before the body is read.
    if (req.method === 'POST' && url.pathname === '/tasks') {
      if (!requireAuth()) return;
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

    // PATCH /tasks/:id — move a job one step through the status
    // machine. Body: { status } only. A well-formed body that
    // asks for an illegal move (skipping a step, going backwards
    // other than reopening a done job) is a 409 naming the allowed
    // next states; a malformed body is a 422 with details; an
    // unknown id is a 404. A write, so the API key is checked
    // first — before the body is read.
    const patchMatch = req.method === 'PATCH' && url.pathname.match(/^\/tasks\/(\d+)$/);
    if (patchMatch) {
      if (!requireAuth()) return;
      return readBody()
        .then((body) => {
          const details = validateStatusChange(body);
          if (details.length > 0) {
            return send(422, { error: 'validation failed', details });
          }
          try {
            return send(200, store.transition(Number(patchMatch[1]), body.status));
          } catch (err) {
            return send(err.statusCode ?? 500, { error: err.message });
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
