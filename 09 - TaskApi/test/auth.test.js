// auth.test.js — TaskApi day 4 tests: API key auth on writes
// (Node's built-in test runner).
// Run: node --test
// Same withServer harness as server.test.js, but the server is
// created with a known key ({ apiKey: TEST_KEY }) and the write
// helpers take { key } so a test can send no key, the wrong key,
// or the right key. Reads stay public, so the GET helpers send no
// key at all — a read that needed a key would fail here.
// The auth rule: POST /tasks and PATCH /tasks/:id need the key in
// the `x-api-key` header; a missing or wrong key is 401, checked
// before the body is read, so an unauthorised request can neither
// add a job nor move one — and cannot even learn whether its
// (possibly malformed) body would have validated.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { DEV_KEY, apiKeyFromEnv, isValidKey } from '../src/auth.js';

const TEST_KEY = 'test-key';

function withServer(fn, options = { apiKey: TEST_KEY }) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskapi-auth-test-'));
    const store = new Store(path.join(dir, 'tasks.json'));
    const server = createServer(store, options);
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
  return fetch(`${base}/tasks`, { method: 'POST', headers, body: raw });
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

// --- isValidKey (unit) ---

test('isValidKey: the exact key is valid', () => {
  assert.equal(isValidKey('test-key', 'test-key'), true);
});

test('isValidKey: a wrong key of the same length is invalid', () => {
  assert.equal(isValidKey('test-keY', 'test-key'), false);
});

test('isValidKey: a wrong-length key is invalid, not an error', () => {
  assert.equal(isValidKey('short', 'test-key'), false);
  assert.equal(isValidKey('a-much-longer-key', 'test-key'), false);
  assert.equal(isValidKey('', 'test-key'), false);
});

test('isValidKey: a non-string key is invalid, not an error', () => {
  assert.equal(isValidKey(undefined, 'test-key'), false);
  assert.equal(isValidKey(null, 'test-key'), false);
  assert.equal(isValidKey(123, 'test-key'), false);
});

// --- apiKeyFromEnv (unit) ---

test('apiKeyFromEnv: TASK_API_KEY wins when it is set', () => {
  const saved = process.env.TASK_API_KEY;
  process.env.TASK_API_KEY = 'trader-secret';
  try {
    assert.equal(apiKeyFromEnv(), 'trader-secret');
  } finally {
    if (saved === undefined) delete process.env.TASK_API_KEY;
    else process.env.TASK_API_KEY = saved;
  }
});

test('apiKeyFromEnv: the dev default is used when TASK_API_KEY is unset', () => {
  const saved = process.env.TASK_API_KEY;
  delete process.env.TASK_API_KEY;
  try {
    assert.equal(apiKeyFromEnv(), DEV_KEY);
    assert.equal(DEV_KEY, 'dev-key-change-me');
  } finally {
    if (saved !== undefined) process.env.TASK_API_KEY = saved;
  }
});

// --- POST /tasks (HTTP) ---

test('POST /tasks without a key is 401 and creates nothing', withServer(async (base) => {
  const res = await postTask(base, { title: 'Replace switchboard' }, { key: null });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'missing or invalid API key (x-api-key header)');
  assert.deepEqual(await (await fetch(`${base}/tasks`)).json(), []);
}));

test('POST /tasks with a wrong key is 401', withServer(async (base) => {
  const res = await postTask(base, { title: 'Replace switchboard' }, { key: 'wrong-key' });
  assert.equal(res.status, 401);
  assert.deepEqual(await (await fetch(`${base}/tasks`)).json(), []);
}));

test('POST /tasks with the right key is 201', withServer(async (base) => {
  const res = await postTask(base, { title: 'Replace switchboard' });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).title, 'Replace switchboard');
}));

test('POST /tasks checks the key before the body: no key + invalid JSON is 401, not 400', withServer(async (base) => {
  const res = await postRaw(base, '{not json', { key: null });
  assert.equal(res.status, 401);
}));

test('POST /tasks checks the key before validation: no key + bad body is 401, not 422', withServer(async (base) => {
  const res = await postTask(base, { title: '' }, { key: null });
  assert.equal(res.status, 401);
}));

// --- PATCH /tasks/:id (HTTP) ---

test('PATCH /tasks/:id without a key is 401 and the task does not move', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Fix oven circuit' })).json();
  const res = await patchTask(base, created.id, { status: 'doing' }, { key: null });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'missing or invalid API key (x-api-key header)');
  const after = await (await fetch(`${base}/tasks/${created.id}`)).json();
  assert.equal(after.status, 'todo');
}));

test('PATCH /tasks/:id with a wrong key is 401', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job' })).json();
  const res = await patchTask(base, created.id, { status: 'doing' }, { key: 'wrong-key' });
  assert.equal(res.status, 401);
  assert.equal((await (await fetch(`${base}/tasks/${created.id}`)).json()).status, 'todo');
}));

test('PATCH /tasks/:id with the right key is 200', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Job' })).json();
  const res = await patchTask(base, created.id, { status: 'doing' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'doing');
}));

// --- Reads stay public ---

test('reads stay public without a key: health, list, one task, overdue', withServer(async (base) => {
  const created = await (await postTask(base, { title: 'Late job', dueDate: '2026-01-01' })).json();
  assert.equal((await fetch(`${base}/health`)).status, 200);
  const list = await fetch(`${base}/tasks`);
  assert.equal(list.status, 200);
  assert.equal((await list.json()).length, 1);
  const one = await fetch(`${base}/tasks/${created.id}`);
  assert.equal(one.status, 200);
  const overdue = await fetch(`${base}/tasks/overdue`);
  assert.equal(overdue.status, 200);
  assert.equal((await overdue.json()).length, 1);
}));

// --- Key source: options and environment ---

test('a key passed in options is the key that works; the default key does not', withServer(async (base) => {
  const ok = await postTask(base, { title: 'Job one' }, { key: 'custom-key' });
  assert.equal(ok.status, 201);
  const wrong = await postTask(base, { title: 'Job two' }, { key: TEST_KEY });
  assert.equal(wrong.status, 401);
}, { apiKey: 'custom-key' }));

test('TASK_API_KEY from the environment is the key when no option is passed', async () => {
  const saved = process.env.TASK_API_KEY;
  process.env.TASK_API_KEY = 'env-key';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskapi-auth-env-'));
  const store = new Store(path.join(dir, 'tasks.json'));
  const server = createServer(store);
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${server.address().port}`;
  try {
    const ok = await postTask(base, { title: 'Job' }, { key: 'env-key' });
    assert.equal(ok.status, 201);
    const wrong = await postTask(base, { title: 'Job' }, { key: TEST_KEY });
    assert.equal(wrong.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
    if (saved === undefined) delete process.env.TASK_API_KEY;
    else process.env.TASK_API_KEY = saved;
  }
});
