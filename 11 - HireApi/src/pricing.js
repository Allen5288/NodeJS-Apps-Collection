// pricing.js — hire money maths for the HireApi case.
// All amounts are integer cents (AUD), never floats, so a hire
// total is never a cent out. The hire period counts both the
// pickup day and the return day: a tool picked up Friday and
// returned Sunday is out for 3 hire days, which is how the shop
// charges and how the customer reads the booking.

function hireDays(startDate, endDate) {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  return Math.round((end - start) / 86400000) + 1;
}

// GST is 10% of the hire subtotal, rounded to the nearest cent.
// The deposit is not part of the hire charge, so no GST is added
// to it here; it is money held and returned, not a sale. The
// amount due at pickup is the hire total plus the full deposit,
// so the counter can quote one figure before the tool leaves.
function computePricing({ quantity, startDate, endDate, dailyRateCents, depositCents }) {
  const days = hireDays(startDate, endDate);
  const hireSubtotalCents = days * quantity * dailyRateCents;
  const gstCents = Math.round(hireSubtotalCents * 0.1);
  const hireTotalCents = hireSubtotalCents + gstCents;
  const depositTotalCents = quantity * depositCents;
  return {
    hireDays: days,
    hireSubtotalCents,
    gstCents,
    hireTotalCents,
    depositTotalCents,
    amountDueAtPickupCents: hireTotalCents + depositTotalCents,
  };
}

export { hireDays, computePricing };
