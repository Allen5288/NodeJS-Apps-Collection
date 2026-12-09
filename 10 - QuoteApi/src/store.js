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

import fs from 'node:fs';
import path from 'node:path';
import { computeTotals } from './totals.js';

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

  // List quotes, optionally filtered by exact status, in the
  // order the plumber reads them: expiry date ascending (the
  // quote running out soonest first), then id. list() with no
  // args returns every quote in that order. Expiry dates are
  // validated YYYY-MM-DD, so plain string comparison is
  // chronological. Sorting happens here, at list time — add()
  // appends in creation order, so the stored file stays a plain
  // append log and the read order is a presentation choice, not
  // storage.
  list(filters = {}) {
    const { status } = filters;
    return this.quotes
      .filter((quote) => (status === undefined || quote.status === status))
      .slice()
      .sort((a, b) => {
        if (a.expiryDate !== b.expiryDate) {
          return a.expiryDate < b.expiryDate ? -1 : 1;
        }
        return a.id - b.id;
      })
      .map((quote) => ({ ...quote }));
  }

  get(id) {
    const quote = this.quotes.find((row) => row.id === id);
    return quote ? { ...quote } : null;
  }

  // Create a quote. The totals are computed here, from the line
  // items, and stored on the quote — subtotalCents, gstCents and
  // totalCents are facts of the quote, not of the read. The
  // status is always "draft": accepting or declining is a day 2
  // endpoint, and a quote that starts life already accepted was
  // never really quoted. Line items are stored trimmed, so
  // "  Tap washer  " and "Tap washer" are the same line.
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
    return { ...quote };
  }
}

export { Store };
