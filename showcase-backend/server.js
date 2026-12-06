import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { createServer as createBookingServer } from "../07 - BookingApi/src/server.js";
import { createServer as createInventoryServer } from "../08 - InventoryApi/src/server.js";
import { Store as InventoryStore } from "../08 - InventoryApi/src/store.js";
import { createServer as createTaskServer } from "../09 - TaskApi/src/server.js";
import { Store as TaskStore } from "../09 - TaskApi/src/store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_KEY = process.env.SHOWCASE_API_KEY || "showcase-demo-key";
const MAX_SANDBOX_RECORDS = 100;

function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS || "https://allen5288.github.io";
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function applyCors(req, res) {
  const allowed = getAllowedOrigins();
  const origin = req.headers.origin || "";
  let allowOrigin = allowed[0] || "https://allen5288.github.io";
  if (
    allowed.includes(origin) ||
    origin.startsWith("http://localhost:") ||
    origin.startsWith("http://127.0.0.1:")
  ) {
    allowOrigin = origin;
  }
  res.setHeader("Access-Control-Allow-Origin", allowOrigin);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-api-key");
  res.setHeader("Access-Control-Max-Age", "3600");
  res.setHeader("Vary", "Origin");
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) req.destroy();
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid-json"));
      }
    });
    req.on("error", reject);
  });
}

function seedSubStores(dataRoot) {
  const bookingDir = path.join(dataRoot, "booking");
  const inventoryFile = path.join(dataRoot, "inventory.json");
  const tasksFile = path.join(dataRoot, "tasks.json");

  fs.mkdirSync(bookingDir, { recursive: true });
  const bookingsPath = path.join(bookingDir, "bookings.json");
  if (!fs.existsSync(bookingsPath)) {
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    fs.writeFileSync(
      bookingsPath,
      JSON.stringify(
        [
          {
            id: "bk-seed-1",
            serviceId: "haircut",
            date: tomorrow,
            time: "10:00",
            customerName: "Liam Patel",
            phone: "0412345678",
            status: "booked",
            createdAt: new Date().toISOString(),
          },
        ],
        null,
        2,
      ),
    );
  }

  const inventoryStore = new InventoryStore(inventoryFile);
  if (inventoryStore.items.length === 0) {
    inventoryStore.add("Stoneware Mug — Eucalyptus", 14, 28);
    inventoryStore.add("Linen Table Runner — Oat", 3, 64);
    inventoryStore.add("Soy Candle — Coastal Fig", 2, 38);
  }

  const taskStore = new TaskStore(tasksFile);
  if (taskStore.tasks.length === 0) {
    const d1 = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const d2 = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    taskStore.add({ title: "Inspect switchboard RCD in Surry Hills", dueDate: d1, priority: "high", status: "todo" });
    taskStore.add({ title: "Replace 6 LED downlights — Balmain", dueDate: d2, priority: "medium", status: "in-progress" });
    taskStore.add({ title: "Send compliance cert for Newtown café", dueDate: null, priority: "low", status: "done" });
  }

  return { bookingDir, inventoryStore, taskStore };
}

