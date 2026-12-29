// Workshop catalogue. Prices are GST-inclusive integer cents (AUD),
// the way the price board at the counter reads. Labour times are the
// honest bench estimate used later for turnaround quotes.
export const SERVICES = [
  { id: "basic-tune", name: "Basic tune-up", priceCents: 8900, benchMinutes: 60 },
  { id: "full-service", name: "Full service", priceCents: 18900, benchMinutes: 150 },
  { id: "puncture-repair", name: "Puncture repair (incl. tube)", priceCents: 3500, benchMinutes: 20 },
  { id: "brake-service", name: "Brake service (both ends)", priceCents: 6500, benchMinutes: 45 },
  { id: "drivetrain-clean", name: "Drivetrain clean and lube", priceCents: 5500, benchMinutes: 40 },
  { id: "wheel-true", name: "Wheel true (per wheel)", priceCents: 4500, benchMinutes: 30 },
];

export const ADD_ONS = [
  { id: "new-chain", name: "New chain fitted", priceCents: 4900, benchMinutes: 15 },
  { id: "new-brake-pads", name: "New brake pads fitted", priceCents: 3900, benchMinutes: 15 },
  { id: "bar-tape", name: "Bar tape rewrap", priceCents: 3500, benchMinutes: 20 },
  { id: "safety-check", name: "Safety check report", priceCents: 0, benchMinutes: 10 },
];

export function findService(id) {
  return SERVICES.find((s) => s.id === id) ?? null;
}

export function findAddOn(id) {
  return ADD_ONS.find((a) => a.id === id) ?? null;
}
