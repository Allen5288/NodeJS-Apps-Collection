// The truck's menu, in code for day 1: one truck, one menu, and
// the prices the customer sees at the window. Prices are
// GST-inclusive integer cents (AUD), the way Australian retail
// prices are quoted — the GST inside the total is worked out in
// src/pricing.js, never added on top at the till.
// prepMinutes is the kitchen's honest per-item time; it drives
// the queue estimate in src/queue.js. dailyStock is how many of
// the item the truck starts the day with; what is left (and
// whether it is sold out) is worked out in src/stock.js from
// the orders placed, not stored as a second counter here.

export const MENU = [
  { id: "smashed-burger", name: "Smashed Burger", category: "mains", description: "Double smashed beef, cheese, pickles, house sauce, potato bun", priceCents: 1890, prepMinutes: 8, dailyStock: 40 },
  { id: "chicken-burger", name: "Chicken Burger", category: "mains", description: "Buttermilk fried chicken, slaw, chilli honey, potato bun", priceCents: 1750, prepMinutes: 7, dailyStock: 30 },
  { id: "halloumi-burger", name: "Halloumi Burger", category: "mains", description: "Grilled halloumi, roast capsicum, rocket, lemon aioli", priceCents: 1650, prepMinutes: 6, dailyStock: 20 },
  { id: "loaded-fries", name: "Loaded Fries", category: "sides", description: "Fries, cheese sauce, spring onion, house spice", priceCents: 1250, prepMinutes: 5, dailyStock: 25 },
  { id: "fries", name: "Fries", category: "sides", description: "Sea-salt fries with aioli", priceCents: 800, prepMinutes: 4, dailyStock: 60 },
  { id: "slaw-salad", name: "Slaw Salad", category: "sides", description: "Cabbage, carrot, herbs, lime dressing", priceCents: 1100, prepMinutes: 3, dailyStock: 20 },
  { id: "lemonade", name: "Lemonade", category: "drinks", description: "House lemonade, 375 ml", priceCents: 600, prepMinutes: 1, dailyStock: 48 },
  { id: "brownie", name: "Brownie", category: "sweets", description: "Dark chocolate brownie", priceCents: 650, prepMinutes: 1, dailyStock: 12 },
];

const BY_ID = new Map(MENU.map((item) => [item.id, item]));

export function getMenuItem(id) {
  return BY_ID.get(id) || null;
}
