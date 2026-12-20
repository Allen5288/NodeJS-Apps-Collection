import { settleStay } from "./pricing.js";
import { nightsBetween, parseDate } from "./validate.js";

// Guarded lifecycle: booked -> checked_in -> checked_out, and
// booked -> cancelled. Every other move is refused so the book
// cannot show a pet collected before it arrived, or a cancelled
// stay quietly coming back. Pure functions: the HTTP layer maps
// { error } to 409/422 and persists { booking }.
export const STATUSES = ["booked", "checked_in", "checked_out", "cancelled"];

const ALLOWED = {
  "check-in": ["booked"],
  "check-out": ["checked_in"],
  cancel: ["booked"],
};

function guard(booking, action) {
  if (ALLOWED[action].includes(booking.status)) return null;
  return {
    error: `cannot ${action} a booking that is ${booking.status}`,
    code: "INVALID_TRANSITION",
    status: 409,
  };
}

function resolveDate(value, today, field) {
  const date = value ?? today;
  if (parseDate(date) === null) {
    return { error: `${field} must be a real date in YYYY-MM-DD format`, code: "VALIDATION_FAILED", status: 422 };
  }
  if (parseDate(date) > parseDate(today)) {
    return { error: `${field} cannot be in the future`, code: "VALIDATION_FAILED", status: 422 };
  }
  return { date };
}

export function checkIn(booking, { date, today }) {
  const blocked = guard(booking, "check-in");
  if (blocked) return blocked;
  const resolved = resolveDate(date, today, "actualCheckInDate");
  if (resolved.error) return resolved;
  if (resolved.date < booking.checkInDate) {
    return { error: `pet cannot check in before the booked check-in date ${booking.checkInDate}`, code: "VALIDATION_FAILED", status: 422 };
  }
  if (resolved.date >= booking.checkOutDate) {
    return { error: `booked stay ended on ${booking.checkOutDate}; make a new booking instead of checking in late`, code: "VALIDATION_FAILED", status: 422 };
  }
  return { booking: { ...booking, status: "checked_in", actualCheckInDate: resolved.date } };
}

export function checkOut(booking, { date, today }) {
  const blocked = guard(booking, "check-out");
  if (blocked) return blocked;
  const resolved = resolveDate(date, today, "actualCheckOutDate");
  if (resolved.error) return resolved;
  const actualNights = nightsBetween(parseDate(booking.actualCheckInDate), parseDate(resolved.date));
  if (actualNights < 1) {
    return { error: "actualCheckOutDate must be after the actual check-in date (at least 1 night stayed)", code: "VALIDATION_FAILED", status: 422 };
  }
  // Late collection: extra nights at the booked rate. Early
  // collection: unused booked nights come off the final total.
  // Either way the booked figures stay on the record and the
  // settlement sits beside them, so the difference is auditable.
  const settlement = settleStay(booking.nightlyRateCents, booking.nights, actualNights, booking.totalCents);
  return {
    booking: {
      ...booking,
      status: "checked_out",
      actualCheckOutDate: resolved.date,
      ...settlement,
    },
  };
}

export function cancel(booking, { date, today, reason }) {
  const blocked = guard(booking, "cancel");
  if (blocked) return blocked;
  const resolved = resolveDate(date, today, "cancelledDate");
  if (resolved.error) return resolved;
  const cleanReason = typeof reason === "string" ? reason.trim().replace(/\s+/g, " ") : "";
  if (cleanReason.length > 200) {
    return { error: "reason must be 200 characters or fewer", code: "VALIDATION_FAILED", status: 422 };
  }
  return {
    booking: {
      ...booking,
      status: "cancelled",
      cancelledDate: resolved.date,
      cancellationReason: cleanReason || null,
    },
  };
}
