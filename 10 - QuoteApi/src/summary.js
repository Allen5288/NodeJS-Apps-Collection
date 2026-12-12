// summary.js — the quote book at a glance, for GET /summary.
// Day 4 (commit 4 of 5). Pure functions over plain quote objects,
// the same split as totals.js and transitions.js: the store owns
// the quotes, the server owns HTTP, and the aggregation rules
// live here so they can be unit-tested with a pinned `today`
// and no file or server.
//
// Two rules carry over from the earlier days and must not drift:
// - Status is the *effective* status (transitions.js): a stored
//   draft past its expiry counts as `expired`, never as open
//   work the plumber is still chasing. An accepted quote stays
//   accepted past its expiry — the customer accepted it while
//   it was live.
// - Money is the stored `totalCents` (subtotal + GST, computed
//   once at creation in totals.js), summed as integer cents.
//   The summary never re-prices a quote, so its totals always
//   agree with the quote responses themselves.
//
// "Open" means a live draft: priced, sent, not yet accepted,
// declined or expired. That is the pipeline the plumber can
// still win, so it gets its own count and value. "Expiring
// soon" is the chase list inside that pipeline: live drafts
// whose expiry date falls within the next 7 days (a quote
// expiring exactly 7 days out is in; one expiring today is
// already expired, so it is not).

import { effectiveStatus } from './transitions.js';
import { STATUSES } from './validate.js';

const EXPIRING_SOON_DAYS = 7;

// Add whole days to a YYYY-MM-DD calendar date, in UTC so the
// answer never depends on the server's timezone or daylight
// saving. Dates in this case are calendar dates, not instants
// (see validate.js), so plain string comparison of the result
// against expiryDate is chronological.
function addDays(dateString, days) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Summarise the whole book as of `today` (YYYY-MM-DD).
// Every status key is always present, even at zero, so a
// client never has to guess whether a missing key means zero
// or "not counted". The expiring-soon list is ordered soonest
// expiry first (then id), the same order GET /quotes uses,
// and carries only what a chase list needs — id, customer,
// expiry and total — not the full quote.
function summariseQuotes(quotes, today, withinDays = EXPIRING_SOON_DAYS) {
  const countsByStatus = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const totalValueCentsByStatus = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const soonUntil = addDays(today, withinDays);
  const expiringSoon = [];

  for (const quote of quotes) {
    const status = effectiveStatus(quote, today);
    countsByStatus[status] += 1;
    totalValueCentsByStatus[status] += quote.totalCents;
    if (status === 'draft' && quote.expiryDate <= soonUntil) {
      // A live draft's expiry is strictly after today (that is
      // what "live" means here), so this is exactly "expires
      // within the next `withinDays` days", boundary included.
      expiringSoon.push({
        id: quote.id,
        customerName: quote.customerName,
        expiryDate: quote.expiryDate,
        totalCents: quote.totalCents,
      });
    }
  }

  expiringSoon.sort((a, b) => {
    if (a.expiryDate !== b.expiryDate) return a.expiryDate < b.expiryDate ? -1 : 1;
    return a.id - b.id;
  });

  return {
    totalQuotes: quotes.length,
    countsByStatus,
    totalValueCentsByStatus,
    // The pipeline: live drafts, by count and by value. Spelled
    // out as its own block because it is the number the plumber
    // actually asks for ("how much work is out there?"), even
    // though it mirrors the draft entries above.
    openQuotes: {
      count: countsByStatus.draft,
      totalValueCents: totalValueCentsByStatus.draft,
    },
    acceptedQuotes: {
      count: countsByStatus.accepted,
      totalValueCents: totalValueCentsByStatus.accepted,
    },
    expiringSoon: {
      withinDays,
      count: expiringSoon.length,
      totalValueCents: expiringSoon.reduce((sum, quote) => sum + quote.totalCents, 0),
      quotes: expiringSoon,
    },
  };
}

export { EXPIRING_SOON_DAYS, addDays, summariseQuotes };
