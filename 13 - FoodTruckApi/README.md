# FoodTruckApi — menu and order queue for a Sydney food truck

An order API for a food truck: the customer reads the menu,
places an order under their name, and is told honestly how long
it will take — based on the orders already in the kitchen queue,
not a fixed "ten minutes" that falls apart at the lunch rush.
The kitchen works the queue oldest first.

## What it does for the business

- One menu, priced the way the window board is: every price is
  GST-inclusive integer cents (AUD). The customer never sends a
  price — the order names menu items and quantities, and the
  server prices it, backing the GST out of the total (one
  eleventh of a GST-inclusive amount) for the books.
- A wait that reflects the queue: each menu item carries an
  honest prep time, an order's prep is the sum of its items,
  and the wait quoted at placement is every queued order ahead
  of it plus its own prep. The second customer in a rush is
  told a longer time than the first, before they pay.
- The promise does not move: line prices, prep times, the
  quoted wait and the estimated ready time are snapshotted onto
  the order when it is placed, so a later menu edit cannot
  rewrite what a customer was told. The live `queuePosition`
  is computed on read, because that does move.
- Orders a kitchen can work: list is oldest first, duplicate
  items merge into one line, quantities are capped per item
  and per order so a typo cannot order the whole truck, and
  every validation problem is named in one `422` instead of
  one error at a time.
- Orders survive a restart: orders live in `data/orders.json`,
  saved atomically with fsync on every change, so the queue is
  still there after a reboot or a power cut.
- Errors a client can act on: every error is one shape (`code`,
  `message`, `correlationId`, plus `details` for validation),
  and an unknown query parameter is a `400` naming it rather
  than a filter silently ignored.

## 2026-12-25 — Day 1: menu, place/list/get orders, queue estimate

New case, commit 1 of 5. `GET /menu` returns the eight menu
items with GST-inclusive `priceCents` and per-item
`prepMinutes` (`src/menu.js`). `POST /orders` takes
`{ customerName, items: [{ itemId, qty }], notes? }`, validates
it strictly (`src/validate.js` — unknown fields, blank name,
an item not on the menu, fractional or over-cap quantities all
named together), merges duplicate items, prices the order on
the server (`src/pricing.js`), estimates the wait from queue
depth (`src/queue.js`), and stores it as `queued` with
`totalCents`, `gstCents`, `subtotalExGstCents`,
`estimatedPrepMinutes` and `estimatedReadyAt`.
`GET /orders` lists the queue oldest first with live
`queuePosition`; `GET /orders/:id` reads one order;
`GET /health` is the liveness check. Zero dependencies: Node's
built-in `node:http` and `node:test` only, ESM throughout,
same shape as the PetBoardingApi case.

## Five-day plan

1. Day 1 (this commit): menu, place/list/get orders,
   GST-inclusive totals, prep-time estimate from queue depth.
2. Day 2: order status flow — `queued -> preparing -> ready
   -> collected`, plus cancel — so the queue position and the
   wait only count orders the kitchen still owes.
3. Day 3: sold-out / stock counts per menu item, checked at
   placement so the truck never sells the last brownie twice.
4. Day 4: day summary (orders, takings, GST, best sellers)
   and a CSV export of the day's orders for the accountant.
5. Day 5: API key on staff writes, write rate limiting, and
   mounting in the showcase gateway. Case finished.

## Run it

```bash
cd "13 - FoodTruckApi"
npm test
npm start
```

```bash
curl http://localhost:3005/menu
curl -X POST http://localhost:3005/orders \
  -H 'Content-Type: application/json' \
  -d '{"customerName":"Mia Chen","items":[{"itemId":"smashed-burger","qty":2},{"itemId":"fries","qty":1}],"notes":"no pickles"}'
curl http://localhost:3005/orders
curl http://localhost:3005/orders/1
curl http://localhost:3005/health
```

`PORT` changes the port (default 3005) and
`FOOD_TRUCK_DATA_FILE` changes where orders are stored
(default `data/orders.json`).

## Honest limits

- The menu is in code (`src/menu.js`): changing a price or an
  item is a deploy until a menu-editing endpoint earns its
  place. Stock and sold-out state arrive on day 3.
- The kitchen is modelled as one cook working orders strictly
  in turn, with prep times simply added. Real parallel grills
  finish sooner; the estimate errs on the honest side.
- The quoted wait is the promise at placement, not a live
  countdown: if the kitchen falls behind, `queuePosition`
  still moves but the estimate is not revised until the status
  flow lands on day 2.
- No payments and no customer accounts: the API prices the
  order and queues it; money moves by the truck's usual means
  and the name on the order is how it is called out.
- Placing an order is open, as it is at the window; the staff
  side gets its API key and rate limiting on day 5, before
  this is reachable from anywhere but localhost.
- Single file, single process: `data/orders.json` suits one
  truck, not concurrent writers.
