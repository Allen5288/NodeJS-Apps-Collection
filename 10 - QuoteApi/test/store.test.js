import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';

function dateOffset(days) {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function sampleQuote(overrides = {}) {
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

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quoteapi-store-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Store', () => {
  it('starts empty when no file exists yet', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    assert.deepEqual(store.list(), []);
    assert.equal(store.get(1), null);
  });

  it('adds a quote as draft with computed totals', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const quote = store.add(sampleQuote());
    assert.equal(quote.id, 1);
    assert.equal(quote.status, 'draft');
    assert.equal(quote.subtotalCents, 17000);
    assert.equal(quote.gstCents, 1700);
    assert.equal(quote.totalCents, 18700);
    assert.ok(quote.createdAt);
    assert.equal(quote.updatedAt, quote.createdAt);
  });

  it('trims names and line descriptions on add', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const quote = store.add(sampleQuote({
      customerName: '  Smith  ',
      lineItems: [{ description: '  Tap washer  ', qty: 1, unitPriceCents: 100 }],
    }));
    assert.equal(quote.customerName, 'Smith');
    assert.equal(quote.lineItems[0].description, 'Tap washer');
  });

  it('persists across a reload — ids keep incrementing', () => {
    const file = path.join(tmpDir, 'quotes.json');
    const store = new Store(file);
    store.add(sampleQuote());
    const reloaded = new Store(file);
    assert.equal(reloaded.list().length, 1);
    assert.equal(reloaded.add(sampleQuote({ customerName: 'Jones' })).id, 2);
    assert.equal(reloaded.list().length, 2);
  });

  it('lists soonest expiry first, then id', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    store.add(sampleQuote({ expiryDate: dateOffset(60) }));
    store.add(sampleQuote({ expiryDate: dateOffset(7) }));
    store.add(sampleQuote({ expiryDate: dateOffset(60) }));
    const ids = store.list().map((q) => q.id);
    assert.deepEqual(ids, [2, 1, 3]);
  });

  it('filters the list by exact status', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    store.add(sampleQuote());
    store.add(sampleQuote({ customerName: 'Jones' }));
    assert.equal(store.list({ status: 'draft' }).length, 2);
    assert.deepEqual(store.list({ status: 'accepted' }), []);
  });

  it('writes the file atomically — no .tmp file is left behind', () => {
    const file = path.join(tmpDir, 'quotes.json');
    const store = new Store(file);
    store.add(sampleQuote());
    assert.equal(fs.existsSync(`${file}.tmp`), false);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.quotes.length, 1);
    assert.equal(saved.quotes[0].totalCents, 18700);
  });

  it('a corrupt file loads empty and refuses to save over it', () => {
    const file = path.join(tmpDir, 'quotes.json');
    fs.writeFileSync(file, '{not json');
    const store = new Store(file);
    assert.deepEqual(store.list(), []);
    assert.throws(
      () => store.add(sampleQuote()),
      /store file is corrupt/,
    );
    assert.equal(fs.readFileSync(file, 'utf8'), '{not json');
  });
});

