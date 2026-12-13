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

async function request(method, pathName, { body, key, base = baseUrl } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== undefined) headers['x-api-key'] = key;
  const res = await fetch(`${base}${pathName}`, {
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
  return { status: res.status, json, text, headers: res.headers };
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

describe('PATCH /quotes/:id', () => {
  it('accepts a draft quote and keeps its totals', async () => {
    const created = await request('POST', '/quotes', {
      body: validBody({ customerName: 'AcceptMe' }),
      key: API_KEY,
    });
    const { status, json } = await request('PATCH', `/quotes/${created.json.id}`, {
      body: { status: 'accepted' },
      key: API_KEY,
    });
    assert.equal(status, 200);
    assert.equal(json.status, 'accepted');
    assert.equal(json.id, created.json.id);
    assert.equal(json.totalCents, 18700);
    assert.equal(json.subtotalCents, 17000);
    const readBack = await request('GET', `/quotes/${created.json.id}`);
    assert.equal(readBack.json.status, 'accepted');
  });

  it('declines a draft quote', async () => {
    const created = await request('POST', '/quotes', {
      body: validBody({ customerName: 'DeclineMe' }),
      key: API_KEY,
    });
    const { status, json } = await request('PATCH', `/quotes/${created.json.id}`, {
      body: { status: 'declined' },
      key: API_KEY,
    });
    assert.equal(status, 200);
    assert.equal(json.status, 'declined');
  });

  it('rejects a missing API key with 401', async () => {
    const created = await request('POST', '/quotes', {
      body: validBody({ customerName: 'NoKey' }),
      key: API_KEY,
    });
    const { status, json } = await request('PATCH', `/quotes/${created.json.id}`, {
      body: { status: 'accepted' },
    });
    assert.equal(status, 401);
    assert.equal(json.code, 'UNAUTHORIZED');
  });

  it('rejects a wrong API key with 401', async () => {
    const created = await request('POST', '/quotes', {
      body: validBody({ customerName: 'WrongKey' }),
      key: API_KEY,
    });
    const { status } = await request('PATCH', `/quotes/${created.json.id}`, {
      body: { status: 'accepted' },
      key: 'wrong',
    });
    assert.equal(status, 401);
  });

  it('rejects a second transition with 409 INVALID_TRANSITION', async () => {
    const created = await request('POST', '/quotes', {
      body: validBody({ customerName: 'Twice' }),
      key: API_KEY,
    });
    const accepted = await request('PATCH', `/quotes/${created.json.id}`, {
      body: { status: 'accepted' },
      key: API_KEY,
    });
    assert.equal(accepted.status, 200);
    const { status, json } = await request('PATCH', `/quotes/${created.json.id}`, {
      body: { status: 'declined' },
      key: API_KEY,
    });
    assert.equal(status, 409);
    assert.equal(json.code, 'INVALID_TRANSITION');
    assert.match(json.message, /cannot move quote from accepted to declined/);
    assert.equal(typeof json.correlationId, 'string');
    const readBack = await request('GET', `/quotes/${created.json.id}`);
    assert.equal(readBack.json.status, 'accepted');
  });

  it('rejects an unknown id with 404', async () => {
    const { status, json } = await request('PATCH', '/quotes/99999', {
      body: { status: 'accepted' },
      key: API_KEY,
    });
    assert.equal(status, 404);
    assert.equal(json.code, 'NOT_FOUND');
  });

  it('rejects a non-settable status with 422', async () => {
    const created = await request('POST', '/quotes', {
      body: validBody({ customerName: 'BadStatus' }),
      key: API_KEY,
    });
    for (const badStatus of ['draft', 'expired', 'pending']) {
      const { status, json } = await request('PATCH', `/quotes/${created.json.id}`, {
        body: { status: badStatus },
        key: API_KEY,
      });
      assert.equal(status, 422, `status ${badStatus}`);
      assert.equal(json.code, 'VALIDATION_ERROR');
      assert.ok(json.details.some((d) => d.includes('status must be one of: accepted, declined')));
    }
  });

  it('rejects a missing status and unknown fields with 422', async () => {
    const created = await request('POST', '/quotes', {
      body: validBody({ customerName: 'BadBody' }),
      key: API_KEY,
    });
    const missing = await request('PATCH', `/quotes/${created.json.id}`, {
      body: {},
      key: API_KEY,
    });
    assert.equal(missing.status, 422);
    assert.ok(missing.json.details.some((d) => d.includes('status is required')));
    const extra = await request('PATCH', `/quotes/${created.json.id}`, {
      body: { status: 'accepted', note: 'please' },
      key: API_KEY,
    });
    assert.equal(extra.status, 422);
    assert.ok(extra.json.details.some((d) => d.includes('unknown field: note')));
    // The rejected PATCH changed nothing.
    const readBack = await request('GET', `/quotes/${created.json.id}`);
    assert.equal(readBack.json.status, 'draft');
  });

  it('rejects malformed JSON with 400', async () => {
    const created = await request('POST', '/quotes', {
      body: validBody({ customerName: 'BadJson' }),
      key: API_KEY,
    });
    const res = await fetch(`${baseUrl}/quotes/${created.json.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-api-key': API_KEY },
      body: '{not json',
    });
    const json = await res.json();
    assert.equal(res.status, 400);
    assert.equal(json.code, 'INVALID_JSON');
  });
});

describe('expiry on read', () => {
  // A second server with a seeded past-due draft: the public API
  // can never create one (POST rejects a past expiry), so the
  // store is seeded directly — the same way the store tests do it.
  let server2;
  let baseUrl2;
  let tmpDir2;
  let expiredId;

  before(async () => {
    tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'quoteapi-expiry-'));
    const store2 = new Store(path.join(tmpDir2, 'quotes.json'));
    expiredId = store2.add(validBody({ customerName: 'PastDue', expiryDate: dateOffset(-2) })).id;
    store2.add(validBody({ customerName: 'StillLive', expiryDate: dateOffset(30) }));
    server2 = createServer(store2, { apiKey: API_KEY });
    await new Promise((resolve) => server2.listen(0, resolve));
    baseUrl2 = `http://localhost:${server2.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server2.close(resolve));
    fs.rmSync(tmpDir2, { recursive: true, force: true });
  });

  it('GET /quotes/:id reports a past-due draft as expired', async () => {
    const { status, json } = await request('GET', `/quotes/${expiredId}`, { base: baseUrl2 });
    assert.equal(status, 200);
    assert.equal(json.status, 'expired');
    assert.equal(json.customerName, 'PastDue');
  });

  it('GET /quotes?status=expired lists it and ?status=draft excludes it', async () => {
    const expired = await request('GET', '/quotes?status=expired', { base: baseUrl2 });
    assert.equal(expired.status, 200);
    assert.deepEqual(expired.json.map((q) => q.id), [expiredId]);
    const draft = await request('GET', '/quotes?status=draft', { base: baseUrl2 });
    assert.equal(draft.status, 200);
    assert.ok(draft.json.every((q) => q.id !== expiredId));
    assert.ok(draft.json.some((q) => q.customerName === 'StillLive'));
  });

  it('PATCH on an expired quote is a 409, not an accept', async () => {
    const { status, json } = await request('PATCH', `/quotes/${expiredId}`, {
      body: { status: 'accepted' },
      key: API_KEY,
      base: baseUrl2,
    });
    assert.equal(status, 409);
    assert.equal(json.code, 'INVALID_TRANSITION');
    assert.match(json.message, /cannot move quote from expired to accepted/);
  });
});

describe('GET /quotes filters (day 3)', () => {
  // A third server seeded with three distinct quotes, so the
  // filters can be checked exactly — the main server's quotes
  // accumulate across the earlier describes and cannot be
  // counted exactly.
  let server3;
  let baseUrl3;
  let tmpDir3;
  let soonId;

  before(async () => {
    tmpDir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'quoteapi-filters-'));
    const store3 = new Store(path.join(tmpDir3, 'quotes.json'));
    soonId = store3.add(validBody({ customerName: 'FilterSmith', expiryDate: dateOffset(5) })).id;
    store3.add(validBody({ customerName: 'FilterJones', expiryDate: dateOffset(10) }));
    store3.add(validBody({ customerName: 'OtherName', expiryDate: dateOffset(30) }));
    server3 = createServer(store3, { apiKey: API_KEY });
    await new Promise((resolve) => server3.listen(0, resolve));
    baseUrl3 = `http://localhost:${server3.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server3.close(resolve));
    fs.rmSync(tmpDir3, { recursive: true, force: true });
  });

  it('GET /quotes/:id carries the per-line breakdown', async () => {
    const { status, json } = await request('GET', `/quotes/${soonId}`, { base: baseUrl3 });
    assert.equal(status, 200);
    // 2 x 2500 = 5000 for the washer, 1 x 12000 for the labour.
    assert.deepEqual(
      json.lineItems.map((item) => item.lineTotalCents),
      [5000, 12000],
    );
    assert.equal(json.subtotalCents, 17000);
    assert.equal(json.totalCents, 18700);
  });

  it('GET /quotes carries the breakdown on every quote', async () => {
    const { status, json } = await request('GET', '/quotes', { base: baseUrl3 });
    assert.equal(status, 200);
    assert.equal(json.length, 3);
    assert.ok(json.every((q) => q.lineItems.every((item) => item.lineTotalCents === item.qty * item.unitPriceCents)));
  });

  it('?customerName= matches a case-insensitive substring', async () => {
    const lower = await request('GET', '/quotes?customerName=filter', { base: baseUrl3 });
    assert.equal(lower.status, 200);
    assert.deepEqual(
      lower.json.map((q) => q.customerName).sort(),
      ['FilterJones', 'FilterSmith'],
    );
    const upper = await request('GET', '/quotes?customerName=FILTERSMITH', { base: baseUrl3 });
    assert.equal(upper.status, 200);
    assert.deepEqual(upper.json.map((q) => q.customerName), ['FilterSmith']);
  });

  it('?customerName= with no match returns an empty list', async () => {
    const { status, json } = await request('GET', '/quotes?customerName=zzz', { base: baseUrl3 });
    assert.equal(status, 200);
    assert.deepEqual(json, []);
  });

  it('?expiringBefore= lists only quotes expiring strictly before the date', async () => {
    const before10 = await request('GET', `/quotes?expiringBefore=${dateOffset(10)}`, { base: baseUrl3 });
    assert.equal(before10.status, 200);
    assert.deepEqual(before10.json.map((q) => q.customerName), ['FilterSmith']);
    const before30 = await request('GET', `/quotes?expiringBefore=${dateOffset(30)}`, { base: baseUrl3 });
    assert.equal(before30.status, 200);
    assert.deepEqual(
      before30.json.map((q) => q.customerName),
      ['FilterSmith', 'FilterJones'],
    );
  });

  it('rejects an invalid ?expiringBefore= with 400', async () => {
    for (const bad of ['soon', '2026-02-30', '2026-12-1']) {
      const { status, json } = await request('GET', `/quotes?expiringBefore=${bad}`, { base: baseUrl3 });
      assert.equal(status, 400, `expiringBefore ${bad}`);
      assert.equal(json.code, 'VALIDATION_ERROR');
      assert.match(json.message, /invalid expiringBefore:/);
    }
  });

  it('rejects a blank ?customerName= with 400', async () => {
    const { status, json } = await request('GET', '/quotes?customerName=%20%20', { base: baseUrl3 });
    assert.equal(status, 400);
    assert.equal(json.code, 'VALIDATION_ERROR');
    assert.match(json.message, /invalid customerName:/);
  });

  it('filters combine: ?status=draft&customerName= narrows the list', async () => {
    const both = await request('GET', '/quotes?status=draft&customerName=filter', { base: baseUrl3 });
    assert.equal(both.status, 200);
    assert.equal(both.json.length, 2);
    const none = await request('GET', '/quotes?status=accepted&customerName=filter', { base: baseUrl3 });
    assert.equal(none.status, 200);
    assert.deepEqual(none.json, []);
  });
});

describe('error shape', () => {
  it('every error carries code, message and correlationId', async () => {
    const { json } = await request('GET', '/quotes/99999');
    assert.deepEqual(Object.keys(json).sort(), ['code', 'correlationId', 'message']);
  });
});

describe('GET /summary (day 4)', () => {
  // A fourth server, seeded through the store so a past-due
  // draft can exist (POST rejects a past expiry) and the counts
  // are exact.
  let server4;
  let baseUrl4;
  let tmpDir4;
  let store4;

  before(async () => {
    tmpDir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'quoteapi-summary-'));
    store4 = new Store(path.join(tmpDir4, 'quotes.json'));
    server4 = createServer(store4, { apiKey: API_KEY });
    await new Promise((resolve) => server4.listen(0, resolve));
    baseUrl4 = `http://localhost:${server4.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server4.close(resolve));
    fs.rmSync(tmpDir4, { recursive: true, force: true });
  });

  it('an empty book summarises to zeros, without a key', async () => {
    const { status, json } = await request('GET', '/summary', { base: baseUrl4 });
    assert.equal(status, 200);
    assert.equal(json.totalQuotes, 0);
    assert.deepEqual(json.countsByStatus, {
      draft: 0, accepted: 0, declined: 0, expired: 0,
    });
    assert.deepEqual(json.openQuotes, { count: 0, totalValueCents: 0 });
    assert.equal(json.expiringSoon.count, 0);
    assert.deepEqual(json.expiringSoon.quotes, []);
  });

  it('counts and values by effective status, with the 7-day chase list', async () => {
    const smallJob = [{ description: 'Call-out', qty: 1, unitPriceCents: 10000 }];
    // Live draft expiring in 3 days: open, and expiring soon.
    const soon = store4.add(validBody({ customerName: 'Soon', expiryDate: dateOffset(3) }));
    // Live draft expiring in 30 days: open, not soon. $110.00 inc GST.
    store4.add(validBody({
      customerName: 'Later', expiryDate: dateOffset(30), lineItems: smallJob,
    }));
    const accepted = store4.add(validBody({ customerName: 'Won', expiryDate: dateOffset(30) }));
    store4.updateStatus(accepted.id, 'accepted');
    const declined = store4.add(validBody({
      customerName: 'Lost', expiryDate: dateOffset(30), lineItems: smallJob,
    }));
    store4.updateStatus(declined.id, 'declined');
    // Stored draft, already past expiry: counts as expired.
    store4.add(validBody({ customerName: 'PastDue', expiryDate: dateOffset(-2) }));

    const { status, json } = await request('GET', '/summary', { base: baseUrl4 });
    assert.equal(status, 200);
    assert.equal(json.totalQuotes, 5);
    assert.deepEqual(json.countsByStatus, {
      draft: 2, accepted: 1, declined: 1, expired: 1,
    });
    assert.deepEqual(json.totalValueCentsByStatus, {
      draft: 29700, accepted: 18700, declined: 11000, expired: 18700,
    });
    assert.deepEqual(json.openQuotes, { count: 2, totalValueCents: 29700 });
    assert.deepEqual(json.acceptedQuotes, { count: 1, totalValueCents: 18700 });
    assert.equal(json.expiringSoon.withinDays, 7);
    assert.equal(json.expiringSoon.count, 1);
    assert.equal(json.expiringSoon.totalValueCents, 18700);
    assert.deepEqual(json.expiringSoon.quotes, [{
      id: soon.id,
      customerName: 'Soon',
      expiryDate: dateOffset(3),
      totalCents: 18700,
    }]);
  });
});

describe('write rate limiting (day 4)', () => {
  // A fifth server with a tiny injected limit, so the limit can
  // be hit in three writes instead of sixty. The main server
  // above runs on the real default (60/minute) and its ~30
  // writes stay well under it.
  let server5;
  let baseUrl5;
  let tmpDir5;

  before(async () => {
    tmpDir5 = fs.mkdtempSync(path.join(os.tmpdir(), 'quoteapi-ratelimit-'));
    const store5 = new Store(path.join(tmpDir5, 'quotes.json'));
    server5 = createServer(store5, {
      apiKey: API_KEY,
      rateLimit: { max: 3, windowMs: 60_000 },
    });
    await new Promise((resolve) => server5.listen(0, resolve));
    baseUrl5 = `http://localhost:${server5.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server5.close(resolve));
    fs.rmSync(tmpDir5, { recursive: true, force: true });
  });

  it('the 4th write in the window is a 429 with Retry-After', async () => {
    // Every write attempt counts, authorised or not: a create,
    // a key guess, and a PATCH — three attempts, budget spent.
    const created = await request('POST', '/quotes', {
      body: validBody(), key: API_KEY, base: baseUrl5,
    });
    assert.equal(created.status, 201);
    const guess = await request('POST', '/quotes', { body: validBody(), base: baseUrl5 });
    assert.equal(guess.status, 401);
    const patched = await request('PATCH', `/quotes/${created.json.id}`, {
      body: { status: 'accepted' }, key: API_KEY, base: baseUrl5,
    });
    assert.equal(patched.status, 200);

    const limited = await request('POST', '/quotes', {
      body: validBody(), key: API_KEY, base: baseUrl5,
    });
    assert.equal(limited.status, 429);
    assert.equal(limited.json.code, 'RATE_LIMITED');
    assert.match(limited.json.message, /too many write requests/);
    assert.equal(typeof limited.json.correlationId, 'string');
    const retryAfter = Number(limited.headers.get('retry-after'));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60);
    // The rejected write created nothing.
    const list = await request('GET', '/quotes', { base: baseUrl5 });
    assert.equal(list.json.length, 1);
  });

  it('reads are not rate-limited, even with the write budget spent', async () => {
    // Runs after the test above, so this IP's write budget is
    // already exhausted; reads must still answer.
    for (const pathName of ['/health', '/quotes', '/summary']) {
      const { status } = await request('GET', pathName, { base: baseUrl5 });
      assert.equal(status, 200, pathName);
    }
  });

  it('rateLimit: false disables limiting for local dev and tests', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quoteapi-nolimit-'));
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const server = createServer(store, { apiKey: API_KEY, rateLimit: false });
    await new Promise((resolve) => server.listen(0, resolve));
    try {
      const base = `http://localhost:${server.address().port}`;
      for (let i = 0; i < 5; i += 1) {
        const { status } = await request('POST', '/quotes', {
          body: validBody(), key: API_KEY, base,
        });
        assert.equal(status, 201);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('GET /export.csv (day 5)', () => {
  let exportServer;
  let exportBase;
  let exportDir;

  before(async () => {
    exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quoteapi-export-'));
    const store = new Store(path.join(exportDir, 'quotes.json'));
    store.add(validBody({ customerName: 'Smith', expiryDate: dateOffset(10) }));
    store.add(validBody({ customerName: 'Jones', expiryDate: dateOffset(20) }));
    const pastDue = store.add(validBody({ customerName: 'Brown', expiryDate: dateOffset(-1) }));
    assert.equal(pastDue.status, 'expired'); // effective status on read
    exportServer = createServer(store, { apiKey: API_KEY });
    await new Promise((resolve) => exportServer.listen(0, resolve));
    exportBase = `http://localhost:${exportServer.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => exportServer.close(resolve));
    fs.rmSync(exportDir, { recursive: true, force: true });
  });

  it('exports header + rows without an API key, as a CSV download', async () => {
    const res = await fetch(`${exportBase}/export.csv`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /quotes\.csv/);
    const lines = (await res.text()).trim().split(/\r\n/);
    assert.equal(lines.length, 4); // header + 3 quotes
    assert.match(lines[0], /^id,customerName,/);
  });

  it('applies the same filters as the list', async () => {
    const byName = await (await fetch(`${exportBase}/export.csv?customerName=smi`)).text();
    assert.match(byName, /Smith/);
    assert.doesNotMatch(byName, /Jones/);
    const byStatus = await (await fetch(`${exportBase}/export.csv?status=draft`)).text();
    assert.match(byStatus, /Smith/);
    assert.doesNotMatch(byStatus, /Brown/);
    const byExpiry = await (
      await fetch(`${exportBase}/export.csv?expiringBefore=${dateOffset(15)}`)
    ).text();
    assert.match(byExpiry, /Smith/);
    assert.doesNotMatch(byExpiry, /Jones/);
  });

  it('exports a past-due draft as expired', async () => {
    const csv = await (await fetch(`${exportBase}/export.csv?status=expired`)).text();
    assert.match(csv, /Brown/);
    assert.match(csv, /,expired,/);
  });

  it('rejects a bad filter with the same 400 shape as the list', async () => {
    const res = await fetch(`${exportBase}/export.csv?status=nope`);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'VALIDATION_ERROR');
    assert.match(body.message, /invalid status/);
  });
});
