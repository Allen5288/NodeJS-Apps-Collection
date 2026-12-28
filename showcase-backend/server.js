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
import { createServer as createQuoteServer } from "../10 - QuoteApi/src/server.js";
import { Store as QuoteStore } from "../10 - QuoteApi/src/store.js";
import { createServer as createHireServer } from "../11 - HireApi/src/server.js";
import { Store as HireStore } from "../11 - HireApi/src/store.js";
// PetBoardingApi keeps its HTTP layer in app.js (server.js
// is the standalone entrypoint that listens), so the
// gateway mounts createApp directly.
import { createApp as createPetBoardingServer } from "../12 - PetBoardingApi/src/app.js";
import { BookingStore as PetBoardingStore } from "../12 - PetBoardingApi/src/store.js";
// FoodTruckApi has the same shape: HTTP layer in app.js,
// server.js is the standalone entrypoint that listens.
import { createApp as createFoodTruckServer } from "../13 - FoodTruckApi/src/app.js";
import { OrderStore as FoodTruckStore } from "../13 - FoodTruckApi/src/store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_KEY = process.env.SHOWCASE_API_KEY || "showcase-demo-key";
const MAX_SANDBOX_RECORDS = 50;
const MAX_REVIEWS_PER_MOVIE = 25;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_IP_BUCKETS = 2000;
const DEFAULT_PRODUCT_IMAGE =
  "https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=640&q=80";

function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS || "https://allen5288.github.io";
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function getClientIp(req) {
  const rawXff = req.headers["x-forwarded-for"];
  const xff = Array.isArray(rawXff) ? rawXff.join(",") : String(rawXff || "");
  if (xff.trim()) {
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      // Google Front End appends the real external client IP last.
      return parts[parts.length - 1];
    }
  }
  return req.socket?.remoteAddress || "local";
}

function isSafeImageUrl(raw) {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function clampStr(val, maxLen) {
  return String(val || "")
    .trim()
    .slice(0, maxLen);
}

function applyCors(req, res) {
  const allowed = getAllowedOrigins();
  const origin = req.headers.origin || "";
  let originAllowed = Boolean(origin && allowed.includes(origin));
  if (!originAllowed && origin) {
    try {
      const parsed = new URL(origin);
      originAllowed =
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
    } catch {
      originAllowed = false;
    }
  }
  if (originAllowed) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-api-key");
  res.setHeader("Access-Control-Max-Age", "3600");
  res.setHeader("Vary", "Origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cache-Control", "no-store");
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let bytes = 0;
    let aborted = false;
    req.on("data", (chunk) => {
      if (aborted) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_BODY_BYTES) {
        aborted = true;
        req.destroy();
        reject(new Error("payload-too-large"));
        return;
      }
      raw += chunk;
    });
    req.on("end", () => {
      if (aborted) return;
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid-json"));
      }
    });
    req.on("error", (err) => {
      if (!aborted) reject(err);
    });
  });
}

