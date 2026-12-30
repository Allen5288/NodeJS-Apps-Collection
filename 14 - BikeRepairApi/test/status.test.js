import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";

async function withServer(fn) {
  const dir = await mkdtemp(join(tmpdir(), "bike-repair-status-"));
  const store = createStore(join(dir, "jobs.json"));
  const server = createServer(createApp({ store }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function request(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function createJob(base, overrides = {}) {
  const res = await request(base, "POST", "/jobs", {
    customerName: "Sam Lee",
    phone: "0400 000 000",
    bikeDescription: "Blue commuter",
    serviceId: "basic-tune",
    ...overrides,
  });
  assert.equal(res.status, 201);
  return res.body.job;
}

function setStatus(base, id, status) {
  return request(base, "PATCH", `/jobs/${id}/status`, { status });
}

test("a job walks received -> in-progress -> ready -> collected with history", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    assert.deepEqual(job.statusHistory.map((entry) => entry.status), ["received"]);
    let current = job;
    for (const status of ["in-progress", "ready", "collected"]) {
      const res = await setStatus(base, job.id, status);
      assert.equal(res.status, 200);
      assert.equal(res.body.job.status, status);
      current = res.body.job;
    }
    assert.deepEqual(
      current.statusHistory.map((entry) => entry.status),
      ["received", "in-progress", "ready", "collected"],
    );
    assert.ok(current.updatedAt >= current.createdAt);
    const fetched = await request(base, "GET", `/jobs/${job.id}`);
    assert.equal(fetched.body.job.status, "collected");
    assert.equal(fetched.body.job.statusHistory.length, 4);
  });
});

test("skipping a step is refused with 409 and changes nothing", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const res = await setStatus(base, job.id, "ready");
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, "INVALID_TRANSITION");
    assert.equal(res.body.error.details.currentStatus, "received");
    assert.equal(res.body.error.details.requestedStatus, "ready");
    assert.deepEqual(res.body.error.details.allowedTransitions, ["in-progress", "cancelled"]);
    const fetched = await request(base, "GET", `/jobs/${job.id}`);
    assert.equal(fetched.body.job.status, "received");
    assert.equal(fetched.body.job.statusHistory.length, 1);
  });
});

test("a job can be cancelled from received and from in-progress", async () => {
  await withServer(async (base) => {
    const first = await createJob(base);
    const cancelledEarly = await setStatus(base, first.id, "cancelled");
    assert.equal(cancelledEarly.status, 200);
    assert.equal(cancelledEarly.body.job.status, "cancelled");

    const second = await createJob(base, { customerName: "Jo Park" });
    await setStatus(base, second.id, "in-progress");
    const cancelledLate = await setStatus(base, second.id, "cancelled");
    assert.equal(cancelledLate.status, 200);
    assert.equal(cancelledLate.body.job.status, "cancelled");
  });
});

test("a ready or collected job cannot be cancelled", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    await setStatus(base, job.id, "in-progress");
    await setStatus(base, job.id, "ready");
    const readyCancel = await setStatus(base, job.id, "cancelled");
    assert.equal(readyCancel.status, 409);
    assert.equal(readyCancel.body.error.details.currentStatus, "ready");

    await setStatus(base, job.id, "collected");
    const collectedCancel = await setStatus(base, job.id, "cancelled");
    assert.equal(collectedCancel.status, 409);
    assert.equal(collectedCancel.body.error.details.currentStatus, "collected");
    assert.deepEqual(collectedCancel.body.error.details.allowedTransitions, []);
  });
});

test("cancelled is terminal", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    await setStatus(base, job.id, "cancelled");
    const res = await setStatus(base, job.id, "in-progress");
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details.currentStatus, "cancelled");
    assert.deepEqual(res.body.error.details.allowedTransitions, []);
  });
});

test("an unknown or missing status is a 422", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const unknown = await setStatus(base, job.id, "done");
    assert.equal(unknown.status, 422);
    assert.equal(unknown.body.error.code, "VALIDATION_FAILED");
    const missing = await request(base, "PATCH", `/jobs/${job.id}/status`, {});
    assert.equal(missing.status, 422);
    assert.equal(missing.body.error.code, "VALIDATION_FAILED");
  });
});

test("changing the status of an unknown job is a 404", async () => {
  await withServer(async (base) => {
    const res = await setStatus(base, "no-such-job", "in-progress");
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, "NOT_FOUND");
  });
});

test("GET /jobs filters by status and lists everything without a filter", async () => {
  await withServer(async (base) => {
    const first = await createJob(base);
    const second = await createJob(base, { customerName: "Jo Park" });
    await setStatus(base, second.id, "in-progress");

    const all = await request(base, "GET", "/jobs");
    assert.equal(all.status, 200);
    assert.deepEqual(all.body.jobs.map((job) => job.id), [first.id, second.id]);

    const received = await request(base, "GET", "/jobs?status=received");
    assert.deepEqual(received.body.jobs.map((job) => job.id), [first.id]);

    const inProgress = await request(base, "GET", "/jobs?status=in-progress");
    assert.deepEqual(inProgress.body.jobs.map((job) => job.id), [second.id]);

    const collected = await request(base, "GET", "/jobs?status=collected");
    assert.deepEqual(collected.body.jobs, []);
  });
});

test("an unknown status filter is a 422", async () => {
  await withServer(async (base) => {
    const res = await request(base, "GET", "/jobs?status=done");
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, "VALIDATION_FAILED");
  });
});
