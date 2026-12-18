# HireApi — equipment hire bookings for a Sydney tool hire shop

A hire-booking API for a tool hire shop: book equipment out,
price the hire, and know what is due at the counter. The shop
books a concrete mixer from Friday to Sunday and the customer
gets one clear figure — hire charge with GST, plus the deposit
held until the tool comes back — instead of a docket book entry
nobody can add up when the customer is standing at the counter.

## What it does for the business

- One true hire book: every booking, its customer, the equipment
  and the dates in one place, instead of a docket book that
  walks around the yard.
- Prices the customer can check: hire days count pickup and
  return (Friday to Sunday is 3 days), every amount is integer
  cents (AUD), GST is 10% of the hire charge computed on the
  server, and the deposit is held separately with no GST added
  to it — it is money returned, not a sale.
- One figure at pickup: `amountDueAtPickupCents` is the hire
  total plus the full deposit, so the counter quotes one number
  before the tool leaves.
- Dates that are real dates: start and end must be valid
  calendar dates (`YYYY-MM-DD`), the hire cannot start in the
  past, cannot end before it starts, and cannot run past 90
  days on a typo.
- Bookings survive a restart: bookings live in
  `data/hire-bookings.json`, saved atomically with fsync on
  every change, so the book is still there after a reboot or a
  power cut.
- Soonest pickup first: the list is ordered by start date, so
  today's pickups are at the top without re-sorting.
- No double-booking past the fleet: the shop owns a fixed
  number of each tool (`src/availability.js`), and a booking
  that would take more than that on any day of the hire is a
  `409` with the numbers. `GET /availability` answers the same
  question before the counter promises anything.
- Only the shop books equipment out: creating a booking needs
  the API key in the `x-api-key` header. Reading the book stays
  public — it is read at the counter.
- Returns and cancellations settle at the counter: a tool back
  after its end date is charged per late day at the booked
  rate plus GST, taken from the deposit, with the refund (or
  balance still owed) stated on the booking. Returned and
  cancelled hires free the fleet straight away.
- Find a hire fast: the list filters by customer, equipment
  and out-on date, combined with status.
- The counter at a glance: `GET /summary` — equipment out
  today, deposits held, hires due back this week, overdue.
- The accountant gets a file: `GET /export.csv` exports the
  hire book with the same filters as the list, amounts in
  integer cents, settlement columns blank until a return.
- Writes cannot be hammered: booking and return/cancel are
  rate-limited per client IP (default 60/minute), `429` with
  `Retry-After` over the limit; reads stay unlimited.
- Errors a client can act on: every error is one shape (`code`,
  `message`, `correlationId`, plus `details` for validation).

## 2026-12-15 — Day 1: create/list/get hire bookings

New case, commit 1 of 5. `POST /hire-bookings` creates a
`booked` hire from `{ customerName, equipmentName, quantity,
startDate, endDate, dailyRateCents, depositCents }` (rates and
deposit are per unit; deposit may be 0 for a trusted trade
account). The server computes `hireDays`, `hireSubtotalCents`,
`gstCents`, `hireTotalCents`, `depositTotalCents` and
`amountDueAtPickupCents` in `src/pricing.js` and stores them on
the booking — the price agreed at the counter is a fact, not
recomputed on read. `GET /hire-bookings` lists soonest pickup
first and takes `?status=booked`; `GET /hire-bookings/:id`
reads one booking; `GET /health` is the liveness check.
Validation (`src/validate.js`) is strict: unknown fields, blank
names, fractional quantities, float money, unreal or reversed
dates are all a 422 naming every problem. Zero dependencies:
Node's built-in `node:http` and `node:test` only, ESM
throughout, same shape as the QuoteApi case.

## 2026-12-16 — Day 2: availability, no double-booking

Commit 2 of 5. `src/availability.js` holds the fleet (eight
tools with owned counts) and the arithmetic: for each day of
the requested hire, sum the quantities already `booked` out;
the tightest day decides what is still available. Bookings
that overlap the window but not each other do not stack, and
only `booked` hires hold equipment, so day 3's returns and
cancellations will free tools by construction. Equipment names
match ignoring case and extra spaces, and the catalogue
spelling is stored. `POST /hire-bookings` now rejects unknown
equipment with a `422` naming the fleet, and a hire beyond
availability with a `409` (`NOT_AVAILABLE`) naming the
tightest day. `GET /availability?equipmentName=&startDate=&endDate=`
returns owned / peak booked / available for the window — advice
for the counter, not a reservation; POST checks again.

## 2026-12-17 — Day 3: return/cancel moves with late-return fee

