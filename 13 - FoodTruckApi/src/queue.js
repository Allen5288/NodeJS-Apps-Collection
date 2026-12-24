// The kitchen works one order at a time, in the order orders
// were placed. An order's own prep time is the sum of its items'
// prep minutes (snapshotted onto each line at placement, so a
// menu edit cannot change a promise already made). The wait
// quoted at placement is every queued order ahead of it plus its
// own prep — queue depth is what makes the estimate honest at a
// lunch rush instead of a fixed "10 minutes" for everyone.

export function orderPrepMinutes(lines) {
  return lines.reduce((sum, line) => sum + line.prepMinutes * line.qty, 0);
}

// Minutes a new order with the given prep time waits, behind
// every order still queued. Only "queued" orders hold the
// kitchen; later statuses (ready, collected) do not.
export function estimateWaitMinutes(existingOrders, prepMinutes) {
  const ahead = existingOrders
    .filter((order) => order.status === "queued")
    .reduce((sum, order) => sum + order.prepMinutes, 0);
  return ahead + prepMinutes;
}

// 1-based place in the queue right now, or null once the order
// is no longer queued. Position is computed on read because it
// moves as orders ahead are finished; the wait quoted at
// placement stays stored on the order as the promise made.
export function queuePosition(orders, order) {
  if (order.status !== "queued") return null;
  const queued = orders
    .filter((entry) => entry.status === "queued")
    .sort((a, b) => a.id - b.id);
  const index = queued.findIndex((entry) => entry.id === order.id);
  return index === -1 ? null : index + 1;
}
