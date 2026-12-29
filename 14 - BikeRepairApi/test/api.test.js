import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";

let server;
let base;
let dir;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "bike-repair-"));
  server = createServer(
    createApp({ store: createStore(join(dir, "jobs.json")) }),
  );
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

async function postJob(body) {
  const res = await fetch(`${base}/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

test("health and services catalogue", async () => {
  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.status, "ok");
  const catalogue = await (await fetch(`${base}/services`)).json();
  assert.ok(catalogue.services.some((s) => s.id === "full-service"));
  assert.ok(catalogue.addOns.some((a) => a.id === "new-chain"));
});

test("create, list and get a job priced on the server", async () => {
  const { status, json } = await postJob({
    customerName: "Sam Lee",
    phone: "0412 345 678",
    bikeDescription: "Giant Escape, blue",
    serviceId: "full-service",
    addOnIds: ["new-chain"],
    notes: "Gears skip under load",
  });
  assert.equal(status, 201);
  assert.equal(json.job.status, "received");
  assert.equal(json.job.totalCents, 18900 + 4900);
  assert.equal(json.job.depositCents, 11900);
  assert.equal(json.job.balanceCents, json.job.totalCents - 11900);

  const list = await (await fetch(`${base}/jobs`)).json();
  assert.equal(list.jobs.length, 1);
  assert.equal(list.jobs[0].id, json.job.id);

  const one = await (await fetch(`${base}/jobs/${json.job.id}`)).json();
  assert.equal(one.job.customerName, "Sam Lee");
});

test("invalid input is one 422 naming every problem", async () => {
  const { status, json } = await postJob({ serviceId: "nope", totalCents: 1 });
  assert.equal(status, 422);
  assert.equal(json.error.code, "VALIDATION_FAILED");
  assert.ok(json.error.details.length >= 4);
  assert.ok(json.error.correlationId);
});

test("unknown job and unknown route are 404 in the same shape", async () => {
  const missing = await fetch(`${base}/jobs/does-not-exist`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "NOT_FOUND");
  const route = await fetch(`${base}/nope`);
  assert.equal(route.status, 404);
});

test("jobs survive a restart through the JSON store", async () => {
  const reopened = createStore(join(dir, "jobs.json"));
  const jobs = await reopened.list();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].bikeDescription, "Giant Escape, blue");
});
