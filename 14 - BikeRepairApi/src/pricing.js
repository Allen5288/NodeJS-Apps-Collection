import { findAddOn, findService } from "./services.js";

// All money is integer cents. Catalogue prices are GST-inclusive, so
// the GST inside a total is one eleventh of it (10% on the ex-GST
// amount), rounded to the nearest cent.
export function gstInsideCents(totalCents) {
  return Math.round(totalCents / 11);
}

// Deposit due at drop-off: half the total, rounded up to the nearest
// dollar so the counter never handles odd cents. Jobs under $50 need
// no deposit — chasing $17.50 costs more goodwill than it protects.
export function depositCents(totalCents) {
  if (totalCents < 5000) return 0;
  return Math.ceil(totalCents / 2 / 100) * 100;
}

// Price a job on the server from catalogue ids only. The customer
// never sends a price, so a tampered request cannot set its own bill.
export function priceJob(serviceId, addOnIds) {
  const service = findService(serviceId);
  const lines = [
    { kind: "service", id: service.id, name: service.name, priceCents: service.priceCents },
    ...addOnIds.map((id) => {
      const addOn = findAddOn(id);
      return { kind: "add-on", id: addOn.id, name: addOn.name, priceCents: addOn.priceCents };
    }),
  ];
  const totalCents = lines.reduce((sum, line) => sum + line.priceCents, 0);
  const gstCents = gstInsideCents(totalCents);
  const deposit = depositCents(totalCents);
  const benchMinutes =
    service.benchMinutes +
    addOnIds.reduce((sum, id) => sum + findAddOn(id).benchMinutes, 0);
  return {
    lines,
    totalCents,
    gstCents,
    subtotalExGstCents: totalCents - gstCents,
    depositCents: deposit,
    balanceCents: totalCents - deposit,
    benchMinutes,
  };
}
