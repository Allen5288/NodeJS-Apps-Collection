import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, openSync, fsyncSync, closeSync } from "node:fs";
import { dirname } from "node:path";

// Single-file JSON store for one boarding business. Every change
// is written to a temp file, fsynced, then renamed over the data
// file, so a power cut mid-save cannot leave a half-written book.
// With no file path the store is in memory only (tests).
export class BookingStore {
  constructor(filePath = null) {
    this.filePath = filePath;
    this.bookings = [];
    this.nextId = 1;
    if (filePath && existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      this.bookings = Array.isArray(parsed.bookings) ? parsed.bookings : [];
      this.nextId =
        Number.isInteger(parsed.nextId) && parsed.nextId > 0
          ? parsed.nextId
          : this.bookings.reduce((max, b) => Math.max(max, b.id || 0), 0) + 1;
    }
  }

  all() {
    return [...this.bookings];
  }

  get(id) {
    return this.bookings.find((booking) => booking.id === id) || null;
  }

  insert(booking) {
    const stored = { id: this.nextId, ...booking };
    this.nextId += 1;
    this.bookings.push(stored);
    this.save();
    return stored;
  }

  update(id, booking) {
    const index = this.bookings.findIndex((entry) => entry.id === id);
    if (index === -1) return null;
    this.bookings[index] = booking;
    this.save();
    return booking;
  }

  save() {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    writeFileSync(
      tmpPath,
      `${JSON.stringify({ nextId: this.nextId, bookings: this.bookings }, null, 2)}\n`,
    );
    const fd = openSync(tmpPath, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, this.filePath);
  }
}
