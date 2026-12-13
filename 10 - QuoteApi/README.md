# QuoteApi — priced quotes for a Sydney sole-trader plumber

A quote API for a sole-trader plumber: price a job, send the quote,
and know whether it is still live. The plumber prices the job on
site, the customer gets a quote with a clear expiry date and a total
that already includes GST — instead of a scribbled figure on the
back of an invoice that nobody can find a week later.

## What it does for the business

- One true quote book: every quote, its customer, its price and its
  expiry in one place, instead of a notebook that stays in the van.
- Prices the customer can trust: every amount is integer cents
  (AUD), never floats, so a quote is never a cent out — and GST is
  10% of the subtotal, computed on the server, not typed in by hand.
- Expiry dates that are real dates: an expiry must be a valid
  calendar date (`YYYY-MM-DD`) strictly in the future, so
  "next week" or 30 February never gets stored and discovered when
  the customer rings to accept.
- Accept or decline, once only: a quote moves `draft` → `accepted`
  or `declined` through a state machine, so an accepted quote
  cannot be un-accepted and a declined one cannot be revived —
  and a quote past its expiry cannot be accepted late.
- Expiry that is never a stale answer: a draft past its expiry
  date reads as `expired` on every list and get, and the startup
  sweep persists that in the file — the book never claims a dead
  quote is still live.
- Find a quote without scanning the book: `?customerName=` matches
  part of a name (case-insensitive, so "smi" finds "Smith"), and
  `?expiringBefore=` lists only quotes running out before a date
  — the plumber sees what needs chasing this week, not the whole
  book. The filters combine with `?status=`.
- A price the customer can check line by line: every quote in a
  response carries a `lineTotalCents` on each line item (qty x
  unit price), so the customer sees what the tap washer cost and
  what the labour cost — and the lines always add up to the
  subtotal. The breakdown is derived on read, never stored, so
  the file format did not change.
- Quotes survive a restart: quotes live in `data/quotes.json`, so
  the book is still there after the laptop reboots.
- The soonest expiry reads first: the list is ordered by expiry
  date, so the quote running out this week is at the top without
  re-sorting in the plumber's head.
- Writes that really reach disk: every save is fsynced before the
  atomic rename, so a power cut after a quote is created does not
  lose it.
- Only the plumber creates quotes: creating a quote needs the API
  key in the `x-api-key` header, so a leaked read URL cannot invent
  a quote the plumber never priced. Reading the book stays public
  — the quote list is read on the plumber's own laptop.
- The book at a glance: `GET /summary` answers "how much work is
  out there?" in one call — counts and value by status, the open
  pipeline (live drafts), the accepted total, and the chase list
  of quotes expiring within 7 days — instead of adding the list
  up by hand.
- Writes cannot be hammered: creating or accepting quotes is
  rate-limited per client IP (60 writes a minute by default), so
  a runaway script or someone guessing the API key gets a 429
  with a `Retry-After` instead of filling the book or the disk.
  Reading is never limited.
- The book as a file for the accountant: `GET /export.csv`
  downloads the quotes as CSV with the same filters as the list,
  amounts in integer cents exactly as stored — no re-typing the
  book into a spreadsheet at tax time.
- Errors a client can act on: every error is one shape (`code`,
  `message`, `correlationId`, plus `details` for validation), so a
  bad request names what is wrong instead of failing silently.

## 2026-12-10 — Day 1: create/list/get + GST totals

`src/totals.js` (new) holds the money maths, so the store only
persists and the server only turns HTTP into store calls — same
split as `src/validate.js`. A quote is created `draft` with
`subtotalCents`, `gstCents` (10% of subtotal, rounded to the
nearest cent) and `totalCents` computed from its line items and
stored on the quote: a quote's price is a fact agreed at creation,
not recomputed on every read. `POST /quotes` needs the API key
(`QUOTE_API_KEY`, dev default `dev-key-change-me`); reads are
public. `GET /quotes` takes an optional `?status=` filter
(`draft`, `accepted`, `declined`); an invalid value is a 400
naming what is allowed. Tests: 46 (6 totals, 17 validation,
8 store, 15 server), all dates computed from "today" so they
cannot go stale.

## 2026-12-11 — Day 2: accept/decline + expiry job

