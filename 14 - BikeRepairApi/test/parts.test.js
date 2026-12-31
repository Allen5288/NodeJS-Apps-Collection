import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createApp } from "../src/app.js";
import { initialStock } from "../src/parts.js";
import { createStore } from "../src/store.js";

async function withServer(fn, seedFile) {
  const dir = await mkdtemp(join(tmpdir(), "bike-repair-parts-"));
  const dataFile = join(dir, "jobs.json");
  if (seedFile) await writeFile(dataFile, JSON.stringify(seedFile));
  const store = createStore(dataFile);
  const server = createServer(createApp({ store }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, { store, dataFile });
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

async function createJob(base) {
  const res = await request(base, "POST", "/jobs", {
    customerName: "Sam Lee",
    phone: "0400 000 000",
    bikeDescription: "Blue commuter",
    serviceId: "basic-tune",
  });
  assert.equal(res.status, 201);
  return res.body.job;
}

function propose(base, jobId, body) {
  return request(base, "POST", `/jobs/${jobId}/extra-work`, body);
}

const CHAIN_QUOTE = {
  description: "Chain and cassette are worn past the limit",
  labourCents: 4000,
  benchMinutes: 30,
  parts: [
    { partId: "chain-11-speed", qty: 1 },
    { partId: "gear-cable", qty: 2 },
  ],
};

test("GET /parts lists the shelf with seeded stock", async () => {
  await withServer(async (base) => {
    const res = await request(base, "GET", "/parts");
    assert.equal(res.status, 200);
    const tube = res.body.parts.find((part) => part.id === "inner-tube-700c");
    assert.equal(tube.priceCents, 1500);
    assert.equal(tube.stock, initialStock()["inner-tube-700c"]);
    const hanger = res.body.parts.find((part) => part.id === "derailleur-hanger");
    assert.equal(hanger.stock, 0);
  });
});

test("proposing extra work quotes from the catalogue and changes no money or stock", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const res = await propose(base, job.id, CHAIN_QUOTE);
    assert.equal(res.status, 201);
    assert.equal(res.body.extraWork.status, "pending");
    // Labour $40 + chain $59 + 2 cables at $12, priced by the server.
    assert.equal(res.body.extraWork.totalCents, 4000 + 5900 + 2 * 1200);
    assert.equal(res.body.job.totalCents, job.totalCents);
    assert.equal(res.body.job.extraWork.length, 1);
    const parts = await request(base, "GET", "/parts");
    assert.equal(parts.body.parts.find((p) => p.id === "chain-11-speed").stock, 6);
  });
});

test("approving decrements stock, appends lines and reprices onto the balance", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const proposed = await propose(base, job.id, CHAIN_QUOTE);
    const res = await request(
      base, "POST", `/jobs/${job.id}/extra-work/${proposed.body.extraWork.id}/approve`,
    );
    assert.equal(res.status, 200);
    const updated = res.body.job;
    assert.equal(updated.extraWork[0].status, "approved");
    assert.ok(updated.extraWork[0].decidedAt);
    assert.equal(updated.totalCents, job.totalCents + 12300);
    assert.equal(updated.gstCents, Math.round(updated.totalCents / 11));
    assert.equal(updated.subtotalExGstCents, updated.totalCents - updated.gstCents);
    // Deposit was already collected at drop-off; it does not move.
    assert.equal(updated.depositCents, job.depositCents);
    assert.equal(updated.balanceCents, updated.totalCents - job.depositCents);
    assert.equal(updated.benchMinutes, job.benchMinutes + 30);
    assert.deepEqual(
      updated.lines.map((line) => line.kind),
      ["service", "extra-labour", "part", "part"],
    );
    const cable = updated.lines.find((line) => line.id === "gear-cable");
    assert.equal(cable.qty, 2);
    assert.equal(cable.priceCents, 2400);
    const parts = await request(base, "GET", "/parts");
    assert.equal(parts.body.parts.find((p) => p.id === "chain-11-speed").stock, 5);
    assert.equal(parts.body.parts.find((p) => p.id === "gear-cable").stock, 28);
  });
});

test("rejecting leaves price and stock untouched", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const proposed = await propose(base, job.id, CHAIN_QUOTE);
    const res = await request(
      base, "POST", `/jobs/${job.id}/extra-work/${proposed.body.extraWork.id}/reject`,
    );
    assert.equal(res.status, 200);
    assert.equal(res.body.job.extraWork[0].status, "rejected");
    assert.equal(res.body.job.totalCents, job.totalCents);
    const parts = await request(base, "GET", "/parts");
    assert.equal(parts.body.parts.find((p) => p.id === "chain-11-speed").stock, 6);
  });
});

test("a decided quote cannot be decided again", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const proposed = await propose(base, job.id, CHAIN_QUOTE);
    const path = `/jobs/${job.id}/extra-work/${proposed.body.extraWork.id}`;
    assert.equal((await request(base, "POST", `${path}/approve`)).status, 200);
    const again = await request(base, "POST", `${path}/approve`);
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, "ALREADY_DECIDED");
    assert.equal((await request(base, "POST", `${path}/reject`)).status, 409);
    // Stock was decremented once, not once per attempt.
    const parts = await request(base, "GET", "/parts");
    assert.equal(parts.body.parts.find((p) => p.id === "chain-11-speed").stock, 5);
  });
});

test("proposing parts the shelf cannot cover is a 409 naming the shortage", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const res = await propose(base, job.id, {
      description: "Needs a hanger and three tyres",
      parts: [
        { partId: "derailleur-hanger", qty: 1 },
        { partId: "tyre-700x28", qty: 3 },
      ],
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, "INSUFFICIENT_STOCK");
    assert.deepEqual(res.body.error.details.shortages, [
      { partId: "derailleur-hanger", requested: 1, available: 0 },
    ]);
    const fetched = await request(base, "GET", `/jobs/${job.id}`);
    assert.deepEqual(fetched.body.job.extraWork, []);
  });
});

