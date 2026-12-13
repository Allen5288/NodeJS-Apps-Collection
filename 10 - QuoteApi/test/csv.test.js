import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { COLUMNS, escapeCsvField, quotesToCsv } from '../src/csv.js';

function quote(overrides = {}) {
  return {
    id: 1,
    customerName: 'Smith',
    jobDescription: 'Fix leaking kitchen tap',
    lineItems: [
      { description: 'Tap washer', qty: 2, unitPriceCents: 2500, lineTotalCents: 5000 },
      { description: 'Labour (1h)', qty: 1, unitPriceCents: 12000, lineTotalCents: 12000 },
    ],
    expiryDate: '2026-12-24',
    status: 'draft',
    subtotalCents: 17000,
    gstCents: 1700,
    totalCents: 18700,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
    ...overrides,
  };
}

describe('escapeCsvField', () => {
  it('leaves a plain field bare', () => {
    assert.equal(escapeCsvField('Smith'), 'Smith');
    assert.equal(escapeCsvField(18700), '18700');
  });

  it('quotes a field with a comma', () => {
    assert.equal(escapeCsvField('Smith, J.'), '"Smith, J."');
  });

  it('doubles a double quote inside a quoted field', () => {
    assert.equal(escapeCsvField('Fix "leaking" tap'), '"Fix ""leaking"" tap"');
  });

  it('quotes a field with a line break', () => {
    assert.equal(escapeCsvField('line one\nline two'), '"line one\nline two"');
  });

  it('exports null and undefined as an empty field', () => {
    assert.equal(escapeCsvField(null), '');
    assert.equal(escapeCsvField(undefined), '');
  });

  it('prefixes a formula-looking field so a spreadsheet keeps it as text', () => {
    assert.equal(escapeCsvField('=1+1'), "'=1+1");
    assert.equal(escapeCsvField('@SUM(A1:A2)'), "'@SUM(A1:A2)");
    assert.equal(escapeCsvField('-2+3'), "'-2+3");
  });
});

describe('quotesToCsv', () => {
  it('an empty book is just the header row, with a trailing CRLF', () => {
    assert.equal(quotesToCsv([]), `${COLUMNS.join(',')}\r\n`);
  });

  it('one row per quote, amounts in integer cents, lineItemCount not line items', () => {
    const csv = quotesToCsv([quote()]);
    const lines = csv.split('\r\n');
    assert.equal(lines[0], COLUMNS.join(','));
    assert.equal(
      lines[1],
      '1,Smith,Fix leaking kitchen tap,draft,2026-12-24,17000,1700,18700,2,'
        + '2026-12-14T00:00:00.000Z,2026-12-14T00:00:00.000Z',
    );
    assert.equal(lines[2], '');
    assert.equal(lines.length, 3);
  });

  it('escapes free text so columns never shift', () => {
    const csv = quotesToCsv([quote({
      customerName: 'Smith, J.',
      jobDescription: 'Fix "leaking" tap, incl. washer',
    })]);
    assert.ok(csv.includes('"Smith, J.","Fix ""leaking"" tap, incl. washer",draft,'));
  });

  it('keeps the order it is given (the list read order)', () => {
    const csv = quotesToCsv([
      quote({ id: 2, customerName: 'Soon', expiryDate: '2026-12-16' }),
      quote({ id: 1, customerName: 'Later', expiryDate: '2026-12-24' }),
    ]);
    const rows = csv.trimEnd().split('\r\n').slice(1);
    assert.ok(rows[0].startsWith('2,Soon,'));
    assert.ok(rows[1].startsWith('1,Later,'));
  });
});
