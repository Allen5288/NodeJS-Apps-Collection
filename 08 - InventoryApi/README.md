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
- Low-stock webhook: the supplier hears the moment an item drops
  below its reorder level, instead of at Monday's manual check —
  one message per crossing, with the whole low-stock list in it.
- CSV export: the whole shelf as a spreadsheet for Monday's
  reorder, one click, always matching the live list.

## Endpoints

| Method | Path | What it does | Auth |
|---|---|---|---|
|GET|`/items`|List all stock|Public|
|GET|`/changes`|Change log, newest first|Public|
|GET|`/low-stock`|What needs reordering, emptiest first — `?threshold=5`|Public|
|GET|`/summary`|What the shelf is worth: total value, lines, units|Public|
|GET|`/export.csv`|The shelf as a CSV download (`inventory.csv`)|Public|
|GET|`/webhooks`|Registered low-stock webhooks, with last delivery|Public|
|POST|`/webhooks`|Register a webhook — body { url, threshold? }|API key|
|DELETE|`/webhooks/:id`|Stop notifying a supplier|API key|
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

A webhook fires only when an item *crosses* its threshold — above
it before the sale, at or under it after — so the supplier gets
one message per crossing, not one per mug sold. The payload is
`{ event: "low-stock", threshold, items: [...] }` with the full
low-stock list at that threshold, so one message is the whole
reorder. Each webhook keeps its own threshold (default 5) and its
last delivery (`ok`, HTTP status, or the error), so the owner can
see whether the supplier got the last message. A failed delivery
never fails the sale that caused it: the PATCH already returned
200, and the failure is recorded on the webhook. Webhooks live in
`data/inventory.json` next to the items, so they survive a restart.

## Run it (day 5 — low-stock webhook + CSV export, case finished)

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
curl http://localhost:3000/export.csv
```

```bash
# Point the supplier at a test receiver first, then watch it fire:
curl -X POST http://localhost:3000/webhooks -H "Content-Type: application/json" -H "x-api-key: dev-key-change-me" -d '{"url": "https://supplier.example.com/hook", "threshold": 5}'
curl http://localhost:3000/webhooks
# Sell the mugs down past 5 and the webhook fires once, with the
# low-stock list in the payload; GET /webhooks shows lastDelivery.
curl -X PATCH http://localhost:3000/items/1 -H "Content-Type: application/json" -H "x-api-key: dev-key-change-me" -d '{"delta": -8}'
```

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
5. **Low-stock webhook / export (done 2026-12-04):** `POST
   /webhooks` registers a supplier URL (own threshold, default 5,
   stored in `data/inventory.json`), fired once when an item
   crosses its threshold — never on every sale, never twice for
   the same crossing — with the full low-stock list in the payload
   and the delivery outcome recorded on the webhook; `GET
   /export.csv` downloads the shelf as a spreadsheet (header +
   one row per item, names with commas quoted). `GET /webhooks`
   and `DELETE /webhooks/:id` round it out. Tests: 35 `node
   --test` (24 existing + 11 new). CASE FINISHED — the API does
   its whole job end to end: list, persist, audit, validate,
   authorise, alert, export.

## What I will add next

- The case is finished. The next case in this repo starts fresh —
  a new folder, a new small product for a real user.
