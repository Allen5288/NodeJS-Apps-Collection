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
- Extra work found on the bench is quoted before it is done: the
  parts needed are checked against shelf stock, the customer
  approves or rejects the quote, and only approval takes parts off
  the shelf and reprices the job.
- The counter and the accountant read the same book:
  `GET /summary` totals the day (jobs by status, bench minutes
  left, deposits held, balances outstanding, parts to reorder),
  and `GET /jobs.csv` exports every job in integer cents for the
  books.
- Jobs and stock survive a restart: both live in `data/jobs.json`,
  saved together atomically with fsync on every change, so stock
  and the job it was fitted to can never disagree after a crash.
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
- `GET /parts` — the parts shelf: GST-inclusive `priceCents` and
  the `stock` count available right now.
- `POST /jobs/:id/extra-work` — quote extra work found on the
  bench: `{ description, labourCents?, benchMinutes?, parts? }`
  where each part is `{ partId, qty }`. Priced by the server and
  stock-checked, but nothing is reserved or charged yet; returns
  `201` with the pending quote. Short stock is a `409` naming each
  shortage.
- `POST /jobs/:id/extra-work/:approvalId/approve` — the customer
  said yes: stock is checked again and decremented, the quoted
  lines are appended to the job, and the total, GST and balance
  are repriced (the deposit already collected does not move).
- `POST /jobs/:id/extra-work/:approvalId/reject` — the customer
  said no: price and stock are untouched. A decided quote cannot
  be decided again (`409`).
- `GET /summary` — the counter view: counts by status, open jobs,
  awaiting pickup, bench minutes still to do, pending extra-work
  quotes, money split into collected revenue vs deposits held and
  balances outstanding, and parts at two or fewer on the shelf.
  Cancelled jobs are counted but excluded from all money figures.
- `GET /jobs.csv` — one row per job, oldest first, integer cents,
  as a CSV download. `?status=` filters exactly as on `GET /jobs`.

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

Tests: `npm test` — 19 tests (10 from day 1 plus 9 new in
`test/status.test.js`: the full walk with history, skipped steps,
cancel from each state, terminal states, unknown status and job,
and the status filter with its invalid case).

## 2027-01-01 — Day 3: parts, stock and extra-work approval

Commit 3 of 5. `GET /parts` lists the eight shelf parts
(`src/parts.js` — GST-inclusive prices, seeded stock counts).
`POST /jobs/:id/extra-work` quotes extra work the mechanic found:
description, labour, bench minutes and the parts needed by id and
quantity only, never a client-sent price. The quote snapshots part
names and unit prices and is checked against stock before it goes
to the customer, but stock is not reserved yet — a quote the
customer may reject should not empty the shelf. Approval
(`.../approve`) therefore checks stock again inside one store
transaction: if another job took the parts in between, approval is
a `409 INSUFFICIENT_STOCK` and the quote stays pending; otherwise
stock is decremented, the snapshotted labour and part lines are
appended, and the job is repriced (`src/pricing.js`) — new total,
GST backed out of it, and the whole increase on the balance,
because the deposit was already collected at drop-off and does not
move. Rejection changes neither price nor stock, a decided quote
cannot be decided twice, and extra work is only open while the job
is `received` or `in-progress`. Jobs and stock now persist in the
same data file and save together (`src/store.js`, which also
serialises writes so two approvals cannot both take the last part);
data files written before stock existed still load, with stock
seeded from the catalogue.

Tests: `npm test` — 30 tests (19 before plus 11 new in
`test/parts.test.js`: the shelf listing, quote without side
effects, approval repricing and stock decrement, rejection,
double-decision, shortages at quote and at approval, validation,
labour-only work, closed jobs, and restart with a pre-stock data
file).

## 2027-01-02 — Day 4: counter summary and CSV export

Commit 4 of 5. `GET /summary` (`src/report.js`) reads the same
job book as every other endpoint, so the counter numbers cannot
drift from `GET /jobs`: counts by status zero-filled, open jobs
(received, in-progress, ready), bikes awaiting pickup, bench
minutes still to do (received and in-progress only — a ready bike
needs no more bench time), pending extra-work quotes with their
quoted total, and the reorder list, parts at two or fewer on the
shelf, emptiest first. Money is split by where the bike is:
collected jobs are completed revenue with GST and ex-GST totals,
while jobs still in the workshop carry the deposits held and the
balances outstanding at pickup. Cancelled jobs stay in the status
tally — the booking was taken — but are excluded from every money
figure, because no work was done and no money changed hands.
`GET /jobs.csv` is the accountant's copy of the book: one row per
job, oldest first, the same `?status=` filter as the list
endpoint, and money as integer cents exactly as stored so the
export reconciles to the cent. The CSV follows RFC 4180 — CRLF
line endings, fields with commas, quotes or line breaks wrapped
in double quotes with inner quotes doubled — and customer text
that starts with `=`, `+`, `-` or `@` is prefixed with an
apostrophe, so a name, note or +61 phone number opens as text in
a spreadsheet instead of running as a formula.

Tests: 6 new unit tests in `test/report.test.js` — the empty-book
summary with its reorder list, collected versus in-workshop money
with a cancelled job excluded and a rejected quote ignored, the
header-only empty CSV, oldest-first rows with unquoted cents,
RFC 4180 quoting of commas, quotes and line breaks, and the
formula guard.

## Plan for the rest of the case

- Day 5: `x-api-key` auth on staff writes, per-IP write rate
  limiting, and mounting in the showcase gateway at
  `/bike-repair/*` (case finished).
