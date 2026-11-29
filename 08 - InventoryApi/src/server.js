// InventoryApi — stock levels for a small homewares shop ("Ponds & Pine").
// Stdlib only (node:http), no dependencies. Run: node src/server.js
// Stock lives in memory on day 1 — persistence lands on day 2, the
// same arc as the BookingApi case (day 1 routes, day 2 JSON file
// store). Every error uses the one public shape (code, message,
// correlationId) from the 2.14 practice. Tests: npm test
// (node --test, see test/).
import http from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

// The starting shelf — the same twelve products as the React
// ShopCatalogue case, so the two cases agree about what the shop
// sells. Prices and stock are invented for this case; swap in the
// shop's real export by keeping the same fields.
const seedProducts = [
  { id: "mug-stone", name: "Stoneware Mug", category: "Kitchen", priceAud: 24, stock: 18 },
  { id: "bowl-ramen", name: "Ramen Bowl", category: "Kitchen", priceAud: 32, stock: 12 },
  { id: "pan-cast", name: "Cast Iron Skillet 26 cm", category: "Kitchen", priceAud: 89, stock: 6 },
  { id: "board-acacia", name: "Acacia Serving Board", category: "Kitchen", priceAud: 45, stock: 9 },
  { id: "lamp-rattan", name: "Rattan Pendant Lamp", category: "Lighting", priceAud: 129, stock: 4 },
  { id: "lamp-desk", name: "Brass Desk Lamp", category: "Lighting", priceAud: 149, stock: 3 },
  { id: "candle-fig", name: "Fig & Cassis Candle", category: "Home Fragrance", priceAud: 38, stock: 22 },
  { id: "diffuser-cedar", name: "Cedar Reed Diffuser", category: "Home Fragrance", priceAud: 42, stock: 15 },
  { id: "throw-wool", name: "Wool Throw — Oat", category: "Textiles", priceAud: 119, stock: 7 },
  { id: "cushion-linen", name: "Linen Cushion 50 cm", category: "Textiles", priceAud: 59, stock: 11 },
  { id: "vase-ceramic", name: "Ceramic Bud Vase", category: "Decor", priceAud: 29, stock: 20 },
  { id: "mirror-arch", name: "Arch Wall Mirror", category: "Decor", priceAud: 199, stock: 2 },
];

const PRODUCT_FIELDS = ["id", "name", "category", "priceAud", "stock"];

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(payload);
}