test("stock taken by another job between quote and approval blocks approval, quote stays pending", async () => {
  await withServer(async (base) => {
    const first = await createJob(base);
    const second = await createJob(base);
    const quote = { description: "Both tyres are perished", parts: [{ partId: "tyre-700x28", qty: 3 }] };
    const firstQuote = await propose(base, first.id, quote);
    const secondQuote = await propose(base, second.id, quote);
    assert.equal(firstQuote.status, 201);
    assert.equal(secondQuote.status, 201);
    const firstApproval = await request(
      base, "POST", `/jobs/${first.id}/extra-work/${firstQuote.body.extraWork.id}/approve`,
    );
    assert.equal(firstApproval.status, 200);
    const secondApproval = await request(
      base, "POST", `/jobs/${second.id}/extra-work/${secondQuote.body.extraWork.id}/approve`,
    );
    assert.equal(secondApproval.status, 409);
    assert.equal(secondApproval.body.error.code, "INSUFFICIENT_STOCK");
    assert.deepEqual(secondApproval.body.error.details.shortages, [
      { partId: "tyre-700x28", requested: 3, available: 1 },
    ]);
    const fetched = await request(base, "GET", `/jobs/${second.id}`);
    assert.equal(fetched.body.job.extraWork[0].status, "pending");
    assert.equal(fetched.body.job.totalCents, second.totalCents);
  });
});

test("extra work input is validated in one 422, prices included", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const res = await propose(base, job.id, {
      description: " ",
      labourCents: -5,
      totalCents: 1,
      parts: [
        { partId: "rocket", qty: 1 },
        { partId: "gear-cable", qty: 0 },
        { partId: "gear-cable", qty: 1, priceCents: 1 },
      ],
    });
    assert.equal(res.status, 422);
    const details = res.body.error.details.join(" ");
    assert.match(details, /description/);
    assert.match(details, /labourCents/);
    assert.match(details, /unknown field: totalCents/);
    assert.match(details, /unknown part: rocket/);
    assert.match(details, /qty for gear-cable/);
    assert.match(details, /duplicate: gear-cable/);
    assert.match(details, /unknown field: parts\.priceCents/);
    const empty = await propose(base, job.id, { description: "Look at it" });
    assert.equal(empty.status, 422);
  });
});

test("labour-only extra work approves with no parts", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const proposed = await propose(base, job.id, {
      description: "Straighten the bent derailleur cage",
      labourCents: 2500,
      benchMinutes: 20,
    });
    assert.equal(proposed.status, 201);
    const res = await request(
      base, "POST", `/jobs/${job.id}/extra-work/${proposed.body.extraWork.id}/approve`,
    );
    assert.equal(res.status, 200);
    assert.equal(res.body.job.totalCents, job.totalCents + 2500);
    assert.equal(res.body.job.lines.at(-1).kind, "extra-labour");
  });
});

test("extra work needs an open job and known ids", async () => {
  await withServer(async (base) => {
    const job = await createJob(base);
    const proposed = await propose(base, job.id, CHAIN_QUOTE);
    await request(base, "PATCH", `/jobs/${job.id}/status`, { status: "in-progress" });
    await request(base, "PATCH", `/jobs/${job.id}/status`, { status: "ready" });
    const latePropose = await propose(base, job.id, CHAIN_QUOTE);
    assert.equal(latePropose.status, 409);
    assert.equal(latePropose.body.error.code, "JOB_NOT_OPEN");
    const lateApprove = await request(
      base, "POST", `/jobs/${job.id}/extra-work/${proposed.body.extraWork.id}/approve`,
    );
    assert.equal(lateApprove.status, 409);
    assert.equal(lateApprove.body.error.code, "JOB_NOT_OPEN");
    assert.equal((await propose(base, "no-such-job", CHAIN_QUOTE)).status, 404);
    const missingQuote = await request(
      base, "POST", `/jobs/${job.id}/extra-work/no-such-quote/approve`,
    );
    assert.equal(missingQuote.status, 404);
  });
});

test("stock and approvals survive a restart, and a pre-stock data file still loads", async () => {
  const oldJob = {
    id: "old-job",
    customerName: "Jo Park",
    phone: "0400 000 000",
    bikeDescription: "Red roadie",
    serviceId: "basic-tune",
    addOnIds: [],
    notes: null,
    status: "received",
    lines: [{ kind: "service", id: "basic-tune", name: "Basic tune-up", priceCents: 8900 }],
    totalCents: 8900,
    gstCents: 809,
    subtotalExGstCents: 8091,
    depositCents: 4500,
    balanceCents: 4400,
    benchMinutes: 60,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    statusHistory: [{ status: "received", at: "2026-12-30T00:00:00.000Z" }],
  };
  await withServer(async (base, { dataFile }) => {
    const proposed = await propose(base, "old-job", CHAIN_QUOTE);
    assert.equal(proposed.status, 201);
    const approved = await request(
      base, "POST", `/jobs/old-job/extra-work/${proposed.body.extraWork.id}/approve`,
    );
    assert.equal(approved.status, 200);
    const reopened = createStore(dataFile);
    const stock = await reopened.getStock(initialStock());
    assert.equal(stock["chain-11-speed"], 5);
    const saved = JSON.parse(await readFile(dataFile, "utf8"));
    assert.equal(saved.jobs[0].totalCents, 8900 + 12300);
    assert.equal(saved.stock["gear-cable"], 28);
  }, { jobs: [oldJob] });
});
