// store.js — File-backed store for the InventoryApi case.
// Why this file exists: on 30 Nov the API kept items in memory, so a
// restart wiped the stock list. A small shop cannot re-enter its
// stock every morning, so the store now persists to a JSON file on
// every change and reloads it on start. Design: the store owns all
// state (items + change log), the server only turns HTTP into calls
// on it — so the persistence can be tested without the server, and
// the file format can change later (SQLite, a hosted DB) without
// touching a route.
// Webhooks (commit 5 of 5): registered webhook URLs live in the same
// file, next to the items, so a restart does not lose the supplier
// notification the owner set up. Each webhook carries its own
// threshold and its last delivery outcome, so the owner can see
// whether the supplier actually got the last message.

import fs from 'node:fs';
import path from 'node:path';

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
    this.webhooks = [];
    this.corrupt = false;
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const data = JSON.parse(raw);
      this.items = Array.isArray(data.items) ? data.items : [];
      this.changes = Array.isArray(data.changes) ? data.changes : [];
      // Files written before webhooks existed (commits 2–4) have no
      // webhooks key — they load as an empty list, not an error.
      this.webhooks = Array.isArray(data.webhooks) ? data.webhooks : [];
    } catch (err) {
      if (err.code === 'ENOENT') {
        // First run: no file yet. Nothing to load, nothing corrupt.
        this.items = [];
        this.changes = [];
        this.webhooks = [];
        return;
      }
      if (err instanceof SyntaxError) {
        this.corrupt = true;
        this.items = [];
        this.changes = [];
        this.webhooks = [];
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
    const data = JSON.stringify(
      { items: this.items, changes: this.changes, webhooks: this.webhooks },
      null,
      2,
    );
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

  // Low-stock list: everything at or under the threshold, emptiest
  // first — the owner checks it on Monday, not when a customer is
  // standing at the counter. The threshold is the caller's choice
  // (the shop reorders mugs at 5 and tea towels at 10); the store
  // does not pick a number for the business. Ties break by name so
  // the list is stable between calls.
  lowStock(threshold = 5) {
    return this.items
      .filter((item) => item.quantity <= threshold)
      .map((item) => ({ ...item }))
      .sort((a, b) => a.quantity - b.quantity || a.name.localeCompare(b.name));
  }

  // Stock value: what the shelf is worth, in one number. The total
  // is quantity × price per line, summed; rounding to cents, because
  // a float sum of prices (24.99 × 3) is not a money figure until it
  // is rounded. A deleted line is gone from the value the moment it
  // is deleted — the value is derived from the items, never stored.
  stockValue() {
    const total = this.items.reduce(
      (sum, item) => sum + item.quantity * item.priceAud,
      0,
    );
    return {
      totalValueAud: Math.round(total * 100) / 100,
      itemCount: this.items.length,
      totalUnits: this.items.reduce((sum, item) => sum + item.quantity, 0),
    };
  }

  // --- Webhooks (commit 5 of 5) -----------------------------------------
  // A webhook is { id, url, threshold, createdAt, lastDelivery }.
  // lastDelivery is null until the first fire, then { at, ok,
  // status, error } — the owner can see whether the supplier got
  // the last message without asking the supplier. Delivery records
  // are written through the same save() as the items, so they
  // survive a restart too.

  nextWebhookId() {
    return this.webhooks.reduce((max, hook) => Math.max(max, hook.id), 0) + 1;
  }

  listWebhooks() {
    return this.webhooks.map((hook) => ({ ...hook }));
  }

  addWebhook(url, threshold) {
    const webhook = {
      id: this.nextWebhookId(),
      url,
      threshold,
      createdAt: new Date().toISOString(),
      lastDelivery: null,
    };
    this.webhooks.push(webhook);
    this.save();
    return { ...webhook };
  }

  removeWebhook(id) {
    const index = this.webhooks.findIndex((hook) => hook.id === id);
    if (index === -1) return false;
    this.webhooks.splice(index, 1);
    this.save();
    return true;
  }

  recordDelivery(id, delivery) {
    const webhook = this.webhooks.find((hook) => hook.id === id);
    if (!webhook) return false;
    webhook.lastDelivery = { ...delivery };
    this.save();
    return true;
  }
}

export { Store };
