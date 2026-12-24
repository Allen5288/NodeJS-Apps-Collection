import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { OrderStore } from "./store.js";

const port = Number(process.env.PORT) || 3005;
const dataFile =
  process.env.FOOD_TRUCK_DATA_FILE ||
  join(dirname(fileURLToPath(import.meta.url)), "..", "data", "orders.json");

const server = createApp({ store: new OrderStore(dataFile) });

server.listen(port, () => {
  console.log(`FoodTruckApi listening on http://localhost:${port}`);
});
