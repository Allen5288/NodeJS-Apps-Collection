// Day 5 tests: GET /export.csv (RFC 4180, same filters as the
// list) and per-IP write rate limiting (429 + Retry-After).
// Time is injected — the limiter takes `now`, the server takes
// options.now — so window resets are exact, never slept out.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { bookingsToCsv, escapeCsvField, COLUMNS } from '../src/csv.js';
import { FixedWindowRateLimiter, rateLimiterFromEnv } from '../src/rateLimit.js';

const API_KEY = 'test-key-123';
const TODAY = '2026-12-19';

function hire(overrides = {}) {
  return {
    customerName: 'Patel Constructions',
    equipmentName: 'Concrete mixer 3.5cu ft',
    quantity: 1,
    startDate: '2026-12-19',
    endDate: '2026-12-21',
    dailyRateCents: 4500,
    depositCents: 20000,
    ...overrides,
  };
}

describe('csv formatting (RFC 4180)', () => {
  it('quotes fields with commas, quotes and line breaks; doubles quotes', () => {
    assert.equal(escapeCsvField('Patel, J.'), '"Patel, J."');
    assert.equal(escapeCsvField('say "hi"'), '"say ""hi"""');
    assert.equal(escapeCsvField('line1\nline2'), '"line1\nline2"');
    assert.equal(escapeCsvField('plain'), 'plain');
    assert.equal(escapeCsvField(null), '');
    assert.equal(escapeCsvField(undefined), '');
    assert.equal(escapeCsvField(0), '0');
  });

  it('neutralises spreadsheet formulas with a leading apostrophe', () => {
    assert.equal(escapeCsvField('=1+1'), "'=1+1");
    assert.equal(escapeCsvField('@SUM(A1)'), "'@SUM(A1)");
  });

  it('header-only file for an empty book, CRLF terminated', () => {
    assert.equal(bookingsToCsv([]), `${COLUMNS.join(',')}\r\n`);
  });

  it('settlement columns are blank, not zero, before a return', () => {
    const csv = bookingsToCsv([{
      id: 1, customerName: 'Patel, J.', equipmentName: 'Wheelbarrow',
      quantity: 2, startDate: '2026-12-19', endDate: '2026-12-19',
      status: 'booked', hireDays: 1, dailyRateCents: 1000,
      hireSubtotalCents: 2000, gstCents: 200, hireTotalCents: 2200,
      depositTotalCents: 5000, amountDueAtPickupCents: 7200,
      createdAt: 'x', updatedAt: 'y',
    }]);
    const [header, row, tail] = csv.split('\r\n');
    assert.equal(header, COLUMNS.join(','));
    assert.equal(tail, '');
    assert.ok(row.startsWith('1,"Patel, J.",Wheelbarrow,2,'));
    // returnedDate, lateDays, lateFeeTotalCents,
    // depositRefundCents, balanceOwedCents all blank:
    assert.ok(row.includes('7200,,,,,,x,y'), row);
  });
});

describe('FixedWindowRateLimiter with injected clock', () => {
  it('allows up to max, then rejects with Retry-After seconds', () => {
    const limiter = new FixedWindowRateLimiter({ max: 2, windowMs: 60_000 });
    assert.equal(limiter.check('1.2.3.4', 0).allowed, true);
    assert.equal(limiter.check('1.2.3.4', 1000).remaining, 0);
    const rejected = limiter.check('1.2.3.4', 30_000);
    assert.equal(rejected.allowed, false);
    assert.equal(rejected.retryAfterSeconds, 30);
  });

  it('a rejected attempt does not extend the window; it resets', () => {
    const limiter = new FixedWindowRateLimiter({ max: 1, windowMs: 10_000 });
    assert.equal(limiter.check('ip', 0).allowed, true);
    assert.equal(limiter.check('ip', 9000).allowed, false);
    assert.equal(limiter.check('ip', 10_000).allowed, true);
  });

  it('buckets are per key: one client cannot spend another\'s budget', () => {
    const limiter = new FixedWindowRateLimiter({ max: 1, windowMs: 60_000 });
    assert.equal(limiter.check('10.0.0.1', 0).allowed, true);
    assert.equal(limiter.check('10.0.0.1', 1).allowed, false);
    assert.equal(limiter.check('10.0.0.2', 1).allowed, true);
  });

  it('env config: 0 disables, junk falls back to the default', () => {
    assert.equal(rateLimiterFromEnv({ HIRE_RATE_LIMIT_MAX: '0' }), null);
    assert.equal(rateLimiterFromEnv({ HIRE_RATE_LIMIT_MAX: 'soon' }).max, 60);
    assert.equal(rateLimiterFromEnv({}).windowMs, 60_000);
    assert.equal(
      rateLimiterFromEnv({ HIRE_RATE_LIMIT_MAX: '5', HIRE_RATE_LIMIT_WINDOW_MS: '0' }).windowMs,
      60_000,
    );
  });
});

