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
- Care without sticky notes: each booking carries a care
  profile — feeding food/amount/times, medications with dose
  and times, allergies (with a server-derived `hasAllergies`
  flag), care notes, vet and emergency contact — and
  `GET /care-sheet` turns the pets actually in the building
  into one checklist per pet, tasks in time order, so the
  8am tablet is not relying on someone remembering.
- The book answers front-desk questions: the list filters by
  status, owner or pet name (substring, case-insensitive), pet
  type and the night stayed (`?inOn=`), and `GET /summary`
  gives the morning picture — arrivals and collections today,
  overdue pets either way, tonight's occupancy and places
  free for the next 7 nights with the tightest night named.
- Only the business books pets in: creating a booking, every
  lifecycle move and care updates need the API key in the
  `x-api-key` header. Reading the book and the care sheet
  stays public — both are read at the front desk.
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

## 2026-12-22 — Day 3: care details and the daily care sheet

Commit 3 of 5. `PUT /pet-bookings/:id/care` (API key) replaces
the whole care profile on the booking: `feeding`
(`{ food, amount, times }`), `medications`
(`[{ name, dose, times, instructions }]`), `allergies`,
`careNotes`, `vetName`/`vetPhone` and an emergency contact.
Replace, not merge — an omitted section means none, so a
finished medication is cleared by sending the profile without
it, and `{}` clears everything. New bookings start with
`care: null`. Validation (`src/care.js`, pure functions) is
strict and collects every problem: unknown fields at any
level, feeding without food, a medication without name or
dose, and any schedule time that is not strict 24-hour
`HH:MM` (`7am`, `7:00` and `24:00` are refused, not guessed)
are all a 422. Times come back sorted and de-duplicated,
allergies de-duplicated case-insensitively, and `hasAllergies`
is derived on the server so the flag cannot disagree with the
list. Care can be recorded while `booked` and changed while
`checked_in`; a `cancelled` or `checked_out` stay is history
and refuses the edit with `409 INVALID_TRANSITION`.

`GET /care-sheet?date=YYYY-MM-DD` (default today in Sydney)
generates the day's checklist: only pets `checked_in` and in
the building that date appear — a pet still in past its booked
collection date stays on today's sheet flagged `overdue`,
while a future date past check-out expects it home. Each pet
gets feeding and medication tasks in time order (feeding
before medication at the same minute, so tablets hidden in
food go with the meal) plus an untimed fresh-water/kennel
check, its allergies and care notes, and a
`careDetailsMissing` flag when nobody recorded a profile. The
summary counts pets in, feeding and medication tasks, pets
with allergies and pets missing care details.

## 2026-12-23 — Day 4: list filters and front desk summary

Commit 4 of 5. `GET /pet-bookings` now filters by `status`,
`owner` and `pet` (case-insensitive substrings — the desk
remembers "Nguyen" or "Bisc", not the exact spelling on the
form), `petType`, and `inOn=YYYY-MM-DD`, the night stayed:
the check-in night counts, the collection day does not, a
cancelled stay never matches, and a checked-out stay still
matches its past nights so history stays findable. Unknown
query parameters are a `400` naming every problem, not
silently ignored — a typo'd `?onwer=` returning the whole
book would look like the filter worked.

`GET /summary?date=YYYY-MM-DD` (default today in Sydney) is
the morning front-desk picture: arrivals due that date,
overdue arrivals still `booked` past their check-in date (a
no-show nobody has chased), collections due, overdue
collections still in the building past their booked
collection date, pets in the building, tonight's kennel
occupancy and places free, the same occupancy for the next
7 nights with the tightest night and its places free named,
and counts by status. Occupancy counts `booked` and
`checked_in` stays — the same count capacity uses — so the
summary and `GET /availability` cannot disagree. Both reads
stay public, like the rest of the book; the logic is pure
functions in `src/frontdesk.js`.

## The five-day plan

1. Day 1 (done): create/list/get bookings, nightly
   pricing with GST, per-night capacity, strict validation,
   durable JSON persistence.
2. Day 2 (done): check-in, check-out and cancel moves —
   a pet in the building is `checked_in`, collection settles
   extra or unused nights, and cancellations free kennels
   straight away.
3. Day 3 (done): care details on the booking (feeding,
   medication, allergies, vet contact) with an update endpoint
   and a daily care sheet, so staff are not working from
   sticky notes.
4. Day 4 (this commit): list filters (owner, pet, in-on date)
   and a front desk summary — pets in tonight, arrivals and
   collections today, places free this week.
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
curl "http://localhost:3004/pet-bookings?owner=nguyen&inOn=2026-12-25"
curl "http://localhost:3004/summary?date=2026-12-24"
curl -X PUT http://localhost:3004/pet-bookings/1/care \
  -H 'Content-Type: application/json' -H 'x-api-key: change-me' \
  -d '{"feeding":{"food":"kibble","amount":"1 cup","times":["07:00","17:30"]},"medications":[{"name":"Apoquel","dose":"5mg","times":["08:00","20:00"],"instructions":"with food"}],"allergies":["chicken"],"vetName":"Inner West Vet","vetPhone":"02 9555 0100"}'
curl "http://localhost:3004/care-sheet?date=2026-12-25"
curl http://localhost:3004/pet-bookings/1
curl http://localhost:3004/health
```

Without `PET_BOARDING_API_KEY` the server uses the documented
dev default `dev-key-change-me` — set a real key before the API
is reachable from anywhere but localhost.

## What I will add next

Day 5: CSV export for the accountant, write rate limiting,
and mounting in the showcase gateway. Case finished.

## Honest limits

- Capacity is one number for the whole business, not per kennel
  size or species: a cat and a Great Dane each take one place
  until separate runs earn their place in the model.
- One pet per booking: two dogs from one household are two
  bookings, each with its own care profile, until multi-pet
  stays earn their place in the model.
- The care sheet is generated on read, not a tick-off record:
  it says what is due that day, not who did it or when. A
  signed-off task log is a bigger model than one front desk
  needs yet.
- No payments: the API prices the stay; money moves by the
  business's usual means.
- No owner accounts, email or SMS: the business confirms the
  booking with the owner itself.
- Single file, single process: `data/pet-bookings.json` suits
  one front desk, not concurrent writers.
- The dev API key is a placeholder, not a secret.
