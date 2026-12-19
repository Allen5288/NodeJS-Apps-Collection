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
