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
| GET | `/health` | `{"status":"ok"}` |
| GET | `/products` | All products with stock |
| GET | `/products/:id` | One product |
| POST | `/products` | Add a product (201; 409 if the id exists) |
| PATCH | `/products/:id/stock` | Change stock: `{delta, reason}` (422 if it would go below 0) |
| GET | `/low-stock?threshold=5` | Products at or below the threshold, emptiest first |

Every error uses the one public shape — `code`, `message`,
`correlationId`, and a `details` array for validation errors —
so the client can fix the request instead of guessing what was
wrong. Stock never goes below zero: a change that would take it
negative is a 422 `STOCK_UNDERFLOW`, not a silent negative shelf.

## Run it (day 1 — routes + in-memory store)

```bash
cd "08 - InventoryApi"
node src/server.js            # -> http://127.0.0.1:3000
```

```bash
curl http://127.0.0.1:3000/low-stock
curl -X PATCH http://127.0.0.1:3000/products/mirror-arch/stock \
  -H "Content-Type: application/json" \
  -d '{"delta": 2, "reason": "delivery from supplier"}'
curl -X PATCH http://127.0.0.1:3000/products/mirror-arch/stock \
  -H "Content-Type: application/json" \
  -d '{"delta": -5, "reason": "sold at market stall"}'   # 422 — only 4 in stock
```

## Build plan

1. **Routes + in-memory store (done 2026-11-30):** products list
   and detail, create with validation, stock adjust with reason
   and underflow guard, low-stock list. Tests: `npm test`.
2. **Persistence:** JSON file store with atomic writes, same shape
   as the BookingApi case — stock survives a restart.
3. **Validation at the boundary:** move the checks into
   `src/validate.js`, unknown-field rejection, real stock rules.
4. **Auth + tests:** API key for stock changes (reads stay public),
   `node:test` suite for the whole flow.
5. **Deploy notes + ship checklist:** env config, backup, then the
   case is finished.

## What I will add next

- Day 2: the JSON file store (`src/store.js`) — atomic temp-file +
  rename writes, corrupt file warns and starts empty, and a
  stock-change log so the reasons are kept, not just the numbers.
