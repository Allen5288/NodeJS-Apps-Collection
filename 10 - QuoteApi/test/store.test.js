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
