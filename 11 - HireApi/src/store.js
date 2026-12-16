// store.js — file-backed store for the HireApi case.
// The store owns all state; the server only turns HTTP into
// calls on it, so persistence can be tested without the server
// and the file format can change later without touching a route.
// Bookings persist to a JSON file on every change and reload on
// start, so a restart does not wipe the hire book — the shop
// still knows who has the concrete mixer.
// Pricing is computed once, in add(), from src/pricing.js, and
// stored on the booking: the price agreed at the counter is a
// fact, not something recomputed (and possibly changed) on read.

import fs from 'node:fs';
import path from 'node:path';
import { computePricing, computeLateFee } from './pricing.js';

// Corruption rule: a corrupt file must never wipe the shop's
// data. If the file cannot be parsed we start EMPTY (the API
// keeps working) but refuse to save over it until it is repaired
// or moved, and say so in the error.
class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.bookings = [];
    this.corrupt = false;
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const data = JSON.parse(raw);
      this.bookings = Array.isArray(data.bookings) ? data.bookings : [];
    } catch (err) {
      if (err.code === 'ENOENT') {
        this.bookings = [];
        return;
      }
      if (err instanceof SyntaxError) {
        this.corrupt = true;
        this.bookings = [];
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
    // Atomic and durable: write a temp file, fsync it, then
    // rename over the real one, so a crash mid-save leaves
    // either the old file or the new one, never half a file,
    // and a power cut right after a booking does not lose it.
    const tmp = `${this.filePath}.tmp`;
    const data = JSON.stringify({ bookings: this.bookings }, null, 2);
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
    return this.bookings.reduce((max, booking) => Math.max(max, booking.id), 0) + 1;
  }

  // A copy, so callers cannot mutate the book by reference.
  present(booking) {
    return { ...booking };
  }

  add(input) {
    const now = new Date().toISOString();
    const booking = {
      id: this.nextId(),
      customerName: input.customerName.trim(),
      equipmentName: input.equipmentName.trim(),
      quantity: input.quantity,
      startDate: input.startDate,
      endDate: input.endDate,
      dailyRateCents: input.dailyRateCents,
      depositCents: input.depositCents,
      ...computePricing(input),
      status: 'booked',
      createdAt: now,
      updatedAt: now,
    };
    this.bookings.push(booking);
    try {
      this.save();
    } catch (err) {
      // Do not keep a booking the disk refused: the caller gets
      // an error, so the book must not claim it was taken.
      this.bookings.pop();
      throw err;
    }
    return this.present(booking);
  }

  // Day 3 moves. Only a `booked` hire can move; anything else
  // returns { error: 'invalid-state' } and an unknown id
  // { error: 'not-found' }, so the server maps them to 409
  // and 404 without guessing. The change is rolled back if
  // the save fails, same rule as add(): the book must not
  // claim a return the disk refused. Returned/cancelled
  // hires stop holding equipment because availability only
  // counts `booked` (day 2), so the fleet frees itself.
  move(id, patch) {
    const booking = this.bookings.find((row) => row.id === id);
    if (!booking) return { error: 'not-found' };
    if (booking.status !== 'booked') return { error: 'invalid-state', status: booking.status };
    const before = { ...booking };
    Object.assign(booking, patch, { updatedAt: new Date().toISOString() });
    try { this.save(); } catch (err) { Object.assign(booking, before); throw err; }
    return { booking: this.present(booking) };
  }
  returnBooking(id, returnedDate) {
    const booking = this.bookings.find((row) => row.id === id);
    if (!booking) return { error: 'not-found' };
    return this.move(id, { status: 'returned', returnedDate, ...computeLateFee(booking, returnedDate) });
  }
  cancelBooking(id, cancelledDate) {
    return this.move(id, { status: 'cancelled', cancelledDate });
  }

  get(id) {
    const booking = this.bookings.find((row) => row.id === id);
    return booking ? this.present(booking) : null;
  }

  // Soonest pickup first, so today's hires are at the top of
  // the book without re-sorting in the counter staff's head.
  // Ties break by id, which is creation order.
  list({ status } = {}) {
    return this.bookings
      .filter((booking) => status === undefined || booking.status === status)
      .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id - b.id)
      .map((booking) => this.present(booking));
  }
}

export { Store };
