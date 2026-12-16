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

// Day 3: a tool back after its end date is charged per late
// day, per unit, at the booking's own daily rate — the rate
// agreed at pickup, not today's price list. GST follows the
// hire charge rule (10%, nearest cent). The deposit then
// settles the fee: depositRefundCents is what goes back to
// the customer, balanceOwedCents what they still owe when
// the fee outruns the deposit. Exactly one of the two is
// non-zero, so the counter never does subtraction in its head.
function computeLateFee(booking, returnedDate) {
  const lateDays = Math.max(0, hireDays(booking.endDate, returnedDate) - 1);
  const lateFeeSubtotalCents = lateDays * booking.quantity * booking.dailyRateCents;
  const lateFeeGstCents = Math.round(lateFeeSubtotalCents * 0.1);
  const lateFeeTotalCents = lateFeeSubtotalCents + lateFeeGstCents;
  const depositTotalCents = booking.quantity * booking.depositCents;
  return {
    lateDays,
    lateFeeSubtotalCents,
    lateFeeGstCents,
    lateFeeTotalCents,
    depositRefundCents: Math.max(0, depositTotalCents - lateFeeTotalCents),
    balanceOwedCents: Math.max(0, lateFeeTotalCents - depositTotalCents),
  };
}

export { hireDays, computePricing, computeLateFee };
