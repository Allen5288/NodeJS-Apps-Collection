// Money is integer cents (AUD) everywhere. Menu prices already
// include GST, so the total is simply the sum of the lines and
// the GST component is backed out of it: GST is one eleventh of
// a GST-inclusive amount, rounded to the nearest cent. The
// figures are computed once, when the order is placed, and
// stored on the order — a later menu price change must not
// rewrite what a customer already agreed to pay.

export function priceOrder(lines) {
  const pricedLines = lines.map((line) => ({
    ...line,
    lineTotalCents: line.unitPriceCents * line.qty,
  }));
  const totalCents = pricedLines.reduce((sum, line) => sum + line.lineTotalCents, 0);
  const gstCents = Math.round(totalCents / 11);
  return {
    lines: pricedLines,
    itemCount: pricedLines.reduce((sum, line) => sum + line.qty, 0),
    totalCents,
    gstCents,
    subtotalExGstCents: totalCents - gstCents,
  };
}
