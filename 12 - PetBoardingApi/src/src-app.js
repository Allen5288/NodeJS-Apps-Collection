import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { capacityFor, DEFAULT_CAPACITY_PER_NIGHT } from "./capacity.js";
import { bookingsToCsv } from "./csv.js";
import { careSheetFor, careUpdateGuard, validateCareInput } from "./care.js";
import { filterBookings, frontDeskSummary, parseListFilters } from "./frontdesk.js";
import { cancel, checkIn, checkOut } from "./lifecycle.js";
import { computeStay } from "./pricing.js";
import { FixedWindowRateLimiter, rateLimiterFromEnv } from "./rateLimit.js";
import { BookingStore } from "./store.js";
import {
  MAX_NIGHTS,
  nightsBetween,
  parseDate,
  validateBookingInput,
} from "./validate.js";

const MAX_BODY_BYTES = 64 * 1024;

function todayInSydney() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, status, code, message, details, headers = {}) {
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

function sendCsv(res, csv) {
  res.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="pet-bookings.csv"',
    "Content-Length": Buffer.byteLength(csv),
  });
  res.end(csv);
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

// Soonest check-in first: today's arrivals sit at the top of the
// book without re-sorting. Id breaks ties in booking order.
function byCheckIn(a, b) {
  return a.checkInDate.localeCompare(b.checkInDate) || a.id - b.id;
}