function seedSubStores(dataRoot) {
  const bookingDir = path.join(dataRoot, "booking");
  const inventoryFile = path.join(dataRoot, "inventory.json");
  const tasksFile = path.join(dataRoot, "tasks.json");
  const quotesFile = path.join(dataRoot, "quotes.json");
  const hireFile = path.join(dataRoot, "hire-bookings.json");
  const petBoardingFile = path.join(dataRoot, "pet-bookings.json");
  const foodTruckFile = path.join(dataRoot, "food-truck-orders.json");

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

  const quoteStore = new QuoteStore(quotesFile);
  if (quoteStore.quotes.length === 0) {
    const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    quoteStore.add({
      customerName: "Smith",
      jobDescription: "Fix leaking kitchen tap",
      lineItems: [
        { description: "Tap washer", qty: 2, unitPriceCents: 2500 },
        { description: "Labour (1h)", qty: 1, unitPriceCents: 12000 },
      ],
      expiryDate: inDays(10),
    });
    const accepted = quoteStore.add({
      customerName: "Jones",
      jobDescription: "Replace hot water system",
      lineItems: [{ description: "250L electric system + install", qty: 1, unitPriceCents: 185000 }],
      expiryDate: inDays(20),
    });
    quoteStore.updateStatus(accepted.id, "accepted");
    quoteStore.add({
      customerName: "Brown",
      jobDescription: "Clear blocked stormwater drain",
      lineItems: [{ description: "Jet blast + camera inspection", qty: 1, unitPriceCents: 45000 }],
      expiryDate: inDays(5),
    });
  }

  const hireStore = new HireStore(hireFile);
  if (hireStore.bookings.length === 0) {
    const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    hireStore.add({
      customerName: "Patel Constructions",
      equipmentName: "Concrete mixer 3.5cu ft",
      quantity: 2,
      startDate: inDays(1),
      endDate: inDays(3),
      dailyRateCents: 4500,
      depositCents: 20000,
    });
    hireStore.add({
      customerName: "Nguyen Builders",
      equipmentName: "Plate compactor",
      quantity: 1,
      startDate: inDays(0),
      endDate: inDays(2),
      dailyRateCents: 6000,
      depositCents: 25000,
    });
    hireStore.add({
      customerName: "Smith Renovations",
      equipmentName: "Extension ladder 6m",
      quantity: 1,
      startDate: inDays(5),
      endDate: inDays(6),
      dailyRateCents: 2500,
      depositCents: 10000,
    });
  }

  const petBoardingStore = new PetBoardingStore(petBoardingFile);
  if (petBoardingStore.bookings.length === 0) {
    // Seed dates are computed relative to now, never
    // hardcoded: a fixed future check-in becomes a past
    // one as the calendar moves. At least a day ahead, so
    // the stay is never in the past in Sydney time either.
    const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const seedStay = (fields) => {
      const nights = fields.nights;
      const staySubtotalCents = fields.nightlyRateCents * nights;
      const gstCents = Math.round(staySubtotalCents * 0.1);
      petBoardingStore.insert({
        ownerPhone: null,
        ownerEmail: null,
        breed: null,
        ...fields,
        staySubtotalCents,
        gstCents,
        totalCents: staySubtotalCents + gstCents,
        status: "booked",
        care: null,
        createdAt: new Date().toISOString(),
      });
    };
    seedStay({
      ownerName: "Sarah Nguyen",
      ownerEmail: "sarah@example.com",
      petName: "Biscuit",
      petType: "dog",
      breed: "Cavoodle",
      checkInDate: inDays(1),
      checkOutDate: inDays(4),
      nightlyRateCents: 6500,
      nights: 3,
    });
    seedStay({
      ownerName: "James Patel",
      ownerPhone: "0412 345 678",
      petName: "Miso",
      petType: "cat",
      checkInDate: inDays(2),
      checkOutDate: inDays(4),
      nightlyRateCents: 4500,
      nights: 2,
    });
    seedStay({
      ownerName: "Emma Brown",
      ownerEmail: "emma@example.com",
      petName: "Coco",
      petType: "dog",
      breed: "Border Collie",
      checkInDate: inDays(5),
      checkOutDate: inDays(9),
      nightlyRateCents: 6500,
      nights: 4,
    });
  }

  const foodTruckStore = new FoodTruckStore(foodTruckFile);
  if (foodTruckStore.orders.length === 0) {
    // Seed orders are stamped relative to startup, never with
    // a hardcoded date: the book is one day's trading, so the
    // seeds are always "today" whenever the gateway starts.
    // Totals follow the case's own rule — GST-inclusive cents,
    // GST is one eleventh of the total, rounded — so the
    // summary and CSV agree with the seeded orders.
    const seedOrder = (customerName, status, minutesAgo, lines) => {
      const placedAtMs = Date.now() - minutesAgo * 60 * 1000;
      const placedAt = new Date(placedAtMs).toISOString();
      const items = lines.map((line) => ({
        ...line,
        lineTotalCents: line.unitPriceCents * line.qty,
      }));
      const totalCents = items.reduce((sum, line) => sum + line.lineTotalCents, 0);
      const gstCents = Math.round(totalCents / 11);
      const prepMinutes = items.reduce(
        (sum, line) => sum + line.prepMinutes * line.qty,
        0,
      );
      foodTruckStore.insert({
        customerName,
        notes: null,
        items,
        itemCount: items.reduce((sum, line) => sum + line.qty, 0),
        totalCents,
        gstCents,
        subtotalExGstCents: totalCents - gstCents,
        status,
        statusHistory: [{ status: "queued", at: placedAt }],
        cancelReason: null,
        preparingAt: status === "queued" ? null : placedAt,
        readyAt: status === "collected" ? placedAt : null,
        collectedAt: status === "collected" ? placedAt : null,
        cancelledAt: null,
        prepMinutes,
        estimatedPrepMinutes: prepMinutes,
        placedAt,
        updatedAt: placedAt,
        estimatedReadyAt: new Date(placedAtMs + prepMinutes * 60 * 1000).toISOString(),
      });
    };
    seedOrder("Mia Chen", "collected", 35, [
      { itemId: "smashed-burger", name: "Smashed Burger", qty: 1, unitPriceCents: 1890, prepMinutes: 8 },
      { itemId: "lemonade", name: "Lemonade", qty: 1, unitPriceCents: 600, prepMinutes: 1 },
    ]);
    seedOrder("Jack Patel", "preparing", 12, [
      { itemId: "chicken-burger", name: "Chicken Burger", qty: 2, unitPriceCents: 1750, prepMinutes: 7 },
      { itemId: "fries", name: "Fries", qty: 1, unitPriceCents: 800, prepMinutes: 4 },
    ]);
    seedOrder("Sofia Nguyen", "queued", 4, [
      { itemId: "halloumi-burger", name: "Halloumi Burger", qty: 1, unitPriceCents: 1650, prepMinutes: 6 },
      { itemId: "brownie", name: "Brownie", qty: 2, unitPriceCents: 650, prepMinutes: 1 },
    ]);
  }

  return { bookingDir, inventoryStore, taskStore, quoteStore, hireStore, petBoardingStore, foodTruckStore };
}

