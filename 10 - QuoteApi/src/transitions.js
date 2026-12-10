// transitions.js — the quote lifecycle for the QuoteApi case.
// A quote is born `draft` and has exactly two exits: the customer
// accepts it or declines it. `accepted`, `declined` and `expired`
// are terminal — an accepted quote cannot be un-accepted, a
// declined one cannot be revived, and an expired one cannot be
// accepted late. That is the whole state machine, and it lives
// here (not in the server or the store) so the rules can be
// unit-tested without a file or an HTTP request, and so the
// summary endpoint (day 4) and the CSV export (day 5) can reuse
// the same answer to "is this quote still live?".
// Expiry is not a transition the plumber makes, so it is not in
// TRANSITIONS: a draft whose expiry date has passed is expired,
// whether or not anyone has run a job since. That is why expiry
// is derived on read (effectiveStatus) and only persisted by the
// sweep (expiredDraftIds + Store.sweepExpired) — the file and the
// read can never disagree about whether a quote is still live,
// and the sweep only makes the file match what reads already say.
// Dates are YYYY-MM-DD calendar dates, never instants (same rule
// as validate.js): a quote expiring today is already too late to
// accept, so `expiryDate <= today` means expired.

const TRANSITIONS = {
  draft: ['accepted', 'declined'],
  accepted: [],
  declined: [],
  expired: [],
};

// Can a quote move from `from` to `to`? Unknown statuses have no
// exits, so a typo or a future status can never slip through.
function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to);
}

// A quote expiring today is already expired: day 1 only lets a
// quote be created with an expiry strictly in the future, so
// "expires today" was never a usable quote. Plain string
// comparison works because validated YYYY-MM-DD dates sort
// chronologically.
function isPastExpiry(expiryDate, today) {
  return expiryDate <= today;
}

// The status a read should report: a stored `draft` past its
// expiry reads as `expired`; every other stored status reads as
// itself — an accepted quote stays accepted even after its expiry
// date, because the customer accepted it while it was live.
function effectiveStatus(quote, today) {
  if (quote.status === 'draft' && isPastExpiry(quote.expiryDate, today)) {
    return 'expired';
  }
  return quote.status;
}

// The expiry job, as a pure function over plain quote objects:
// which stored drafts would the sweep mark expired? Pure so the
// batch logic can be unit-tested without a file, and so
// Store.sweepExpired can reuse it instead of re-implementing the
// rule. Returns the ids, in stored order.
function expiredDraftIds(quotes, today) {
  return quotes
    .filter((quote) => quote.status === 'draft' && isPastExpiry(quote.expiryDate, today))
    .map((quote) => quote.id);
}

export { TRANSITIONS, canTransition, effectiveStatus, expiredDraftIds };
