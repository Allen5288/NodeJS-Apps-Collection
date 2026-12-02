# InventoryApi — stock levels for a small homewares shop

An inventory API for "Ponds & Pine", a small Sydney homewares shop
(fictional — the same shop as the React ShopCatalogue case, so the
two cases agree about what the shop sells). The shop owner checks
what is on the shelf, tops stock up after a delivery, writes off
what broke, and sees what is running low before a customer asks
for it.

## What it does for the business

- One true shelf: every product, its price and its stock in one
  place, instead of a spreadsheet that is out of date by Tuesday.
- Low-stock list: what needs reordering, sorted by what is closest
  to empty — the owner checks it on Monday, not when a customer
  is standing at the counter.
- Audited changes: every stock change carries a reason ("delivery
  from supplier", "sold at market stall", "broken in transit"), so
  a missing mug has an explanation instead of a shrug.
- Writes need a key: only the shop's own tools can change stock;
  the public read endpoints stay open so the shelf can be shown
  on the shop's site.

## Endpoints

| Method | Path | What it does | Auth |
|---|---|---|---|
|GET|`/items`|List all stock|Public|
|GET|`/changes`|Change log, newest first|Public|
|GET|`/low-stock`|What needs reordering, emptiest first — `?threshold=5`|Public|
|GET|`/summary`|What the shelf is worth: total value, lines, units|Public|
|POST|`/items`|Add a stock line — body { name, quantity, priceAud }|API key|
|PATCH|`/items/:id`|Adjust quantity by delta — body { delta }|API key|
|DELETE|`/items/:id`|Remove a stock line|API key|

Writes need the key in the `x-api-key` header (see
`src/auth.js`): the key comes from `INVENTORY_API_KEY`, and when
it is not set the server uses the documented dev default
`dev-key-change-me` — set a real key before this API is reachable
from anywhere but localhost. A missing or wrong key is 401, and
the comparison is constant-time so the key cannot be guessed one
character at a time. Validation errors carry a `details` array
naming every problem, so the client can fix the request instead
of guessing what was wrong. Stock never goes below zero: a change
that would take it negative is a 409 `insufficient-stock`, not a
silent negative shelf. (An earlier draft of this README said 422
`STOCK_UNDERFLOW` — the server has always returned 409; fixed here.)

## Run it (day 4 — validation + API key auth)

```bash
cd "08 - InventoryApi"
node src/server.js            # -> http://127.0.0.1:3000
```

```bash
curl http://localhost:3000/items
curl -X POST http://localhost:3000/items -H "Content-Type: application/json" -H "x-api-key: dev-key-change-me" -d '{"name": "Stoneware Mug", "quantity": 12, "priceAud": 24}'
curl http://localhost:3000/changes
```

```bash
curl http://localhost:3000/low-stock
curl "http://localhost:3000/low-stock?threshold=1"
curl http://localhost:3000/summary
```

Without the key the POST above is 401; with a bad body it is 400
with a `details` array naming every problem. Set a real key with
`INVENTORY_API_KEY=... node src/server.js` — the dev default is
only for local development.

## Build plan

1. **Routes + in-memory store (done 2026-11-30):** products list
   and detail, create with validation, stock adjust with reason
   and underflow guard, low-stock list. Tests: `npm test`.
2. **Persistence:** JSON file store with atomic writes, same shape    as the BookingApi case — stock survives a restart. ✅ Done 2026-12-01 (commit 2 of 5).
3. **Low-stock alerts + stock-value summary (done 2026-12-02):**
   `GET /low-stock` (emptiest first, `?threshold=`, default 5) and
   `GET /summary` (total value, lines, units), both derived from
   the store. Tests: 16 `node --test` (11 existing + 5 new). Also
   fixed in this commit: `package.json` declared `"type": "module"`
   while the code used `require()`, so `npm start` and `npm test`
   failed on main — server, store and tests are now ESM, the same
   shape as the BookingApi case.
4. **Validation at the boundary + API key auth (done 2026-12-03):**
   checks moved into `src/validate.js` (unknown-field rejection,
   quantity an integer >= 0, name trimmed non-empty, price a finite
   number >= 0), API key (`x-api-key`, `INVENTORY_API_KEY`, dev
   default `dev-key-change-me`, constant-time compare) on
   POST/PATCH/DELETE, reads stay public. Tests: 24 `node --test`
   (16 existing + 8 new). Also fixed in this commit: the README
   said a below-zero sale was a 422 `STOCK_UNDERFLOW` — the server
   has always returned 409 `insufficient-stock`.
5. **Low-stock webhook / export:** POST the low-stock list to a
   supplier webhook (or export it as CSV) so Monday's reorder is
   one click, then the case is finished.

## What I will add next

- Day 5: low-stock webhook / export — POST the low-stock list to a
  supplier webhook (or export it as CSV) so Monday's reorder is one
  click, then the case is finished.