export function createShowcaseServer(options = {}) {
  const dataRoot = options.dataRoot || process.env.SHOWCASE_DATA_DIR || "/tmp/nodejs-showcase-data";
  const rateLimitMax = options.rateLimitMax ?? Number(process.env.RATE_LIMIT_MAX || 60);
  const writeRateLimitMax = options.writeRateLimitMax ?? Number(process.env.WRITE_RATE_LIMIT_MAX || 20);
  const globalRateLimitMax = options.globalRateLimitMax ?? Number(process.env.GLOBAL_RATE_LIMIT_MAX || 240);

  // Set BOOKING_API_KEY only if provided or use showcase key for BookingApi auth checks
  if (!process.env.BOOKING_API_KEY && options.bookingApiKey !== false) {
    process.env.BOOKING_API_KEY = DEMO_KEY;
  }

  const { bookingDir, inventoryStore, taskStore, quoteStore, hireStore, petBoardingStore, foodTruckStore } = seedSubStores(dataRoot);
  const bookingServer = createBookingServer({ port: 0, host: "127.0.0.1", apiKeyConfigured: true, dataDir: bookingDir });
  const inventoryServer = createInventoryServer(inventoryStore, { apiKey: DEMO_KEY });
  const taskServer = createTaskServer(taskStore, { apiKey: DEMO_KEY });
  const quoteServer = createQuoteServer(quoteStore, { apiKey: DEMO_KEY });
  const hireServer = createHireServer(hireStore, { apiKey: DEMO_KEY });
  const petBoardingServer = createPetBoardingServer({ store: petBoardingStore, apiKey: DEMO_KEY });
  const foodTruckServer = createFoodTruckServer({ store: foodTruckStore, apiKey: DEMO_KEY });

  let bookingCreates = 0;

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

  // Bounded sliding-window rate limiters (global, per-IP, per-IP write)
  const rateBuckets = new Map();
  const writeBuckets = new Map();
  let globalHits = [];

  function checkBucket(map, key, maxHits, now, windowMs) {
    let entry = map.get(key);
    if (!entry) {
      if (map.size >= MAX_IP_BUCKETS) {
        const oldestKey = map.keys().next().value;
        map.delete(oldestKey);
      }
      entry = [];
    } else {
      entry = entry.filter((t) => now - t < windowMs);
    }
    if (entry.length >= maxHits) {
      map.set(key, entry);
      return false;
    }
    entry.push(now);
    map.set(key, entry);
    return true;
  }

  function checkRateLimit(ip, isWrite) {
    const now = Date.now();
    const windowMs = 60_000;
    globalHits = globalHits.filter((t) => now - t < windowMs);
    if (globalHits.length >= globalRateLimitMax) return false;
    if (!checkBucket(rateBuckets, ip, rateLimitMax, now, windowMs)) return false;
    if (isWrite && !checkBucket(writeBuckets, ip, writeRateLimitMax, now, windowMs)) return false;
    globalHits.push(now);
    return true;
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

    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      return sendJson(res, 400, { code: "BAD_REQUEST", message: "Malformed request URL" });
    }
    const p = url.pathname;

    // Gateway meta & health (exempt from rate limits for Cloud Run probes)
    if (req.method === "GET" && (p === "/health" || p === "/")) {
      return sendJson(res, 200, {
        status: "ok",
        service: "nodejs-apps-showcase",
        region: process.env.K_SERVICE ? "us-central1" : "local",
        revision: process.env.K_REVISION || "dev",
        mounted: ["/booking/*", "/inventory/*", "/tasks/*", "/quotes/*", "/hire/*", "/pet-boarding/*", "/food-truck/*", "/movies", "/api/products", "/api/v1/*", "/best-practices/error-demo"],
      });
    }

    const isWrite = req.method === "POST" || req.method === "PUT" || req.method === "PATCH" || req.method === "DELETE";
    const ip = getClientIp(req);
    if (!checkRateLimit(ip, isWrite)) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, {
        code: "RATE_LIMITED",
        message: "Too many requests — please wait before retrying.",
        correlationId: randomUUID(),
      });
    }

    if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
      const contentLen = Number(req.headers["content-length"] || 0);
      if (Number.isFinite(contentLen) && contentLen > MAX_BODY_BYTES) {
        req.resume();
        return sendJson(res, 413, {
          code: "PAYLOAD_TOO_LARGE",
          message: "Request body exceeds 32 KB showcase limit",
          correlationId: randomUUID(),
        });
      }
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

    // Mount real 07 - BookingApi, 08 - InventoryApi, 09 - TaskApi, 10 - QuoteApi, 11 - HireApi, 12 - PetBoardingApi, 13 - FoodTruckApi
    if (p === "/booking" || p.startsWith("/booking/")) {
      const subPath = p.slice("/booking".length) || "/";
      if (req.method === "POST" && subPath === "/bookings") {
        if (bookingCreates >= MAX_SANDBOX_RECORDS) {
          return sendJson(res, 429, {
            code: "SANDBOX_CAPACITY_REACHED",
            message: "Booking sandbox capacity reached (50 records)",
            correlationId: randomUUID(),
          });
        }
        res.on("finish", () => {
          if (res.statusCode === 201) bookingCreates += 1;
        });
      } else if (req.method === "DELETE" && subPath.startsWith("/bookings/")) {
        res.on("finish", () => {
          if (res.statusCode === 200 && bookingCreates > 0) bookingCreates -= 1;
        });
      }
      return forwardToSubServer(bookingServer, "/booking", req, res, url);
    }

    if (p === "/inventory" || p.startsWith("/inventory/")) {
      const subPath = p.slice("/inventory".length) || "/";
      // SSRF guard: never allow registering arbitrary outbound webhook URLs in public showcase
      if ((subPath === "/webhooks" || subPath.startsWith("/webhooks/")) && req.method !== "GET") {
        return sendJson(res, 403, {
          code: "SHOWCASE_DISABLED",
          message: "Outbound webhook registration is disabled in the public showcase to prevent SSRF. Run 08 - InventoryApi locally to test webhooks.",
          correlationId: randomUUID(),
        });
      }
      if (req.method === "POST" && subPath === "/items" && inventoryStore.items.length >= MAX_SANDBOX_RECORDS) {
        return sendJson(res, 429, {
          code: "SANDBOX_CAPACITY_REACHED",
          message: "Inventory sandbox capacity reached (50 records)",
          correlationId: randomUUID(),
        });
      }
      if (isWrite) {
        res.on("finish", () => {
          if (inventoryStore.changes.length > 100 && !inventoryStore.corrupt) {
            inventoryStore.changes.splice(0, inventoryStore.changes.length - 100);
            try {
              inventoryStore.save();
            } catch {}
          }
        });
      }
      return forwardToSubServer(inventoryServer, "/inventory", req, res, url);
    }

    if (p === "/tasks" || p.startsWith("/tasks/")) {
      const subPath = p.slice("/tasks".length) || "/";
      if (req.method === "POST" && subPath === "/tasks" && taskStore.tasks.length >= MAX_SANDBOX_RECORDS) {
        return sendJson(res, 429, {
          code: "SANDBOX_CAPACITY_REACHED",
          message: "Task sandbox capacity reached (50 records)",
          correlationId: randomUUID(),
        });
      }
      return forwardToSubServer(taskServer, "/tasks", req, res, url);
    }

    if (p === "/quotes" || p.startsWith("/quotes/")) {
      const subPath = p.slice("/quotes".length) || "/";
      if (req.method === "POST" && subPath === "/quotes" && quoteStore.quotes.length >= MAX_SANDBOX_RECORDS) {
        return sendJson(res, 429, {
          code: "SANDBOX_CAPACITY_REACHED",
          message: "Quote sandbox capacity reached (50 records)",
          correlationId: randomUUID(),
        });
      }
      return forwardToSubServer(quoteServer, "/quotes", req, res, url);
    }

    if (p === "/hire" || p.startsWith("/hire/")) {
      const subPath = p.slice("/hire".length) || "/";
      if (req.method === "POST" && subPath === "/hire-bookings" && hireStore.bookings.length >= MAX_SANDBOX_RECORDS) {
        return sendJson(res, 429, {
          code: "SANDBOX_CAPACITY_REACHED",
          message: "Hire sandbox capacity reached (50 records)",
          correlationId: randomUUID(),
        });
      }
      return forwardToSubServer(hireServer, "/hire", req, res, url);
    }

    if (p === "/pet-boarding" || p.startsWith("/pet-boarding/")) {
      const subPath = p.slice("/pet-boarding".length) || "/";
      if (req.method === "POST" && subPath === "/pet-bookings" && petBoardingStore.bookings.length >= MAX_SANDBOX_RECORDS) {
        return sendJson(res, 429, {
          code: "SANDBOX_CAPACITY_REACHED",
          message: "Pet boarding sandbox capacity reached (50 records)",
          correlationId: randomUUID(),
        });
      }
      return forwardToSubServer(petBoardingServer, "/pet-boarding", req, res, url);
    }


    if (p === "/food-truck" || p.startsWith("/food-truck/")) {
      const subPath = p.slice("/food-truck".length) || "/";
      if (req.method === "POST" && subPath === "/orders" && foodTruckStore.orders.length >= MAX_SANDBOX_RECORDS) {
        return sendJson(res, 429, {
          code: "SANDBOX_CAPACITY_REACHED",
          message: "Food truck sandbox capacity reached (50 records)",
          correlationId: randomUUID(),
        });
      }
      return forwardToSubServer(foodTruckServer, "/food-truck", req, res, url);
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
        const title = clampStr(body.title, 120);
        if (!title) {
          return sendJson(res, 400, { code: "VALIDATION_ERROR", message: "title is required", correlationId: randomUUID() });
        }
        if (movies.length >= MAX_SANDBOX_RECORDS) movies.shift();
        const types = Array.isArray(body.types) && body.types.length
          ? body.types.slice(0, 5).map((t) => clampStr(t, 40)).filter(Boolean)
          : ["Drama"];
        const movie = {
          id: nextMovieId++,
          title,
          description: clampStr(body.description || "Added via live showcase", 500),
          types: types.length ? types : ["Drama"],
          averageRating: 0,
          reviews: [],
        };
        movies.push(movie);
        return sendJson(res, 201, { movie });
      } catch (err) {
        if (err.message === "payload-too-large") {
          return sendJson(res, 413, { code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds 32 KB showcase limit", correlationId: randomUUID() });
        }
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
        const content = clampStr(body.content, 500);
        if (!content || !Number.isFinite(rating) || rating < 1 || rating > 5) {
          return sendJson(res, 400, { code: "VALIDATION_ERROR", message: "content and rating (1-5) are required", correlationId: randomUUID() });
        }
        if (movie.reviews.length >= MAX_REVIEWS_PER_MOVIE) movie.reviews.shift();
        movie.reviews.push({ id: movie.reviews.length + 1, content, rating });
        const sum = movie.reviews.reduce((acc, r) => acc + r.rating, 0);
        movie.averageRating = Number((sum / movie.reviews.length).toFixed(2));
        return sendJson(res, 201, { movie });
      } catch (err) {
        if (err.message === "payload-too-large") {
          return sendJson(res, 413, { code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds 32 KB showcase limit", correlationId: randomUUID() });
        }
        return sendJson(res, 400, { code: "INVALID_JSON", message: "Invalid JSON body", correlationId: randomUUID() });
      }
    }

    // 05 - ProductManageWithPostgres shape (also powers React ProductManagementApp)
    if (p === "/api/products") {
      if (req.method === "GET") return sendJson(res, 200, { success: true, data: products });
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          const name = clampStr(body.name, 120);
          if (!name || body.price === undefined) {
            return sendJson(res, 400, { success: false, message: "name and price are required" });
          }
          let image = DEFAULT_PRODUCT_IMAGE;
          if (body.image !== undefined && String(body.image).trim() !== "") {
            if (!isSafeImageUrl(String(body.image))) {
              return sendJson(res, 400, { success: false, message: "image must be a valid https:// URL (<= 500 chars)" });
            }
            image = String(body.image).trim();
          }
          if (products.length >= MAX_SANDBOX_RECORDS) products.shift();
          const item = {
            id: nextProductId++,
            name,
            price: Number(body.price) || 0,
            image,
          };
          products.push(item);
          return sendJson(res, 201, { success: true, data: item });
        } catch (err) {
          if (err.message === "payload-too-large") {
            return sendJson(res, 413, { success: false, message: "Request body exceeds 32 KB showcase limit" });
          }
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
          let nextImage = products[idx].image;
          if (body.image !== undefined && String(body.image).trim() !== "") {
            if (!isSafeImageUrl(String(body.image))) {
              return sendJson(res, 400, { success: false, message: "image must be a valid https:// URL (<= 500 chars)" });
            }
            nextImage = String(body.image).trim();
          }
          products[idx] = {
            ...products[idx],
            name: body.name !== undefined ? clampStr(body.name, 120) : products[idx].name,
            price: body.price !== undefined ? Number(body.price) : products[idx].price,
            image: nextImage,
          };
          return sendJson(res, 200, { success: true, data: products[idx] });
        } catch (err) {
          if (err.message === "payload-too-large") {
            return sendJson(res, 413, { success: false, message: "Request body exceeds 32 KB showcase limit" });
          }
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
      try {
        const body = await readJsonBody(req);
        return sendJson(res, 200, {
          success: true,
          data: { access_token: "showcase-jwt-demo-token", user: { _id: "usr-demo", email: clampStr(body.email || "demo@allenxie.dev", 120), name: "Demo User" } },
        });
      } catch (err) {
        if (err.message === "payload-too-large") {
          return sendJson(res, 413, { success: false, message: "Request body exceeds 32 KB showcase limit" });
        }
        return sendJson(res, 400, { success: false, message: "Invalid JSON" });
      }
    }
    if (p === "/api/v1/register" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        return sendJson(res, 201, {
          success: true,
          data: { _id: "usr-" + Date.now(), email: clampStr(body.email || "new@allenxie.dev", 120), name: clampStr(body.name || "New User", 120) },
        });
      } catch (err) {
        if (err.message === "payload-too-large") {
          return sendJson(res, 413, { success: false, message: "Request body exceeds 32 KB showcase limit" });
        }
        return sendJson(res, 400, { success: false, message: "Invalid JSON" });
      }
    }
    if (p === "/api/v1/articles") {
      if (req.method === "GET") return sendJson(res, 200, { success: true, data: cmsArticles });
      if (req.method === "POST") {
        try {
          const body = await readJsonBody(req);
          if (cmsArticles.length >= MAX_SANDBOX_RECORDS) cmsArticles.shift();
          const art = { _id: "art-" + Date.now(), title: clampStr(body.title || "Untitled", 120), content: clampStr(body.content || "", 500), status: "published", author: "Demo User" };
          cmsArticles.push(art);
          return sendJson(res, 201, { success: true, data: art });
        } catch (err) {
          if (err.message === "payload-too-large") {
            return sendJson(res, 413, { success: false, message: "Request body exceeds 32 KB showcase limit" });
          }
          return sendJson(res, 400, { success: false, message: "Invalid JSON" });
        }
      }
    }
    if (p === "/api/v1/upload" && req.method === "POST") {
      req.resume();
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

  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 5_000;

  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  const server = createShowcaseServer();
  server.listen(port, "0.0.0.0", () => {
    console.log(`NodeJS Showcase Gateway listening on http://0.0.0.0:${port}`);
  });
  const shutdown = (sig) => {
    console.log(`Received ${sig}, shutting down gracefully...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
