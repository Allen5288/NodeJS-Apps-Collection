// The kitchen works one order at a time, in the order orders
// were placed. An order's own prep time is the sum of its items'
// prep minutes (snapshotted onto each line at placement, so a
// menu edit cannot change a promise already made). The wait
// quoted at placement is every order the kitchen still owes
// ahead of it plus its own prep — queue depth is what makes the
// estimate honest at a lunch rush instead of a fixed
// "10 minutes" for everyone.

import { KITCHEN_STATUSES } from "./status.js";

export function orderPrepMinutes(lines) {
  return lines.reduce((sum, line) => sum + line.prepMinutes * line.qty, 0);
}

// Minutes a new order with the given prep time waits, behind
// every order still queued or being prepared. A preparing order
// counts its full prep time: the API does not know how far
// through it the cook is, so the quote errs on the honest side
// rather than promising a time the kitchen may miss. Ready,
// collected and cancelled orders no longer hold the kitchen —
// a cancelled order frees its slot straight away.
export function estimateWaitMinutes(existingOrders, prepMinutes) {
  const ahead = existingOrders
    .filter((order) => KITCHEN_STATUSES.includes(order.status))
    .reduce((sum, order) => sum + order.prepMinutes, 0);
  return ahead + prepMinutes;
}

// 1-based place in the queue right now, or null once the order
// is no longer queued (it is being made, ready, or finished).
// Orders being prepared count ahead of a queued order, because
// the kitchen is busy with them; queued orders placed earlier
// count ahead too. Position is computed on read because it
// moves as orders ahead are finished or cancelled; the wait
// quoted at placement stays stored on the order as the promise
// made.
export function queuePosition(orders, order) {
  if (order.status !== "queued") return null;
  const ahead = orders.filter(
    (entry) =>
      entry.status === "preparing" ||
      (entry.status === "queued" && entry.id < order.id),
  ).length;
  return ahead + 1;
}
