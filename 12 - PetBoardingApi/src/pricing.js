// Money is integer cents (AUD) everywhere. The nightly rate is
// quoted before GST; GST is 10% of the stay subtotal, rounded to
// the nearest cent on the server so the owner is quoted one total.

export function computeStay(nightlyRateCents, nights) {
  const staySubtotalCents = nightlyRateCents * nights;
  const gstCents = Math.round(staySubtotalCents * 0.1);
  return {
    nights,
    staySubtotalCents,
    gstCents,
    totalCents: staySubtotalCents + gstCents,
  };
}

// Settlement at collection, from actual nights stayed. Extra
// nights past the booked check-out are charged at the booked
// rate; unused nights on an early collection are taken off.
// adjustmentCents is final minus booked total: positive means
// the owner owes more, negative means money back.
export function settleStay(nightlyRateCents, bookedNights, actualNights, bookedTotalCents) {
  const final = computeStay(nightlyRateCents, actualNights);
  return {
    actualNights,
    extraNights: Math.max(0, actualNights - bookedNights),
    unusedNights: Math.max(0, bookedNights - actualNights),
    finalSubtotalCents: final.staySubtotalCents,
    finalGstCents: final.gstCents,
    finalTotalCents: final.totalCents,
    adjustmentCents: final.totalCents - bookedTotalCents,
  };
}