`src/transitions.js` (new) holds the quote lifecycle, so the
server and the store never re-implement it: `draft` →
`accepted` or `declined` only, everything else terminal, and a
draft past its expiry date reads as `expired`. `PATCH
/quotes/:id` takes exactly `{ status: "accepted" }` or
`{ status: "declined" }` and needs the API key; a second move,
or a move on an expired quote, is a 409 `INVALID_TRANSITION`
naming the from and to statuses. Accepting never re-prices the
quote — the totals agreed at creation stand. Expiry is derived
on read, not stored and hoped: `GET /quotes` and `GET
/quotes/:id` report a past-due draft as `expired`, and
`?status=expired` finds it while `?status=draft` excludes it.
`Store.sweepExpired()` is the expiry job — it persists
`expired` for past-due drafts in one save and reports
`{ expiredCount, expiredIds }` — and the server runs it once at
startup so the file matches what reads already say. An accepted
quote stays accepted past its expiry: the customer accepted it
while it was live. Tests: 80 (6 totals, 17 validation, 19
store, 27 server, 11 transitions), all dates computed from
"today" so they cannot go stale.

## 2026-12-12 — Day 3: list filters + line-item breakdown

`GET /quotes` takes two new filters, alongside `?status=`, and
all three combine: `?customerName=` is a case-insensitive
substring of the customer name ("smi" finds "Smith"), and
`?expiringBefore=` is a `YYYY-MM-DD` date listing only quotes
expiring strictly before it — a quote expiring on the date
itself is not in the list, so "before Friday" means Friday's
own quotes stay out. A bad filter value is a 400 in the usual
error shape naming the bad value (`invalid expiringBefore: …
(must be a valid date in YYYY-MM-DD format)`), the same as a
bad `?status=` on day 1. The filtering lives in `Store.list()`,
so it is unit-tested without HTTP; the server only validates
the query values. Every quote in every response — create, get,
list, accept/decline — now carries a `lineTotalCents` on each
line item (qty x unit price, from the existing `lineTotalCents`
in `src/totals.js`), and the lines always sum to the stored
subtotal. The breakdown is derived in `Store.present()` on
read, never stored: the file format is unchanged, an old
`data/quotes.json` still reads, and a stored line keeps only
the three fields the client sent. Tests: 94 (6 totals, 17
validation, 25 store, 35 server, 11 transitions), all dates
computed from "today" so they cannot go stale.

## 2026-12-13 — Day 4: summary endpoint + write rate limiting

`GET /summary` is the book at a glance, aggregated in the new
`src/summary.js` (pure, so it is unit-tested with a pinned
today): `countsByStatus` and `totalValueCentsByStatus` for all
four statuses (every key always present, even at zero),
`openQuotes` — the live drafts, by count and value, the
pipeline the plumber can still win — `acceptedQuotes`, and
`expiringSoon`, the chase list of live drafts expiring within
the next 7 days (exactly 7 days out is in; expiring today is
already expired, so it is out), soonest first, with id,
customer, expiry and total per quote. Status is the effective
status, so a past-due draft counts as `expired`, never as open
work, and an accepted quote stays accepted past its expiry —
the summary and the list can never disagree. Values sum the
stored `totalCents` (GST included), so the summary never
re-prices a quote. It is a read, so it stays public like the
list it summarises.

Writes are now rate-limited in the new `src/rateLimit.js`: a
per-client-IP fixed window, 60 writes a minute by default,
checked before the API key so key guessing spends the same
budget as real writes — every write attempt counts, authorised
or not. Over the limit is a 429 `RATE_LIMITED` in the usual
error shape with a `Retry-After` header (whole seconds until
the window resets; retrying early does not push the reset
back). Reads are not limited: they cost no disk write, and
health checks poll them. Per-IP rather than per-key (the
original plan) because there is exactly one API key — a
per-key bucket would be one global bucket, so one runaway
script would lock the plumber out of his own book. The limit
is tunable with `QUOTE_RATE_LIMIT_MAX` and
`QUOTE_RATE_LIMIT_WINDOW_MS` (`QUOTE_RATE_LIMIT_MAX=0`
disables it for local dev; a typo'd value falls back to the
default rather than silently disabling), and injectable in
tests via `createServer(store, { rateLimit })` — the existing
suites run against the real 60/minute default unchanged.
`X-Forwarded-For` is deliberately not trusted: any client can
send it, so trusting it would mint a fresh bucket per request.
Tests: 114 (6 totals, 17 validation, 25 store, 40 server,
11 transitions, 6 summary, 9 rate limit), all dates computed
from "today" or pinned, so they cannot go stale.

