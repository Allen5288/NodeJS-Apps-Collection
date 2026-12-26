import { getMenuItem } from "./menu.js";
import { STATUSES, isStatus } from "./status.js";

// Strict validation for a placed order. Every problem is
// collected and returned together so the customer fixes the
// whole order in one pass instead of one error at a time.
// Prices are never taken from the client: the body names menu
// items and quantities only, and the server prices them.

export const MAX_QTY_PER_ITEM = 20;
export const MAX_ITEMS_PER_ORDER = 50;
export const MAX_LINES_PER_ORDER = 20;

const ALLOWED_FIELDS = new Set(["customerName", "items", "notes"]);
const ALLOWED_LINE_FIELDS = new Set(["itemId", "qty"]);

function cleanString(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

// Returns { errors: [...], value } where value is the normalised
// order input — lines resolved against the menu with the price
// and prep time snapshotted — when errors is empty. Duplicate
// itemIds are merged into one line, the way a customer tapping
// "+" twice means one line of two, not two lines.
export function validateOrderInput(input) {
  const errors = [];
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { errors: ["body must be a JSON object"], value: null };
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_FIELDS.has(key)) errors.push(`unknown field: ${key}`);
  }

  const customerName = cleanString(input.customerName);
  if (!customerName) errors.push("customerName is required");
  if (customerName.length > 60) {
    errors.push("customerName must be 60 characters or fewer");
  }

  let notes = null;
  if (input.notes !== undefined && input.notes !== null) {
    notes = cleanString(input.notes);
    if (!notes) errors.push("notes must not be blank when given");
    if (notes.length > 200) errors.push("notes must be 200 characters or fewer");
  }

  const merged = new Map();
  if (!Array.isArray(input.items) || input.items.length === 0) {
    errors.push("items must be a non-empty array");
  } else {
    if (input.items.length > MAX_LINES_PER_ORDER) {
      errors.push(`items must have at most ${MAX_LINES_PER_ORDER} lines`);
    }
    input.items.forEach((line, index) => {
      const label = `items[${index}]`;
      if (line === null || typeof line !== "object" || Array.isArray(line)) {
        errors.push(`${label} must be an object with itemId and qty`);
        return;
      }
      for (const key of Object.keys(line)) {
        if (!ALLOWED_LINE_FIELDS.has(key)) {
          errors.push(`${label} unknown field: ${key}`);
        }
      }
      const item = typeof line.itemId === "string" ? getMenuItem(line.itemId) : null;
      if (!item) {
        errors.push(`${label}.itemId is not on the menu: ${String(line.itemId)}`);
      }
      if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > MAX_QTY_PER_ITEM) {
        errors.push(`${label}.qty must be a whole number from 1 to ${MAX_QTY_PER_ITEM}`);
      }
      if (item && Number.isInteger(line.qty) && line.qty >= 1) {
        const existing = merged.get(item.id);
        if (existing) existing.qty += line.qty;
        else {
          merged.set(item.id, {
            itemId: item.id,
            name: item.name,
            unitPriceCents: item.priceCents,
            prepMinutes: item.prepMinutes,
            qty: line.qty,
          });
        }
      }
    });
  }

  const lines = [...merged.values()];
  for (const line of lines) {
    if (line.qty > MAX_QTY_PER_ITEM) {
      errors.push(`qty for ${line.itemId} must be at most ${MAX_QTY_PER_ITEM} in total`);
    }
  }
  const itemCount = lines.reduce((sum, line) => sum + line.qty, 0);
  if (itemCount > MAX_ITEMS_PER_ORDER) {
    errors.push(`an order can hold at most ${MAX_ITEMS_PER_ORDER} items in total`);
  }

  if (errors.length > 0) return { errors, value: null };
  return { errors, value: { customerName, notes, lines } };
}

// Validation for a status move: { status, reason? }. This only
// checks the shape — a real status name, no unknown fields, and
// a reason only when cancelling. Whether the move itself is
// allowed from the order's current status is the transition
// guard in src/status.js, answered with a 409, because the same
// body is valid for one order and not for another.
const ALLOWED_STATUS_FIELDS = new Set(["status", "reason"]);

export function validateStatusInput(input) {
  const errors = [];
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { errors: ["body must be a JSON object"], value: null };
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_STATUS_FIELDS.has(key)) errors.push(`unknown field: ${key}`);
  }

  if (!isStatus(input.status)) {
    errors.push(`status must be one of: ${STATUSES.join(", ")}`);
  }

  let reason = null;
  if (input.reason !== undefined && input.reason !== null) {
    if (input.status !== "cancelled") {
      errors.push("reason is only allowed when cancelling an order");
    }
    reason = cleanString(input.reason);
    if (!reason) errors.push("reason must not be blank when given");
    if (reason.length > 200) {
      errors.push("reason must be 200 characters or fewer");
    }
  }

  if (errors.length > 0) return { errors, value: null };
  return { errors, value: { status: input.status, reason } };
}

// Validation for a staff stock adjustment: { delta, reason? }.
// delta is how many portions were gained or lost outside an
// order — a fresh batch of brownies (+12), a dropped tray (-6),
// the last of the halloumi used for staff meals. Whether the
// adjustment would take the count below zero depends on what
// is left right now, so that is a 409 in the route, not a 422
// here — the same split as order placement vs stock.
const ALLOWED_STOCK_FIELDS = new Set(["delta", "reason"]);
export const MAX_STOCK_DELTA = 200;

export function validateStockAdjustmentInput(input) {
  const errors = [];
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { errors: ["body must be a JSON object"], value: null };
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_STOCK_FIELDS.has(key)) errors.push(`unknown field: ${key}`);
  }

  if (
    !Number.isInteger(input.delta) ||
    input.delta === 0 ||
    Math.abs(input.delta) > MAX_STOCK_DELTA
  ) {
    errors.push(
      `delta must be a whole number from -${MAX_STOCK_DELTA} to ${MAX_STOCK_DELTA}, not zero`,
    );
  }

  let reason = null;
  if (input.reason !== undefined && input.reason !== null) {
    reason = cleanString(input.reason);
    if (!reason) errors.push("reason must not be blank when given");
    if (reason.length > 200) {
      errors.push("reason must be 200 characters or fewer");
    }
  }

  if (errors.length > 0) return { errors, value: null };
  return { errors, value: { delta: input.delta, reason } };
}