export function createApp({
  store = new BookingStore(),
  apiKey = process.env.PET_BOARDING_API_KEY || "dev-key-change-me",
  capacityPerNight = DEFAULT_CAPACITY_PER_NIGHT,
  today = todayInSydney,
  rateLimit,
  now = Date.now,
} = {}) {
  const todayValue = () => (typeof today === "function" ? today() : today);
  // Write rate limiting is injectable the same way the key
  // is: tests pass a small { max, windowMs } (or a ready
  // limiter) and a `now` clock, pass `false` to disable it,
  // and production leaves it unset so the environment
  // decides (src/rateLimit.js). The earlier suites make far
  // fewer than the default 60 writes a minute, so they run
  // unchanged.
  const rateLimiter =
    rateLimit === false
      ? null
      : rateLimit instanceof FixedWindowRateLimiter
        ? rateLimit
        : rateLimit
          ? new FixedWindowRateLimiter(rateLimit)
          : rateLimiterFromEnv();

  // Writes are rate-limited per client IP, checked before
  // auth: a write with a wrong key still costs a key check
  // (and, if it got through, a disk fsync), and limiting
  // only authorised writes would leave key guessing
  // unlimited. Every write attempt counts. Over the limit
  // is a 429 in the usual error shape, with Retry-After
  // (whole seconds until the window resets). The client
  // address is the socket address only — X-Forwarded-For
  // is not trusted, because any client can send it (see
  // src/rateLimit.js). Reads never call this.
  function checkWriteRateLimit(req, res) {
    if (!rateLimiter) return true;
    const result = rateLimiter.check(req.socket.remoteAddress || "unknown", now());
    if (result.allowed) return true;
    sendError(
      res,
      429,
      "RATE_LIMITED",
      `too many write requests — retry in ${result.retryAfterSeconds} second(s)`,
      undefined,
      { "Retry-After": String(result.retryAfterSeconds) },
    );
    return false;
  }

  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (path === "/health") {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        return sendJson(res, 200, { status: "ok" });
      }

      if (path === "/availability") {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        const checkInDate = url.searchParams.get("checkInDate");
        const checkOutDate = url.searchParams.get("checkOutDate");
        const checkIn = parseDate(checkInDate);
        const checkOut = parseDate(checkOutDate);
        if (checkIn === null || checkOut === null) {
          return sendError(
            res,
            400,
            "INVALID_QUERY",
            "checkInDate and checkOutDate must be real dates in YYYY-MM-DD format",
          );
        }
        const nights = nightsBetween(checkIn, checkOut);
        if (nights < 1 || nights > MAX_NIGHTS) {
          return sendError(
            res,
            400,
            "INVALID_QUERY",
            `checkOutDate must be after checkInDate, at most ${MAX_NIGHTS} nights`,
          );
        }
        return sendJson(
          res,
          200,
          capacityFor(store.all(), checkInDate, checkOutDate, capacityPerNight),
        );
      }

      if (path === "/pet-bookings") {
        if (req.method === "GET") {
          const { errors, value } = parseListFilters(url.searchParams);
          if (errors.length > 0) {
            return sendError(res, 400, "INVALID_QUERY",
              "list filters are not valid", errors);
          }
          const bookings = filterBookings(store.all(), value).sort(byCheckIn);
          return sendJson(res, 200, { bookings });
        }

        if (req.method === "POST") {
          if (!checkWriteRateLimit(req, res)) return;
          if (req.headers["x-api-key"] !== apiKey) {
            return sendError(res, 401, "UNAUTHORISED", "a valid x-api-key header is required");
          }
          const input = await readJsonBody(req);
          const { errors, value } = validateBookingInput(input, todayValue());
          if (errors.length > 0) {
            return sendError(res, 422, "VALIDATION_FAILED", "booking is not valid", errors);
          }
          const capacity = capacityFor(
            store.all(),
            value.checkInDate,
            value.checkOutDate,
            capacityPerNight,
          );
          if (capacity.available < 1) {
            return sendError(
              res,
              409,
              "NO_CAPACITY",
              `no kennel free on ${capacity.tightestNight}: ` +
                `${capacity.peakBooked} of ${capacity.capacityPerNight} places booked`,
              capacity,
            );
          }
          const pricing = computeStay(value.nightlyRateCents, value.nights);
          const booking = store.insert({
            ...value,
            ...pricing,
            status: "booked",
            care: null,
            createdAt: new Date().toISOString(),
          });
          return sendJson(res, 201, booking);
        }

        return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET or POST");
      }

      // The day's care sheet: one checklist per pet in the
      // building, tasks in time order. Reading stays public like
      // the rest of the book — it is pinned up where staff work.
      if (path === "/care-sheet") {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        const date = url.searchParams.get("date") ?? todayValue();
        if (parseDate(date) === null) {
          return sendError(
            res,
            400,
            "INVALID_QUERY",
            "date must be a real date in YYYY-MM-DD format",
          );
        }
        return sendJson(res, 200, careSheetFor(store.all(), date, todayValue()));
      }

      // The morning front-desk summary: arrivals, collections,
      // overdue pets either way, tonight's occupancy and the
      // next 7 nights. Public read, like the rest of the book.
      if (path === "/summary") {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        const date = url.searchParams.get("date") ?? todayValue();
        if (parseDate(date) === null) {
          return sendError(
            res,
            400,
            "INVALID_QUERY",
            "date must be a real date in YYYY-MM-DD format",
          );
        }
        return sendJson(res, 200,
          frontDeskSummary(store.all(), date, capacityPerNight));
      }

      // The boarding book as a CSV file for the accountant:
      // the same filters, the same 400s and the same order
      // as the list, amounts in integer cents as stored, so
      // the file can never disagree with the book the front
      // desk saw. A public read like the list it exports.
      if (path === "/export.csv") {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        const { errors, value } = parseListFilters(url.searchParams);
        if (errors.length > 0) {
          return sendError(res, 400, "INVALID_QUERY",
            "list filters are not valid", errors);
        }
        const bookings = filterBookings(store.all(), value).sort(byCheckIn);
        return sendCsv(res, bookingsToCsv(bookings));
      }

      const bookingMatch = /^\/pet-bookings\/(\d+)$/.exec(path);
      if (bookingMatch) {
        if (req.method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use GET");
        const booking = store.get(Number(bookingMatch[1]));
        if (!booking) return sendError(res, 404, "NOT_FOUND", "booking not found");
        return sendJson(res, 200, booking);
      }

      // Replace the whole care profile (feeding, medication,
      // allergies, notes, vet). Recorded before arrival or
      // changed mid-stay; a cancelled or collected stay is
      // history and refuses the edit with 409.
      const careMatch = /^\/pet-bookings\/(\d+)\/care$/.exec(path);
      if (careMatch) {
        if (req.method !== "PUT") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use PUT");
        if (!checkWriteRateLimit(req, res)) return;
        if (req.headers["x-api-key"] !== apiKey) {
          return sendError(res, 401, "UNAUTHORISED", "a valid x-api-key header is required");
        }
        const booking = store.get(Number(careMatch[1]));
        if (!booking) return sendError(res, 404, "NOT_FOUND", "booking not found");
        const blocked = careUpdateGuard(booking);
        if (blocked) {
          return sendError(res, blocked.status, blocked.code, blocked.error,
            { status: booking.status, action: "care" });
        }
        const input = await readJsonBody(req);
        const { errors, value } = validateCareInput(input);
        if (errors.length > 0) {
          return sendError(res, 422, "VALIDATION_FAILED", "care details are not valid", errors);
        }
        return sendJson(res, 200, store.update(booking.id, { ...booking, care: value }));
      }

      const moveMatch = /^\/pet-bookings\/(\d+)\/(check-in|check-out|cancel)$/.exec(path);
      if (moveMatch) {
        if (req.method !== "POST") return sendError(res, 405, "METHOD_NOT_ALLOWED", "use POST");
        if (!checkWriteRateLimit(req, res)) return;
        if (req.headers["x-api-key"] !== apiKey) {
          return sendError(res, 401, "UNAUTHORISED", "a valid x-api-key header is required");
        }
        const booking = store.get(Number(moveMatch[1]));
        if (!booking) return sendError(res, 404, "NOT_FOUND", "booking not found");
        const input = await readJsonBody(req);
        if (input === null || typeof input !== "object" || Array.isArray(input)) {
          return sendError(res, 422, "VALIDATION_FAILED", "body must be a JSON object");
        }
        const action = moveMatch[2];
        const allowed = action === "cancel" ? ["date", "reason"] : ["date"];
        const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
        if (unknown.length > 0) {
          return sendError(res, 422, "VALIDATION_FAILED", "move is not valid",
            unknown.map((key) => `unknown field: ${key}`));
        }
        const move = { "check-in": checkIn, "check-out": checkOut, cancel }[action];
        const result = move(booking, { date: input.date, reason: input.reason, today: todayValue() });
        if (result.error) {
          return sendError(res, result.status, result.code, result.error,
            result.code === "INVALID_TRANSITION" ? { status: booking.status, action } : undefined);
        }
        return sendJson(res, 200, store.update(booking.id, result.booking));
      }

      return sendError(res, 404, "NOT_FOUND", "route not found");
    } catch (error) {
      if (error.status === 400) return sendError(res, 400, "INVALID_JSON", error.message);
      if (error.status === 413) return sendError(res, 413, "BODY_TOO_LARGE", error.message);
      return sendError(res, 500, "INTERNAL_ERROR", "something went wrong");
    }
  });
}
