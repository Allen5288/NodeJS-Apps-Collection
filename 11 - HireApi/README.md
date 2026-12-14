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
- Only the shop books equipment out: creating a booking needs
  the API key in the `x-api-key` header. Reading the book stays
  public — it is read at the counter.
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

curl "http://localhost:3003/hire-bookings?status=booked"
curl http://localhost:3003/hire-bookings/1
curl http://localhost:3003/health
```

Without `HIRE_API_KEY` the server uses the documented dev
default `dev-key-change-me` — set a real key before the API is
reachable from anywhere but localhost.

## What I will add next

- Day 2: availability — the same equipment cannot be double-booked
  over overlapping dates beyond the quantity the shop owns.
- Day 3: return and cancel moves (`booked` → `returned` /
  `cancelled`) with a late-return fee when the tool comes back
  after its end date.
- Day 4: list filters (customer, equipment, out-on date) and a
  `GET /summary` of equipment out, deposits held and hires due
  back this week.
- Day 5: `GET /export.csv` for the accountant, write rate
  limiting, and mounting in the showcase gateway.

## Honest limits

- No equipment catalogue yet: `equipmentName` is free text on
  day 1, so availability (day 2) needs the shop's fleet counts
  before it can stop a double-booking.
- No payments or deposit refunds: the API prices the hire and
  tracks the deposit owed; money moves by the shop's usual means.
- No customer accounts, email or SMS: the shop confirms the
  booking with the customer itself.
- Single file, single process: `data/hire-bookings.json` suits
  one shop counter, not concurrent writers.
- The dev API key is a placeholder, not a secret.
