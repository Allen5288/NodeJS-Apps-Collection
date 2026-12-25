// The order lifecycle, in one place so the rules are testable
// without HTTP and cannot drift between endpoints:
//
//   queued -> preparing -> ready -> collected
//   queued -> cancelled
//
// No skipping (a burger is not ready before it is cooked), no
// going backwards (a collected order cannot re-enter the
// kitchen), and cancel only while queued: once the kitchen has
// started, the food is being made and the truck has spent the
// ingredients, so cancelling is a conversation at the window,
// not a button. Collected and cancelled are terminal.

export const STATUSES = [
  "queued",
  "preparing",
  "ready",
  "collected",
  "cancelled",
];

const TRANSITIONS = {
  queued: ["preparing", "cancelled"],
  preparing: ["ready"],
  ready: ["collected"],
  collected: [],
  cancelled: [],
};

// Statuses where the kitchen still owes the customer food.
// These hold a place in the queue and count towards the wait
// quoted to the next customer (see src/queue.js). A ready order
// is waiting on the customer, not the kitchen.
export const KITCHEN_STATUSES = ["queued", "preparing"];

export function isStatus(value) {
  return STATUSES.includes(value);
}

export function allowedNextStatuses(status) {
  return [...(TRANSITIONS[status] || [])];
}

export function canTransition(from, to) {
  return allowedNextStatuses(from).includes(to);
}

export function isTerminal(status) {
  return allowedNextStatuses(status).length === 0;
}
