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
    const data = JSON.stringify({ tasks: this.tasks }, null, 2);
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
    return this.tasks.reduce((max, task) => Math.max(max, task.id), 0) + 1;
  }

  // List tasks, optionally filtered by exact status and/or
  // priority, in the order the trader reads them: due date
  // ascending with no deadline last, then priority high before
  // medium before low, then id ascending. list() with no args
  // returns every task in that order.
  // Sorting happens here, at list time — add() appends in
  // creation order, so the stored file stays a plain append log
  // and the read order is a presentation choice, not storage.
  list(filters = {}) {
    const { status, priority } = filters;
    const priorityRank = { high: 0, medium: 1, low: 2 };
    return this.tasks
      .filter((task) => (status === undefined || task.status === status))
      .filter((task) => (priority === undefined || task.priority === priority))
      .map((task) => ({ ...task }))
      .sort((a, b) => {
        // Due date ascending, tasks with no deadline last.
        // Due dates are validated YYYY-MM-DD, so plain string
        // comparison is chronological.
        if (a.dueDate !== b.dueDate) {
          if (a.dueDate === null) return 1;
          if (b.dueDate === null) return -1;
          return a.dueDate < b.dueDate ? -1 : 1;
        }
        if (priorityRank[a.priority] !== priorityRank[b.priority]) {
          return priorityRank[a.priority] - priorityRank[b.priority];
        }
        return a.id - b.id;
      });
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
