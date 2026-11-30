// store.js — File-backed store for the InventoryApi case.
// Why this file exists: on 30 Nov the API kept items in memory, so a
// restart wiped the stock list. A small shop cannot re-enter its
// stock every morning, so the store now persists to a JSON file on
// every change and reloads it on start. Design: the store owns all
// state (items + change log), the server only turns HTTP into calls
// on it — so the persistence can be tested without the server, and
// the file format can change later (SQLite, a hosted DB) without
// touching a route.

const fs = require('node:fs');
const path = require('node:path');

// Corruption rule: a corrupt file must never wipe the shop's data.
// If the file cannot be parsed we start EMPTY (the API keeps
// working) but we do NOT overwrite the file — the next save would
// destroy whatever is in it. The store refuses to save until the
// file is repaired or moved, and says so in the error.
class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.items = [];
    this.changes = [];
    this.corrupt = false;
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const data = JSON.parse(raw);
      this.items = Array.isArray(data.items) ? data.items : [];
      this.changes = Array.isArray(data.changes) ? data.changes : [];
    } catch (err) {
      if (err.code === 'ENOENT') {
        // First run: no file yet. Nothing to load, nothing corrupt.
        this.items = [];
        this.changes = [];
        return;
      }
      if (err instanceof SyntaxError) {
        this.corrupt = true;
        this.items = [];
        this.changes = [];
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
    // Atomic-ish write: write a temp file, then rename over the
    // real one. A crash mid-save leaves either the old file or the
    // new one, never a half-written file — which is exactly the
    // corruption this class guards against.
    const tmp = `${this.filePath}.tmp`;
    const data = JSON.stringify({ items: this.items, changes: this.changes }, null, 2);
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  nextId() {
    return this.items.reduce((max, item) => Math.max(max, item.id), 0) + 1;
  }

  list() {
    return this.items.map((item) => ({ ...item }));
  }

  add(name, quantity, priceAud) {
    const item = { id: this.nextId(), name, quantity, priceAud };
    this.items.push(item);
    this.changes.push({ type: 'added', itemId: item.id, at: new Date().toISOString() });
    this.save();
    return { ...item };
  }

  // delta can be negative (a sale) or positive (a restock). A sale
  // that would take stock below zero is refused — the store, not
  // the route, is where that rule lives, so no caller can forget it.
  adjust(id, delta) {
    const item = this.items.find((row) => row.id === id);
    if (!item) return null;
    if (item.quantity + delta < 0) return { error: 'insufficient-stock' };
    item.quantity += delta;
    this.changes.push({ type: 'adjusted', itemId: id, delta, at: new Date().toISOString() });
    this.save();
    return { ...item };
  }

  remove(id) {
    const index = this.items.findIndex((row) => row.id === id);
    if (index === -1) return false;
    this.items.splice(index, 1);
    this.changes.push({ type: 'removed', itemId: id, at: new Date().toISOString() });
    this.save();
    return true;
  }

  recentChanges(limit = 20) {
    return this.changes.slice(-limit).reverse();
  }
}

module.exports = { Store };
