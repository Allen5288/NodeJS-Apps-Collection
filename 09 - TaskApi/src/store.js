// store.js — File-backed store for the TaskApi case.
// Same pattern as the InventoryApi case: the store owns all
// state, the server only turns HTTP into calls on it — so the
// persistence can be tested without the server, and the file
// format can change later (SQLite, a hosted DB) without touching
// a route. Tasks persist to a JSON file on every change and
// reload on start, so a restart no longer wipes the job list —
// a sole trader cannot re-enter the week's jobs every morning.

import fs from 'node:fs';
import path from 'node:path';

// Corruption rule: a corrupt file must never wipe the trader's
// data. If the file cannot be parsed we start EMPTY (the API keeps
// working) but we do NOT overwrite the file — the next save would
// destroy whatever is in it. The store refuses to save until the
// file is repaired or moved, and says so in the error.
class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.tasks = [];
    this.corrupt = false;
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const data = JSON.parse(raw);
      this.tasks = Array.isArray(data.tasks) ? data.tasks : [];
    } catch (err) {
      if (err.code === 'ENOENT') {
        // First run: no file yet. Nothing to load, nothing corrupt.
        this.tasks = [];
        return;
      }
      if (err instanceof SyntaxError) {
        this.corrupt = true;
        this.tasks = [];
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
    const data = JSON.stringify({ tasks: this.tasks }, null, 2);
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  nextId() {
    return this.tasks.reduce((max, task) => Math.max(max, task.id), 0) + 1;
  }

  list() {
    return this.tasks.map((task) => ({ ...task }));
  }

  get(id) {
    const task = this.tasks.find((row) => row.id === id);
    return task ? { ...task } : null;
  }

  add({ title, dueDate, priority, status }) {
    const now = new Date().toISOString();
    const task = {
      id: this.nextId(),
      title,
      dueDate: dueDate ?? null,
      priority: priority ?? 'medium',
      status: status ?? 'todo',
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.push(task);
    this.save();
    return { ...task };
  }
}

export { Store };