Commit 3 of 5. `POST /hire-bookings/:id/return` and
`POST /hire-bookings/:id/cancel` (API key required) move a
`booked` hire to `returned` or `cancelled`; an optional
`returnedDate` / `cancelledDate` defaults to today, must be a
real date, and cannot be in the future (a return also cannot
precede pickup). A late return is charged per late day, per
unit, at the booking's own daily rate plus 10% GST
(`computeLateFee` in `src/pricing.js`), settled against the
deposit: `depositRefundCents` is what goes back,
`balanceOwedCents` what is still owed when the fee outruns
the deposit — exactly one is non-zero. Moving a booking that
already moved is a `409 INVALID_STATE`, so a double-click
cannot refund twice. Because availability only counts
`booked` hires, returns and cancellations free equipment by
construction. `?status=` now accepts `returned` and
`cancelled` too.

## 2026-12-18 — Day 4: list filters and counter summary

Commit 4 of 5. `GET /hire-bookings` gains `?customer=` and
`?equipment=` case-insensitive substring filters and an
`?outOn=YYYY-MM-DD` filter for hires covering that date, all
combined with the existing `?status=` filter; an invalid
status or out-on date is a 400 naming what is allowed.
`GET /summary` reports, from booked hires only: equipment
units out today, deposits still held, hires due back in the
next seven days including today (with the list), and overdue
hires still out past their end date. New tests in
`test/filters-summary.test.js` pin today so out/due/overdue
are exact.

## 2026-12-19 — Day 5: CSV export, write rate limiting, gateway mount — case finished

Commit 5 of 5, case finished. `GET /export.csv` serves the
hire book as an RFC 4180 CSV file (`src/csv.js`: comma/quote/
line-break fields quoted, quotes doubled, CRLF rows, a
leading `=`/`+`/`-`/`@` neutralised so a customer name cannot
become a spreadsheet formula). It reuses the list's filter
parsing exactly — same `?status=`, `?customer=`,
`?equipment=`, `?outOn=`, same 400s, same soonest-pickup
order — so the file can never disagree with the list.
Amounts stay integer cents as stored; the late-return
settlement columns are blank, not zero, until a booking is
returned. Writes are rate-limited per client IP
(`src/rateLimit.js`, fixed window, default 60/minute,
`HIRE_RATE_LIMIT_MAX` / `HIRE_RATE_LIMIT_WINDOW_MS` to tune,
`0` to disable), checked before the API key so key guessing
counts too; over the limit is a `429 RATE_LIMITED` with
`Retry-After`. Per-IP rather than per-key: there is one key,
so a per-key bucket would be one global bucket a runaway
script could spend for everyone. `X-Forwarded-For` is not
trusted — any client can send it. The API is also mounted in
the showcase gateway at `/hire/*` with seeded hires and the
same 50-record sandbox cap as the other cases; the gateway
Dockerfile now copies this case (and QuoteApi, whose copy
lines were missing). Tests: 59/59 in this folder (14 new),
gateway 8/8.

## Run it

```bash
cd "11 - HireApi"
npm test
HIRE_API_KEY=change-me npm start   # http://localhost:3003
```

```bash
curl -X POST http://localhost:3003/hire-bookings \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: change-me' \
  -d '{"customerName":"Patel Constructions","equipmentName":"Concrete mixer 3.5cu ft","quantity":2,"startDate":"2026-12-18","endDate":"2026-12-20","dailyRateCents":4500,"depositCents":20000}'

curl "http://localhost:3003/availability?equipmentName=Concrete%20mixer%203.5cu%20ft&startDate=2026-12-18&endDate=2026-12-20"
curl "http://localhost:3003/hire-bookings?status=booked"
curl "http://localhost:3003/export.csv?status=booked" -o hire-bookings.csv
curl http://localhost:3003/hire-bookings/1
curl http://localhost:3003/health
```

Without `HIRE_API_KEY` the server uses the documented dev
default `dev-key-change-me` — set a real key before the API is
reachable from anywhere but localhost.

## Case finished

All five commits are in: create/list/get with pricing,
availability, return/cancel with late fees, filters and
summary, then CSV export, write rate limiting and the
gateway mount. The API runs end to end for the counter:
book equipment out without double-booking the fleet, settle
the deposit on return, see the day at a glance, and hand
the accountant a file.

## Honest limits

- The fleet is a list in code (`src/availability.js`), not
  data the shop can edit: buying another mixer means a code
  change until a catalogue endpoint earns its place. Counts
  are the demo shop's, stated in that file.
- No payments or deposit refunds: the API prices the hire and
  tracks the deposit owed; money moves by the shop's usual means.
- No customer accounts, email or SMS: the shop confirms the
  booking with the customer itself.
- Single file, single process: `data/hire-bookings.json` suits
  one shop counter, not concurrent writers.
- The dev API key is a placeholder, not a secret.
- The rate limiter is in-memory and per-process: a restart
  resets the windows, and clients behind one NAT share a
  bucket. It damps abuse; it is not a billing quota.
- The CSV export is a public read like the list it exports:
  anyone who can read the hire book can download it. Put
  both behind the shop's network or a proxy if that matters.
