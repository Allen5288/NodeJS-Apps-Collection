import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createApp } from "./app.js";
import { createStore } from "./store.js";

const here = dirname(fileURLToPath(import.meta.url));
const dataFile = process.env.DATA_FILE ?? join(here, "..", "data", "jobs.json");
const port = Number(process.env.PORT ?? 3000);

const server = createServer(createApp({ store: createStore(dataFile) }));
server.listen(port, () => {
  console.log(`BikeRepairApi listening on http://localhost:${port}`);
});
