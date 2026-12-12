// store.js — File-backed store for the QuoteApi case.
// Same pattern as the TaskApi case: the store owns all state,
// the server only turns HTTP into calls on it — so the
// persistence can be tested without the server, and the file
// format can change later (SQLite, a hosted DB) without touching
// a route. Quotes persist to a JSON file on every change and
// reload on start, so a restart no longer wipes the quote book —
// a sole trader cannot re-price the week's quotes every morning.
// The totals are computed once, in add(), from src/totals.js,
// and stored on the quote: a quote's price is a fact agreed at
// creation, not something recomputed (and possibly changed) on
// every read.
// Reads report the *effective* status (src/transitions.js): a
// stored `draft` whose expiry date has passed reads as `expired`
// on every get and list, so the book is never wrong about
// whether a quote is still live, even before the sweep has run.
// The stored status only changes through updateStatus() or
// sweepExpired(), both of which save — so the file and the read
// agree after either one runs.
// Day 3 (commit 3 of 5): list filters + line-item breakdown.
// list() takes `customerName` (case-insensitive substring) and
// `expiringBefore` (expiry strictly before a YYYY-MM-DD date),
// so the plumber can find one customer's quotes or everything
// running out before a date without scanning the whole book.
// present() adds a per-line `lineTotalCents` (qty x unit price)
// to each line item in the response — derived on read from
// src/totals.js, never stored, so the file format does not
// change and an old file still reads correctly.
// Day 4 (commit 4 of 5): summary(). The aggregation itself
// lives in src/summary.js (pure, pinned-`today` testable); the
// store just hands it the book. Like list(), it reads the
// effective status, so a past-due draft counts as expired in
// the summary exactly as it reads in the list — the two can
// never disagree about how much open work there is.

import fs from 'node:fs';
import path from 'node:path';
import { computeTotals, lineTotalCents } from './totals.js';
import { todayString } from './validate.js';
import { canTransition, effectiveStatus, expiredDraftIds } from './transitions.js';
import { summariseQuotes } from './summary.js';

