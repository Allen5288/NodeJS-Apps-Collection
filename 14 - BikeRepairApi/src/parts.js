// Parts the workshop keeps on the shelf. Prices are GST-inclusive
// integer cents (AUD), like the service price board, and are set by
// the server only — a request names a part id and a quantity, never
// a price. initialStock seeds the stock count the first time the
// data file is created; after that the persisted count in the store
// is the truth, so a restart cannot resurrect parts already fitted.
export const PARTS = [
  { id: "inner-tube-700c", name: "Inner tube 700c", priceCents: 1500, initialStock: 24 },
  { id: "brake-pads-pair", name: "Brake pads (pair)", priceCents: 2900, initialStock: 12 },
  { id: "chain-11-speed", name: "Chain, 11-speed", priceCents: 5900, initialStock: 6 },
  { id: "gear-cable", name: "Gear cable", priceCents: 1200, initialStock: 30 },
  { id: "bar-tape-roll", name: "Bar tape roll", priceCents: 2500, initialStock: 8 },
  { id: "tyre-700x28", name: "Tyre 700x28", priceCents: 7900, initialStock: 4 },
  { id: "cassette-11-speed", name: "Cassette, 11-speed", priceCents: 8900, initialStock: 2 },
  { id: "derailleur-hanger", name: "Derailleur hanger", priceCents: 3500, initialStock: 0 },
];

export function findPart(id) {
  return PARTS.find((part) => part.id === id) ?? null;
}

// Seed object for the store: { partId: count }.
export function initialStock() {
  return Object.fromEntries(PARTS.map((part) => [part.id, part.initialStock]));
}
