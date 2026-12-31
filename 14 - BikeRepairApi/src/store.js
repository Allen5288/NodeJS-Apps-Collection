import { mkdir, readFile, rename, open } from "node:fs/promises";
import { dirname } from "node:path";

// Durable JSON persistence: write to a temp file, fsync, then rename
// over the data file, so a power cut mid-save cannot leave a torn
// half-written job book. Jobs and parts stock live in the same file
// and are saved together, so approving extra work can decrement
// stock and reprice the job in one atomic save — never one without
// the other. Files written before stock existed ({ jobs } only)
// still load; stock is seeded from the catalogue on first use.
export function createStore(filePath) {
  let state = null;
  let queue = Promise.resolve();

  async function load() {
    if (state !== null) return state;
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw);
      state = {
        jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
        stock:
          parsed.stock && typeof parsed.stock === "object" && !Array.isArray(parsed.stock)
            ? parsed.stock
            : null,
      };
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
      state = { jobs: [], stock: null };
    }
    return state;
  }

  // Fill in any part the persisted stock does not know yet (first
  // run, or a part added to the catalogue later) from the seed.
  function ensureStock(seed) {
    if (state.stock === null) state.stock = {};
    for (const [partId, count] of Object.entries(seed)) {
      if (!Number.isInteger(state.stock[partId])) state.stock[partId] = count;
    }
    return state.stock;
  }

  async function save() {
    await mkdir(dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    const handle = await open(tmpPath, "w");
    try {
      await handle.writeFile(JSON.stringify(state, null, 2) + "\n");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmpPath, filePath);
  }

  // Serialise writes: two approvals racing for the last tyre must
  // not both read "1 in stock" and both succeed. Each queued step
  // runs to completion (including its save) before the next starts.
  function enqueue(step) {
    const result = queue.then(step);
    queue = result.catch(() => {});
    return result;
  }

  return {
    async list() {
      return [...(await load()).jobs];
    },
    async get(id) {
      return (await load()).jobs.find((job) => job.id === id) ?? null;
    },
    async add(job) {
      return enqueue(async () => {
        (await load()).jobs.push(job);
        await save();
        return job;
      });
    },
    async update(job) {
      return enqueue(async () => {
        const all = (await load()).jobs;
        const index = all.findIndex((entry) => entry.id === job.id);
        if (index === -1) return null;
        all[index] = job;
        await save();
        return job;
      });
    },
    async getStock(seed) {
      await load();
      return { ...ensureStock(seed) };
    },
    // Run a synchronous check-and-change against jobs + stock as one
    // queued step. The mutator returns { result, changed }; it must
    // finish every check before mutating, and only set changed when
    // the new state should be saved.
    async transact(seed, mutator) {
      return enqueue(async () => {
        await load();
        const stock = ensureStock(seed);
        const outcome = mutator({ jobs: state.jobs, stock });
        if (outcome?.changed) await save();
        return outcome?.result;
      });
    },
  };
}
