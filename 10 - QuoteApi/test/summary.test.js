import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, summariseQuotes } from '../src/summary.js';

// A pinned "today", so these tests never go stale: every quote
// below is placed relative to 2026-12-13 by hand.
const TODAY = '2026-12-13';

function quote(overrides = {}) {
  return {
    id: 1,
    customerName: 'Smith',
    expiryDate: '2027-01-12',
    status: 'draft',
    totalCents: 18700,
    ...overrides,
  };
}

describe('summariseQuotes', () => {
  it('an empty book summarises to zeros with every status key present', () => {
    const summary = summariseQuotes([], TODAY);
    assert.equal(summary.totalQuotes, 0);
    assert.deepEqual(summary.countsByStatus, {
      draft: 0,
      accepted: 0,
      declined: 0,
      expired: 0,
    });
    assert.deepEqual(summary.totalValueCentsByStatus, {
      draft: 0,
      accepted: 0,
      declined: 0,
      expired: 0,
    });
    assert.deepEqual(summary.openQuotes, { count: 0, totalValueCents: 0 });
    assert.deepEqual(summary.acceptedQuotes, { count: 0, totalValueCents: 0 });
    assert.deepEqual(summary.expiringSoon, {
      withinDays: 7,
      count: 0,
      totalValueCents: 0,
      quotes: [],
    });
  });

  it('counts and values quotes by status, in stored totalCents', () => {
    const summary = summariseQuotes([
      quote({ id: 1, status: 'draft', totalCents: 18700 }),
      quote({ id: 2, status: 'draft', totalCents: 11000 }),
      quote({ id: 3, status: 'accepted', totalCents: 22000 }),
      quote({ id: 4, status: 'declined', totalCents: 5500 }),
    ], TODAY);
    assert.equal(summary.totalQuotes, 4);
    assert.deepEqual(summary.countsByStatus, {
      draft: 2,
      accepted: 1,
      declined: 1,
      expired: 0,
    });
    assert.deepEqual(summary.totalValueCentsByStatus, {
      draft: 29700,
      accepted: 22000,
      declined: 5500,
      expired: 0,
    });
    // Open = the live drafts; accepted is reported on its own.
    assert.deepEqual(summary.openQuotes, { count: 2, totalValueCents: 29700 });
    assert.deepEqual(summary.acceptedQuotes, { count: 1, totalValueCents: 22000 });
  });

  it('a past-due draft counts as expired, not open — the effective status', () => {
    const summary = summariseQuotes([
      // Stored draft, expiry yesterday: dead, not pipeline.
      quote({ id: 1, status: 'draft', expiryDate: '2026-12-12', totalCents: 18700 }),
      // Expiring today is already expired too.
      quote({ id: 2, status: 'draft', expiryDate: TODAY, totalCents: 11000 }),
      quote({ id: 3, status: 'draft', expiryDate: '2027-01-12', totalCents: 22000 }),
    ], TODAY);
    assert.equal(summary.countsByStatus.expired, 2);
    assert.equal(summary.totalValueCentsByStatus.expired, 29700);
    assert.deepEqual(summary.openQuotes, { count: 1, totalValueCents: 22000 });
  });

  it('an accepted quote past its expiry still counts as accepted', () => {
    const summary = summariseQuotes([
      quote({ id: 1, status: 'accepted', expiryDate: '2026-12-01', totalCents: 18700 }),
    ], TODAY);
    assert.equal(summary.countsByStatus.accepted, 1);
    assert.equal(summary.countsByStatus.expired, 0);
    assert.deepEqual(summary.acceptedQuotes, { count: 1, totalValueCents: 18700 });
    // And it is never on the chase list: it is already won.
    assert.equal(summary.expiringSoon.count, 0);
  });

  it('expiring soon: live drafts within 7 days, boundary included, soonest first', () => {
    const summary = summariseQuotes([
      quote({ id: 1, customerName: 'Edge', expiryDate: '2026-12-20', totalCents: 11000 }),
      quote({ id: 2, customerName: 'Soon', expiryDate: '2026-12-15', totalCents: 18700 }),
      // 8 days out: not soon yet.
      quote({ id: 3, customerName: 'Later', expiryDate: '2026-12-21', totalCents: 22000 }),
      // Declined and expired quotes are not chased, however soon.
      quote({ id: 4, customerName: 'Declined', status: 'declined', expiryDate: '2026-12-14' }),
      quote({ id: 5, customerName: 'Dead', status: 'draft', expiryDate: '2026-12-12' }),
    ], TODAY);
    assert.equal(summary.expiringSoon.withinDays, 7);
    assert.equal(summary.expiringSoon.count, 2);
    assert.equal(summary.expiringSoon.totalValueCents, 29700);
    assert.deepEqual(summary.expiringSoon.quotes, [
      { id: 2, customerName: 'Soon', expiryDate: '2026-12-15', totalCents: 18700 },
      { id: 1, customerName: 'Edge', expiryDate: '2026-12-20', totalCents: 11000 },
    ]);
  });

  it('addDays crosses month and year boundaries in UTC', () => {
    assert.equal(addDays('2026-12-13', 7), '2026-12-20');
    assert.equal(addDays('2026-12-30', 7), '2027-01-06');
    assert.equal(addDays('2028-02-24', 7), '2028-03-02'); // leap year
  });
});
