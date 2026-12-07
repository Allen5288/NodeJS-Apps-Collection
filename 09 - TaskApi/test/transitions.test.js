// transitions.test.js — TaskApi day 3 tests: status state machine
// + overdue (Node's built-in test runner).
// Run: node --test
// Dates in these tests are computed from "today" (UTC calendar
// date, the same day boundary the server uses), never hardcoded,
// so a test that is overdue today is still overdue when the suite
// runs next month — a job due yesterday is overdue, a job due
// tomorrow is not, whenever the tests run.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';
import {
  allowedNext,
  canTransition,
  daysOverdue,
  isOverdue,
  withOverdue,
} from '../src/transitions.js';

// YYYY-MM-DD for today + offset days (negative = past).
// Uses the UTC calendar date, matching src/transitions.js.
const isoDay = (offset) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

const TEST_KEY = 'test-key';

function withServer(fn) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskapi-test-'));
    const store = new Store(path.join(dir, 'tasks.json'));
    const server = createServer(store, { apiKey: TEST_KEY });
    await new Promise((resolve) => server.listen(0, resolve));
    const base = `http://localhost:${server.address().port}`;
    try {
      await fn(base, store, dir);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

const postTask = (base, body, { key = TEST_KEY } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== null) headers['x-api-key'] = key;
  return fetch(`${base}/tasks`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
};

const patchTask = (base, id, body, { key = TEST_KEY } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== null) headers['x-api-key'] = key;
  return fetch(`${base}/tasks/${id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(body),
  });
};

const patchRaw = (base, id, raw, { key = TEST_KEY } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== null) headers['x-api-key'] = key;
  return fetch(`${base}/tasks/${id}`, {
    method: 'PATCH',
    headers,
    body: raw,
  });
};

// --- State machine (unit) ---

test('state machine: todo -> doing is allowed', () => {
  assert.equal(canTransition('todo', 'doing'), true);
  assert.deepEqual(allowedNext('todo'), ['doing']);
});

test('state machine: doing -> done is allowed', () => {
  assert.equal(canTransition('doing', 'done'), true);
  assert.deepEqual(allowedNext('doing'), ['done']);
});

test('state machine: done -> todo (reopen) is allowed', () => {
  assert.equal(canTransition('done', 'todo'), true);
  assert.deepEqual(allowedNext('done'), ['todo']);
});

test('state machine: todo -> done skips a step, rejected', () => {
  assert.equal(canTransition('todo', 'done'), false);
});

test('state machine: doing -> todo goes backwards, rejected', () => {
  assert.equal(canTransition('doing', 'todo'), false);
});

test('state machine: done -> doing goes backwards, rejected', () => {
  assert.equal(canTransition('done', 'doing'), false);
});

test('state machine: staying on the same status is rejected', () => {
  for (const status of ['todo', 'doing', 'done']) {
    assert.equal(canTransition(status, status), false, `${status} -> ${status}`);
  }
});

test('state machine: unknown statuses have no moves', () => {
  assert.equal(canTransition('todo', 'archived'), false);
  assert.deepEqual(allowedNext('archived'), []);
});

// --- Overdue math (unit) ---

test('overdue: due yesterday and not done is overdue by 1 day', () => {
  const task = { status: 'todo', dueDate: isoDay(-1) };
  assert.equal(isOverdue(task), true);
  assert.equal(daysOverdue(task), 1);
});

test('overdue: daysOverdue counts whole days (5 days ago -> 5)', () => {
  assert.equal(daysOverdue({ status: 'doing', dueDate: isoDay(-5) }), 5);
  assert.equal(isOverdue({ status: 'doing', dueDate: isoDay(-5) }), true);
});

test('overdue: due today is not overdue', () => {
  const task = { status: 'doing', dueDate: isoDay(0) };
  assert.equal(isOverdue(task), false);
  assert.equal(daysOverdue(task), 0);
});

test('overdue: due tomorrow is not overdue', () => {
  assert.equal(isOverdue({ status: 'todo', dueDate: isoDay(1) }), false);
  assert.equal(daysOverdue({ status: 'todo', dueDate: isoDay(1) }), -1);
});

test('overdue: a done task is never overdue, even past its due date', () => {
  const task = { status: 'done', dueDate: isoDay(-10) };
  assert.equal(isOverdue(task), false);
  const enriched = withOverdue(task);
  assert.equal(enriched.overdue, false);
  assert.equal(enriched.daysOverdue, 0);
});

test('overdue: no due date is never overdue', () => {
  assert.equal(isOverdue({ status: 'todo', dueDate: null }), false);
  assert.equal(daysOverdue({ status: 'todo', dueDate: null }), 0);
});

test('overdue: withOverdue adds overdue + daysOverdue to a task', () => {
  const enriched = withOverdue({ id: 1, status: 'doing', dueDate: isoDay(-3) });
  assert.equal(enriched.overdue, true);
  assert.equal(enriched.daysOverdue, 3);
  assert.equal(enriched.id, 1);
});

// --- PATCH /tasks/:id (HTTP) ---

test('PATCH /tasks/:id moves todo -> doing (200) and updates updatedAt', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Fix oven circuit' })).json();
  const res = await patchTask(base, created.id, { status: 'doing' });
  assert.equal(res.status, 200);
  const updated = await res.json();
  assert.equal(updated.status, 'doing');
  assert.equal(updated.title, 'Fix oven circuit');
  assert.ok(updated.updatedAt >= created.updatedAt);
}));

test('PATCH /tasks/:id moves doing -> done (200)', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job', status: 'doing' })).json();
  const res = await patchTask(base, created.id, { status: 'done' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'done');
}));

test('PATCH /tasks/:id reopens done -> todo (200)', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job', status: 'done' })).json();
  const res = await patchTask(base, created.id, { status: 'todo' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'todo');
}));

test('PATCH /tasks/:id rejects skipping a step with 409 naming the allowed next state', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job' })).json();
  const res = await patchTask(base, created.id, { status: 'done' });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.ok(body.error.includes('cannot move task from "todo" to "done"'), body.error);
  assert.ok(body.error.includes('doing'), body.error);
}));

test('PATCH /tasks/:id rejects going backwards with 409', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job', status: 'doing' })).json();
  const res = await patchTask(base, created.id, { status: 'todo' });
  assert.equal(res.status, 409);
  assert.ok((await res.json()).error.includes('allowed next status: done'));
}));

test('PATCH /tasks/:id rejects done -> doing with 409 (reopen is to todo only)', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job', status: 'done' })).json();
  const res = await patchTask(base, created.id, { status: 'doing' });
  assert.equal(res.status, 409);
  assert.ok((await res.json()).error.includes('allowed next status: todo'));
}));

test('PATCH /tasks/:id returns 404 for an unknown id', withServer(async (base) => {
  const res = await patchTask(base, 999, { status: 'doing' });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, 'task not found');
}));

test('PATCH /tasks/:id rejects an invalid status with 422', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job' })).json();
  const res = await patchTask(base, created.id, { status: 'archived' });
  assert.equal(res.status, 422);
  assert.ok((await res.json()).details.some((d) => d.includes('status')));
}));

test('PATCH /tasks/:id rejects a missing status with 422', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job' })).json();
  const res = await patchTask(base, created.id, {});
  assert.equal(res.status, 422);
  assert.ok((await res.json()).details.some((d) => d.includes('status is required')));
}));

test('PATCH /tasks/:id rejects an unknown field with 422', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job' })).json();
  const res = await patchTask(base, created.id, { status: 'doing', title: 'New title' });
  assert.equal(res.status, 422);
  assert.ok((await res.json()).details.some((d) => d.includes('unknown field: title')));
}));

test('PATCH /tasks/:id rejects invalid JSON with 400', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job' })).json();
  const res = await patchRaw(base, created.id, '{not json');
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'body must be valid JSON');
}));

test('PATCH persists: a status move survives a restart', withServer(async (base, store, dir) => {
  const created = await (await postTask(base, { title: 'Job' })).json();
  await patchTask(base, created.id, { status: 'doing' });
  const reloaded = new Store(path.join(dir, 'tasks.json'));
  assert.equal(reloaded.get(created.id).status, 'doing');
}));

// --- Overdue listing (HTTP) ---

test('GET /tasks/overdue lists only overdue jobs, soonest due first', withServer(async (base) => {
  await postTask(base, { title: 'Late switchboard', dueDate: isoDay(-5), priority: 'high' });
  await postTask(base, { title: 'Late lights', dueDate: isoDay(-1) });
  await postTask(base, { title: 'Due today', dueDate: isoDay(0) });
  await postTask(base, { title: 'Due tomorrow', dueDate: isoDay(2) });
  await postTask(base, { title: 'No deadline' });
  await postTask(base, { title: 'Finished late job', dueDate: isoDay(-9), status: 'done' });
  const res = await fetch(`${base}/tasks/overdue`);
  assert.equal(res.status, 200);
  const list = await res.json();
  assert.deepEqual(list.map((task) => task.title), ['Late switchboard', 'Late lights']);
  assert.equal(list[0].overdue, true);
  assert.equal(list[0].daysOverdue, 5);
  assert.equal(list[1].daysOverdue, 1);
}));

test('GET /tasks?overdue=true filters, ?overdue=false is the rest, bad value is 400', withServer(async (base) => {
  await postTask(base, { title: 'Late job', dueDate: isoDay(-2) });
  await postTask(base, { title: 'On-time job', dueDate: isoDay(3) });
  const overdue = await (await fetch(`${base}/tasks?overdue=true`)).json();
  assert.deepEqual(overdue.map((task) => task.title), ['Late job']);
  const notOverdue = await (await fetch(`${base}/tasks?overdue=false`)).json();
  assert.deepEqual(notOverdue.map((task) => task.title), ['On-time job']);
  const bad = await fetch(`${base}/tasks?overdue=maybe`);
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).error.includes('invalid overdue'));
}));

test('GET /tasks and GET /tasks/:id carry overdue + daysOverdue on every task', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Late job', dueDate: isoDay(-4) })).json();
  assert.equal(created.overdue, true);
  assert.equal(created.daysOverdue, 4);
  const list = await (await fetch(`${base}/tasks`)).json();
  assert.equal(list[0].overdue, true);
  assert.equal(list[0].daysOverdue, 4);
  const one = await (await fetch(`${base}/tasks/${created.id}`)).json();
  assert.equal(one.overdue, true);
  assert.equal(one.daysOverdue, 4);
}));

test('a task moved to done drops out of the overdue list', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Late job', dueDate: isoDay(-2) })).json();
  assert.equal((await (await fetch(`${base}/tasks/overdue`)).json()).length, 1);
  await patchTask(base, created.id, { status: 'doing' });
  await patchTask(base, created.id, { status: 'done' });
  assert.deepEqual(await (await fetch(`${base}/tasks/overdue`)).json(), []);
}));
