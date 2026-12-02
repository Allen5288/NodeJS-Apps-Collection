// auth.js — API key auth for the write endpoints of the InventoryApi.
// Reads stay public (GET /items, /changes, /low-stock, /summary): the
// shelf is shown on the shop's site, and there is nothing to protect
// in a stock list. Writes (POST /items, PATCH /items/:id,
// DELETE /items/:id) need the key in the `x-api-key` header, so only
// the shop's own tools can change stock — a leaked read URL cannot
// empty the shelf.
// The key comes from INVENTORY_API_KEY. When it is not set the server
// uses a documented dev default, "dev-key-change-me" — convenient for
// local development, and deliberately obvious so nobody mistakes it
// for a real secret. Set INVENTORY_API_KEY before this API is reachable
// from anywhere but localhost.
// Comparison is constant-time (crypto.timingSafeEqual): a plain ===
// leaks, through response time, how many leading characters matched,
// which lets an attacker guess the key one character at a time.
// timingSafeEqual throws when the buffers differ in length, so the
// length check comes first — a wrong-length key is simply invalid,
// not an error.
import crypto from 'node:crypto';

const DEV_KEY = 'dev-key-change-me';

function apiKeyFromEnv() {
  return process.env.INVENTORY_API_KEY || DEV_KEY;
}

function isValidKey(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  if (providedBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

export { DEV_KEY, apiKeyFromEnv, isValidKey };