// Corruption rule: a corrupt file must never wipe the plumber's
// data. If the file cannot be parsed we start EMPTY (the API keeps
// working) but we do NOT overwrite the file — the next save would
// destroy whatever is in it. The store refuses to save until the
// file is repaired or moved, and says so in the error.
class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.quotes = [];
    this.corrupt = false;
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const data = JSON.parse(raw);
      this.quotes = Array.isArray(data.quotes) ? data.quotes : [];
    } catch (err) {
      if (err.code === 'ENOENT') {
        // First run: no file yet. Nothing to load, nothing corrupt.
        this.quotes = [];
        return;
      }
      if (err instanceof SyntaxError) {
        this.corrupt = true;
        this.quotes = [];
        return;
      }
      throw err;
    }
  }

  save() {
    if (this.corrupt) {
      throw new Error(
        'store file is corrupt — fix or move it before saving (refusing to overwrite)',
      );
    }
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    // Atomic write, and durable too: write a temp file, fsync it,
    // then rename over the real one. The rename alone only makes
    // the swap atomic — it does not guarantee the bytes reached
    // the disk, so a crash or power cut right after the rename
    // can still lose the write on some filesystems. fsync forces
    // the data out before the rename, so once the new file is in
    // place it is really there. A crash mid-save leaves either
    // the old file or the new one, never a half-written file —
    // which is exactly the corruption this class guards against.
    const tmp = `${this.filePath}.tmp`;
    const data = JSON.stringify({ quotes: this.quotes }, null, 2);
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, data, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.filePath);
  }

  nextId() {
    return this.quotes.reduce((max, quote) => Math.max(max, quote.id), 0) + 1;
  }

  // The quote as a read should see it: a copy, with the stored
  // status replaced by the effective one — a draft past its
  // expiry reads as `expired`. The stored row is never mutated
  // by a read; only updateStatus() and sweepExpired() change it.
  // Each line item also gains `lineTotalCents` (qty x unit
  // price, from src/totals.js) so the customer can see what
  // each line costs without doing the maths — the breakdown is
  // derived on read, never stored, so the file keeps only the
  // three fields the client sent plus the totals.
  present(quote, today = todayString()) {
    return {
      ...quote,
      lineItems: quote.lineItems.map((item) => ({
        ...item,
        lineTotalCents: lineTotalCents(item),
      })),
      status: effectiveStatus(quote, today),
    };
  }

  // List quotes, optionally filtered, in the order the plumber
  // reads them: expiry date ascending (the quote running out
  // soonest first), then id. list() with no args returns every
  // quote in that order. Expiry dates are validated YYYY-MM-DD,
  // so plain string comparison is chronological. Sorting happens
  // here, at list time — add() appends in creation order, so the
  // stored file stays a plain append log and the read order is a
  // presentation choice, not storage. The filter sees the
  // effective status, so ?status=expired finds the drafts whose
  // date has passed and ?status=draft no longer lists them.
  // Filters:
  // - status: exact (effective) status.
  // - customerName: case-insensitive substring of the customer
  //   name, so "smi" finds "Smith" and "SMITH" finds "Smith" —
  //   the plumber types part of a name, not the exact spelling.
  // - expiringBefore: a YYYY-MM-DD date; only quotes expiring
  //   strictly before it are listed, so "before Friday" means
  //   Friday's own quotes are not in the list. The server
  //   validates the date; the store trusts the caller.
  list(filters = {}, today = todayString()) {
    const { status, customerName, expiringBefore } = filters;
    const nameNeedle = customerName === undefined
      ? undefined
      : customerName.trim().toLowerCase();
    return this.quotes
      .filter((quote) => (status === undefined || effectiveStatus(quote, today) === status))
      .filter((quote) => (
        nameNeedle === undefined
        || quote.customerName.toLowerCase().includes(nameNeedle)
      ))
      .filter((quote) => (
        expiringBefore === undefined || quote.expiryDate < expiringBefore
      ))
      .slice()
      .sort((a, b) => {
        if (a.expiryDate !== b.expiryDate) {
          return a.expiryDate < b.expiryDate ? -1 : 1;
        }
        return a.id - b.id;
      })
      .map((quote) => this.present(quote, today));
  }

  get(id, today = todayString()) {
    const quote = this.quotes.find((row) => row.id === id);
    return quote ? this.present(quote, today) : null;
  }

  // The book at a glance (GET /summary): counts and total
  // value (stored totalCents, GST included) by effective
  // status, the open pipeline (live drafts), the accepted
  // total, and the chase list of live drafts expiring within
  // the next 7 days. Derived on read, never stored — the
  // file format does not change. See src/summary.js.
  summary(today = todayString()) {
    return summariseQuotes(this.quotes, today);
  }

  // Create a quote. The totals are computed here, from the line
  // items, and stored on the quote — subtotalCents, gstCents and
  // totalCents are facts of the quote, not of the read. The
  // status is always "draft": accepting or declining is a
  // PATCH, and a quote that starts life already accepted was
  // never really quoted. Line items are stored trimmed, so
  // "  Tap washer  " and "Tap washer" are the same line. The
  // returned quote goes through present(), so the create
  // response carries the same line-item breakdown as a read.
  add({ customerName, jobDescription, lineItems, expiryDate }) {
    const now = new Date().toISOString();
    const totals = computeTotals(lineItems);
    const quote = {
      id: this.nextId(),
      customerName: customerName.trim(),
      jobDescription: jobDescription.trim(),
      lineItems: lineItems.map((item) => ({
        description: item.description.trim(),
        qty: item.qty,
        unitPriceCents: item.unitPriceCents,
      })),
      expiryDate,
      status: 'draft',
      subtotalCents: totals.subtotalCents,
      gstCents: totals.gstCents,
      totalCents: totals.totalCents,
      createdAt: now,
      updatedAt: now,
    };
    this.quotes.push(quote);
    this.save();
    return this.present(quote);
  }

  // Move a quote `draft` -> `accepted` or `declined`, the only
  // moves the state machine allows (src/transitions.js). Returns
  // the updated quote, or null when the id does not exist. An
  // illegal move — accepting an already-accepted quote, declining
  // a declined one, or accepting a draft whose expiry has passed
  // (it reads as `expired`, which is terminal) — throws an Error
  // with code INVALID_TRANSITION, which the server turns into a
  // 409. The caller validates the target status first
  // (validateStatusChange); this method enforces the move.
  updateStatus(id, to, today = todayString()) {
    const quote = this.quotes.find((row) => row.id === id);
    if (!quote) return null;
    const from = effectiveStatus(quote, today);
    if (!canTransition(from, to)) {
      const err = new Error(`cannot move quote from ${from} to ${to}`);
      err.code = 'INVALID_TRANSITION';
      throw err;
    }
    quote.status = to;
    quote.updatedAt = new Date().toISOString();
    this.save();
    return this.present(quote, today);
  }

  // The expiry job: mark every stored draft past its expiry date
  // as `expired`, in one save, and report what it did. Reads
  // already report those quotes as expired (see present()), so
  // the sweep changes no answer — it makes the file match what
  // reads already say, so anything reading the JSON directly sees
  // the same book. Returns { expiredCount, expiredIds }. The
  // server runs this once at startup; a scheduler would call it
  // on a timer instead. Accepted and declined quotes are never
  // touched: a customer who accepted while the quote was live
  // keeps an accepted quote.
  sweepExpired(today = todayString()) {
    const ids = expiredDraftIds(this.quotes, today);
    if (ids.length === 0) return { expiredCount: 0, expiredIds: [] };
    const now = new Date().toISOString();
    const due = new Set(ids);
    for (const quote of this.quotes) {
      if (due.has(quote.id)) {
        quote.status = 'expired';
        quote.updatedAt = now;
      }
    }
    this.save();
    return { expiredCount: ids.length, expiredIds: ids };
  }
}

export { Store };
