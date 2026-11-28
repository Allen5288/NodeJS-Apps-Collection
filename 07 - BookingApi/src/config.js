// config.js — every environment setting for BookingApi, in one place.
//
// Day 5 (deploy notes). Days 1–4 read env vars where they were
// needed — PORT in server.js, the data dir baked into store.js,
// the API key in auth.js — which meant three places to look when
// the salon moved the server to a real host. This module is the
// one place: every setting the server reads from the environment
// is listed here, with its default and its rule.
//
// Settings (all optional; the server runs with none of them set):
//   PORT              — port to listen on. Default 3000.
//   HOST              — address to bind. Default 127.0.0.1
//                       (localhost only — the server is not
//                       exposed to a network until a reverse proxy
//                       or a systemd unit says otherwise).
//   BOOKING_DATA_DIR  — where bookings.json lives. Default
//                       <repo>/07 - BookingApi/data. Point it at a
//                       persisted volume on the host; the store
//                       writes bookings.json inside it.
//   BOOKING_API_KEY   — the salon's API key. Owned by auth.js
//                       (getConfiguredApiKey), listed here so the
//                       full env surface is in one place. Never
//                       commit a key: it comes from the host's env
//                       file (/etc/bookingapi/env in the systemd
//                       unit), never from this repo.
//
// Rules:
// - Bad config fails fast, at startup, with a message that names
//   the variable and the rule — a server that starts on the wrong
//   port, or silently on no port, is worse than one that refuses
//   to start. PORT must be a whole number from 1 to 65535.
// - loadConfig takes an env object (default process.env) and
//   returns a plain object, so tests can pass a fake env without
//   touching the real one — see test/config.test.js.
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PORT = 3000;
export const DEFAULT_HOST = "127.0.0.1";

export function defaultDataDir() {
  // src/../data — the booking file lives next to the code, as
  // before; BOOKING_DATA_DIR only moves it.
  return join(dirname(fileURLToPath(import.meta.url)), "..", "data");
}

function parsePort(raw) {
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `PORT must be a whole number between 1 and 65535, got ${JSON.stringify(raw)}`,
    );
  }
  return port;
}

export function loadConfig(env = process.env) {
  const dataDirRaw =
    typeof env.BOOKING_DATA_DIR === "string" && env.BOOKING_DATA_DIR.trim() !== ""
      ? env.BOOKING_DATA_DIR.trim()
      : null;
  return {
    port: parsePort(env.PORT),
    host:
      typeof env.HOST === "string" && env.HOST.trim() !== ""
        ? env.HOST.trim()
        : DEFAULT_HOST,
    // The key itself is read by auth.js; config only reports
    // whether one is set, so the startup log can say so.
    apiKeyConfigured:
      typeof env.BOOKING_API_KEY === "string" &&
      env.BOOKING_API_KEY.trim() !== "",
    dataDir: dataDirRaw
      ? isAbsolute(dataDirRaw)
        ? dataDirRaw
        : resolve(process.cwd(), dataDirRaw)
      : defaultDataDir(),
  };
}
