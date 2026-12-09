import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';

const API_KEY = 'test-key-123';

function dateOffset(days) {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function validBody(overrides = {}) {
  return {
    customerName: 'Smith',
    jobDescription: 'Fix leaking kitchen tap',
    lineItems: [
      { description: 'Tap washer', qty: 2, unitPriceCents: 2500 },
      { description: 'Labour (1h)', qty: 1, unitPriceCents: 12000 },
    ],
    expiryDate: dateOffset(30),
    ...overrides,
  };
}

let server;
let baseUrl;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quoteapi-server-'));
  const store = new Store(path.join(tmpDir, 'quotes.json'));
  server = createServer(store, { apiKey: API_KEY });
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function request(method, pathName, { body, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== undefined) headers['x-api-key'] = key;
  const res = await fetch(`${baseUrl}${pathName}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON bodies stay null; the tests below only use JSON.
  }
  return { status: res.status, json, text };
}

describe('GET /health', () => {
  it('answers ok without a key', async () => {
    const { status, json } = await request('GET', '/health');
    assert.equal(status, 200);
    assert.deepEqual(json, { status: 'ok' });
  });
});

describe('POST /quotes', () => {
  it('creates a draft quote with computed GST totals', async () => {
    const { status, json } = await request('POST', '/quotes', { body: validBody(), key: API_KEY });
    assert.equal(status, 201);
    assert.equal(json.status, 'draft');
    assert.equal(json.customerName, 'Smith');
    assert.equal(json.subtotalCents, 17000);
    assert.equal(json.gstCents, 1700);
    assert.equal(json.totalCents, 18700);
    assert.equal(typeof json.id, 'number');
    assert.ok(json.createdAt);
  });

  it('rejects a missing API key with 401 and the error shape', async () => {
    const { status, json } = await request('POST', '/quotes', { body: validBody() });
    assert.equal(status, 401);
    assert.equal(json.code, 'UNAUTHORIZED');
    assert.equal(typeof json.message, 'string');
    assert.equal(typeof json.correlationId, 'string');
  });

  it('rejects a wrong API key with 401', async () => {
    const { status, json } = await request('POST', '/quotes', { body: validBody(), key: 'wrong' });
    assert.equal(status, 401);
    assert.equal(json.code, 'UNAUTHORIZED');
  });

  it('rejects an invalid body with 422 and details naming the problems', async () => {
    const { status, json } = await request('POST', '/quotes', {
      body: validBody({ lineItems: [], expiryDate: dateOffset(-1) }),
      key: API_KEY,
    });
    assert.equal(status, 422);
    assert.equal(json.code, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(json.details));
    assert.ok(json.details.some((d) => d.includes('lineItems must be a non-empty array')));
    assert.ok(json.details.some((d) => d.includes('expiryDate must be in the future')));
    assert.equal(typeof json.correlationId, 'string');
  });

  it('rejects a past expiry date with 422', async () => {
    const { status } = await request('POST', '/quotes', {
      body: validBody({ expiryDate: dateOffset(-5) }),
      key: API_KEY,
    });
    assert.equal(status, 422);
  });

  it('rejects an impossible expiry date with 422', async () => {
    const { status } = await request('POST', '/quotes', {
      body: validBody({ expiryDate: '2026-02-30' }),
      key: API_KEY,
    });
    assert.equal(status, 422);
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await fetch(`${baseUrl}/quotes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': API_KEY },
      body: '{not json',
    });
    const json = await res.json();
    assert.equal(res.status, 400);
    assert.equal(json.code, 'INVALID_JSON');
    assert.equal(typeof json.correlationId, 'string');
  });

  it('checks auth before reading the body — no key, no 400 for bad JSON', async () => {
    const res = await fetch(`${baseUrl}/quotes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    assert.equal(res.status, 401);
  });
});

describe('GET /quotes', () => {
  it('lists quotes without a key (reads stay public)', async () => {
    const { status, json } = await request('GET', '/quotes');
    assert.equal(status, 200);
    assert.ok(Array.isArray(json));
    assert.ok(json.length >= 1);
    assert.equal(json[0].status, 'draft');
  });

  it('filters by ?status= and rejects an unknown status with 400', async () => {
    const draft = await request('GET', '/quotes?status=draft');
    assert.equal(draft.status, 200);
    assert.ok(draft.json.every((q) => q.status === 'draft'));
    const accepted = await request('GET', '/quotes?status=accepted');
    assert.equal(accepted.status, 200);
    assert.deepEqual(accepted.json, []);
    const bad = await request('GET', '/quotes?status=pending');
    assert.equal(bad.status, 400);
    assert.equal(bad.json.code, 'VALIDATION_ERROR');
    assert.match(bad.json.message, /invalid status: pending/);
  });
});

describe('GET /quotes/:id', () => {
  it('returns one quote by id', async () => {
    const created = await request('POST', '/quotes', {
      body: validBody({ customerName: 'Jones' }),
      key: API_KEY,
    });
    const { status, json } = await request('GET', `/quotes/${created.json.id}`);
    assert.equal(status, 200);
    assert.equal(json.customerName, 'Jones');
    assert.equal(json.totalCents, 18700);
  });

  it('returns 404 with the error shape for an unknown id', async () => {
    const { status, json } = await request('GET', '/quotes/99999');
    assert.equal(status, 404);
    assert.equal(json.code, 'NOT_FOUND');
    assert.equal(json.message, 'quote not found');
    assert.equal(typeof json.correlationId, 'string');
  });

  it('returns 404 for an unknown route', async () => {
    const { status, json } = await request('GET', '/nope');
    assert.equal(status, 404);
    assert.equal(json.code, 'NOT_FOUND');
  });
});

describe('error shape', () => {
  it('every error carries code, message and correlationId', async () => {
    const { json } = await request('GET', '/quotes/99999');
    assert.deepEqual(Object.keys(json).sort(), ['code', 'correlationId', 'message']);
  });
});