describe('GET /export.csv reuses the list filters', () => {
  let server; let baseUrl; let tmpDir;
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hireapi-export-'));
    server = createServer(
      new Store(path.join(tmpDir, 'hire-bookings.json')),
      { apiKey: API_KEY, today: TODAY },
    );
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}`;
    const post = (body) => fetch(`${baseUrl}/hire-bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': API_KEY },
      body: JSON.stringify(body),
    });
    assert.equal((await post(hire({ customerName: 'Patel, J. Constructions' }))).status, 201);
    assert.equal((await post(hire({
      customerName: 'Nguyen Builders', equipmentName: 'Wheelbarrow',
      startDate: '2026-12-22', endDate: '2026-12-22',
    }))).status, 201);
  });
  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves text/csv with a download filename, escaped names', async () => {
    const res = await fetch(`${baseUrl}/export.csv`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /hire-bookings\.csv/);
    const text = await res.text();
    assert.ok(text.startsWith(`${COLUMNS.join(',')}\r\n`));
    assert.ok(text.includes('"Patel, J. Constructions"'));
    assert.ok(text.includes('Nguyen Builders'));
    assert.ok(text.endsWith('\r\n'));
  });

  it('?customer=, ?equipment=, ?outOn= and ?status= narrow the file', async () => {
    const byCustomer = await (await fetch(`${baseUrl}/export.csv?customer=nguyen`)).text();
    assert.ok(byCustomer.includes('Nguyen Builders'));
    assert.ok(!byCustomer.includes('Patel'));
    const byOutOn = await (await fetch(`${baseUrl}/export.csv?outOn=2026-12-20`)).text();
    assert.ok(byOutOn.includes('Patel'));
    assert.ok(!byOutOn.includes('Nguyen'));
    const none = await (await fetch(`${baseUrl}/export.csv?status=returned`)).text();
    assert.equal(none, `${COLUMNS.join(',')}\r\n`);
  });

  it('invalid filters are the same 400s as the list', async () => {
    const badStatus = await fetch(`${baseUrl}/export.csv?status=lost`);
    assert.equal(badStatus.status, 400);
    assert.match((await badStatus.json()).message, /invalid status/);
    const badDate = await fetch(`${baseUrl}/export.csv?outOn=2026-02-30`);
    assert.equal(badDate.status, 400);
  });
});

describe('write rate limiting over HTTP', () => {
  let server; let baseUrl; let tmpDir; let clock;
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hireapi-ratelimit-'));
    clock = 1_000_000;
    server = createServer(
      new Store(path.join(tmpDir, 'hire-bookings.json')),
      {
        apiKey: API_KEY,
        today: TODAY,
        rateLimit: { max: 2, windowMs: 60_000 },
        now: () => clock,
      },
    );
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}`;
  });
  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const post = (headers = {}) => fetch(`${baseUrl}/hire-bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(hire()),
  });

  it('third write in the window is 429 RATE_LIMITED + Retry-After', async () => {
    assert.equal((await post({ 'x-api-key': API_KEY })).status, 201);
    // A keyless write still counts — key guessing is not free.
    assert.equal((await post()).status, 401);
    const limited = await post({ 'x-api-key': API_KEY });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '60');
    const body = await limited.json();
    assert.equal(body.code, 'RATE_LIMITED');
    assert.ok(body.correlationId);
  });

  it('reads stay unlimited while writes are limited', async () => {
    for (const pathName of ['/health', '/hire-bookings', '/export.csv', '/summary']) {
      assert.equal((await fetch(`${baseUrl}${pathName}`)).status, 200, pathName);
    }
  });

  it('writes work again once the injected clock passes the window', async () => {
    clock += 60_000;
    assert.equal((await post({ 'x-api-key': API_KEY })).status, 201);
  });
});
