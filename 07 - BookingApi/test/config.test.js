// config.test.js — tests for config.js (day 5, deploy notes).
//
// loadConfig takes an env object, so these tests pass fake envs
// and never touch process.env — a test that mutates the real env
// would leak into every other test file. Run: npm test
// (node --test, no dependencies).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, DEFAULT_PORT, DEFAULT_HOST } from "../src/config.js";
import { createServer } from "../src/server.js";

test("defaults: port 3000, localhost only, data next to the code", () => {
  const config = loadConfig({});
  assert.equal(config.port, DEFAULT_PORT);
  assert.equal(config.host, DEFAULT_HOST);
  assert.equal(config.apiKeyConfigured, false);
  assert.ok(config.dataDir.endsWith("data"));
});

test("env overrides port, host and data dir", () => {
  const config = loadConfig({
    PORT: "4000",
    HOST: "0.0.0.0",
    BOOKING_DATA_DIR: "/var/lib/bookingapi",
    BOOKING_API_KEY: "salon-secret-key-2026",
  });
  assert.equal(config.port, 4000);
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.dataDir, "/var/lib/bookingapi");
  assert.equal(config.apiKeyConfigured, true);
});

test("blank env values fall back to defaults, not to empty strings", () => {
  const config = loadConfig({ PORT: "", HOST: "  ", BOOKING_API_KEY: "  " });
  assert.equal(config.port, DEFAULT_PORT);
  assert.equal(config.host, DEFAULT_HOST);
  assert.equal(config.apiKeyConfigured, false);
});

test("invalid PORT fails fast with the variable named", () => {
  for (const bad of ["abc", "0", "65536", "-1", "3000.5"]) {
    assert.throws(
      () => loadConfig({ PORT: bad }),
      /PORT must be a whole number between 1 and 65535/,
    );
  }
});

test("relative BOOKING_DATA_DIR resolves against the working directory", () => {
  const config = loadConfig({ BOOKING_DATA_DIR: "var/bookings" });
  assert.equal(config.dataDir, join(process.cwd(), "var/bookings"));
});

test("server started with a temp data dir writes bookings there, not in data/", async () => {
  // The deploy promise in one test: the booking file follows
  // config, so a host can move it to a persisted volume.
  const dir = mkdtempSync(join(tmpdir(), "bookingapi-config-test-"));
  const config = loadConfig({ BOOKING_DATA_DIR: dir });
  const server = createServer(config);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/bookings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        serviceId: "haircut",
        date: "2027-01-15",
        time: "10:00",
        customerName: "Alex Chen",
        phone: "0400 000 000",
      }),
    });
    assert.equal(res.status, 201);
    const saved = JSON.parse(readFileSync(join(dir, "bookings.json"), "utf-8"));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].customerName, "Alex Chen");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
