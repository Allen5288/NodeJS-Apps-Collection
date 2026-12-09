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

## 5-day plan

1. **Day 1 — create/list/get + totals** (this commit): POST/GET
   quotes, GST maths, expiry validation, API key on writes,
   JSON persistence.
2. **Day 2 — accept/decline + expiry job**: PATCH
   `/quotes/:id` moves a quote `draft` → `accepted` or
   `declined` (a state machine, like TaskApi's transitions),
   and an expired draft is reported as expired on read.
3. **Day 3 — persistence polish + filters**: corrupt-file
   guard already in place (day 1); add `?customerName=` and
   `?expiringBefore=` list filters and a per-quote line-item
   breakdown in the response.
4. **Day 4 — auth hardening + summary endpoint**: constant-time
   key check already in place (day 1); add `GET /summary`
   (totals by status, value of open quotes, quotes expiring
   in the next 7 days) and per-key rate limiting.
5. **Day 5 — CSV export + gateway mount + case close**:
   `GET /export.csv` (same filters as the list), mount in the
   `showcase-backend/` gateway, final README pass, case closed.

## Run it

```bash
npm test    # node --test, no dependencies
npm start   # listens on http://localhost:3002 (PORT to change)
```

Set `QUOTE_API_KEY` before the API is reachable from anywhere
but localhost — the dev default `dev-key-change-me` is only for
local development. Quotes persist in `data/quotes.json` (created
on first write).

## API

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/health` | — | Liveness check, `{ "status": "ok" }` |
| POST | `/quotes` | `x-api-key` | Create a quote (status `draft`, totals computed) |
| GET | `/quotes` | — | List quotes, soonest expiry first; `?status=draft\|accepted\|declined` |
| GET | `/quotes/:id` | — | One quote, or 404 |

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
plus `id`, `createdAt` and `updatedAt`.

Errors are one shape: `{ "code", "message", "correlationId" }`,
with a `details` array on 422 validation errors. Codes:
`VALIDATION_ERROR` (400/422), `UNAUTHORIZED` (401),
`NOT_FOUND` (404), `INVALID_JSON` (400), `INTERNAL_ERROR` (500).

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
