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

## Endpoints

| Method | Path | What it does |
|---|---|---|
|GET|`/items`|List all stock|
|GET|`/changes`|Change log, newest first|
|GET|`/low-stock`|What needs reordering, emptiest first — `?threshold=5`|
|GET|`/summary`|What the shelf is worth: total value, lines, units|
|POST|`/items`|Add a stock line — body { name, quantity, priceAud }|
|PATCH|`/items/:id`|Adjust quantity by delta — body { delta }|
|DELETE|`/items/:id`|Remove a stock line|
Every error uses the one public shape — `code`, `message`,
`correlationId`, and a `details` array for validation errors —
so the client can fix the request instead of guessing what was
wrong. Stock never goes below zero: a change that would take it
negative is a 422 `STOCK_UNDERFLOW`, not a silent negative shelf.

## Run it (day 3 — low-stock + stock value)

```bash
cd "08 - InventoryApi"
node src/server.js            # -> http://127.0.0.1:3000
```

```bash
curl http://localhost:3000/items
curl -X POST http://localhost:3000/items -H "Content-Type: application/json" -d '{"name": "Stoneware Mug", "quantity": 12, "priceAud": 24}'
curl http://localhost:3000/changes
```

```bash
curl http://localhost:3000/low-stock
curl "http://localhost:3000/low-stock?threshold=1"
curl http://localhost:3000/summary
```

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
4. **Validation at the boundary + API key auth:** move the checks
   into `src/validate.js`, unknown-field rejection, API key for
   stock changes (reads stay public).
5. **Deploy notes + ship checklist:** env config, backup, then the
   case is finished.

## What I will add next

- Day 4: validation at the boundary + API key auth (reads stay
  public).

