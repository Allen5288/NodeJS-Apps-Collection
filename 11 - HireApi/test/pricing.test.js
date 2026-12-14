import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hireDays, computePricing } from '../src/pricing.js';

describe('hireDays', () => {
  it('counts pickup and return days (Fri to Sun is 3)', () => {
    assert.equal(hireDays('2026-12-18', '2026-12-20'), 3);
  });
  it('counts a same-day hire as 1', () => {
    assert.equal(hireDays('2026-12-18', '2026-12-18'), 1);
  });
  it('crosses a month boundary', () => {
    assert.equal(hireDays('2026-12-30', '2027-01-02'), 4);
  });
});

describe('computePricing', () => {
  it('prices days x quantity x rate, GST on hire only, deposit separate', () => {
    const pricing = computePricing({
      quantity: 2,
      startDate: '2026-12-18',
      endDate: '2026-12-20',
      dailyRateCents: 4500,
      depositCents: 20000,
    });
    assert.deepEqual(pricing, {
      hireDays: 3,
      hireSubtotalCents: 27000,
      gstCents: 2700,
      hireTotalCents: 29700,
      depositTotalCents: 40000,
      amountDueAtPickupCents: 69700,
    });
  });
  it('rounds GST to the nearest cent', () => {
    const pricing = computePricing({
      quantity: 1,
      startDate: '2026-12-18',
      endDate: '2026-12-18',
      dailyRateCents: 3333,
      depositCents: 0,
    });
    assert.equal(pricing.gstCents, 333);
    assert.equal(pricing.amountDueAtPickupCents, 3666);
  });
});