## 2026-12-14 — Day 5: CSV export + gateway mount (case finished)

The export is for the accountant, and its one rule is that it can
never quietly leave quotes out: `GET /export.csv` runs the same
`parseListFilters` validation as `GET /quotes`, so the same
filters narrow both and the same bad value is the same 400 — there
is no second, slightly different filter implementation to drift.
`src/csv.js` writes RFC 4180 (quoted fields, doubled quotes, CRLF),
guards free-text fields against spreadsheet formulas (a customer
named `=2+5` exports as text, not a formula), and keeps amounts in
integer cents exactly as stored, with the effective status — a
past-due draft exports as `expired`, matching every other read.

QuoteApi is also mounted in the `showcase-backend/` gateway at
`/quotes/*` (`/quotes/quotes`, `/quotes/summary`,
`/quotes/export.csv`) with three seeded demo quotes, the same
50-record sandbox cap and demo API key as the other mounted cases.
Tests: QuoteApi 128, gateway 7. The 5-day plan is complete — case
finished. What a real deployment would add next is not more
endpoints but the boring edges: emailing the quote, a customer
accept link, and a database when one plumber becomes a team.

## 5-day plan

1. **Day 1 — create/list/get + totals** (done): POST/GET
   quotes, GST maths, expiry validation, API key on writes,
   JSON persistence.
