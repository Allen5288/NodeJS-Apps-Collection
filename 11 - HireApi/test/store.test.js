import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';

let tmpDir;
before(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hireapi-store-')); });
after(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

function input(overrides = {}) {
  return {
    customerName: '  Patel Constructions  ',
    equipmentName: 'Concrete mixer 3.5cu ft',
    quantity: 1,
    startDate: '2026-12-18',
    endDate: '2026-12-20',
    dailyRateCents: 4500,
    depositCents: 20000,
    ...overrides,
  };
}

describe('Store', () => {
  it('adds a booked hire with pricing and trimmed names, and persists it', () => {
    const file = path.join(tmpDir, 'a.json');
    const store = new Store(file);
    const booking = store.add(input());
    assert.equal(booking.id, 1);
    assert.equal(booking.status, 'booked');
    assert.equal(booking.customerName, 'Patel Constructions');
    assert.equal(booking.hireDays, 3);
    assert.equal(booking.amountDueAtPickupCents, 34850);
    const reloaded = new Store(file);
    assert.deepEqual(reloaded.get(1), booking);
    assert.equal(reloaded.get(99), null);
  });
  it('lists soonest pickup first and filters by status', () => {
    const store = new Store(path.join(tmpDir, 'b.json'));
    store.add(input({ startDate: '2026-12-20', endDate: '2026-12-21' }));
    store.add(input({ startDate: '2026-12-16', endDate: '2026-12-16' }));
    assert.deepEqual(store.list().map((b) => b.id), [2, 1]);
    assert.equal(store.list({ status: 'booked' }).length, 2);
  });
  it('returns copies, so callers cannot mutate the book', () => {
    const store = new Store(path.join(tmpDir, 'c.json'));
    const booking = store.add(input());
    booking.customerName = 'Changed';
    assert.equal(store.get(1).customerName, 'Patel Constructions');
  });
  it('refuses to overwrite a corrupt file', () => {
    const file = path.join(tmpDir, 'd.json');
    fs.writeFileSync(file, '{not json');
    const store = new Store(file);
    assert.throws(() => store.add(input()), /corrupt/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{not json');
    assert.deepEqual(store.list(), []);
  });
});