describe('Store status transitions', () => {
  it('moves a draft to accepted and persists it across a reload', () => {
    const file = path.join(tmpDir, 'quotes.json');
    const store = new Store(file);
    const created = store.add(sampleQuote());
    const updated = store.updateStatus(created.id, 'accepted');
    assert.equal(updated.status, 'accepted');
    assert.equal(updated.id, created.id);
    // Accepting does not re-price the quote.
    assert.equal(updated.totalCents, 18700);
    assert.equal(updated.subtotalCents, 17000);
    const reloaded = new Store(file);
    assert.equal(reloaded.get(created.id).status, 'accepted');
  });

  it('moves a draft to declined', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const created = store.add(sampleQuote());
    const updated = store.updateStatus(created.id, 'declined');
    assert.equal(updated.status, 'declined');
    assert.equal(store.get(created.id).status, 'declined');
  });

  it('returns null when the id does not exist', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    assert.equal(store.updateStatus(999, 'accepted'), null);
  });

  it('refuses a second transition out of accepted', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const created = store.add(sampleQuote());
    store.updateStatus(created.id, 'accepted');
    assert.throws(
      () => store.updateStatus(created.id, 'declined'),
      (err) => err.code === 'INVALID_TRANSITION'
        && /cannot move quote from accepted to declined/.test(err.message),
    );
    assert.equal(store.get(created.id).status, 'accepted');
  });

  it('refuses a second transition out of declined', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const created = store.add(sampleQuote());
    store.updateStatus(created.id, 'declined');
    assert.throws(
      () => store.updateStatus(created.id, 'accepted'),
      (err) => err.code === 'INVALID_TRANSITION'
        && /cannot move quote from declined to accepted/.test(err.message),
    );
  });

  it('refuses to accept a draft whose expiry has passed', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    // The store itself does not validate dates (validate.js does),
    // so a past-due draft can be seeded here to test the machine.
    const created = store.add(sampleQuote({ expiryDate: dateOffset(-2) }));
    assert.throws(
      () => store.updateStatus(created.id, 'accepted'),
      (err) => err.code === 'INVALID_TRANSITION'
        && /cannot move quote from expired to accepted/.test(err.message),
    );
  });
});

describe('Store expiry', () => {
  it('reports a past-due draft as expired on get and list', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const pastDue = store.add(sampleQuote({ expiryDate: dateOffset(-2) }));
    const live = store.add(sampleQuote({ expiryDate: dateOffset(30) }));
    assert.equal(store.get(pastDue.id).status, 'expired');
    assert.equal(store.get(live.id).status, 'draft');
    assert.deepEqual(store.list().map((q) => q.status), ['expired', 'draft']);
  });

  it('filters by effective status: ?status=expired finds it, ?status=draft excludes it', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    store.add(sampleQuote({ expiryDate: dateOffset(-2) }));
    store.add(sampleQuote({ expiryDate: dateOffset(30) }));
    assert.equal(store.list({ status: 'expired' }).length, 1);
    assert.equal(store.list({ status: 'draft' }).length, 1);
  });

  it('sweepExpired persists expired and returns the ids', () => {
    const file = path.join(tmpDir, 'quotes.json');
    const store = new Store(file);
    const pastDue = store.add(sampleQuote({ expiryDate: dateOffset(-2) }));
    store.add(sampleQuote({ expiryDate: dateOffset(30) }));
    const result = store.sweepExpired();
    assert.deepEqual(result, { expiredCount: 1, expiredIds: [pastDue.id] });
    // The file now stores `expired`, not just the read view.
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.quotes.find((q) => q.id === pastDue.id).status, 'expired');
    const reloaded = new Store(file);
    assert.equal(reloaded.get(pastDue.id).status, 'expired');
  });

  it('sweepExpired leaves accepted quotes alone and returns zero when nothing is due', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const accepted = store.add(sampleQuote({ expiryDate: dateOffset(30) }));
    store.updateStatus(accepted.id, 'accepted');
    const result = store.sweepExpired();
    assert.deepEqual(result, { expiredCount: 0, expiredIds: [] });
    assert.equal(store.get(accepted.id).status, 'accepted');
  });

  it('an accepted quote past its expiry still reads as accepted', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    // Accepted while live, then the date passes: the acceptance
    // stands, and the sweep must not touch it.
    const created = store.add(sampleQuote({ expiryDate: dateOffset(30) }));
    store.updateStatus(created.id, 'accepted');
    const file = path.join(tmpDir, 'quotes.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    saved.quotes[0].expiryDate = dateOffset(-5);
    fs.writeFileSync(file, JSON.stringify(saved, null, 2));
    const reloaded = new Store(file);
    assert.equal(reloaded.get(created.id).status, 'accepted');
    assert.deepEqual(reloaded.sweepExpired(), { expiredCount: 0, expiredIds: [] });
  });
});

