// store.js — JSON file store for BookingApi bookings.
//
// Day 1 kept bookings in memory: restart the server and every
// booking vanished. This store persists them to data/bookings.json
// so a restart (or a deploy) loses nothing. It is deliberately
// small: load once at startup, save after every mutation.
//
// Day 5: the data directory is no longer baked in. server.js
// passes config.dataDir (from BOOKING_DATA_DIR, see config.js),
// so the host can keep the booking file on a persisted volume
// instead of next to the code. The default is unchanged —
// <repo>/07 - BookingApi/data/bookings.json — so a laptop run
// with no env vars behaves exactly as before.
//
// Rules the store follows:
// - Atomic writes: write to a temp file, then rename over the real
//   file. A crash mid-write leaves the old file intact, never a
//   half-written JSON file.
// - A corrupt file does not kill the server: load logs a warning
//   and starts empty, so one bad deploy does not take down the
//   whole booking service (the corrupt file is left in place for
//   a human to inspect, not silently overwritten).
// - The store owns the shape: only plain JSON-serialisable booking
//   objects go in, so what is saved is exactly what is loaded.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultDataDir } from "./config.js";

export function dataFile(dataDir = defaultDataDir()) {
  return join(dataDir, "bookings.json");
}

// Kept for callers that used the old constant: the default file.
export const DATA_FILE = dataFile();

export function loadBookings(dataDir = defaultDataDir()) {
  const file = dataFile(dataDir);
  try {
    const raw = readFileSync(file, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      console.warn(`[store] ${file} is not an array — starting empty`);
      return [];
    }
    return parsed;
  } catch (err) {
    if (err.code === "ENOENT") return []; // first run: no file yet
    console.warn(`[store] could not load ${file} (${err.message}) — starting empty`);
    return [];
  }
}

export function saveBookings(bookings, dataDir = defaultDataDir()) {
  const file = dataFile(dataDir);
  mkdirSync(dataDir, { recursive: true });
  const tmpFile = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmpFile, JSON.stringify(bookings, null, 2));
  renameSync(tmpFile, file); // atomic on the same filesystem
}
