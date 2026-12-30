import { mkdir, readFile, rename, open } from "node:fs/promises";
import { dirname } from "node:path";

// Durable JSON persistence: write to a temp file, fsync, then rename
// over the data file, so a power cut mid-save cannot leave a torn
// half-written job book.
export function createStore(filePath) {
  let jobs = null;

  async function load() {
    if (jobs !== null) return jobs;
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw);
      jobs = Array.isArray(parsed.jobs) ? parsed.jobs : [];
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
      jobs = [];
    }
    return jobs;
  }

  async function save() {
    await mkdir(dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    const handle = await open(tmpPath, "w");
    try {
      await handle.writeFile(JSON.stringify({ jobs }, null, 2) + "\n");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmpPath, filePath);
  }

  return {
    async list() {
      return [...(await load())];
    },
    async get(id) {
      return (await load()).find((job) => job.id === id) ?? null;
    },
    async add(job) {
      (await load()).push(job);
      await save();
      return job;
    },
      async update(job) {
      const all = await load();
      const index = all.findIndex((entry) => entry.id === job.id);
      if (index === -1) return null;
      all[index] = job;
      await save();
      return job;
    },
  };
}