export function createShowcaseServer(options = {}) {
  const dataRoot = options.dataRoot || process.env.SHOWCASE_DATA_DIR || "/tmp/nodejs-showcase-data";
  const rateLimitMax = options.rateLimitMax ?? Number(process.env.RATE_LIMIT_MAX || 120);

  // Set BOOKING_API_KEY only if provided or use showcase key for BookingApi auth checks
  if (!process.env.BOOKING_API_KEY && options.bookingApiKey !== false) {
    process.env.BOOKING_API_KEY = DEMO_KEY;
  }

  const { bookingDir, inventoryStore, taskStore } = seedSubStores(dataRoot);
  const bookingServer = createBookingServer({ port: 0, host: "127.0.0.1", apiKeyConfigured: true, dataDir: bookingDir });
  const inventoryServer = createInventoryServer(inventoryStore, { apiKey: DEMO_KEY });
  const taskServer = createTaskServer(taskStore);

  // In-memory sandbox collections (capped at MAX_SANDBOX_RECORDS)
  const movies = [
    {
      id: 1,
      title: "Inception",
      description: "A skilled thief steals secrets from layered dreams.",
      types: ["Sci-Fi", "Thriller"],
      averageRating: 4.8,
      reviews: [{ id: 1, content: "Smart pacing and score.", rating: 5 }],
    },
    {
      id: 2,
      title: "Arrival",
      description: "A linguist decodes an alien language across non-linear time.",
      types: ["Sci-Fi", "Drama"],
      averageRating: 4.9,
      reviews: [{ id: 1, content: "Brilliant sci-fi storytelling.", rating: 5 }],
    },
  ];
  let nextMovieId = 3;

  const products = [
    { id: 1, name: "Wireless Mechanical Keyboard", price: 149.0, image: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?auto=format&fit=crop&w=640&q=80" },
    { id: 2, name: "USB-C 4K Studio Hub", price: 89.5, image: "https://images.unsplash.com/photo-1625723044792-44de16ccb4e9?auto=format&fit=crop&w=640&q=80" },
  ];
  let nextProductId = 3;

  const cmsArticles = [
    { _id: "art-1", title: "Production Error Handling in Node.js", content: "Return a stable correlationId and safe error code without leaking stack traces.", status: "published", author: "Allen Xie" },
    { _id: "art-2", title: "Zero-Dependency HTTP APIs", content: "Using node:http + atomic fsync writes for predictable small-business services.", status: "published", author: "Allen Xie" },
  ];

  // Sliding-window per-IP rate limiter
  const rateBuckets = new Map();
  function checkRateLimit(ip) {
    const now = Date.now();
    const windowMs = 60_000;
    const entry = rateBuckets.get(ip) || [];
    const recent = entry.filter((t) => now - t < windowMs);
    recent.push(now);
    rateBuckets.set(ip, recent);
    return recent.length <= rateLimitMax;
  }

  function forwardToSubServer(subServer, prefix, req, res, url) {
    const stripped = url.pathname.slice(prefix.length) || "/";
    req.url = stripped + (url.search || "");
    subServer.emit("request", req, res);
  }

  const server = http.createServer(async (req, res) => {
    applyCors(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "local").split(",")[0].trim();
    if (!checkRateLimit(ip)) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, {
        code: "RATE_LIMITED",
        message: "Too many requests — please wait before retrying.",
        correlationId: randomUUID(),
      });
    }

    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const p = url.pathname;

    // Gateway meta & health
    if (req.method === "GET" && (p === "/health" || p === "/")) {
      return sendJson(res, 200, {
        status: "ok",
        service: "nodejs-apps-showcase",
        region: process.env.K_SERVICE ? "us-central1" : "local",
        revision: process.env.K_REVISION || "dev",
        mounted: ["/booking/*", "/inventory/*", "/tasks/*", "/movies", "/api/products", "/api/v1/*", "/best-practices/error-demo"],
      });
    }

    if (req.method === "GET" && p === "/api/meta") {
      return sendJson(res, 200, {
        service: "nodejs-apps-showcase",
        demoApiKey: DEMO_KEY,
        memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        nodeVersion: process.version,
        revision: process.env.K_REVISION || "local",
      });
    }

    // Mount real 07 - BookingApi, 08 - InventoryApi, 09 - TaskApi
    if (p === "/booking" || p.startsWith("/booking/")) {
      return forwardToSubServer(bookingServer, "/booking", req, res, url);
    }
    if (p === "/inventory" || p.startsWith("/inventory/")) {
      return forwardToSubServer(inventoryServer, "/inventory", req, res, url);
    }
    if (p === "/tasks" || p.startsWith("/tasks/")) {
      return forwardToSubServer(taskServer, "/tasks", req, res, url);
    }

    // 00 - Safe Error Handling Showcase
    if (req.method === "GET" && p === "/best-practices/error-demo") {
      const kind = url.searchParams.get("type") || "validation";
      const correlationId = randomUUID();
      if (kind === "not_found") {
        return sendJson(res, 404, { code: "RESOURCE_NOT_FOUND", message: "Requested record does not exist", correlationId });
      }
      if (kind === "internal") {
        // Demonstrates safe error boundary: internal stack trace stays server-side
        return sendJson(res, 500, { code: "INTERNAL_ERROR", message: "An unexpected error occurred. Quote the correlationId if contacting support.", correlationId });
      }
      return sendJson(res, 400, {
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        correlationId,
        details: [{ field: "email", issue: "must be a valid email address" }],
      });
    }

    // 01 - MovieSystemManagement Sandbox
    if (req.method === "GET" && p === "/movies") {
      const q = (url.searchParams.get("q") || "").toLowerCase();
      const sort = url.searchParams.get("sort") || "rating";
      let list = movies.filter((m) => !q || m.title.toLowerCase().includes(q) || m.description.toLowerCase().includes(q));
      if (sort === "rating") list = [...list].sort((a, b) => b.averageRating - a.averageRating);
      return sendJson(res, 200, { movies: list });
    }
    if (req.method === "POST" && p === "/movies") {
      try {
        const body = await readJsonBody(req);
        if (!body.title || !String(body.title).trim()) {
          return sendJson(res, 400, { code: "VALIDATION_ERROR", message: "title is required", correlationId: randomUUID() });
        }
        if (movies.length >= MAX_SANDBOX_RECORDS) movies.shift();
        const movie = {
          id: nextMovieId++,
          title: String(body.title).trim(),
          description: String(body.description || "Added via live showcase").trim(),
          types: Array.isArray(body.types) && body.types.length ? body.types : ["Drama"],
          averageRating: 0,
          reviews: [],
        };
        movies.push(movie);
        return sendJson(res, 201, { movie });
      } catch {
        return sendJson(res, 400, { code: "INVALID_JSON", message: "Invalid JSON body", correlationId: randomUUID() });
      }
    }
    const reviewMatch = p.match(/^\/movies\/(\d+)\/reviews$/);
    if (req.method === "POST" && reviewMatch) {
      const id = Number(reviewMatch[1]);
      const movie = movies.find((m) => m.id === id);
      if (!movie) return sendJson(res, 404, { code: "NOT_FOUND", message: "movie not found", correlationId: randomUUID() });
      try {
        const body = await readJsonBody(req);
        const rating = Number(body.rating);
        if (!body.content || !Number.isFinite(rating) || rating < 1 || rating > 5) {
          return sendJson(res, 400, { code: "VALIDATION_ERROR", message: "content and rating (1-5) are required", correlationId: randomUUID() });
        }
        movie.reviews.push({ id: movie.reviews.length + 1, content: String(body.content).trim(), rating });
        const sum = movie.reviews.reduce((acc, r) => acc + r.rating, 0);
        movie.averageRating = Number((sum / movie.reviews.length).toFixed(2));
        return sendJson(res, 201, { movie });
      } catch {
        return sendJson(res, 400, { code: "INVALID_JSON", message: "Invalid JSON body", correlationId: randomUUID() });
      }
    }

    // 05 - ProductManageWithPostgres shape (also powers React ProductManagementApp)
    if (p === "/api/products") {
      if (req.method === "GET") return sendJson(res, 200, { success: true, data: products });
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          if (!body.name || body.price === undefined) {
            return sendJson(res, 400, { success: false, message: "name and price are required" });
          }
          if (products.length >= MAX_SANDBOX_RECORDS) products.shift();
          const item = {
            id: nextProductId++,
            name: String(body.name).trim(),
            price: Number(body.price) || 0,
            image: String(body.image || "https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=640&q=80"),
          };
          products.push(item);
          return sendJson(res, 201, { success: true, data: item });
        } catch {
          return sendJson(res, 400, { success: false, message: "Invalid JSON" });
        }
      }
    }
    const prodMatch = p.match(/^\/api\/products\/(\d+)$/);
    if (prodMatch) {
      const id = Number(prodMatch[1]);
      const idx = products.findIndex((item) => item.id === id);
      if (idx === -1) return sendJson(res, 404, { success: false, message: "Product not found" });
      if (req.method === "GET") return sendJson(res, 200, { success: true, data: products[idx] });
      if (req.method === "PUT") {
        try {
          const body = await readJsonBody(req);
          products[idx] = {
            ...products[idx],
            name: body.name !== undefined ? String(body.name) : products[idx].name,
            price: body.price !== undefined ? Number(body.price) : products[idx].price,
            image: body.image !== undefined ? String(body.image) : products[idx].image,
          };
          return sendJson(res, 200, { success: true, data: products[idx] });
        } catch {
          return sendJson(res, 400, { success: false, message: "Invalid JSON" });
        }
      }
      if (req.method === "DELETE") {
        products.splice(idx, 1);
        return sendJson(res, 200, { success: true, message: "Product deleted" });
      }
    }

    // 02 - CMSWithMongo & React CMS/ImageUpload showcase compatibility (/api/v1/*)
    if (p === "/api/v1/login" && req.method === "POST") {
      const body = await readJsonBody(req).catch(() => ({}));
      return sendJson(res, 200, {
        success: true,
        data: { access_token: "showcase-jwt-demo-token", user: { _id: "usr-demo", email: body.email || "demo@allenxie.dev", name: "Demo User" } },
      });
    }
    if (p === "/api/v1/register" && req.method === "POST") {
      const body = await readJsonBody(req).catch(() => ({}));
      return sendJson(res, 201, {
        success: true,
        data: { _id: "usr-" + Date.now(), email: body.email || "new@allenxie.dev", name: body.name || "New User" },
      });
    }
    if (p === "/api/v1/articles") {
      if (req.method === "GET") return sendJson(res, 200, { success: true, data: cmsArticles });
      if (req.method === "POST") {
        const body = await readJsonBody(req).catch(() => ({}));
        if (cmsArticles.length >= MAX_SANDBOX_RECORDS) cmsArticles.shift();
        const art = { _id: "art-" + Date.now(), title: body.title || "Untitled", content: body.content || "", status: "published", author: "Demo User" };
        cmsArticles.push(art);
        return sendJson(res, 201, { success: true, data: art });
      }
    }
    if (p === "/api/v1/upload" && req.method === "POST") {
      return sendJson(res, 200, {
        success: true,
        url: "/showcase-mock-upload.png",
        message: "Demo upload accepted by showcase gateway",
      });
    }

    return sendJson(res, 404, {
      code: "ROUTE_NOT_FOUND",
      message: `Route ${req.method} ${p} not found`,
      correlationId: randomUUID(),
    });
  });

  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  const server = createShowcaseServer();
  server.listen(port, "0.0.0.0", () => {
    console.log(`NodeJS Showcase Gateway listening on http://0.0.0.0:${port}`);
  });
}
