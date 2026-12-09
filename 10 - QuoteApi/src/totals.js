// totals.js — the money maths for the QuoteApi case.
// A quote is priced in integer cents (AUD), never floats: floats
// cannot represent 10 cents exactly, and a quote that is a cent
// out is a quote the plumber cannot trust. GST is 10% of the
// subtotal, rounded to the nearest cent (Math.round rounds halves
// up, which is the ATO's usual treatment for a single line —
// the plumber's accountant sees the same numbers either way).
// This module is pure: no I/O, no dates, no HTTP — so the GST
// maths can be unit-tested without starting a server, and the
// same function serves the create route today and the accept
// route and the CSV export later without being rewritten.

function lineTotalCents(item) {
  return item.qty * item.unitPriceCents;
}

// The whole quote from its line items: subtotal is the sum of
// the lines, GST is 10% of that, total is subtotal + GST.
// Returns { subtotalCents, gstCents, totalCents }.
function computeTotals(lineItems) {
  const subtotalCents = lineItems.reduce((sum, item) => sum + lineTotalCents(item), 0);
  const gstCents = Math.round(subtotalCents * 0.1);
  return { subtotalCents, gstCents, totalCents: subtotalCents + gstCents };
}

export { computeTotals, lineTotalCents };
