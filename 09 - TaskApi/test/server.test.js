// server.test.js — TaskApi tests (Node's built-in test runner).
// Run: node --test
// Each test gets a fresh store in a temp dir, so tests never touch
// the real data/tasks.json and never see each other's tasks.
// Same shape as the InventoryApi tests.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';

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

const postRaw = (base, raw, { key = TEST_KEY } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== null) headers['x-api-key'] = key;
  return fetch(`${base}/tasks`, {
    method: 'POST',
    headers,
    body: raw,
  });
};

test('GET /health returns ok', withServer(async (base) => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });
}));

test('GET /tasks starts empty', withServer(async (base) => {
  const res = await fetch(`${base}/tasks`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), []);
}));

test('POST /tasks creates a task with defaults (201)', withServer(async (base) => {
  const res = await postTask(base, { title: 'Replace switchboard' });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.id, 1);
  assert.equal(created.title, 'Replace switchboard');
  assert.equal(created.dueDate, null);
  assert.equal(created.priority, 'medium');
  assert.equal(created.status, 'todo');
  assert.equal(typeof created.createdAt, 'string');
}));

test('POST /tasks keeps the fields it is given', withServer(async (base) => {
  const res = await postTask(base, {
    title: 'Fix kitchen lights',
    dueDate: '2026-12-09',
    priority: 'high',
    status: 'doing',
  });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.dueDate, '2026-12-09');
  assert.equal(created.priority, 'high');
  assert.equal(created.status, 'doing');
}));

test('POST /tasks trims the title', withServer(async (base) => {
  const res = await postTask(base, { title: '  Test smoke alarms  ' });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).title, 'Test smoke alarms');
}));

test('GET /tasks lists created tasks', withServer(async (base) => {
  await postTask(base, { title: 'Job one' });
  await postTask(base, { title: 'Job two', priority: 'low' });
  const list = await (await fetch(`${base}/tasks`)).json();
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((task) => task.title), ['Job one', 'Job two']);
}));

test('GET /tasks/:id returns the task', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Rewire garage' })).json();
  const res = await fetch(`${base}/tasks/${created.id}`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).title, 'Rewire garage');
}));

test('GET /tasks/:id returns 404 for an unknown id', withServer(async (base) => {
  const res = await fetch(`${base}/tasks/999`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, 'task not found');
}));

test('POST /tasks rejects a bad priority with 422', withServer(async (base) => {
  const res = await postTask(base, { title: 'Job', priority: 'urgent' });
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error, 'validation failed');
  assert.ok(body.details.some((d) => d.includes('priority')));
}));

test('POST /tasks rejects a bad due date with 422', withServer(async (base) => {
  for (const dueDate of ['tomorrow', '2026-02-30', '09/12/2026', '2026-13-01']) {
    const res = await postTask(base, { title: 'Job', dueDate });
    assert.equal(res.status, 422, `dueDate ${dueDate} should be 422`);
  }
}));

test('POST /tasks rejects an empty title with 422', withServer(async (base) => {
  for (const title of ['', '   ']) {
    const res = await postTask(base, { title });
    assert.equal(res.status, 422, `title ${JSON.stringify(title)} should be 422`);
  }
}));

test('POST /tasks rejects a missing title with 422', withServer(async (base) => {
  const res = await postTask(base, { priority: 'high' });
  assert.equal(res.status, 422);
  assert.ok((await res.json()).details.some((d) => d.includes('title')));
}));

test('POST /tasks rejects an unknown field with 422', withServer(async (base) => {
  const res = await postTask(base, { title: 'Job', client: 'Smith' });
  assert.equal(res.status, 422);
  assert.ok((await res.json()).details.some((d) => d.includes('unknown field: client')));
}));

test('POST /tasks rejects invalid JSON with 400', withServer(async (base) => {
  const res = await postRaw(base, '{not json');
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'body must be valid JSON');
}));

test('tasks survive a restart: a new store on the same file lists them', withServer(async (base, store, dir) => {
  await postTask(base, { title: 'Persistent job', dueDate: '2026-12-10' });
  const reloaded = new Store(path.join(dir, 'tasks.json'));
  const tasks = reloaded.list();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, 'Persistent job');
  assert.equal(tasks[0].dueDate, '2026-12-10');
}));

test('unknown routes return 404', withServer(async (base) => {
  const res = await fetch(`${base}/nope`);
  assert.equal(res.status, 404);
}));
