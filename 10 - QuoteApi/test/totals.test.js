import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeTotals, lineTotalCents } from '../src/totals.js';

describe('lineTotalCents', () => {
  it('multiplies qty by unit price', () => {
    assert.equal(lineTotalCents({ qty: 3, unitPriceCents: 2500 }), 7500);
  });

  it('a zero-priced line totals zero', () => {
    assert.equal(lineTotalCents({ qty: 1, unitPriceCents: 0 }), 0);
  });
});

describe('computeTotals', () => {
  it('sums lines, adds 10% GST, and totals', () => {
    // 2 tap washers at $25 + 1 hour labour at $120:
    // subtotal $170.00, GST $17.00, total $187.00.
    const totals = computeTotals([
      { qty: 2, unitPriceCents: 2500 },
      { qty: 1, unitPriceCents: 12000 },
    ]);
    assert.deepEqual(totals, { subtotalCents: 17000, gstCents: 1700, totalCents: 18700 });
  });

  it('an empty quote totals zero', () => {
    assert.deepEqual(computeTotals([]), { subtotalCents: 0, gstCents: 0, totalCents: 0 });
  });

  it('rounds GST to the nearest cent (half up)', () => {
    // Subtotal 333 cents: GST is 33.3 cents, which rounds to 33.
    assert.deepEqual(computeTotals([{ qty: 1, unitPriceCents: 333 }]), {
      subtotalCents: 333,
      gstCents: 33,
      totalCents: 366,
    });
    // Subtotal 335 cents: GST is 33.5 cents, which rounds to 34.
    assert.deepEqual(computeTotals([{ qty: 1, unitPriceCents: 335 }]), {
      subtotalCents: 335,
      gstCents: 34,
      totalCents: 369,
    });
  });

  it('keeps every amount an integer — no float cents', () => {
    const totals = computeTotals([{ qty: 3, unitPriceCents: 1999 }]);
    for (const value of Object.values(totals)) {
      assert.ok(Number.isInteger(value), `expected integer, got ${value}`);
    }
    assert.equal(totals.subtotalCents, 5997);
    assert.equal(totals.gstCents, 600); // 599.7 rounds to 600
    assert.equal(totals.totalCents, 6597);
  });
});
