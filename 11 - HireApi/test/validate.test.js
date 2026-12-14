import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateNewBooking, isValidDate } from '../src/validate.js';

const TODAY = '2026-12-15';

function validBody(overrides = {}) {
  return {
    customerName: 'Patel Constructions',
    equipmentName: 'Concrete mixer 3.5cu ft',
    quantity: 1,
    startDate: '2026-12-18',
    endDate: '2026-12-20',
    dailyRateCents: 4500,
    depositCents: 20000,
    ...overrides,
  };
}

describe('validateNewBooking', () => {
  it('accepts a valid booking, including same-day start and zero deposit', () => {
    assert.deepEqual(validateNewBooking(validBody(), TODAY), []);
    assert.deepEqual(
      validateNewBooking(validBody({ startDate: TODAY, endDate: TODAY, depositCents: 0 }), TODAY),
      [],
    );
  });
  it('rejects unknown fields instead of silently dropping them', () => {
    const details = validateNewBooking(validBody({ discount: 10 }), TODAY);
    assert.ok(details.some((d) => d.includes('unknown field: discount')));
  });
  it('rejects blank names', () => {
    const details = validateNewBooking(validBody({ customerName: '  ', equipmentName: '' }), TODAY);
    assert.ok(details.some((d) => d.startsWith('customerName')));
    assert.ok(details.some((d) => d.startsWith('equipmentName')));
  });
  it('rejects bad quantities and money', () => {
    for (const overrides of [
      { quantity: 0 }, { quantity: 1.5 }, { quantity: 101 },
      { dailyRateCents: 0 }, { dailyRateCents: 45.5 },
      { depositCents: -1 },
    ]) {
      assert.ok(validateNewBooking(validBody(overrides), TODAY).length > 0, JSON.stringify(overrides));
    }
  });
  it('rejects past start, reversed dates, unreal dates and over-long hires', () => {
    assert.ok(validateNewBooking(validBody({ startDate: '2026-12-14' }), TODAY)
      .some((d) => d.includes('must not be in the past')));
    assert.ok(validateNewBooking(validBody({ endDate: '2026-12-17' }), TODAY)
      .some((d) => d.includes('on or after startDate')));
    assert.ok(validateNewBooking(validBody({ startDate: '2027-02-30' }), TODAY)
      .some((d) => d.includes('startDate must be a valid date')));
    assert.ok(validateNewBooking(validBody({ endDate: '2027-06-01' }), TODAY)
      .some((d) => d.includes('at most 90 days')));
  });
  it('rejects a non-object body and missing dates', () => {
    assert.deepEqual(validateNewBooking([], TODAY), ['body must be a JSON object']);
    const { startDate, ...rest } = validBody();
    assert.ok(validateNewBooking(rest, TODAY).some((d) => d === 'startDate is required'));
  });
});

describe('isValidDate', () => {
  it('accepts real dates and rejects shape-only dates', () => {
    assert.equal(isValidDate('2026-12-15'), true);
    assert.equal(isValidDate('2026-02-30'), false);
    assert.equal(isValidDate('next Friday'), false);
    assert.equal(isValidDate(20261215), false);
  });
});
