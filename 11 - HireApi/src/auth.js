// auth.js — API key auth for the write endpoints of the HireApi.
// Reads stay public (GET /health, /hire-bookings,
// /hire-bookings/:id): the shop reads the hire book at the
// counter. Writes (POST /hire-bookings) need the key in the
// `x-api-key` header, so only the shop's own tools can book a
// tool out — a leaked read URL cannot reserve equipment.
// The key comes from HIRE_API_KEY. When it is not set the server
// uses a documented dev default, "dev-key-change-me" — convenient
// for local development, and deliberately obvious so nobody
// mistakes it for a real secret. Set HIRE_API_KEY before this
// API is reachable from anywhere but localhost.
// Comparison is constant-time (crypto.timingSafeEqual): a plain
// === leaks, through response time, how many leading characters
// matched. timingSafeEqual throws when the buffers differ in
// length, so the length check comes first.
import crypto from 'node:crypto';

const DEV_KEY = 'dev-key-change-me';

function apiKeyFromEnv() {
  return process.env.HIRE_API_KEY || DEV_KEY;
}

function isValidKey(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  if (providedBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

export { DEV_KEY, apiKeyFromEnv, isValidKey };
