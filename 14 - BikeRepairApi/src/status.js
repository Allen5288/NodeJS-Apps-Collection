// Guarded job status flow (day 2). One step at a time along the bench:
// received -> in-progress -> ready -> collected. A job can be cancelled
// while it is still waiting or on the bench (received, in-progress);
// once it is ready for pickup it can no longer be cancelled, and
// collected / cancelled are terminal.
export const JOB_STATUSES = Object.freeze([
  'received',
  'in-progress',
  'ready',
  'collected',
  'cancelled',
]);

export const TRANSITIONS = Object.freeze({
  received: Object.freeze(['in-progress', 'cancelled']),
  'in-progress': Object.freeze(['ready', 'cancelled']),
  ready: Object.freeze(['collected']),
  collected: Object.freeze([]),
  cancelled: Object.freeze([]),
});

export function isKnownStatus(status) {
  return JOB_STATUSES.includes(status);
}

export function allowedTransitions(status) {
  return TRANSITIONS[status] ?? [];
}

export function canTransition(from, to) {
  return allowedTransitions(from).includes(to);
}
