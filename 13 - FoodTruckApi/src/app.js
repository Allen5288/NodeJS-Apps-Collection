import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { MENU } from "./menu.js";
import { priceOrder } from "./pricing.js";
import { estimateWaitMinutes, orderPrepMinutes, queuePosition } from "./queue.js";
import { STATUSES, allowedNextStatuses, canTransition, isStatus } from "./status.js";
import { OrderStore } from "./store.js";
import { validateOrderInput, validateStatusInput } from "./validate.js";

const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, status, code, message, details) {
  const body = { code, message, correlationId: randomUUID() };
  if (details) body.details = details;
  sendJson(res, status, body);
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

export function createApp({ store = new OrderStore(), now = Date.now } = {}) {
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
        return sendJson(res, 200, { items: MENU, pricesIncludeGst: true });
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
          const input = await readJsonBody(req);
          const { errors, value } = validateOrderInput(input);
          if (errors.length > 0) {
            return sendError(res, 422, "VALIDATION_FAILED", "order is not valid", errors);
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

      const statusMatch = /^\/orders\/(\d+)\/status$/.exec(path);
      if (statusMatch) {
        if (req.method !== "PATCH") {
          return sendError(res, 405, "METHOD_NOT_ALLOWED", "use PATCH");
        }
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
