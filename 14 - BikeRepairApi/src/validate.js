import { findPart } from "./parts.js";
import { findAddOn, findService } from "./services.js";

const ALLOWED_FIELDS = new Set([
  "customerName",
  "phone",
  "bikeDescription",
  "serviceId",
  "addOnIds",
  "notes",
]);

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkText(errors, body, field, { required = true, max = 120 } = {}) {
  const value = body[field];
  if (value === undefined) {
    if (required) errors.push(`${field} is required`);
    return;
  }
  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`${field} must be a non-empty string`);
  } else if (value.trim().length > max) {
    errors.push(`${field} must be at most ${max} characters`);
  }
}

// Returns a list of every problem found, so the counter fixes the
// form in one pass instead of one error per submit.
export function validateJobInput(body) {
  const errors = [];
  if (!isPlainObject(body)) return ["body must be a JSON object"];

  for (const key of Object.keys(body)) {
    if (!ALLOWED_FIELDS.has(key)) errors.push(`unknown field: ${key}`);
  }

  checkText(errors, body, "customerName", { max: 80 });
  checkText(errors, body, "bikeDescription", { max: 120 });
  checkText(errors, body, "notes", { required: false, max: 500 });

  if (body.phone !== undefined) {
    if (typeof body.phone !== "string" || !/^[+0-9][0-9 ()-]{6,19}$/.test(body.phone.trim())) {
      errors.push("phone must be a valid phone number");
    }
  } else {
    errors.push("phone is required");
  }

  if (body.serviceId === undefined) {
    errors.push("serviceId is required");
  } else if (typeof body.serviceId !== "string" || !findService(body.serviceId)) {
    errors.push(`serviceId is not a known service: ${String(body.serviceId)}`);
  }

  if (body.addOnIds !== undefined) {
    if (!Array.isArray(body.addOnIds)) {
      errors.push("addOnIds must be an array");
    } else {
      const seen = new Set();
      for (const id of body.addOnIds) {
        if (typeof id !== "string" || !findAddOn(id)) {
          errors.push(`addOnIds contains an unknown add-on: ${String(id)}`);
        } else if (seen.has(id)) {
          errors.push(`addOnIds contains a duplicate: ${id}`);
        }
        seen.add(id);
      }
    }
  }

  return errors;
}

export function normaliseJobInput(body) {
  return {
    customerName: body.customerName.trim(),
    phone: body.phone.trim(),
    bikeDescription: body.bikeDescription.trim(),
    serviceId: body.serviceId,
    addOnIds: body.addOnIds ?? [],
    notes: body.notes?.trim() ? body.notes.trim() : null,
  };
}

const EXTRA_WORK_FIELDS = new Set(["description", "labourCents", "benchMinutes", "parts"]);

// Extra work found on the bench: a description the customer can say
// yes to, the labour charge and bench time, and the parts needed.
// Part prices are never accepted from the client — only ids and
// quantities — so a tampered request cannot set its own bill.
export function validateExtraWorkInput(body) {
  const errors = [];
  if (!isPlainObject(body)) return ["body must be a JSON object"];

  for (const key of Object.keys(body)) {
    if (!EXTRA_WORK_FIELDS.has(key)) errors.push(`unknown field: ${key}`);
  }

  checkText(errors, body, "description", { max: 200 });

  if (body.labourCents !== undefined) {
    if (!Number.isInteger(body.labourCents) || body.labourCents < 0 || body.labourCents > 200000) {
      errors.push("labourCents must be an integer between 0 and 200000");
    }
  }

  if (body.benchMinutes !== undefined) {
    if (!Number.isInteger(body.benchMinutes) || body.benchMinutes < 0 || body.benchMinutes > 480) {
      errors.push("benchMinutes must be an integer between 0 and 480");
    }
  }

  const parts = body.parts ?? [];
  if (!Array.isArray(parts)) {
    errors.push("parts must be an array");
  } else {
    if (parts.length > 20) errors.push("parts must have at most 20 entries");
    const seen = new Set();
    for (const entry of parts) {
      if (!isPlainObject(entry)) {
        errors.push("each part must be an object with partId and qty");
        continue;
      }
      for (const key of Object.keys(entry)) {
        if (key !== "partId" && key !== "qty") errors.push(`unknown field: parts.${key}`);
      }
      if (typeof entry.partId !== "string" || !findPart(entry.partId)) {
        errors.push(`parts contains an unknown part: ${String(entry.partId)}`);
      } else if (seen.has(entry.partId)) {
        errors.push(`parts contains a duplicate: ${entry.partId}`);
      }
      seen.add(entry.partId);
      if (!Number.isInteger(entry.qty) || entry.qty < 1 || entry.qty > 20) {
        errors.push(`qty for ${String(entry.partId)} must be an integer between 1 and 20`);
      }
    }
  }

  const hasLabour = Number.isInteger(body.labourCents) && body.labourCents > 0;
  if (!hasLabour && Array.isArray(parts) && parts.length === 0) {
    errors.push("extra work needs labourCents above 0, parts, or both");
  }

  return errors;
}

// Snapshot the quote: part names and unit prices are copied from the
// catalogue now, so approval later charges what the customer was
// shown, not whatever the shelf price has become since.
export function normaliseExtraWorkInput(body) {
  const parts = (body.parts ?? []).map((entry) => {
    const part = findPart(entry.partId);
    return {
      partId: part.id,
      name: part.name,
      qty: entry.qty,
      unitPriceCents: part.priceCents,
      lineTotalCents: part.priceCents * entry.qty,
    };
  });
  const labourCents = body.labourCents ?? 0;
  return {
    description: body.description.trim(),
    labourCents,
    benchMinutes: body.benchMinutes ?? 0,
    parts,
    totalCents: labourCents + parts.reduce((sum, part) => sum + part.lineTotalCents, 0),
  };
}
