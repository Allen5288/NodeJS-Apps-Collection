# FoodTruckApi — menu and order queue for a Sydney food truck

An order API for a food truck: the customer reads the menu,
places an order under their name, and is told honestly how long
it will take — based on the orders already in the kitchen queue,
not a fixed "ten minutes" that falls apart at the lunch rush.
The kitchen works the queue oldest first, moving each order
`queued -> preparing -> ready -> collected` as it goes.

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
- A status flow the kitchen cannot fumble: orders move
  `queued -> preparing -> ready -> collected`, one step at a
  time, and can only be cancelled while still queued — once
  cooking has started the ingredients are spent. A refused
  move is a `409` naming the moves that are allowed, every
  move is timestamped into `statusHistory`, and cancelling
  frees the queue slot for everyone behind straight away.
- Never sells the last brownie twice: every menu item starts
  the day with a stock count, `GET /menu` shows what is left
  and crosses out sold-out items, and an order the truck
  cannot fill is refused whole at placement — no partial
  order, no portions held. Cancelling a queued order puts its
  portions back on the board.
- Orders a kitchen can work: list is oldest first (filter it
  with `?status=` for the kitchen board), duplicate
  items merge into one line, quantities are capped per item
  and per order so a typo cannot order the whole truck, and
  every validation problem is named in one `422` instead of
  one error at a time.
- The day adds itself up: `GET /summary` is the end-of-day
  read — orders by status, takings with the GST inside them,
  what has been collected against what is still in progress,
  best sellers, and what sold out — and `GET /orders.csv` is
  the same day as a file for the accountant. Cancelled orders
  never count as takings, but they are never hidden either.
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

## 2026-12-26 — Day 2: guarded status flow and cancel rules

Commit 2 of 5. `PATCH /orders/:id/status` takes
`{ status, reason? }` and moves an order one guarded step
(`src/status.js` holds the map, pure and unit-tested):
`queued -> preparing -> ready -> collected`, plus
`queued -> cancelled`. No skipping, no going backwards, no
repeating the current status, and no cancel once cooking has
started — a refused move is a `409 INVALID_TRANSITION` naming
the allowed next statuses, and nothing is written. A malformed
body (unknown field, a status name that does not exist, a
`reason` on a move that is not a cancel) is a `422` naming
every problem, the same split as order placement: shape is
validation, state is conflict. Cancelling records an optional
`reason` as `cancelReason`. Every move stamps
`preparingAt` / `readyAt` / `collectedAt` / `cancelledAt`,
`updatedAt`, and an entry in `statusHistory`; orders placed
before this commit gain a history seeded from `placedAt` on
their first move. Responses carry `allowedNextStatuses`,
computed on read, so a kitchen screen renders exactly the
buttons that will work.

The queue now counts what the kitchen still owes: `preparing`
orders hold the kitchen (their full prep time — the API does
not know how far through the cook is, so quotes stay honest)
and count ahead of queued orders in `queuePosition`, while
`ready`, `collected` and `cancelled` orders hold nothing, so
a cancellation shortens the quote for the next customer
immediately. `GET /orders?status=queued` (any of the five
statuses) is the kitchen board; an unknown status, a repeated
parameter or an unknown parameter is a `400` naming it.

## 2026-12-27 — Day 3: sold-out and stock counts

Commit 3 of 5. Each menu item now starts the day with a
`dailyStock` count (`src/menu.js` — 40 smashed burgers, 12
brownies, and so on), and what is left is worked out in
`src/stock.js` rather than stored as a counter: starting
count, plus staff adjustments, minus the portions in orders
that were not cancelled. There is no second number to drift
from the order book, cancelling a queued order returns its
portions with no extra code, and a restart recounts from the
same file. `GET /menu` carries `stockRemaining` and `soldOut`
on every item, so the board crosses an item out before a
customer orders it.

