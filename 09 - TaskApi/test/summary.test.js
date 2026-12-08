// summary.test.js — TaskApi day 5 tests: GET /summary + GET /export.csv
// (Node's built-in test runner).
// Run: node --test
// Dates in these tests are computed from "today" (UTC calendar
// date, the same day boundary the server uses), never hardcoded,
// so a test that is overdue today is still overdue when the suite
// runs next month — same rule as transitions.test.js.
// The summary and CSV rules live in src/summary.js and src/csv.js
// as pure functions, so the unit tests below exercise them without
// a server; the HTTP tests then prove the routes wire them up
// with the same filters and read order as GET /tasks.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { summarize } from '../src/summary.js';
import { escapeCsvField, tasksToCsv } from '../src/csv.js';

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

// The same seed as the HTTP tests: one overdue job, one due
// today, one finished job that was due yesterday, one future
// job, and one with no deadline.
const seed = async (base) => {
  await postTask(base, { title: 'Overdue switchboard', dueDate: isoDay(-2), priority: 'high', status: 'todo' });
  await postTask(base, { title: 'Today downlights', dueDate: isoDay(0), priority: 'medium', status: 'doing' });
  await postTask(base, { title: 'Done yesterday', dueDate: isoDay(-1), priority: 'low', status: 'done' });
  await postTask(base, { title: 'Future quote', dueDate: isoDay(3), priority: 'high', status: 'todo' });
  await postTask(base, { title: 'No deadline job', priority: 'low', status: 'todo' });
};

// --- summarize() unit tests ---

test('summarize: an empty list is all zeros', () => {
  assert.deepEqual(summarize([]), {
    total: 0,
    byStatus: { todo: 0, doing: 0, done: 0 },
    byPriority: { low: 0, medium: 0, high: 0 },
    overdue: 0,
    dueToday: 0,
  });
});

test('summarize: counts by status and priority, overdue, and due today', () => {
  const today = isoDay(0);
  const tasks = [
    { status: 'todo', priority: 'high', dueDate: isoDay(-2), overdue: true },
    { status: 'doing', priority: 'medium', dueDate: today, overdue: false },
    { status: 'done', priority: 'low', dueDate: isoDay(-1), overdue: false },
    { status: 'todo', priority: 'high', dueDate: isoDay(3), overdue: false },
    { status: 'todo', priority: 'low', dueDate: null, overdue: false },
  ];
  assert.deepEqual(summarize(tasks, today), {
    total: 5,
    byStatus: { todo: 3, doing: 1, done: 1 },
    byPriority: { low: 2, medium: 1, high: 2 },
    overdue: 1,
    dueToday: 1,
  });
});

test('summarize: a finished job due yesterday is neither overdue nor due today', () => {
  const today = isoDay(0);
  const tasks = [
    { status: 'done', priority: 'medium', dueDate: isoDay(-1), overdue: false },
    { status: 'done', priority: 'medium', dueDate: today, overdue: false },
  ];
  const summary = summarize(tasks, today);
  assert.equal(summary.overdue, 0);
  assert.equal(summary.dueToday, 0);
  assert.equal(summary.total, 2);
});

test('summarize: an unexpected status is still counted, so the buckets add up to total', () => {
  const tasks = [
    { status: 'in-progress', priority: 'medium', dueDate: null, overdue: false },
    { status: 'todo', priority: 'medium', dueDate: null, overdue: false },
  ];
  const summary = summarize(tasks);
  assert.equal(summary.total, 2);
  assert.equal(summary.byStatus['in-progress'], 1);
  assert.equal(summary.byStatus.todo, 1);
});

// --- CSV unit tests ---

const sampleTask = {
  id: 1,
  title: 'Replace switchboard',
  dueDate: '2026-12-09',
  priority: 'high',
  status: 'todo',
  overdue: false,
  daysOverdue: 0,
  createdAt: '2026-12-09T00:00:00.000Z',
  updatedAt: '2026-12-09T00:00:00.000Z',
};

test('tasksToCsv: header plus one row, exact text', () => {
  assert.equal(
    tasksToCsv([sampleTask]),
    'id,title,dueDate,priority,status,overdue,daysOverdue,createdAt,updatedAt\r\n' +
      '1,Replace switchboard,2026-12-09,high,todo,false,0,2026-12-09T00:00:00.000Z,2026-12-09T00:00:00.000Z\r\n',
  );
});

test('tasksToCsv: an empty list is just the header', () => {
  assert.equal(
    tasksToCsv([]),
    'id,title,dueDate,priority,status,overdue,daysOverdue,createdAt,updatedAt\r\n',
  );
});

