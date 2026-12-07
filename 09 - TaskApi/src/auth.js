// auth.js — API key auth for the write endpoints of the TaskApi.
// Reads stay public (GET /health, /tasks, /tasks/:id,
// /tasks/overdue): the morning job list is read on the trader's
// own laptop, and there is nothing to protect in a list of jobs.
// Writes (POST /tasks, PATCH /tasks/:id) need the key in the
// `x-api-key` header, so only the trader's own tools can add a
// job or move one through the status machine — a leaked read URL
// cannot mark jobs done or invent work that was never booked.
// The key comes from TASK_API_KEY. When it is not set the server
// uses a documented dev default, "dev-key-change-me" — convenient
// for local development, and deliberately obvious so nobody
// mistakes it for a real secret. Set TASK_API_KEY before this API
// is reachable from anywhere but localhost.
// Comparison is constant-time (crypto.timingSafeEqual): a plain ===
// leaks, through response time, how many leading characters
// matched, which lets an attacker guess the key one character at
// a time. timingSafeEqual throws when the buffers differ in
// length, so the length check comes first — a wrong-length key is
// simply invalid, not an error.
import crypto from 'node:crypto';

const DEV_KEY = 'dev-key-change-me';

function apiKeyFromEnv() {
  return process.env.TASK_API_KEY || DEV_KEY;
}

function isValidKey(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  if (providedBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

export { DEV_KEY, apiKeyFromEnv, isValidKey };
