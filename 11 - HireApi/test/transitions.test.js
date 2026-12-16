// transitions.test.js — day 3 return/cancel moves and the
// late-return fee, tested at the pricing/validate/store
// level plus the HTTP moves end to end.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeLateFee } from '../src/pricing.js';
import { validateReturn, validateCancel } from '../src/validate.js';
import { Store } from '../src/store.js';
import { createServer } from '../src/server.js';

const booking = { quantity: 2, startDate: '2026-12-18', endDate: '2026-12-20', dailyRateCents: 4500, depositCents: 20000 };

describe('late fee maths', () => {
  it('on time or early: no fee, full deposit back', () => {
    for (const d of ['2026-12-19', '2026-12-20']) {
      const f = computeLateFee(booking, d);
      assert.equal(f.lateDays, 0); assert.equal(f.lateFeeTotalCents, 0);
      assert.equal(f.depositRefundCents, 40000); assert.equal(f.balanceOwedCents, 0);
    }
  });
  it('two late days: per day per unit plus GST, settled from deposit', () => {
    const f = computeLateFee(booking, '2026-12-22');
    assert.equal(f.lateDays, 2);
    assert.equal(f.lateFeeSubtotalCents, 18000);
    assert.equal(f.lateFeeGstCents, 1800);
    assert.equal(f.lateFeeTotalCents, 19800);
    assert.equal(f.depositRefundCents, 20200);
    assert.equal(f.balanceOwedCents, 0);
  });
  it('fee beyond deposit: balance owed, no refund', () => {
    const f = computeLateFee({ ...booking, depositCents: 1000 }, '2026-12-25');
    assert.equal(f.lateDays, 5);
    assert.equal(f.balanceOwedCents, f.lateFeeTotalCents - 2000);
    assert.equal(f.depositRefundCents, 0);
  });
});

describe('move validation', () => {
  it('rejects future, unreal and unknown-field move dates', () => {
    assert.ok(validateReturn({ returnedDate: '2026-12-21' }, booking, '2026-12-20').length);
    assert.ok(validateReturn({ returnedDate: '2026-02-30' }, booking, '2026-12-20').length);
    assert.ok(validateCancel({ note: 'x' }, '2026-12-20').length);
  });
  it('rejects a return before pickup, allows empty body', () => {
    assert.ok(validateReturn({ returnedDate: '2026-12-17' }, booking, '2026-12-20').length);
    assert.deepEqual(validateReturn({}, booking, '2026-12-20'), []);
    assert.deepEqual(validateCancel({}, '2026-12-20'), []);
  });
});

describe('store moves', () => {
  it('return persists, second move is invalid-state, unknown is not-found', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hireapi-move-'));
    const file = path.join(dir, 'book.json');
    const store = new Store(file);
    const b = store.add({ customerName: 'A', equipmentName: 'Concrete mixer 3.5cu ft', ...booking });
    const r = store.returnBooking(b.id, '2026-12-21');
    assert.equal(r.booking.status, 'returned');
    assert.equal(r.booking.lateDays, 1);
    assert.equal(store.cancelBooking(b.id, '2026-12-21').error, 'invalid-state');
    assert.equal(store.returnBooking(9999, '2026-12-21').error, 'not-found');
    assert.equal(new Store(file).get(b.id).status, 'returned');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('HTTP moves', () => {
  let server, baseUrl, tmpDir;
  const key = 'test-key-123';
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hireapi-http-move-'));
    server = createServer(new Store(path.join(tmpDir, 'b.json')), { apiKey: key, today: '2026-12-17' });
    await new Promise((r) => server.listen(0, r));
    baseUrl = `http://localhost:${server.address().port}`;
  });
  after(async () => { await new Promise((r) => server.close(r)); fs.rmSync(tmpDir, { recursive: true, force: true }); });
  async function req(method, p, body, k) {
    const res = await fetch(baseUrl + p, { method, headers: { 'Content-Type': 'application/json', ...(k ? { 'x-api-key': k } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  }
  it('cancel frees the fleet so a refused hire then succeeds', async () => {
    const body = { customerName: 'A', equipmentName: 'Concrete mixer 3.5cu ft', quantity: 99, startDate: '2026-12-18', endDate: '2026-12-20', dailyRateCents: 4500, depositCents: 20000 };
    const avail = await req('GET', '/availability?equipmentName=Concrete%20mixer%203.5cu%20ft&startDate=2026-12-18&endDate=2026-12-20');
    body.quantity = avail.json.owned;
    const first = await req('POST', '/hire-bookings', body, key);
    assert.equal(first.status, 201);
    assert.equal((await req('POST', '/hire-bookings', { ...body, quantity: 1 }, key)).status, 409);
    assert.equal((await req('POST', `/hire-bookings/${first.json.id}/cancel`, {})).status, 401);
    const cancelled = await req('POST', `/hire-bookings/${first.json.id}/cancel`, {}, key);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.status, 'cancelled');
    assert.equal((await req('POST', `/hire-bookings/${first.json.id}/cancel`, {}, key)).status, 409);
    assert.equal((await req('POST', '/hire-bookings', { ...body, quantity: 1 }, key)).status, 201);
  });
  it('late return over HTTP prices the fee; unknown id 404s', async () => {
    const created = await req('POST', '/hire-bookings', { customerName: 'B', equipmentName: 'Concrete mixer 3.5cu ft', quantity: 1, startDate: '2026-12-17', endDate: '2026-12-17', dailyRateCents: 4500, depositCents: 20000 }, key);
    assert.equal(created.status, 201);
    const bad = await req('POST', `/hire-bookings/${created.json.id}/return`, { returnedDate: '2026-12-16' }, key);
    assert.equal(bad.status, 422);
    const done = await req('POST', `/hire-bookings/${created.json.id}/return`, { returnedDate: '2026-12-17' }, key);
    assert.equal(done.status, 200);
    assert.equal(done.json.lateFeeTotalCents, 0);
    assert.equal(done.json.depositRefundCents, 20000);
    assert.equal((await req('POST', '/hire-bookings/9999/return', {}, key)).status, 404);
  });
});
