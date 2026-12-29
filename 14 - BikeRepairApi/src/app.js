import { randomUUID } from "node:crypto";
import { ADD_ONS, SERVICES } from "./services.js";
import { priceJob } from "./pricing.js";
import { normaliseJobInput, validateJobInput } from "./validate.js";

const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(body);
}

function sendError(res, status, code, message, details) {
  const error = { code, message, correlationId: randomUUID() };
  if (details) error.details = details;
  sendJson(res, status, { error });
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return { error: "request body too large" };
    chunks.push(chunk);
  }
  if (chunks.length === 0) return { value: {} };
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { error: "request body must be valid JSON" };
  }
}

export function createApp({ store, now = () => new Date() }) {
  return async function handler(req, res) {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname;

    try {
      if (req.method === "GET" && path === "/health") {
        return sendJson(res, 200, { status: "ok" });
      }

      if (req.method === "GET" && path === "/services") {
        return sendJson(res, 200, { services: SERVICES, addOns: ADD_ONS });
      }

      if (req.method === "POST" && path === "/jobs") {
        const { value: body, error } = await readJsonBody(req);
        if (error) return sendError(res, 400, "BAD_REQUEST", error);

        const errors = validateJobInput(body);
        if (errors.length > 0) {
          return sendError(res, 422, "VALIDATION_FAILED", "job input is invalid", errors);
        }

        const input = normaliseJobInput(body);
        const priced = priceJob(input.serviceId, input.addOnIds);
        const createdAt = now().toISOString();
        const job = {
          id: randomUUID(),
          ...input,
          status: "received",
          lines: priced.lines,
          totalCents: priced.totalCents,
          gstCents: priced.gstCents,
          subtotalExGstCents: priced.subtotalExGstCents,
          depositCents: priced.depositCents,
          balanceCents: priced.balanceCents,
          benchMinutes: priced.benchMinutes,
          createdAt,
          updatedAt: createdAt,
        };
        await store.add(job);
        return sendJson(res, 201, { job });
      }

      if (req.method === "GET" && path === "/jobs") {
        const jobs = await store.list();
        jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return sendJson(res, 200, { jobs });
      }

      const jobMatch = path.match(/^\/jobs\/([^/]+)$/);
      if (req.method === "GET" && jobMatch) {
        const job = await store.get(decodeURIComponent(jobMatch[1]));
        if (!job) return sendError(res, 404, "NOT_FOUND", "job not found");
        return sendJson(res, 200, { job });
      }

      return sendError(res, 404, "NOT_FOUND", "route not found");
    } catch {
      return sendError(res, 500, "INTERNAL_ERROR", "unexpected error");
    }
  };
}
