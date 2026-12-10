import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canTransition, effectiveStatus, expiredDraftIds } from '../src/transitions.js';

// All dates are computed from "today", so the tests cannot go
// stale: a date 30 days out is always in the future, a date 1 day
// back is always past, whichever day the suite runs.
function dateOffset(days) {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function quote(overrides = {}) {
  return { id: 1, status: 'draft', expiryDate: dateOffset(30), ...overrides };
}

describe('canTransition', () => {
  it('allows draft -> accepted and draft -> declined, and nothing else out of draft', () => {
    assert.equal(canTransition('draft', 'accepted'), true);
    assert.equal(canTransition('draft', 'declined'), true);
    assert.equal(canTransition('draft', 'draft'), false);
    assert.equal(canTransition('draft', 'expired'), false);
  });

  it('rejects every move out of a terminal status', () => {
    for (const from of ['accepted', 'declined', 'expired']) {
      for (const to of ['draft', 'accepted', 'declined', 'expired']) {
        assert.equal(canTransition(from, to), false, `${from} -> ${to}`);
      }
    }
  });

  it('rejects unknown statuses on either side', () => {
    assert.equal(canTransition('pending', 'accepted'), false);
    assert.equal(canTransition('draft', 'pending'), false);
    assert.equal(canTransition(undefined, 'accepted'), false);
  });
});

describe('effectiveStatus', () => {
  const today = dateOffset(0);

  it('reports a draft past its expiry as expired', () => {
    assert.equal(effectiveStatus(quote({ expiryDate: dateOffset(-1) }), today), 'expired');
  });

  it('a draft expiring today is already expired', () => {
    assert.equal(effectiveStatus(quote({ expiryDate: dateOffset(0) }), today), 'expired');
  });

  it('a draft with a future expiry stays draft', () => {
    assert.equal(effectiveStatus(quote({ expiryDate: dateOffset(7) }), today), 'draft');
  });

  it('an accepted quote stays accepted past its expiry', () => {
    const accepted = quote({ status: 'accepted', expiryDate: dateOffset(-5) });
    assert.equal(effectiveStatus(accepted, today), 'accepted');
  });

  it('a declined quote stays declined past its expiry', () => {
    const declined = quote({ status: 'declined', expiryDate: dateOffset(-5) });
    assert.equal(effectiveStatus(declined, today), 'declined');
  });

  it('an already-expired quote stays expired', () => {
    const expired = quote({ status: 'expired', expiryDate: dateOffset(-5) });
    assert.equal(effectiveStatus(expired, today), 'expired');
  });
});

describe('expiredDraftIds', () => {
  const today = dateOffset(0);

  it('picks out only the past-due drafts, in stored order', () => {
    const quotes = [
      quote({ id: 1, expiryDate: dateOffset(30) }),
      quote({ id: 2, expiryDate: dateOffset(-1) }),
      quote({ id: 3, status: 'accepted', expiryDate: dateOffset(-9) }),
      quote({ id: 4, expiryDate: dateOffset(0) }),
      quote({ id: 5, status: 'declined', expiryDate: dateOffset(-3) }),
    ];
    assert.deepEqual(expiredDraftIds(quotes, today), [2, 4]);
  });

  it('returns an empty list when nothing is due', () => {
    const quotes = [quote({ id: 1, expiryDate: dateOffset(30) })];
    assert.deepEqual(expiredDraftIds(quotes, today), []);
    assert.deepEqual(expiredDraftIds([], today), []);
  });
});
