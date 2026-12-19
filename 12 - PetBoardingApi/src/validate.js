// Strict validation for a boarding booking. Every problem is
// collected and returned together so the front desk fixes the
// whole form in one pass instead of one error at a time.

export const PET_TYPES = ["dog", "cat", "other"];
export const MAX_NIGHTS = 60;

const ALLOWED_FIELDS = new Set([
  "ownerName",
  "ownerPhone",
  "ownerEmail",
  "petName",
  "petType",
  "breed",
  "checkInDate",
  "checkOutDate",
  "nightlyRateCents",
]);

// Parse a strict YYYY-MM-DD calendar date. Returns UTC millis at
// midnight, or null for anything that is not a real date
// (2026-02-30, 20/12/2026, 2026-12-20T00:00:00Z all fail).
export function parseDate(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const millis = Date.UTC(y, m - 1, d);
  const date = new Date(millis);
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    return null;
  }
  return millis;
}

export function formatDate(millis) {
  return new Date(millis).toISOString().slice(0, 10);
}

export const DAY_MS = 24 * 60 * 60 * 1000;

// Boarding is priced per night stayed: check in Friday, collect
// Sunday is 2 nights (Friday and Saturday night), not 3 days.
// The pet is not charged for the collection day.
export function nightsBetween(checkInMillis, checkOutMillis) {
  return Math.round((checkOutMillis - checkInMillis) / DAY_MS);
}

function cleanString(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

// today: YYYY-MM-DD in the business timezone, injected so tests
// can pin it. Returns { errors: [...], value } where value is the
// normalised booking input when errors is empty.
export function validateBookingInput(input, today) {
  const errors = [];
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { errors: ["body must be a JSON object"], value: null };
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_FIELDS.has(key)) errors.push(`unknown field: ${key}`);
  }

  const ownerName = cleanString(input.ownerName);
  if (!ownerName) errors.push("ownerName is required");
  if (ownerName.length > 80) errors.push("ownerName must be 80 characters or fewer");

  const petName = cleanString(input.petName);
  if (!petName) errors.push("petName is required");
  if (petName.length > 60) errors.push("petName must be 60 characters or fewer");

  const petType = cleanString(input.petType).toLowerCase();
  if (!PET_TYPES.includes(petType)) {
    errors.push(`petType must be one of: ${PET_TYPES.join(", ")}`);
  }

  const breed = cleanString(input.breed);
  if (breed.length > 60) errors.push("breed must be 60 characters or fewer");

  const ownerPhone = cleanString(input.ownerPhone);
  if (ownerPhone && !/^[+()\-.\s\d]{6,20}$/.test(ownerPhone)) {
    errors.push("ownerPhone does not look like a phone number");
  }

  const ownerEmail = cleanString(input.ownerEmail).toLowerCase();
  if (ownerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
    errors.push("ownerEmail does not look like an email address");
  }
  if (!ownerPhone && !ownerEmail) {
    errors.push("ownerPhone or ownerEmail is required so the owner can be reached");
  }

  const checkInMillis = parseDate(input.checkInDate);
  const checkOutMillis = parseDate(input.checkOutDate);
  if (checkInMillis === null) {
    errors.push("checkInDate must be a real date in YYYY-MM-DD format");
  }
  if (checkOutMillis === null) {
    errors.push("checkOutDate must be a real date in YYYY-MM-DD format");
  }

  let nights = null;
  if (checkInMillis !== null && checkOutMillis !== null) {
    nights = nightsBetween(checkInMillis, checkOutMillis);
    if (nights < 1) {
      errors.push("checkOutDate must be after checkInDate (at least 1 night)");
    } else if (nights > MAX_NIGHTS) {
      errors.push(`a stay cannot run past ${MAX_NIGHTS} nights`);
    }
    const todayMillis = parseDate(today);
    if (todayMillis !== null && checkInMillis < todayMillis) {
      errors.push("checkInDate cannot be in the past");
    }
  }

  const nightlyRateCents = input.nightlyRateCents;
  if (!Number.isInteger(nightlyRateCents) || nightlyRateCents <= 0) {
    errors.push("nightlyRateCents must be a positive integer number of cents");
  } else if (nightlyRateCents > 100000) {
    errors.push("nightlyRateCents looks too large (over $1,000 a night)");
  }

  if (errors.length > 0) return { errors, value: null };
  return {
    errors,
    value: {
      ownerName,
      ownerPhone: ownerPhone || null,
      ownerEmail: ownerEmail || null,
      petName,
      petType,
      breed: breed || null,
      checkInDate: input.checkInDate,
      checkOutDate: input.checkOutDate,
      nightlyRateCents,
      nights,
    },
  };
}
