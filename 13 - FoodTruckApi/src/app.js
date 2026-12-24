import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { MENU } from "./menu.js";
import { priceOrder } from "./pricing.js";
import { estimateWaitMinutes, orderPrepMinutes, queuePosition } from "./queue.js";
import { OrderStore } from "./store.js";
import { validateOrderInput } from "./validate.js";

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

// Day 1 has no query parameters anywhere; an unknown one is a
// 400 naming it, not silently ignored, so a client typo cannot
// look like a filter that matched everything.
function unknownQuery(searchParams) {
  return [...searchParams.keys()].map((key) => `unknown query parameter: ${key}`);
}

export function createApp({ store = new OrderStore(), now = Date.now } = {}) {
  // The stored order plus its live place in the queue. The wait
  // quoted at placement (estimatedPrepMinutes / estimatedReadyAt)
  // is part of the stored order and does not move on read.
  function present(order) {
    return { ...order, queuePosition: queuePosition(store.all(), order) };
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
          const bad = unknownQuery(url.searchParams);
          if (bad.length > 0) {
            return sendError(res, 400, "INVALID_QUERY", "query is not valid", bad);
          }
          // Oldest first: the order the kitchen works the queue.
          const orders = store.all().sort((a, b) => a.id - b.id).map(present);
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
          const order = store.insert({
            customerName: value.customerName,
            notes: value.notes,
            items: priced.lines,
            itemCount: priced.itemCount,
            totalCents: priced.totalCents,
            gstCents: priced.gstCents,
            subtotalExGstCents: priced.subtotalExGstCents,
            status: "queued",
            prepMinutes,
            estimatedPrepMinutes,
            placedAt: new Date(placedAtMs).toISOString(),
            estimatedReadyAt: new Date(
              placedAtMs + estimatedPrepMinutes * 60 * 1000,
            ).toISOString(),
          });
          return sendJson(res, 201, present(order));
        }

        return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET or POST");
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