test('escapeCsvField: quotes a comma, doubles a quote, quotes a line break', () => {
  assert.equal(escapeCsvField('Rewire kitchen, incl. oven circuit'), '"Rewire kitchen, incl. oven circuit"');
  assert.equal(escapeCsvField('Fit "smart" switch'), '"Fit ""smart"" switch"');
  assert.equal(escapeCsvField('Line one\nLine two'), '"Line one\nLine two"');
  assert.equal(escapeCsvField('Plain title'), 'Plain title');
  assert.equal(escapeCsvField(null), '');
});

test('tasksToCsv: a title with a comma stays in one column, a null due date is empty', () => {
  const csv = tasksToCsv([
    { ...sampleTask, id: 2, title: 'Rewire kitchen, incl. oven circuit', dueDate: null, overdue: true, daysOverdue: 3 },
  ]);
  const rows = csv.split('\r\n');
  assert.equal(rows[1], '2,"Rewire kitchen, incl. oven circuit",,high,todo,true,3,2026-12-09T00:00:00.000Z,2026-12-09T00:00:00.000Z');
});

// --- HTTP tests ---

test('GET /summary on an empty list is all zeros', withServer(async (base) => {
  const res = await fetch(`${base}/summary`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    total: 0,
    byStatus: { todo: 0, doing: 0, done: 0 },
    byPriority: { low: 0, medium: 0, high: 0 },
    overdue: 0,
    dueToday: 0,
  });
}));

test('GET /summary counts the seeded jobs', withServer(async (base) => {
  await seed(base);
  const res = await fetch(`${base}/summary`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    total: 5,
    byStatus: { todo: 3, doing: 1, done: 1 },
    byPriority: { low: 2, medium: 1, high: 2 },
    overdue: 1,
    dueToday: 1,
  });
}));

test('GET /summary agrees with GET /tasks?overdue=true', withServer(async (base) => {
  await seed(base);
  const summary = await (await fetch(`${base}/summary`)).json();
  const overdue = await (await fetch(`${base}/tasks?overdue=true`)).json();
  assert.equal(summary.overdue, overdue.length);
  assert.equal(summary.total, (await (await fetch(`${base}/tasks`)).json()).length);
}));

test('GET /export.csv returns the jobs as CSV in list order, with the right content type', withServer(async (base) => {
  await seed(base);
  await postTask(base, { title: 'Rewire kitchen, incl. oven circuit', dueDate: isoDay(1), priority: 'medium', status: 'todo' });
  const res = await fetch(`${base}/export.csv`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  const rows = (await res.text()).split('\r\n');
  assert.equal(rows[0], 'id,title,dueDate,priority,status,overdue,daysOverdue,createdAt,updatedAt');
  assert.equal(rows.length, 8); // header + 6 jobs + trailing empty string
  assert.ok(rows[1].startsWith('1,Overdue switchboard,'), 'soonest due first');
  assert.ok(rows[6].startsWith('5,No deadline job,'), 'no deadline last');
  assert.ok(rows.some((row) => row.includes('"Rewire kitchen, incl. oven circuit"')), 'comma title stays quoted');
}));

test('GET /export.csv honours the same filters as GET /tasks', withServer(async (base) => {
  await seed(base);
  const byStatus = await (await fetch(`${base}/export.csv?status=todo`)).text();
  assert.equal(byStatus.split('\r\n').filter(Boolean).length, 4); // header + 3 todo jobs
  assert.ok(!byStatus.includes('Today downlights'));

  const byPriority = await (await fetch(`${base}/export.csv?priority=high`)).text();
  assert.equal(byPriority.split('\r\n').filter(Boolean).length, 3); // header + 2 high jobs

  const overdue = await (await fetch(`${base}/export.csv?overdue=true`)).text();
  assert.equal(overdue.split('\r\n').filter(Boolean).length, 2); // header + 1 overdue job
  assert.ok(overdue.includes('Overdue switchboard'));
}));

test('GET /export.csv rejects an invalid filter with 400, same as GET /tasks', withServer(async (base) => {
  await seed(base);
  const res = await fetch(`${base}/export.csv?status=waiting`);
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error.includes('waiting'));
}));

test('GET /export.csv on an empty list is just the header', withServer(async (base) => {
  const res = await fetch(`${base}/export.csv`);
  assert.equal(res.status, 200);
  assert.equal(
    await res.text(),
    'id,title,dueDate,priority,status,overdue,daysOverdue,createdAt,updatedAt\r\n',
  );
}));

test('GET /summary and GET /export.csv are reads: they need no API key', withServer(async (base) => {
  await seed(base);
  assert.equal((await fetch(`${base}/summary`)).status, 200);
  assert.equal((await fetch(`${base}/export.csv`)).status, 200);
}));