describe('Store list filters and line-item breakdown', () => {
  it('the create response carries a per-line breakdown that sums to the subtotal', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const quote = store.add(sampleQuote());
    // 2 x 2500 = 5000 for the washer, 1 x 12000 for the labour.
    assert.deepEqual(
      quote.lineItems.map((item) => item.lineTotalCents),
      [5000, 12000],
    );
    assert.equal(
      quote.lineItems.reduce((sum, item) => sum + item.lineTotalCents, 0),
      quote.subtotalCents,
    );
    // The original fields are still there, unchanged.
    assert.equal(quote.lineItems[0].description, 'Tap washer');
    assert.equal(quote.lineItems[0].qty, 2);
    assert.equal(quote.lineItems[0].unitPriceCents, 2500);
  });

  it('get and list carry the breakdown too', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const created = store.add(sampleQuote());
    assert.equal(store.get(created.id).lineItems[0].lineTotalCents, 5000);
    assert.equal(store.list()[0].lineItems[1].lineTotalCents, 12000);
  });

  it('the breakdown is derived on read, not stored in the file', () => {
    const file = path.join(tmpDir, 'quotes.json');
    const store = new Store(file);
    store.add(sampleQuote());
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    // The stored line has only the three fields the client sent.
    assert.deepEqual(Object.keys(saved.quotes[0].lineItems[0]).sort(), [
      'description',
      'qty',
      'unitPriceCents',
    ]);
    // A quote reloaded from that file still reads with a breakdown.
    const reloaded = new Store(file);
    assert.equal(reloaded.get(1).lineItems[0].lineTotalCents, 5000);
  });

  it('filters by customer name: case-insensitive substring', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    store.add(sampleQuote({ customerName: 'Smith' }));
    store.add(sampleQuote({ customerName: 'Smythe' }));
    store.add(sampleQuote({ customerName: 'Jones' }));
    assert.deepEqual(
      store.list({ customerName: 'smi' }).map((q) => q.customerName),
      ['Smith'],
    );
    assert.deepEqual(
      store.list({ customerName: 'SMITH' }).map((q) => q.customerName),
      ['Smith'],
    );
    assert.deepEqual(store.list({ customerName: 'zzz' }), []);
  });

  it('filters by expiry strictly before a date — the date itself is excluded', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    store.add(sampleQuote({ customerName: 'Soon', expiryDate: dateOffset(5) }));
    store.add(sampleQuote({ customerName: 'Edge', expiryDate: dateOffset(10) }));
    store.add(sampleQuote({ customerName: 'Later', expiryDate: dateOffset(30) }));
    assert.deepEqual(
      store.list({ expiringBefore: dateOffset(10) }).map((q) => q.customerName),
      ['Soon'],
    );
    assert.deepEqual(
      store.list({ expiringBefore: dateOffset(30) }).map((q) => q.customerName),
      ['Soon', 'Edge'],
    );
  });

  it('filters combine: status with customer name, and status with expiry', () => {
    const store = new Store(path.join(tmpDir, 'quotes.json'));
    const acceptedSmith = store.add(sampleQuote({ customerName: 'Smith', expiryDate: dateOffset(5) }));
    const draftSmith = store.add(sampleQuote({ customerName: 'Smith', expiryDate: dateOffset(7) }));
    store.add(sampleQuote({ customerName: 'Jones', expiryDate: dateOffset(30) }));
    store.updateStatus(acceptedSmith.id, 'accepted');
    // Only the accepted Smith, not the draft one.
    assert.deepEqual(
      store.list({ status: 'accepted', customerName: 'smith' }).map((q) => q.id),
      [acceptedSmith.id],
    );
    // Only the draft Smith expiring before day 10 — the accepted
    // Smith is excluded by status, Jones by the date.
    assert.deepEqual(
      store.list({ status: 'draft', expiringBefore: dateOffset(10) }).map((q) => q.id),
      [draftSmith.id],
    );
  });
});
