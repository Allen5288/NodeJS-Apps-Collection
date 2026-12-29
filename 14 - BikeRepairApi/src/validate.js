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
