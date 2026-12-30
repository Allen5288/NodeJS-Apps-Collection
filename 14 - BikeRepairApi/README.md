# BikeRepairApi — repair jobs for a Sydney bike workshop

A job-book API for a bike workshop: a customer drops a bike off,
picks a service off the price board plus any add-ons, pays a
deposit, and the job sits in the book with exactly what was
promised — price, GST, deposit and balance — snapshotted at
drop-off.

## What it does for the business

- One price board, priced the way the counter reads it: every
  service and add-on is GST-inclusive integer cents (AUD). The
  customer never sends a price — the request names catalogue ids
  and the server prices the job, backing the GST out of the total
  (one eleventh of a GST-inclusive amount) for the books.
- A deposit rule staff do not have to negotiate: half the total,
  rounded up to the nearest dollar, waived on jobs under $50.
  `depositCents` and `balanceCents` are stored on the job, so
  pickup is "balance due", not a recalculation.
- The promise does not move: line names and prices are
  snapshotted onto the job at drop-off, so a later price-board
  edit cannot rewrite what a customer was quoted.
- Bench time is recorded with the job (`benchMinutes` from the
  service plus add-ons), ready for turnaround estimates.
- Jobs survive a restart: jobs live in `data/jobs.json`, saved
  atomically with fsync on every change.
- Errors a client can act on: every error is one shape (`code`,
  `message`, `correlationId`, plus `details` for validation), and
  validation names every problem in one `422` instead of one
  error at a time.

## Run it

```bash
cd "14 - BikeRepairApi"
npm start          # http://localhost:3000
npm test           # node --test, zero dependencies
```

Zero dependencies: Node's built-in `node:http` and `node:test`
only, ESM throughout. `PORT` and `DATA_FILE` override the listen
port and the JSON data file.

## Endpoints (so far)

- `GET /health` — liveness check.
- `GET /services` — the price board: services and add-ons with
  GST-inclusive `priceCents` and `benchMinutes`.
- `POST /jobs` — drop a bike off:
  `{ customerName, phone, bikeDescription, serviceId, addOnIds?, notes? }`.
  Returns `201` with the priced job (`status: "received"`).
- `GET /jobs` — the job book, oldest first. `?status=` filters to
  one status (`received`, `in-progress`, `ready`, `collected`,
  `cancelled`); an unknown filter is a `422`.
- `GET /jobs/:id` — one job.
- `PATCH /jobs/:id/status` — move a job one step: `{ status }`.
  Guarded transitions only (see day 2 below); an invalid move is a
  `409`, an unknown status a `422`, an unknown job a `404`.

## 2026-12-30 — Day 1: price board, drop-off, job book

New case, commit 1 of 5. `GET /services` returns the six
services and four add-ons (`src/services.js`). `POST /jobs`
validates strictly (`src/validate.js` — unknown fields, blank
names, an unknown service or add-on, duplicate add-ons and a
malformed phone all named together), prices the job on the
server (`src/pricing.js` — GST backed out, deposit half rounded
up to a dollar and waived under $50), snapshots the lines, and
stores it as `received` in durable JSON (`src/store.js`).
`GET /jobs` lists oldest first; `GET /jobs/:id` reads one job.

## 2026-12-31 — Day 2: guarded status flow and list filters

Commit 2 of 5. `PATCH /jobs/:id/status` moves a job one step at
a time along the bench — `received -> in-progress -> ready ->
collected` — with the transition table in `src/status.js`. A job
can be cancelled only while it is `received` or `in-progress`;
once it is `ready` it can no longer be cancelled, and `collected`
and `cancelled` are terminal. Skipping a step, going backwards or
moving a terminal job is a `409 INVALID_TRANSITION` naming the
current status, the requested status and the transitions still
allowed, in the same error shape as day 1; an unknown status
value is a `422` and an unknown job a `404`. Every accepted move
appends `{ status, at }` to the job's `statusHistory` (seeded with
`received` at drop-off) and updates `updatedAt`, persisted through
the store's new `update`. `GET /jobs?status=` filters the job book
to one status, validated against the known statuses; without the
filter the list is unchanged, oldest first.

Tests: `npm test` — 20 tests (11 from day 1 plus 9 new in
`test/status.test.js`: the full walk with history, skipped steps,
cancel from each state, terminal states, unknown status and job,
and the status filter with its invalid case).

## Plan for the rest of the case

- Day 3: parts needed per job with stock counts checked before
  work starts, and extra-work approval that reprices the job.
- Day 4: `GET /summary` for the counter and `GET /jobs.csv` for
  the accountant.
- Day 5: `x-api-key` auth on staff writes, per-IP write rate
  limiting, and mounting in the showcase gateway at
  `/bike-repair/*` (case finished).
