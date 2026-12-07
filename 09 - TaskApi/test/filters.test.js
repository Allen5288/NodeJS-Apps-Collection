// filters.test.js — TaskApi filter + sort tests (day 2 of 5).
// Run: node --test
// Same withServer harness as server.test.js: each test gets a
// fresh store in a temp dir, so tests never touch the real
// data/tasks.json and never see each other's tasks.
// Covers GET /tasks ?status= and ?priority= filtering, invalid
// filter values (400), and the list order: due date ascending
// with no deadline last, then priority high before medium before
// low, then id ascending.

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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskapi-filter-test-'));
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

const getTasks = async (base, query = '') => {
  const res = await fetch(`${base}/tasks${query}`);
  return { res, body: await res.json() };
};

const seed = async (base) => {
  // Created out of due-date order on purpose, so the tests prove
  // the list is sorted rather than in creation order.
  await postTask(base, { title: 'Quote for kitchen', dueDate: '2026-12-12', priority: 'low', status: 'todo' });
  await postTask(base, { title: 'Fix switchboard', dueDate: '2026-12-07', priority: 'high', status: 'doing' });
  await postTask(base, { title: 'Test smoke alarms', dueDate: '2026-12-09', priority: 'medium', status: 'done' });
  await postTask(base, { title: 'Rewire garage', dueDate: '2026-12-07', priority: 'low', status: 'doing' });
  await postTask(base, { title: 'No deadline job', priority: 'high', status: 'todo' });
};

test('GET /tasks?status= filters by status', withServer(async (base) => {
  await seed(base);
  const { res, body } = await getTasks(base, '?status=doing');
  assert.equal(res.status, 200);
  assert.deepEqual(body.map((task) => task.title), ['Fix switchboard', 'Rewire garage']);
}));

test('GET /tasks?priority= filters by priority', withServer(async (base) => {
  await seed(base);
  const { res, body } = await getTasks(base, '?priority=high');
  assert.equal(res.status, 200);
  assert.deepEqual(body.map((task) => task.title), ['Fix switchboard', 'No deadline job']);
}));

test('GET /tasks with status and priority filters together', withServer(async (base) => {
  await seed(base);
  const { res, body } = await getTasks(base, '?status=todo&priority=low');
  assert.equal(res.status, 200);
  assert.deepEqual(body.map((task) => task.title), ['Quote for kitchen']);
}));

test('GET /tasks rejects an invalid status with 400', withServer(async (base) => {
  await seed(base);
  const { res, body } = await getTasks(base, '?status=waiting');
  assert.equal(res.status, 400);
  assert.ok(body.error.includes('waiting'), 'error should name the bad value');
  assert.ok(body.error.includes('todo, doing, done'), 'error should list the allowed values');
}));

test('GET /tasks rejects an invalid priority with 400', withServer(async (base) => {
  await seed(base);
  const { res, body } = await getTasks(base, '?priority=urgent');
  assert.equal(res.status, 400);
  assert.ok(body.error.includes('urgent'), 'error should name the bad value');
  assert.ok(body.error.includes('low, medium, high'), 'error should list the allowed values');
}));

test('GET /tasks sorts by due date ascending', withServer(async (base) => {
  await seed(base);
  const { res, body } = await getTasks(base);
  assert.equal(res.status, 200);
  assert.deepEqual(
    body.map((task) => task.title),
    ['Fix switchboard', 'Rewire garage', 'Test smoke alarms', 'Quote for kitchen', 'No deadline job'],
  );
}));

test('GET /tasks sorts tasks with no due date last', withServer(async (base) => {
  await postTask(base, { title: 'No deadline', priority: 'high' });
  await postTask(base, { title: 'Due soon', dueDate: '2026-12-08', priority: 'low' });
  const { body } = await getTasks(base);
  assert.deepEqual(body.map((task) => task.title), ['Due soon', 'No deadline']);
}));

test('same due date sorts high priority before low', withServer(async (base) => {
  await postTask(base, { title: 'Low job', dueDate: '2026-12-09', priority: 'low' });
  await postTask(base, { title: 'High job', dueDate: '2026-12-09', priority: 'high' });
  await postTask(base, { title: 'Medium job', dueDate: '2026-12-09', priority: 'medium' });
  const { body } = await getTasks(base);
  assert.deepEqual(body.map((task) => task.title), ['High job', 'Medium job', 'Low job']);
}));

test('filter and sort work together', withServer(async (base) => {
  await seed(base);
  const { res, body } = await getTasks(base, '?status=doing');
  assert.equal(res.status, 200);
  // Both doing tasks share 2026-12-07, so high priority comes first.
  assert.deepEqual(body.map((task) => task.title), ['Fix switchboard', 'Rewire garage']);
  const { body: high } = await getTasks(base, '?priority=high');
  assert.deepEqual(high.map((task) => task.title), ['Fix switchboard', 'No deadline job']);
}));

test('GET /tasks with a filter that matches nothing returns [] with 200', withServer(async (base) => {
  await seed(base);
  const { res, body } = await getTasks(base, '?status=done&priority=high');
  assert.equal(res.status, 200);
  assert.deepEqual(body, []);
}));
