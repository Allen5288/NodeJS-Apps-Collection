// Staff API key auth. Day 5 (commit 5 of 5). The customer side
// stays open, as it is at the window: reading the menu, placing
// an order and reading the queue need no key. The staff side
// does: moving an order's status, adjusting stock, and the two
// end-of-day reads (summary and CSV export, which carry takings
// and customer names) need the key in the `x-api-key` header, so
// only the truck's own tools can work the queue or see the books.
// The key comes from FOOD_TRUCK_API_KEY. When it is not set the
// server uses a documented dev default, "dev-key-change-me" —
// convenient for local development, and deliberately obvious so
// nobody mistakes it for a real secret. Set FOOD_TRUCK_API_KEY
// before this API is reachable from anywhere but localhost.
// Passing `apiKey: null` to createApp turns the check off; that
// is for tests whose subject is not auth, not for deployment.
// Comparison is constant-time (crypto.timingSafeEqual): a plain
// === leaks, through response time, how many leading characters
// matched. timingSafeEqual throws when the buffers differ in
// length, so the length check comes first.
import { timingSafeEqual } from "node:crypto";

const DEV_KEY = "dev-key-change-me";

function apiKeyFromEnv(env = process.env) {
  return env.FOOD_TRUCK_API_KEY || DEV_KEY;
}

function isValidKey(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  if (providedBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(providedBuffer, expectedBuffer);
}

export { DEV_KEY, apiKeyFromEnv, isValidKey };
