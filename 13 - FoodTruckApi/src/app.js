import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { MENU, getMenuItem } from "./menu.js";
import { priceOrder } from "./pricing.js";
import { estimateWaitMinutes, orderPrepMinutes, queuePosition } from "./queue.js";
import { STATUSES, allowedNextStatuses, canTransition, isStatus } from "./status.js";
import { apiKeyFromEnv, isValidKey } from "./auth.js";
import { ordersToCsv } from "./csv.js";
import { FixedWindowRateLimiter, rateLimiterFromEnv } from "./rateLimit.js";
import { OrderStore } from "./store.js";
import { summariseDay } from "./summary.js";
import {
  findShortages,
  menuWithStock,
  presentMenuItem,
  shortageMessage,
  stockRemaining,
} from "./stock.js";
import {
  validateOrderInput,
  validateStatusInput,
  validateStockAdjustmentInput,
} from "./validate.js";

const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, status, code, message, details, headers) {
  const body = { code, message, correlationId: randomUUID() };
  if (details) body.details = details;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

function sendCsv(res, filename, text) {
  res.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error("body must be valid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

// An unknown query parameter is a 400 naming it, not silently
// ignored, so a client typo cannot look like a filter that
// matched everything. Each route names the parameters it takes.
function unknownQuery(searchParams, allowed = new Set()) {
  return [...new Set(searchParams.keys())]
    .filter((key) => !allowed.has(key))
    .map((key) => `unknown query parameter: ${key}`);
}

export function createApp({
  store = new OrderStore(),
  now = Date.now,
  apiKey = apiKeyFromEnv(),
  rateLimit,
} = {}) {
  // Rate limiting is injectable the same way the key is: tests
  // pass a small { max, windowMs } (or a ready limiter) and a
  // `now` clock, pass `false` to disable it, and production
  // leaves it unset so the environment decides
  // (src/rateLimit.js). The earlier suites make far fewer than
  // the default 60 writes a minute per server, so they run
  // unchanged; they pass `apiKey: null` because their subject
  // is not auth (see src/auth.js).
  const rateLimiter =
    rateLimit === false
      ? null
      : rateLimit instanceof FixedWindowRateLimiter
        ? rateLimit
        : rateLimit
          ? new FixedWindowRateLimiter(rateLimit)
          : rateLimiterFromEnv();

  // Checked before auth, and every attempt counts: a staff
  // request with a wrong key still costs a key check, and
  // limiting only authorised requests would leave key guessing
  // unlimited. Over the limit is a 429 in the usual error
  // shape, with Retry-After (whole seconds until the window
  // resets). The client address is the socket address only —
  // X-Forwarded-For is not trusted, because any client can
  // send it (see src/rateLimit.js). Public reads never call
  // this.
  function checkRateLimit(req, res) {
    if (!rateLimiter) return true;
    const result = rateLimiter.check(req.socket.remoteAddress || "unknown", now());
    if (result.allowed) return true;
    sendError(
      res,
      429,
      "RATE_LIMITED",
      `too many requests — retry in ${result.retryAfterSeconds} second(s)`,
      undefined,
      { "Retry-After": String(result.retryAfterSeconds) },
    );
    return false;
  }

  // The staff gate: rate limit first, then the key. A missing
  // or wrong key is a 401 in the usual error shape and nothing
  // is read or written.
  function requireStaff(req, res) {
    if (!checkRateLimit(req, res)) return false;
    if (apiKey !== null && !isValidKey(req.headers["x-api-key"], apiKey)) {
      sendError(
        res,
        401,
        "UNAUTHORISED",
        "a valid x-api-key header is required",
      );
      return false;
    }
    return true;
  }

  // The stored order plus what is only true right now: its live
  // place in the queue and the status moves open to it. The wait
  // quoted at placement (estimatedPrepMinutes / estimatedReadyAt)
  // is part of the stored order and does not move on read.
  function present(order) {
    return {
      ...order,
      queuePosition: queuePosition(store.all(), order),
      allowedNextStatuses: allowedNextStatuses(order.status),
    };
  }

  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (path === "/health") {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        return sendJson(res, 200, { status: "ok" });
      }

      if (path === "/menu") {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        const bad = unknownQuery(url.searchParams);
        if (bad.length > 0) {
          return sendError(res, 400, "INVALID_QUERY", "query is not valid", bad);
        }
        // Each item carries what is left right now, so the
        // board can cross out a sold-out item before a customer
        // orders it, not after.
        return sendJson(res, 200, {
          items: menuWithStock(MENU, store.all(), store.allStockAdjustments()),
          pricesIncludeGst: true,
        });
      }

      if (path === "/orders") {
        if (req.method === "GET") {
          const bad = unknownQuery(url.searchParams, new Set(["status"]));
          const statusValues = url.searchParams.getAll("status");
          if (statusValues.length > 1) {
            bad.push("status must be given at most once");
          } else if (statusValues.length === 1 && !isStatus(statusValues[0])) {
            bad.push(`status must be one of: ${STATUSES.join(", ")}`);
          }
          if (bad.length > 0) {
            return sendError(res, 400, "INVALID_QUERY", "query is not valid", bad);
          }
          // Oldest first: the order the kitchen works the queue.
          // ?status= is the kitchen board — queued and preparing
          // to cook, ready to call out.
          const orders = store
            .all()
            .filter(
              (order) =>
                statusValues.length === 0 || order.status === statusValues[0],
            )
            .sort((a, b) => a.id - b.id)
            .map(present);
          return sendJson(res, 200, { orders });
        }

        if (req.method === "POST") {
          // Placing an order needs no key — it is the window —
          // but it is a write that fsyncs the book, so it is
          // rate-limited per IP like every other write.
          if (!checkRateLimit(req, res)) return;
          const input = await readJsonBody(req);
          const { errors, value } = validateOrderInput(input);
          if (errors.length > 0) {
            return sendError(res, 422, "VALIDATION_FAILED", "order is not valid", errors);
          }
          // Stock is checked at placement, all-or-nothing: if
          // any line cannot be filled the whole order is a 409
          // naming every short line, and nothing is written —
          // no partial order, no portions held. The body was
          // well-formed, so this is a conflict with the state of
          // the truck, not a 422. There is no await between this
          // check and the insert below, and the store is one
          // process, so two orders racing for the last brownie
          // cannot both pass: the second one recounts after the
          // first is in the book.
          const shortages = findShortages(
            value.lines,
            MENU,
            store.all(),
            store.allStockAdjustments(),
          );
          if (shortages.length > 0) {
            return sendError(
              res,
              409,
              "INSUFFICIENT_STOCK",
              "some items cannot be filled",
              shortages.map(shortageMessage),
            );
          }
          const priced = priceOrder(value.lines);
          const prepMinutes = orderPrepMinutes(priced.lines);
          const estimatedPrepMinutes = estimateWaitMinutes(store.all(), prepMinutes);
          const placedAtMs = now();
          const placedAt = new Date(placedAtMs).toISOString();
          const order = store.insert({
            customerName: value.customerName,
            notes: value.notes,
            items: priced.lines,
            itemCount: priced.itemCount,
            totalCents: priced.totalCents,
            gstCents: priced.gstCents,
            subtotalExGstCents: priced.subtotalExGstCents,
            status: "queued",
            statusHistory: [{ status: "queued", at: placedAt }],
            cancelReason: null,
            preparingAt: null,
            readyAt: null,
            collectedAt: null,
            cancelledAt: null,
            prepMinutes,
            estimatedPrepMinutes,
            placedAt,
            updatedAt: placedAt,
            estimatedReadyAt: new Date(
              placedAtMs + estimatedPrepMinutes * 60 * 1000,
            ).toISOString(),
          });
          return sendJson(res, 201, present(order));
        }

        return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET or POST");
      }

      // End of day for the operator: orders, takings and GST
      // from the order book, best sellers, and what is sold
      // out. Derived on read (src/summary.js), never stored,
      // so it cannot disagree with the orders behind it.
      // Cancelled orders are reported separately and kept out
      // of the takings. A staff read (day 5): takings are not
      // for the queue board, so it needs the staff API key.
      if (path === "/summary") {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        if (!requireStaff(req, res)) return;
        const bad = unknownQuery(url.searchParams);
        if (bad.length > 0) {
          return sendError(res, 400, "INVALID_QUERY", "query is not valid", bad);
        }
        return sendJson(
          res,
          200,
          summariseDay(store.all(), MENU, store.allStockAdjustments()),
        );
      }

      // The same day as a file for the accountant: one row per
      // order, cancelled included with their status, money in
      // integer cents. RFC 4180 quoting in src/csv.js.
      if (path === "/orders.csv") {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        if (!requireStaff(req, res)) return;
        const bad = unknownQuery(url.searchParams);
        if (bad.length > 0) {
          return sendError(res, 400, "INVALID_QUERY", "query is not valid", bad);
        }
        return sendCsv(res, "food-truck-orders.csv", ordersToCsv(store.all()));
      }

      const stockMatch = /^\/menu\/([a-z0-9-]+)\/stock-adjustments$/.exec(path);
      if (stockMatch) {
        if (req.method !== "POST") {
          return sendError(res, 405, "METHOD_NOT_ALLOWED", "use POST");
        }
        if (!requireStaff(req, res)) return;
        const bad = unknownQuery(url.searchParams);
        if (bad.length > 0) {
          return sendError(res, 400, "INVALID_QUERY", "query is not valid", bad);
        }
        const item = getMenuItem(stockMatch[1]);
        if (!item) return sendError(res, 404, "NOT_FOUND", "menu item not found");
        const input = await readJsonBody(req);
        const { errors, value } = validateStockAdjustmentInput(input);
        if (errors.length > 0) {
          return sendError(
            res,
            422,
            "VALIDATION_FAILED",
            "stock adjustment is not valid",
            errors,
          );
        }
        // Staff can record a fresh batch or a loss, but cannot
        // adjust below zero: portions already promised to
        // queued orders are not theirs to write off. Marking an
        // item sold out is a delta of exactly what is left.
        const remaining = stockRemaining(
          item,
          store.all(),
          store.allStockAdjustments(),
        );
        if (remaining + value.delta < 0) {
          return sendError(
            res,
            409,
            "INSUFFICIENT_STOCK",
            `cannot adjust ${item.name} below zero`,
            [`${item.name} (${item.id}): only ${remaining} left`],
          );
        }
        const adjustment = store.addStockAdjustment({
          itemId: item.id,
          delta: value.delta,
          reason: value.reason,
          at: new Date(now()).toISOString(),
        });
        return sendJson(res, 201, {
          adjustment,
          item: presentMenuItem(item, store.all(), store.allStockAdjustments()),
        });
      }

      const statusMatch = /^\/orders\/(\d+)\/status$/.exec(path);
      if (statusMatch) {
        if (req.method !== "PATCH") {
          return sendError(res, 405, "METHOD_NOT_ALLOWED", "use PATCH");
        }
        if (!requireStaff(req, res)) return;
        const bad = unknownQuery(url.searchParams);
        if (bad.length > 0) {
          return sendError(res, 400, "INVALID_QUERY", "query is not valid", bad);
        }
        const order = store.get(Number(statusMatch[1]));
        if (!order) return sendError(res, 404, "NOT_FOUND", "order not found");
        const input = await readJsonBody(req);
        const { errors, value } = validateStatusInput(input);
        if (errors.length > 0) {
          return sendError(res, 422, "VALIDATION_FAILED", "status move is not valid", errors);
        }
        // The guard: queued -> preparing -> ready -> collected,
        // cancel only while queued. A refused move is a 409 (the
        // body was fine, the order's state says no) naming what
        // is allowed instead, and nothing is written.
        if (!canTransition(order.status, value.status)) {
          const allowed = allowedNextStatuses(order.status);
          return sendError(
            res,
            409,
            "INVALID_TRANSITION",
            `cannot move order from ${order.status} to ${value.status}`,
            [
              allowed.length > 0
                ? `allowed next statuses: ${allowed.join(", ")}`
                : `order is ${order.status}; no further status changes`,
            ],
          );
        }
        const at = new Date(now()).toISOString();
        // Orders placed before the status flow existed have no
        // history; seed it from placedAt so the record is whole.
        const statusHistory = [
          ...(Array.isArray(order.statusHistory)
            ? order.statusHistory
            : [{ status: "queued", at: order.placedAt }]),
          { status: value.status, at },
        ];
        const updated = store.update(order.id, {
          ...order,
          status: value.status,
          statusHistory,
          cancelReason:
            value.status === "cancelled" ? value.reason : order.cancelReason ?? null,
          [`${value.status}At`]: at,
          updatedAt: at,
        });
        return sendJson(res, 200, present(updated));
      }

      const orderMatch = /^\/orders\/(\d+)$/.exec(path);
      if (orderMatch) {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        const order = store.get(Number(orderMatch[1]));
        if (!order) return sendError(res, 404, "NOT_FOUND", "order not found");
        return sendJson(res, 200, present(order));
      }

      return sendError(res, 404, "NOT_FOUND", "route not found");
    } catch (error) {
      if (error.status === 400 || error.status === 413) {
        return sendError(
          res,
          error.status,
          error.status === 413 ? "BODY_TOO_LARGE" : "INVALID_JSON",
          error.message,
        );
      }
      return sendError(res, 500, "INTERNAL_ERROR", "something went wrong");
    }
  });
}
