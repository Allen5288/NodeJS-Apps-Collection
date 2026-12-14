import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';

const API_KEY = 'test-key-123';

function dateOffset(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

function validBody(overrides = {}) {
  return {
    customerName: 'Patel Constructions',
    equipmentName: 'Concrete mixer 3.5cu ft',
    quantity: 2,
    startDate: dateOffset(3),
    endDate: dateOffset(5),
    dailyRateCents: 4500,
    depositCents: 20000,
    ...overrides,
  };
}

let server;
let baseUrl;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hireapi-server-'));
  server = createServer(new Store(path.join(tmpDir, 'hire-bookings.json')), { apiKey: API_KEY });
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function request(method, pathName, { body, rawBody, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== undefined) headers['x-api-key'] = key;
  const res = await fetch(`${baseUrl}${pathName}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON stays null */ }
  return { status: res.status, json };
}

describe('HireApi day 1', () => {
  it('GET /health answers ok without a key', async () => {
    const { status, json } = await request('GET', '/health');
    assert.equal(status, 200);
    assert.deepEqual(json, { status: 'ok' });
  });
  it('POST without or with a wrong key is 401 in the error shape', async () => {
    for (const key of [undefined, 'wrong']) {
      const { status, json } = await request('POST', '/hire-bookings', { body: validBody(), key });
      assert.equal(status, 401);
      assert.equal(json.code, 'UNAUTHORIZED');
      assert.ok(json.correlationId);
    }
  });
  it('creates a priced booking and reads it back by id and list', async () => {
    const created = await request('POST', '/hire-bookings', { body: validBody(), key: API_KEY });
    assert.equal(created.status, 201);
    assert.equal(created.json.status, 'booked');
    assert.equal(created.json.hireDays, 3);
    assert.equal(created.json.hireTotalCents, 29700);
    assert.equal(created.json.depositTotalCents, 40000);
    assert.equal(created.json.amountDueAtPickupCents, 69700);

    const got = await request('GET', `/hire-bookings/${created.json.id}`);
    assert.equal(got.status, 200);
    assert.deepEqual(got.json, created.json);

    const list = await request('GET', '/hire-bookings?status=booked');
    assert.equal(list.status, 200);
    assert.ok(list.json.some((b) => b.id === created.json.id));
  });
  it('rejects an invalid body with 422 details and bad JSON with 400', async () => {
    const bad = await request('POST', '/hire-bookings', {
      body: validBody({ endDate: dateOffset(1), quantity: 0 }),
      key: API_KEY,
    });
    assert.equal(bad.status, 422);
    assert.equal(bad.json.code, 'VALIDATION_ERROR');
    assert.ok(bad.json.details.length >= 2);

    const notJson = await request('POST', '/hire-bookings', { rawBody: '{oops', key: API_KEY });
    assert.equal(notJson.status, 400);
    assert.equal(notJson.json.code, 'INVALID_JSON');
  });
  it('404s an unknown id/route and 400s an invalid status filter', async () => {
    assert.equal((await request('GET', '/hire-bookings/9999')).status, 404);
    assert.equal((await request('GET', '/nope')).status, 404);
    const badFilter = await request('GET', '/hire-bookings?status=returned');
    assert.equal(badFilter.status, 400);
    assert.ok(badFilter.json.message.includes('booked'));
  });
});
