import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateNewQuote, isValidDate, isFutureDate } from '../src/validate.js';

// Dates are computed from "today" so the tests cannot go stale:
// a fixed future date written in December would be in the past
// by February, and the expiry tests would start failing for no
// reason other than the calendar moving.
function dateOffset(days) {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

const TODAY = dateOffset(0);
const FUTURE = dateOffset(30);
const PAST = dateOffset(-30);

function validQuote(overrides = {}) {
  return {
    customerName: 'Smith',
    jobDescription: 'Fix leaking kitchen tap',
    lineItems: [{ description: 'Tap washer', qty: 2, unitPriceCents: 2500 }],
    expiryDate: FUTURE,
    ...overrides,
  };
}

describe('isValidDate', () => {
  it('accepts a real calendar date', () => {
    assert.equal(isValidDate('2026-12-31'), true);
    assert.equal(isValidDate('2028-02-29'), true); // leap year
  });

  it('rejects 30 February and other impossible dates', () => {
    assert.equal(isValidDate('2026-02-30'), false);
    assert.equal(isValidDate('2027-02-29'), false); // not a leap year
    assert.equal(isValidDate('2026-13-01'), false);
  });

  it('rejects anything that is not YYYY-MM-DD', () => {
    assert.equal(isValidDate('tomorrow'), false);
    assert.equal(isValidDate('31/12/2026'), false);
    assert.equal(isValidDate(20261231), false);
    assert.equal(isValidDate(null), false);
  });
});

describe('isFutureDate', () => {
  it('accepts a date after today', () => {
    assert.equal(isFutureDate(FUTURE, TODAY), true);
  });

  it('rejects today — a quote expiring today is already unusable', () => {
    assert.equal(isFutureDate(TODAY, TODAY), false);
  });

  it('rejects a date in the past', () => {
    assert.equal(isFutureDate(PAST, TODAY), false);
  });
});

describe('validateNewQuote', () => {
  it('accepts a well-formed quote', () => {
    assert.deepEqual(validateNewQuote(validQuote()), []);
  });

  it('rejects a non-object body', () => {
    assert.deepEqual(validateNewQuote(null), ['body must be a JSON object']);
    assert.deepEqual(validateNewQuote([]), ['body must be a JSON object']);
    assert.deepEqual(validateNewQuote('quote'), ['body must be a JSON object']);
  });

  it('rejects unknown fields instead of silently dropping them', () => {
    const details = validateNewQuote(validQuote({ discount: 10 }));
    assert.ok(details.includes('unknown field: discount'));
  });

  it('requires a non-blank customer name and job description', () => {
    assert.ok(validateNewQuote(validQuote({ customerName: '   ' })).length > 0);
    assert.ok(validateNewQuote(validQuote({ customerName: 42 })).length > 0);
    assert.ok(validateNewQuote(validQuote({ jobDescription: '' })).length > 0);
  });

  it('requires a non-empty lineItems array', () => {
    assert.ok(validateNewQuote(validQuote({ lineItems: [] })).length > 0);
    assert.ok(validateNewQuote(validQuote({ lineItems: 'none' })).length > 0);
  });

  it('rejects a line item with a blank description', () => {
    const details = validateNewQuote(validQuote({
      lineItems: [{ description: '  ', qty: 1, unitPriceCents: 100 }],
    }));
    assert.ok(details.some((d) => d.includes('lineItems[0].description')));
  });

  it('rejects zero, fractional or negative quantities', () => {
    for (const qty of [0, -1, 1.5, '2']) {
      const details = validateNewQuote(validQuote({
        lineItems: [{ description: 'Tap washer', qty, unitPriceCents: 100 }],
      }));
      assert.ok(details.some((d) => d.includes('lineItems[0].qty')), `qty ${qty} should fail`);
    }
  });

  it('rejects negative or fractional unit prices, but allows zero', () => {
    assert.ok(validateNewQuote(validQuote({
      lineItems: [{ description: 'Call-out', qty: 1, unitPriceCents: 0 }],
    })).length === 0);
    for (const unitPriceCents of [-1, 19.99, '100']) {
      const details = validateNewQuote(validQuote({
        lineItems: [{ description: 'Tap washer', qty: 1, unitPriceCents }],
      }));
      assert.ok(
        details.some((d) => d.includes('lineItems[0].unitPriceCents')),
        `unitPriceCents ${unitPriceCents} should fail`,
      );
    }
  });

  it('rejects an unknown field inside a line item', () => {
    const details = validateNewQuote(validQuote({
      lineItems: [{ description: 'Tap washer', qty: 1, unitPriceCents: 100, vat: 10 }],
    }));
    assert.ok(details.some((d) => d.includes('unknown field: vat')));
  });

  it('requires expiryDate, and rejects today and the past', () => {
    const { expiryDate, ...noExpiry } = validQuote();
    assert.ok(validateNewQuote(noExpiry).includes('expiryDate is required'));
    assert.ok(validateNewQuote(validQuote({ expiryDate: TODAY })).includes(
      'expiryDate must be in the future',
    ));
    assert.ok(validateNewQuote(validQuote({ expiryDate: PAST })).includes(
      'expiryDate must be in the future',
    ));
    assert.ok(validateNewQuote(validQuote({ expiryDate: '2026-02-30' })).includes(
      'expiryDate must be a valid date in YYYY-MM-DD format',
    ));
  });

  it('names every problem at once, not just the first', () => {
    const details = validateNewQuote({ customerName: '', lineItems: [] });
    assert.ok(details.length >= 3); // name, description, items, expiry
  });
});