2. **Day 2 — accept/decline + expiry job** (done): PATCH
   `/quotes/:id` moves a quote `draft` → `accepted` or
   `declined` (a state machine, like TaskApi's transitions),
   and an expired draft is reported as expired on read.
3. **Day 3 — persistence polish + filters** (done): corrupt-file
   guard already in place (day 1); `?customerName=` and
   `?expiringBefore=` list filters and a per-quote line-item
   breakdown in the response.
4. **Day 4 — summary endpoint + write rate limiting** (done):
   constant-time key check already in place (day 1);
   `GET /summary` (counts and value by status, open pipeline,
   quotes expiring within 7 days) and per-IP rate limiting on
   writes (per-IP, not per-key — one shared key would make a
   per-key bucket global).
5. **Day 5 — CSV export + gateway mount + case close** (done):
   `GET /export.csv` (same filters as the list), mounted in the
   `showcase-backend/` gateway at `/quotes/*`, final README pass,
   case closed.

## Run it

```bash
npm test    # node --test, no dependencies
npm start   # listens on http://localhost:3002 (PORT to change)
```

Set `QUOTE_API_KEY` before the API is reachable from anywhere
but localhost — the dev default `dev-key-change-me` is only for
local development. Quotes persist in `data/quotes.json` (created
on first write). Writes are rate-limited per client IP at 60 a
minute; tune with `QUOTE_RATE_LIMIT_MAX` and
`QUOTE_RATE_LIMIT_WINDOW_MS`, or set `QUOTE_RATE_LIMIT_MAX=0` to
disable limiting for local development.

## API

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/health` | — | Liveness check, `{ "status": "ok" }` |
| POST | `/quotes` | `x-api-key` | Create a quote (status `draft`, totals computed) |
| GET | `/quotes` | — | List quotes, soonest expiry first; `?status=draft\|accepted\|declined\|expired`, `?customerName=` (case-insensitive substring), `?expiringBefore=YYYY-MM-DD` (strictly before) |
| GET | `/quotes/:id` | — | One quote, or 404 (a past-due draft reads as `expired`) |
| GET | `/summary` | — | Book at a glance: counts + value by status, open pipeline, accepted total, live drafts expiring within 7 days |
| PATCH | `/quotes/:id` | `x-api-key` | Accept or decline: `{ "status": "accepted" \| "declined" }` |
| GET | `/export.csv` | — | Quote book as CSV download; same `?status=` / `?customerName=` / `?expiringBefore=` filters as the list |

Create body:

```json
{
  "customerName": "Smith",
  "jobDescription": "Fix leaking kitchen tap",
  "lineItems": [
    { "description": "Tap washer", "qty": 2, "unitPriceCents": 2500 },
    { "description": "Labour (1h)", "qty": 1, "unitPriceCents": 12000 }
  ],
  "expiryDate": "2026-12-24"
}
```

Response (201): the quote, with `subtotalCents: 17000`,
`gstCents: 1700`, `totalCents: 18700`, `status: "draft"`,
plus `id`, `createdAt` and `updatedAt`. Each line item also
carries its `lineTotalCents` — `5000` for the washer
(2 x 2500) and `12000` for the labour — and the lines sum to
the subtotal.

List filters:

```bash
# Smith's live drafts, soonest expiry first
curl "http://localhost:3002/quotes?status=draft&customerName=smi"
# Everything running out before 2026-12-20
curl "http://localhost:3002/quotes?expiringBefore=2026-12-20"
```

Accept body:

```json
{ "status": "accepted" }
```

Response (200): the quote, with `status: "accepted"` and the
same totals — accepting does not re-price it. A second move,
or a move on an expired quote, is a 409:

```json
{
  "code": "INVALID_TRANSITION",
  "message": "cannot move quote from accepted to declined",
  "correlationId": "…"
}
```

Summary:

```bash
curl "http://localhost:3002/summary"
```

```json
{
  "totalQuotes": 5,
  "countsByStatus": { "draft": 2, "accepted": 1, "declined": 1, "expired": 1 },
  "totalValueCentsByStatus": { "draft": 29700, "accepted": 18700, "declined": 11000, "expired": 18700 },
  "openQuotes": { "count": 2, "totalValueCents": 29700 },
  "acceptedQuotes": { "count": 1, "totalValueCents": 18700 },
  "expiringSoon": {
    "withinDays": 7,
    "count": 1,
    "totalValueCents": 18700,
    "quotes": [
      { "id": 1, "customerName": "Soon", "expiryDate": "2026-12-16", "totalCents": 18700 }
    ]
  }
}
```

Values are `totalCents` sums (GST included). A past-due draft
counts as `expired`, so `openQuotes` is only work still
winnable.

Writes (`POST /quotes`, `PATCH /quotes/:id`) are rate-limited
per client IP — 60 a minute by default, every attempt counting,
authorised or not. Over the limit:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 42
```

```json
{
  "code": "RATE_LIMITED",
  "message": "too many write requests — retry in 42 second(s)",
  "correlationId": "…"
}
```

Errors are one shape: `{ "code", "message", "correlationId" }`,
with a `details` array on 422 validation errors. Codes:
`VALIDATION_ERROR` (400/422), `UNAUTHORIZED` (401),
`NOT_FOUND` (404), `INVALID_TRANSITION` (409),
`RATE_LIMITED` (429), `INVALID_JSON` (400),
`INTERNAL_ERROR` (500).

## Honest limits

- No real payments: a quote is a price, not an invoice — the
  customer pays by the plumber's usual means once the quote is
  accepted.
- No email or SMS: the plumber sends the quote to the customer
  himself; this API only keeps the book.
- The dev API key (`dev-key-change-me`) is a placeholder, not a
  secret — set `QUOTE_API_KEY` before exposing the API.
- Single file, single process: `data/quotes.json` is fine for one
  plumber's quote book, not for concurrent writers.
- The expiry sweep runs once at server startup, not on a timer:
  a past-due draft is still always reported as `expired` on
  read, so the book is never wrong — the sweep only persists
  that in the file. A scheduler would call
  `Store.sweepExpired()` on a timer instead.
- No delete endpoint: a quote that was priced stays in the book;
  decline it or let it expire.
- The rate limiter is in-memory and per-process, like the store:
  a restart resets the windows, and it damps abuse rather than
  enforcing a quota. Clients behind one NAT or office connection
  share a bucket, and in the showcase gateway mount the
  gateway's own write limit applies first. Behind a real gateway
  the gateway's address is the client address unless a trusted
  proxy is configured — raise `QUOTE_RATE_LIMIT_MAX` then. A fixed window
  also allows up to twice the limit across a window boundary,
  which does not matter at this scale.
