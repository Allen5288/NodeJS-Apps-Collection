import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, openSync, fsyncSync, closeSync } from "node:fs";
import { dirname } from "node:path";

// Single-file JSON store for one truck. Every change is written
// to a temp file, fsynced, then renamed over the data file, so
// a power cut mid-save cannot leave a half-written order book.
// With no file path the store is in memory only (tests).
export class OrderStore {
  constructor(filePath = null) {
    this.filePath = filePath;
    this.orders = [];
    this.stockAdjustments = [];
    this.nextId = 1;
    if (filePath && existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      this.orders = Array.isArray(parsed.orders) ? parsed.orders : [];
      // Files written before stock counts existed have no
      // stockAdjustments; they simply start with none.
      this.stockAdjustments = Array.isArray(parsed.stockAdjustments)
        ? parsed.stockAdjustments.filter(
            (entry) =>
              entry !== null &&
              typeof entry === "object" &&
              typeof entry.itemId === "string" &&
              Number.isInteger(entry.delta),
          )
        : [];
      this.nextId =
        Number.isInteger(parsed.nextId) && parsed.nextId > 0
          ? parsed.nextId
          : this.orders.reduce((max, o) => Math.max(max, o.id || 0), 0) + 1;
    }
  }

  all() {
    return [...this.orders];
  }

  get(id) {
    return this.orders.find((order) => order.id === id) || null;
  }

  insert(order) {
    const stored = { id: this.nextId, ...order };
    this.nextId += 1;
    this.orders.push(stored);
    this.save();
    return stored;
  }

  allStockAdjustments() {
    return [...this.stockAdjustments];
  }

  addStockAdjustment(adjustment) {
    this.stockAdjustments.push(adjustment);
    this.save();
    return adjustment;
  }

  update(id, order) {
    const index = this.orders.findIndex((entry) => entry.id === id);
    if (index === -1) return null;
    this.orders[index] = order;
    this.save();
    return order;
  }

  save() {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    writeFileSync(
      tmpPath,
      `${JSON.stringify(
        {
          nextId: this.nextId,
          orders: this.orders,
          stockAdjustments: this.stockAdjustments,
        },
        null,
        2,
      )}\n`,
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
