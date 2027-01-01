import { randomUUID } from "node:crypto";
import { ADD_ONS, SERVICES } from "./services.js";
import { initialStock, PARTS } from "./parts.js";
import { priceJob, repriceWithExtraWork } from "./pricing.js";
import { allowedTransitions, canTransition, isKnownStatus, JOB_STATUSES } from "./status.js";
import {
  normaliseExtraWorkInput,
  normaliseJobInput,
  validateExtraWorkInput,
  validateJobInput,
} from "./validate.js";
import { jobsToCsv, summariseJobs } from "./report.js";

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

// Extra work can only be proposed or decided while the bike is
// still with the workshop and not yet ready for pickup.
const EXTRA_WORK_STATUSES = new Set(["received", "in-progress"]);

// Which requested parts the shelf cannot cover right now.
function shortages(parts, stock) {
  return parts
    .filter((part) => (stock[part.partId] ?? 0) < part.qty)
    .map((part) => ({
      partId: part.partId,
      requested: part.qty,
      available: stock[part.partId] ?? 0,
    }));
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

      if (req.method === "GET" && path === "/parts") {
        const stock = await store.getStock(initialStock());
        const parts = PARTS.map((part) => ({
          id: part.id,
          name: part.name,
          priceCents: part.priceCents,
          stock: stock[part.id] ?? 0,
        }));
        return sendJson(res, 200, { parts });
      }

      if (req.method === "GET" && path === "/summary") {
        const jobs = await store.list();
        const stock = await store.getStock(initialStock());
        const parts = PARTS.map((part) => ({
          id: part.id,
          name: part.name,
          stock: stock[part.id] ?? 0,
        }));
        return sendJson(res, 200, { summary: summariseJobs(jobs, parts) });
      }

      if (req.method === "GET" && path === "/jobs.csv") {
        const statusFilter = url.searchParams.get("status");
        if (statusFilter !== null && !isKnownStatus(statusFilter)) {
          return sendError(res, 422, "VALIDATION_FAILED", "status filter is invalid", [
            { field: "status", message: `status must be one of: ${JOB_STATUSES.join(", ")}` },
          ]);
        }
        const jobs = await store.list();
        const visible =
          statusFilter === null ? jobs : jobs.filter((job) => job.status === statusFilter);
        res.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="jobs.csv"',
        });
        return res.end(jobsToCsv(visible));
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
          statusHistory: [{ status: "received", at: createdAt }],
          extraWork: [],
        };
        await store.add(job);
        return sendJson(res, 201, { job });
      }

      if (req.method === "GET" && path === "/jobs") {
        const statusFilter = url.searchParams.get("status");
        if (statusFilter !== null && !isKnownStatus(statusFilter)) {
          return sendError(res, 422, "VALIDATION_FAILED", "status filter is invalid", [
            { field: "status", message: `status must be one of: ${JOB_STATUSES.join(", ")}` },
          ]);
        }
        const jobs = await store.list();
        const visible =
          statusFilter === null ? jobs : jobs.filter((job) => job.status === statusFilter);
        visible.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return sendJson(res, 200, { jobs: visible });
      }

      const jobMatch = path.match(/^\/jobs\/([^/]+)$/);
      if (req.method === "GET" && jobMatch) {
        const job = await store.get(decodeURIComponent(jobMatch[1]));
        if (!job) return sendError(res, 404, "NOT_FOUND", "job not found");
        return sendJson(res, 200, { job });
      }

      const statusMatch = path.match(/^\/jobs\/([^/]+)\/status$/);
      if (req.method === "PATCH" && statusMatch) {
        const { value: body, error } = await readJsonBody(req);
        if (error) return sendError(res, 400, "BAD_REQUEST", error);

        const job = await store.get(decodeURIComponent(statusMatch[1]));
        if (!job) return sendError(res, 404, "NOT_FOUND", "job not found");

        const requested = body?.status;
        if (!isKnownStatus(requested)) {
          return sendError(res, 422, "VALIDATION_FAILED", "status is invalid", [
            { field: "status", message: `status must be one of: ${JOB_STATUSES.join(", ")}` },
          ]);
        }

        if (!canTransition(job.status, requested)) {
          return sendError(
            res,
            409,
            "INVALID_TRANSITION",
            `job cannot move from ${job.status} to ${requested}`,
            {
              currentStatus: job.status,
              requestedStatus: requested,
              allowedTransitions: allowedTransitions(job.status),
            },
          );
        }

        const at = now().toISOString();
        const history = Array.isArray(job.statusHistory)
          ? job.statusHistory
          : [{ status: job.status, at: job.createdAt }];
        const updated = {
          ...job,
          status: requested,
          statusHistory: [...history, { status: requested, at }],
          updatedAt: at,
        };
        await store.update(updated);
        return sendJson(res, 200, { job: updated });
      }


      const extraWorkMatch = path.match(/^\/jobs\/([^/]+)\/extra-work$/);
      if (req.method === "POST" && extraWorkMatch) {
        const { value: body, error } = await readJsonBody(req);
        if (error) return sendError(res, 400, "BAD_REQUEST", error);

        const errors = validateExtraWorkInput(body);
        if (errors.length > 0) {
          return sendError(res, 422, "VALIDATION_FAILED", "extra work input is invalid", errors);
        }
        const quote = normaliseExtraWorkInput(body);
        const jobId = decodeURIComponent(extraWorkMatch[1]);

        // Stock is checked before the quote goes to the customer,
        // but not reserved: the shelf is only committed when the
        // customer approves, so approval checks again.
        const outcome = await store.transact(initialStock(), ({ jobs, stock }) => {
          const job = jobs.find((entry) => entry.id === jobId);
          if (!job) return { result: { status: 404 } };
          if (!EXTRA_WORK_STATUSES.has(job.status)) {
            return { result: { status: 409, code: "JOB_NOT_OPEN", currentStatus: job.status } };
          }
          const short = shortages(quote.parts, stock);
          if (short.length > 0) {
            return { result: { status: 409, code: "INSUFFICIENT_STOCK", shortages: short } };
          }
          const at = now().toISOString();
          const approval = {
            id: randomUUID(),
            ...quote,
            status: "pending",
            proposedAt: at,
            decidedAt: null,
          };
          const updated = {
            ...job,
            extraWork: [...(job.extraWork ?? []), approval],
            updatedAt: at,
          };
          jobs[jobs.findIndex((entry) => entry.id === jobId)] = updated;
          return { result: { status: 201, job: structuredClone(updated), approval }, changed: true };
        });

        if (outcome.status === 404) return sendError(res, 404, "NOT_FOUND", "job not found");
        if (outcome.code === "JOB_NOT_OPEN") {
          return sendError(res, 409, outcome.code, "extra work needs an open job", {
            currentStatus: outcome.currentStatus,
          });
        }
        if (outcome.code === "INSUFFICIENT_STOCK") {
          return sendError(res, 409, outcome.code, "not enough stock for this extra work", {
            shortages: outcome.shortages,
          });
        }
        return sendJson(res, 201, { job: outcome.job, extraWork: outcome.approval });
      }

      const decisionMatch = path.match(
        /^\/jobs\/([^/]+)\/extra-work\/([^/]+)\/(approve|reject)$/,
      );
      if (req.method === "POST" && decisionMatch) {
        const jobId = decodeURIComponent(decisionMatch[1]);
        const approvalId = decodeURIComponent(decisionMatch[2]);
        const decision = decisionMatch[3];

        // One transaction: re-check stock, decrement it, append the
        // snapshotted lines and reprice — or change nothing at all.
        // A shortage at approval leaves the quote pending, so it can
        // still be approved once parts arrive (or rejected).
        const outcome = await store.transact(initialStock(), ({ jobs, stock }) => {
          const job = jobs.find((entry) => entry.id === jobId);
          if (!job) return { result: { status: 404, what: "job" } };
          const approval = (job.extraWork ?? []).find((entry) => entry.id === approvalId);
          if (!approval) return { result: { status: 404, what: "extra work" } };
          if (approval.status !== "pending") {
            return { result: { status: 409, code: "ALREADY_DECIDED", approvalStatus: approval.status } };
          }
          if (!EXTRA_WORK_STATUSES.has(job.status)) {
            return { result: { status: 409, code: "JOB_NOT_OPEN", currentStatus: job.status } };
          }
          if (decision === "approve") {
            const short = shortages(approval.parts, stock);
            if (short.length > 0) {
              return { result: { status: 409, code: "INSUFFICIENT_STOCK", shortages: short } };
            }
          }

          const at = now().toISOString();
          const decided = {
            ...approval,
            status: decision === "approve" ? "approved" : "rejected",
            decidedAt: at,
          };
          let updated = {
            ...job,
            extraWork: job.extraWork.map((entry) => (entry.id === approvalId ? decided : entry)),
            updatedAt: at,
          };
          if (decision === "approve") {
            for (const part of approval.parts) stock[part.partId] -= part.qty;
            const extraLines = [
              ...(approval.labourCents > 0
                ? [{
                    kind: "extra-labour",
                    id: approval.id,
                    name: approval.description,
                    priceCents: approval.labourCents,
                  }]
                : []),
              ...approval.parts.map((part) => ({
                kind: "part",
                id: part.partId,
                name: part.name,
                qty: part.qty,
                unitPriceCents: part.unitPriceCents,
                priceCents: part.lineTotalCents,
              })),
            ];
            updated = { ...updated, ...repriceWithExtraWork(job, extraLines, approval.benchMinutes) };
          }
          jobs[jobs.findIndex((entry) => entry.id === jobId)] = updated;
          return { result: { status: 200, job: structuredClone(updated) }, changed: true };
        });

        if (outcome.status === 404) {
          return sendError(res, 404, "NOT_FOUND", `${outcome.what} not found`);
        }
        if (outcome.code === "INSUFFICIENT_STOCK") {
          return sendError(res, 409, outcome.code, "not enough stock for this extra work", {
            shortages: outcome.shortages,
          });
        }
        if (outcome.code === "ALREADY_DECIDED") {
          return sendError(res, 409, outcome.code, "this extra work was already decided", {
            approvalStatus: outcome.approvalStatus,
          });
        }
        if (outcome.code === "JOB_NOT_OPEN") {
          return sendError(res, 409, outcome.code, "extra work needs an open job", {
            currentStatus: outcome.currentStatus,
          });
        }
        return sendJson(res, 200, { job: outcome.job });
      }

      return sendError(res, 404, "NOT_FOUND", "route not found");
    } catch {
      return sendError(res, 500, "INTERNAL_ERROR", "unexpected error");
    }
  };
}