`POST /orders` checks stock after validation and before
anything is written: if any line cannot be filled, the whole
order is a `409 INSUFFICIENT_STOCK` naming every short line
("Brownie (brownie): requested 3, only 2 left", or "is sold
out"), and no portions are held by the lines that could have
been filled. The body was well-formed, so it is a conflict
with the state of the truck, not a `422` — the same split as
the status flow. The check and the insert happen with no
`await` between them in one process, so two orders racing
for the last brownie cannot both pass.

Staff record what changes outside an order with
`POST /menu/:id/stock-adjustments` `{ delta, reason? }` — a
fresh tray (+12), a dropped one (-6) — stored with the order
book in `data/orders.json` (files written before today load
unchanged, and their orders still count against stock).
Adjusting below zero is a `409`: portions already promised
to queued orders are not staff's to write off. Marking an
item sold out is a delta of exactly what is left.

## 2026-12-28 — Day 4: day summary and CSV export

Commit 4 of 5. `GET /summary` (`src/summary.js`) works the
day out from the order book on read, the same way stock is
derived, so it cannot disagree with the orders behind it:
total and per-status order counts, takings in GST-inclusive
cents with `gstCents` and `subtotalExGstCents` summed from
the figures snapshotted onto each order at placement (never
recomputed from today's menu), `collectedCents` against
`inProgressCents` (queued / preparing / ready — taken, not
yet handed over), average order value, portions sold, best
sellers by portions then revenue, and the stock board with
what sold out.

Takings are the orders that were not cancelled: a cancelled
order was never cooked and any money taken at the window is
settled back, so counting it would overstate the day.
Cancelled orders are reported separately
(`cancelledOrders` / `cancelledCents`) rather than dropped,
so the summary still accounts for every order placed.

`GET /orders.csv` (`src/csv.js`) is the same day as a file
for the accountant: one row per order, oldest first,
cancelled included with their status, money in integer-cent
columns so the spreadsheet sums exactly what was charged.
It is RFC 4180, not a comma join — names and notes with
commas, quotes or line breaks are quoted with quotes doubled,
rows end CRLF — and customer-typed text starting with
`= + - @` gets a leading apostrophe so it cannot open as a
spreadsheet formula.

## Five-day plan

1. Day 1 (done): menu, place/list/get orders,
   GST-inclusive totals, prep-time estimate from queue depth.
2. Day 2 (done): guarded status flow
   `queued -> preparing -> ready -> collected`, cancel only
   while queued, `?status=` kitchen board.
3. Day 3 (done): sold-out / stock counts per menu
   item, checked at placement so the truck never sells the
   last brownie twice.
4. Day 4 (this commit): day summary (orders, takings, GST,
   best sellers) and a CSV export of the day's orders for
   the accountant.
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
curl 'http://localhost:3005/orders?status=queued'
curl http://localhost:3005/orders/1
curl -X PATCH http://localhost:3005/orders/1/status \
  -H 'Content-Type: application/json' \
  -d '{"status":"preparing"}'
# Cancelling works only while an order is still queued:
curl -X PATCH http://localhost:3005/orders/2/status \
  -H 'Content-Type: application/json' \
  -d '{"status":"cancelled","reason":"train to catch"}'
# Staff: a fresh tray of brownies, or mark an item sold out by
# adjusting away exactly what GET /menu says is left:
curl -X POST http://localhost:3005/menu/brownie/stock-adjustments \
  -H 'Content-Type: application/json' \
  -d '{"delta":12,"reason":"second tray out of the oven"}'
# End of day: the summary, and the file for the accountant:
curl http://localhost:3005/summary
curl -OJ http://localhost:3005/orders.csv
curl http://localhost:3005/health
```

`PORT` changes the port (default 3005) and
`FOOD_TRUCK_DATA_FILE` changes where orders are stored
(default `data/orders.json`).

## Honest limits

- The menu is in code (`src/menu.js`): changing a price, an
  item or a starting stock count is a deploy until a
  menu-editing endpoint earns its place. The counts are one
  day's prep: there is no automatic midnight reset, because
  the truck's day ends when it closes, not at midnight — a
  fresh day starts from a fresh data file (or adjustments
  back up to the starting counts). Stock is counted per menu
  item, not per ingredient, so running out of buns does not
  by itself sell out all three burgers; staff adjust each
  affected item.
- The kitchen is modelled as one cook working orders strictly
  in turn, with prep times simply added. Real parallel grills
  finish sooner; the estimate errs on the honest side.
- The quoted wait is the promise at placement, not a live
  countdown: if the kitchen falls behind, `queuePosition` and
  `status` still move but the estimate stored on the order is
  not revised. A preparing order counts its full prep time in
  new quotes, because remaining time on the grill is not
  tracked — the quote can be a few minutes pessimistic.
- Cancelling is only possible while queued, and there is no
  refund logic: money has not moved through this API, so a
  customer who paid at the window settles with the truck.
  Nothing notifies the customer when an order turns `ready`;
  the name is called out, as at a real truck.
- No payments and no customer accounts: the API prices the
  order and queues it; money moves by the truck's usual means
  and the name on the order is how it is called out.
- Placing an order is open, as it is at the window, and
  status moves, stock adjustments, the summary and the CSV
  export are open too for now; the staff side gets its API
  key and rate limiting on day 5, before this is reachable
  from anywhere but localhost. The summary and the export
  cover the whole order book, because one book is one day
  (a fresh day is a fresh data file, as with stock counts) —
  there is no date filter to get wrong.
- Single file, single process: `data/orders.json` suits one
  truck, not concurrent writers.
