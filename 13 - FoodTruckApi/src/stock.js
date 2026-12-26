// Stock counts, derived rather than stored as a counter.
//
// What is left of a menu item is:
//
//   dailyStock (what the truck started with, src/menu.js)
//   + staff adjustments (a fresh batch, a dropped tray)
//   - portions in orders that were not cancelled
//
// There is deliberately no separate "remaining" number saved
// anywhere: a counter next to the order book is a second source
// of truth, and the day the two disagree the truck sells the
// last brownie twice. Deriving the count means cancelling a
// queued order returns its portions with no extra code (a
// cancelled order simply stops counting), a restart recounts
// from the same order book, and orders placed before stock
// counts existed still count — they were sold too.
//
// A collected order still consumes its portions, of course:
// the food left the truck. Only cancelled gives stock back,
// and cancel is only possible while queued, before cooking
// starts (see src/status.js), so the portions really are
// still there to sell.

// Portions of one item held by orders that were not cancelled.
export function soldCount(itemId, orders) {
  let sold = 0;
  for (const order of orders) {
    if (order.status === "cancelled") continue;
    for (const line of order.items || []) {
      if (line.itemId === itemId) sold += line.qty;
    }
  }
  return sold;
}

export function adjustmentTotal(itemId, adjustments) {
  return adjustments
    .filter((entry) => entry.itemId === itemId)
    .reduce((sum, entry) => sum + entry.delta, 0);
}

// Never below zero in a response: if the starting count is
// edited down in code below what has already sold, the honest
// answer at the window is "sold out", not a negative count.
export function stockRemaining(item, orders, adjustments = []) {
  const remaining =
    item.dailyStock +
    adjustmentTotal(item.id, adjustments) -
    soldCount(item.id, orders);
  return Math.max(0, remaining);
}

// A menu item as the customer sees it: the board entry plus
// what is left right now. soldOut is exactly "none left", so a
// client never has to guess whether 0 means sold out or unset.
export function presentMenuItem(item, orders, adjustments = []) {
  const remaining = stockRemaining(item, orders, adjustments);
  return { ...item, stockRemaining: remaining, soldOut: remaining === 0 };
}

export function menuWithStock(menu, orders, adjustments = []) {
  return menu.map((item) => presentMenuItem(item, orders, adjustments));
}

// The lines of a new order the truck cannot fill, in order.
// Lines arrive already merged per item (src/validate.js), so
// each item is checked once, against its full quantity. An
// empty result means the whole order can be placed; placement
// is all-or-nothing, never a partial order the customer did
// not ask for.
export function findShortages(lines, menu, orders, adjustments = []) {
  const byId = new Map(menu.map((item) => [item.id, item]));
  const shortages = [];
  for (const line of lines) {
    const item = byId.get(line.itemId);
    if (!item) continue; // validation already refused unknown items
    const remaining = stockRemaining(item, orders, adjustments);
    if (line.qty > remaining) {
      shortages.push({
        itemId: item.id,
        name: item.name,
        requested: line.qty,
        stockRemaining: remaining,
      });
    }
  }
  return shortages;
}

// One shortage as a sentence a customer can act on.
export function shortageMessage(shortage) {
  if (shortage.stockRemaining === 0) {
    return `${shortage.name} (${shortage.itemId}) is sold out`;
  }
  return (
    `${shortage.name} (${shortage.itemId}): requested ` +
    `${shortage.requested}, only ${shortage.stockRemaining} left`
  );
}
