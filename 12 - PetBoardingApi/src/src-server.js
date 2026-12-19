import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { BookingStore } from "./store.js";

const port = Number(process.env.PORT) || 3004;
const dataFile =
  process.env.PET_BOARDING_DATA_FILE ||
  join(dirname(fileURLToPath(import.meta.url)), "..", "data", "pet-bookings.json");

const capacity = Number(process.env.PET_BOARDING_CAPACITY_PER_NIGHT);
const server = createApp({
  store: new BookingStore(dataFile),
  capacityPerNight:
    Number.isInteger(capacity) && capacity > 0 ? capacity : undefined,
});

server.listen(port, () => {
  console.log(`PetBoardingApi listening on http://localhost:${port}`);
});
