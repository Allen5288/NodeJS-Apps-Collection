// The end-of-day summary, derived from the order book the same
// way stock is (src/stock.js): nothing here is stored, so the
// summary can never disagree with the orders behind it.
//
// What counts as takings is the one decision that matters, so
// it is stated plainly: takings are the orders that were not
// cancelled. A cancelled order was never cooked (cancel is
// only possible while queued, src/status.js) and any money
// taken at the window is settled back with the customer, so
// counting it would overstate the day. Cancelled orders are
// still reported, separately, so they are visible rather than
// quietly dropped. Within takings, collectedCents is the food
// that has actually left the truck and inProgressCents is
// queued / preparing / ready — taken, but not yet handed over.
//
// Money stays GST-inclusive integer cents, summed from the
// figures snapshotted onto each order at placement
// (totalCents / gstCents / subtotalExGstCents), never
// recomputed from today's menu: a price change must not
// rewrite what the truck took yesterday, and summing the
// per-order GST keeps the books matching the receipts.

import { STATUSES } from "./status.js";
import { menuWithStock } from "./stock.js";

const IN_PROGRESS = ["queued", "preparing", "ready"];

export function summariseDay(orders, menu, adjustments = []) {
  const byStatus = {};
  for (const status of STATUSES) {
    byStatus[status] = { orders: 0, totalCents: 0 };
  }

  let takingsCents = 0;
  let gstCents = 0;
  let subtotalExGstCents = 0;
  let itemsSold = 0;
  const sellers = new Map();

  for (const order of orders) {
    const bucket = byStatus[order.status];
    if (bucket) {
      bucket.orders += 1;
      bucket.totalCents += order.totalCents || 0;
    }
    if (order.status === "cancelled") continue;

    takingsCents += order.totalCents || 0;
    gstCents += order.gstCents || 0;
    subtotalExGstCents += order.subtotalExGstCents || 0;
    for (const line of order.items || []) {
      itemsSold += line.qty;
      const entry = sellers.get(line.itemId) || {
        itemId: line.itemId,
        // The name snapshotted on the order line, so a menu
        // rename does not rewrite the day's best sellers.
        name: line.name || line.itemId,
        qty: 0,
        revenueCents: 0,
      };
      entry.qty += line.qty;
      entry.revenueCents += line.lineTotalCents || 0;
      sellers.set(line.itemId, entry);
    }
  }

  const countedOrders = orders.filter(
    (order) => order.status !== "cancelled",
  ).length;
  // Best sellers: most portions first, then most revenue, then
  // name, so the order is stable between two reads of the same
  // day rather than depending on which order sold first.
  const bestSellers = [...sellers.values()].sort(
    (a, b) =>
      b.qty - a.qty ||
      b.revenueCents - a.revenueCents ||
      a.name.localeCompare(b.name),
  );
  const stock = menuWithStock(menu, orders, adjustments).map((item) => ({
    itemId: item.id,
    name: item.name,
    stockRemaining: item.stockRemaining,
    soldOut: item.soldOut,
  }));

  return {
    totalOrders: orders.length,
    countedOrders,
    cancelledOrders: byStatus.cancelled.orders,
    cancelledCents: byStatus.cancelled.totalCents,
    byStatus,
    takingsCents,
    gstCents,
    subtotalExGstCents,
    collectedCents: byStatus.collected.totalCents,
    inProgressCents: IN_PROGRESS.reduce(
      (sum, status) => sum + byStatus[status].totalCents,
      0,
    ),
    averageOrderCents:
      countedOrders === 0 ? 0 : Math.round(takingsCents / countedOrders),
    itemsSold,
    bestSellers,
    stock,
    soldOutCount: stock.filter((item) => item.soldOut).length,
    soldOutItems: stock.filter((item) => item.soldOut).map((item) => item.name),
  };
}
