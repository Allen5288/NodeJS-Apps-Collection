# PetBoardingApi — pet boarding bookings for a Sydney pet-boarding business

A boarding-booking API for a pet-boarding business: book a pet
in, price the stay by the night, and never promise a kennel that
is already taken. The owner drops Biscuit off on Christmas Eve
and collects him on the 27th, and the front desk can say exactly
what that costs — three nights at the nightly rate plus GST —
instead of counting squares on a wall calendar over the busiest
week of the year.

## What it does for the business

- One true booking book: every stay, its pet, its owner and how
  to reach them, and the dates, in one place instead of a diary
  that fills up with crossings-out by December.
- Priced by the night stayed: check in Friday, collect Sunday
  is 2 nights, not 3 days — the pet is not charged for the
  collection day. Every amount is integer cents (AUD), the
  nightly rate is quoted before GST, GST is 10% of the stay
  subtotal computed on the server, and the stored total is the
  price agreed at booking, not recomputed on read.
- Dates that are real dates: check-in and check-out must be
  valid calendar dates (`YYYY-MM-DD`), check-in cannot be in
  the past, check-out must be after check-in (at least one
  night), and a stay cannot run past 60 nights on a typo.
- A pet the staff can look after, and an owner they can reach:
  pet name and type (dog, cat or other) are required, breed is
  optional, and at least one of owner phone or email must be
  given.
- Never overbooked: the kennels hold a fixed number of pets per
  night (20 by default, `PET_BOARDING_CAPACITY_PER_NIGHT` to
  change it). A booking that would overfill any night of the
  stay is a `409` naming the fullest night, and
  `GET /availability` answers the same question before the
  front desk promises anything. A pet collected in the morning
  frees that night for the next arrival.
- Bookings survive a restart: bookings live in
  `data/pet-bookings.json`, saved atomically with fsync on every
  change, so the book is still there after a reboot or a power
  cut.
- Soonest check-in first: the list is ordered by check-in date,
  so today's arrivals are at the top without re-sorting.
- The book follows the pet: `booked -> checked_in ->
  checked_out`, or `booked -> cancelled`. Moves that do not fit
  (collecting a pet that never arrived, cancelling one already
  in) are a `409`, and a cancellation frees its kennel places
  straight away while a checked-in pet keeps its place.
- Collection settles the stay: extra nights past the booked
  check-out are charged at the booked rate, unused nights on an
  early collection come off, and the booked figures stay on the
  record beside the final ones so the difference is auditable.
- Only the business books pets in: creating a booking and every
  lifecycle move need the API key in the `x-api-key` header.
  Reading the book stays public — it is read at the front desk.
- Errors a client can act on: every error is one shape (`code`,
  `message`, `correlationId`, plus `details` for validation).

## 2026-12-20 — Day 1: create/list/get boarding bookings with per-night capacity

New case, commit 1 of 5. `POST /pet-bookings` creates a
`booked` stay from `{ ownerName, ownerPhone, ownerEmail,
petName, petType, breed, checkInDate, checkOutDate,
nightlyRateCents }` (phone or email required, breed optional).
The server computes `nights`, `staySubtotalCents`, `gstCents`
and `totalCents` in `src/pricing.js` and stores them on the
booking. Capacity is checked per night in `src/capacity.js`:
for each night of the stay, count the pets already `booked` in;
the fullest night decides, so stays that overlap the window but
not each other do not stack. `GET /pet-bookings` lists soonest
check-in first and takes `?status=booked`;
`GET /pet-bookings/:id` reads one booking;
`GET /availability?checkInDate=&checkOutDate=` returns capacity,
peak booked and places free for the window — advice for the
front desk, not a reservation; POST checks again.
`GET /health` is the liveness check. Validation
(`src/validate.js`) is strict: unknown fields, blank names, an
unknown pet type, no way to reach the owner, float money, and
unreal, past or reversed dates are all a 422 naming every
problem. Zero dependencies: Node's built-in `node:http` and
`node:test` only, ESM throughout, same shape as the HireApi
case.

## 2026-12-21 — Day 2: check-in / check-out / cancel lifecycle

Commit 2 of 5. `POST /pet-bookings/:id/check-in`,
`.../check-out` and `.../cancel` (API key, optional
`{ date }`, default today in Sydney; cancel also takes an
optional `reason`). The guard lives in `src/lifecycle.js` as
pure functions: only `booked -> checked_in -> checked_out` and
`booked -> cancelled` are allowed, anything else is
`409 INVALID_TRANSITION` naming the current status. Check-in
cannot be before the booked date or on/after the booked
check-out, no move can be future-dated, and check-out must be
at least one night after the actual check-in. Check-out
settles in `src/pricing.js`: `actualNights`, `extraNights`,
`unusedNights`, `finalSubtotalCents`, `finalGstCents`,
`finalTotalCents` and `adjustmentCents` (final minus booked
total — positive is owing, negative is money back). Capacity
now counts `booked` and `checked_in` stays, so cancelling or
collecting frees places by construction. `?status=` accepts
all four statuses.

## The five-day plan

1. Day 1 (done): create/list/get bookings, nightly
   pricing with GST, per-night capacity, strict validation,
   durable JSON persistence.
2. Day 2 (this commit): check-in, check-out and cancel moves —
   a pet in the building is `checked_in`, collection settles
   extra or unused nights, and cancellations free kennels
   straight away.
3. Day 3: care details on the booking (feeding, medication,
   vet contact) with an update endpoint, so staff are not
   working from sticky notes.
4. Day 4: list filters (owner, pet, in-on date) and a front
   desk summary — pets in tonight, arrivals and collections
   today, places free this week.
5. Day 5: CSV export for the accountant, write rate limiting,
   and mounting in the showcase gateway. Case finished.

## Run it

```bash
cd "12 - PetBoardingApi"
npm test
PET_BOARDING_API_KEY=change-me npm start
```

```bash
curl -X POST http://localhost:3004/pet-bookings \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: change-me' \
  -d '{"ownerName":"Sarah Nguyen","ownerPhone":"0412 345 678","petName":"Biscuit","petType":"dog","breed":"Cavoodle","checkInDate":"2026-12-24","checkOutDate":"2026-12-27","nightlyRateCents":6500}'

curl "http://localhost:3004/availability?checkInDate=2026-12-24&checkOutDate=2026-12-27"
curl -X POST http://localhost:3004/pet-bookings/1/check-in -H 'x-api-key: <redacted> -H 'Content-Type: application/json' -d '{}'
curl -X POST http://localhost:3004/pet-bookings/1/check-out -H 'x-api-key: <redacted> -H 'Content-Type: application/json' -d '{}'
curl "http://localhost:3004/pet-bookings?status=booked"
curl http://localhost:3004/pet-bookings/1
curl http://localhost:3004/health
```

Without `PET_BOARDING_API_KEY` the server uses the documented
dev default `dev-key-change-me` — set a real key before the API
is reachable from anywhere but localhost.

## What I will add next

Day 3: care details on the booking (feeding, medication, vet
contact) with an update endpoint.

## Honest limits

- Capacity is one number for the whole business, not per kennel
  size or species: a cat and a Great Dane each take one place
  until separate runs earn their place in the model.
- One pet per booking: two dogs from one household are two
  bookings until multi-pet stays are modelled on day 3's care
  details work.
- No payments: the API prices the stay; money moves by the
  business's usual means.
- No owner accounts, email or SMS: the business confirms the
  booking with the owner itself.
- Single file, single process: `data/pet-bookings.json` suits
  one front desk, not concurrent writers.
- The dev API key is a placeholder, not a secret.