function error(res, status, code, message, correlationId, details) {
  // One public error shape (see 2.14 safe error responses): no internals leak.
  // `details` is present only for validation errors — one entry per bad field.
  const body = { code, message, correlationId };
  if (details) body.details = details;
  send(res, status, body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) req.destroy(); // cap body size
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function validateProduct(body) {
  // Returns a list of { field, issue } — empty means valid. The
  // checks live here, at the boundary, so the store never sees a
  // bad product: an unknown field is rejected (a typo'd field
  // would otherwise be silently ignored), and stock must be a
  // whole number, because half a mug cannot be on the shelf.
  const errors = [];
  for (const key of Object.keys(body)) {
    if (!PRODUCT_FIELDS.includes(key)) {
      errors.push({ field: key, issue: `unknown field: ${key}` });
    }
  }
  if (typeof body.id !== "string" || body.id.trim().length === 0) {
    errors.push({ field: "id", issue: "id must be a non-empty string" });
  }
  if (typeof body.name !== "string" || body.name.trim().length < 2) {
    errors.push({ field: "name", issue: "name must be at least 2 characters" });
  }
  if (typeof body.category !== "string" || body.category.trim().length === 0) {
    errors.push({ field: "category", issue: "category must be a non-empty string" });
  }
  if (!Number.isInteger(body.priceAud) || body.priceAud < 0) {
    errors.push({ field: "priceAud", issue: "priceAud must be a whole number of cents-or-dollars >= 0" });
  }
  if (!Number.isInteger(body.stock) || body.stock < 0) {
    errors.push({ field: "stock", issue: "stock must be a whole number >= 0" });
  }
  return errors;
}

export function createServer({ port = 3000, host = "127.0.0.1" } = {}) {
  // A fresh copy of the seed per server, so a test run never leaks
  // stock changes into the next test — the store is the array, and
  // the server owns it.
  const products = seedProducts.map((p) => ({ ...p }));

  function findProduct(id) {
    return products.find((p) => p.id === id);
  }

  const server = http.createServer(async (req, res) => {
    const correlationId = randomUUID();
    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
    const parts = url.pathname.split("/").filter(Boolean);

    try {
      if (req.method === "GET" && url.pathname === "/health") {
        return send(res, 200, { status: "ok" });
      }

      if (req.method === "GET" && url.pathname === "/products") {
        return send(res, 200, { products });
      }

      if (req.method === "GET" && parts[0] === "products" && parts.length === 2) {
        const product = findProduct(parts[1]);
        if (!product) {
          return error(res, 404, "NOT_FOUND", `no product with id ${parts[1]}`, correlationId);
        }
        return send(res, 200, product);
      }

      if (req.method === "GET" && url.pathname === "/low-stock") {
        const threshold = Number(url.searchParams.get("threshold") ?? 5);
        if (!Number.isInteger(threshold) || threshold < 0) {
          return error(res, 400, "VALIDATION_FAILED", "threshold must be a whole number >= 0", correlationId, [
            { field: "threshold", issue: "threshold must be a whole number >= 0" },
          ]);
        }
        const low = products
          .filter((p) => p.stock <= threshold)
          .sort((a, b) => a.stock - b.stock);
        return send(res, 200, { threshold, products: low });
      }

      if (req.method === "POST" && url.pathname === "/products") {
        const body = await readBody(req);
        const errors = validateProduct(body);
        if (errors.length > 0) {
          return error(res, 400, "VALIDATION_FAILED", "product is not valid", correlationId, errors);
        }
        if (findProduct(body.id)) {
          return error(res, 409, "PRODUCT_EXISTS", `product ${body.id} already exists`, correlationId);
        }
        const product = {
          id: body.id,
          name: body.name,
          category: body.category,
          priceAud: body.priceAud,
          stock: body.stock,
        };
        products.push(product);
        return send(res, 201, product);
      }

      if (req.method === "PATCH" && parts[0] === "products" && parts[2] === "stock" && parts.length === 3) {
        const product = findProduct(parts[1]);
        if (!product) {
          return error(res, 404, "NOT_FOUND", `no product with id ${parts[1]}`, correlationId);
        }
        const body = await readBody(req);
        const errors = [];
        if (!Number.isInteger(body.delta) || body.delta === 0) {
          errors.push({ field: "delta", issue: "delta must be a non-zero whole number" });
        }
        if (typeof body.reason !== "string" || body.reason.trim().length < 3) {
          errors.push({ field: "reason", issue: "reason must be at least 3 characters — every stock change is audited" });
        }
        for (const key of Object.keys(body)) {
          if (!["delta", "reason"].includes(key)) {
            errors.push({ field: key, issue: `unknown field: ${key}` });
          }
        }
        if (errors.length > 0) {
          return error(res, 400, "VALIDATION_FAILED", "stock change is not valid", correlationId, errors);
        }
        if (product.stock + body.delta < 0) {
          return error(res, 422, "STOCK_UNDERFLOW", `${product.name} has ${product.stock} in stock — cannot remove ${-body.delta}`, correlationId);
        }
        // The reason is the audit trail: a restock ("delivery from
        // supplier"), a sale ("sold at market stall"), or a write-off
        // ("broken in transit") all change the number the same way,
        // but only the reason says why. Day 2 persists the log.
        product.stock += body.delta;
        return send(res, 200, { ...product, lastChange: { delta: body.delta, reason: body.reason } });
      }

      return error(res, 404, "NOT_FOUND", `no route ${req.method} ${url.pathname}`, correlationId);
    } catch (err) {
      if (err.message === "invalid JSON") {
        return error(res, 400, "VALIDATION_FAILED", "request body is not valid JSON", correlationId, [
          { field: "body", issue: "request body is not valid JSON" },
        ]);
      }
      return error(res, 500, "INTERNAL_ERROR", "something went wrong", correlationId);
    }
  });

  return { server, port, host };
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const { server, port, host } = createServer();
  server.listen(port, host, () => {
    console.log(`InventoryApi listening on http://${host}:${port}`);
  });
}
