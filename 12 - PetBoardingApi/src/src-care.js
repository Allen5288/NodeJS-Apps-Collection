// Care details for a boarding stay: what the pet eats and when,
// medication and its times, allergies, care notes and the vet to
// call. Pure functions — validation collects every problem at
// once, and the daily care sheet is built from the bookings, so
// staff work from one list instead of sticky notes on kennels.

const CARE_FIELDS = new Set([
  "feeding",
  "medications",
  "allergies",
  "careNotes",
  "vetName",
  "vetPhone",
  "emergencyContactName",
  "emergencyContactPhone",
]);
const FEEDING_FIELDS = new Set(["food", "amount", "times"]);
const MEDICATION_FIELDS = new Set(["name", "dose", "times", "instructions"]);

export const MAX_MEDICATIONS = 10;
export const MAX_ALLERGIES = 10;
const MAX_TIMES = 6;

function cleanString(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A schedule time is 24-hour HH:MM, zero-padded, so "7am", "7:00"
// and "24:00" are all refused rather than guessed at. Times come
// back sorted and de-duplicated: the sheet reads top to bottom.
function validateTimes(value, field, errors) {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${field} must be a list of at least one HH:MM time`);
    return null;
  }
  if (value.length > MAX_TIMES) {
    errors.push(`${field} can hold at most ${MAX_TIMES} times a day`);
    return null;
  }
  const times = [];
  for (const time of value) {
    if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      errors.push(`${field} times must be 24-hour HH:MM, got: ${JSON.stringify(time)}`);
    } else if (!times.includes(time)) {
      times.push(time);
    }
  }
  return times.sort();
}

function optionalText(input, field, max, errors) {
  if (input[field] === undefined || input[field] === null) return null;
  if (typeof input[field] !== "string") {
    errors.push(`${field} must be a string`);
    return null;
  }
  const value = cleanString(input[field]);
  if (value.length > max) errors.push(`${field} must be ${max} characters or fewer`);
  return value || null;
}

function optionalPhone(input, field, errors) {
  const value = optionalText(input, field, 20, errors);
  if (value && !/^[+()\-\.\s\d]{6,20}$/.test(value)) {
    errors.push(`${field} does not look like a phone number`);
  }
  return value;
}

function validateFeeding(value, errors) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) {
    errors.push("feeding must be an object with food, amount and times");
    return null;
  }
  for (const key of Object.keys(value)) {
    if (!FEEDING_FIELDS.has(key)) errors.push(`unknown field: feeding.${key}`);
  }
  const food = optionalText(value, "food", 120, errors);
  if (!food) errors.push("feeding.food is required when feeding is given");
  const amount = optionalText(value, "amount", 60, errors);
  const times = validateTimes(value.times, "feeding.times", errors);
  return { food, amount, times };
}

function validateMedications(value, errors) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    errors.push("medications must be a list");
    return [];
  }
  if (value.length > MAX_MEDICATIONS) {
    errors.push(`medications can hold at most ${MAX_MEDICATIONS} entries`);
  }
  return value.map((medication, index) => {
    const field = `medications[${index}]`;
    if (!isObject(medication)) {
      errors.push(`${field} must be an object with name, dose and times`);
      return null;
    }
    for (const key of Object.keys(medication)) {
      if (!MEDICATION_FIELDS.has(key)) errors.push(`unknown field: ${field}.${key}`);
    }
    const name = optionalText(medication, "name", 80, errors);
    if (!name) errors.push(`${field}.name is required`);
    const dose = optionalText(medication, "dose", 60, errors);
    if (!dose) errors.push(`${field}.dose is required`);
    const instructions = optionalText(medication, "instructions", 200, errors);
    const times = validateTimes(medication.times, `${field}.times`, errors);
    return { name, dose, times, instructions };
  });
}

function validateAllergies(value, errors) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    errors.push("allergies must be a list of strings");
    return [];
  }
  if (value.length > MAX_ALLERGIES) {
    errors.push(`allergies can hold at most ${MAX_ALLERGIES} entries`);
  }
  const allergies = [];
  for (const allergy of value) {
    const clean = cleanString(allergy);
    if (!clean) {
      errors.push("allergies entries must be non-empty strings");
    } else if (clean.length > 60) {
      errors.push("allergies entries must be 60 characters or fewer");
    } else if (!allergies.some((seen) => seen.toLowerCase() === clean.toLowerCase())) {
      allergies.push(clean);
    }
  }
  return allergies;
}

// A PUT replaces the whole care profile, so an omitted section
// means "none", not "keep the old one" — clearing a medication
// that has finished is sending the profile without it. An empty
// object clears everything. `hasAllergies` is derived on the
// server so the flag can never disagree with the list.
export function validateCareInput(input) {
  const errors = [];
  if (!isObject(input)) {
    return { errors: ["body must be a JSON object"], value: null };
  }
  for (const key of Object.keys(input)) {
    if (!CARE_FIELDS.has(key)) errors.push(`unknown field: ${key}`);
  }
  const allergies = validateAllergies(input.allergies, errors);
  const value = {
    feeding: validateFeeding(input.feeding, errors),
    medications: validateMedications(input.medications, errors),
    allergies,
    hasAllergies: allergies.length > 0,
    careNotes: optionalText(input, "careNotes", 500, errors),
    vetName: optionalText(input, "vetName", 80, errors),
    vetPhone: optionalPhone(input, "vetPhone", errors),
    emergencyContactName: optionalText(input, "emergencyContactName", 80, errors),
    emergencyContactPhone: optionalPhone(input, "emergencyContactPhone", errors),
  };
  if (value.emergencyContactPhone && !value.emergencyContactName) {
    errors.push("emergencyContactName is required with emergencyContactPhone");
  }
  return errors.length > 0 ? { errors, value: null } : { errors, value };
}

// Care can be recorded before arrival and changed while the pet
// is in, but a cancelled or collected stay is history — editing
// its care profile would rewrite a record nobody will act on.
export function careUpdateGuard(booking) {
  if (booking.status === "booked" || booking.status === "checked_in") return null;
  return {
    error: `cannot update care details for a booking that is ${booking.status}`,
    code: "INVALID_TRANSITION",
    status: 409,
  };
}

function tasksFor(booking) {
  const care = booking.care || null;
  const tasks = [];
  if (care?.feeding) {
    for (const time of care.feeding.times) {
      const amount = care.feeding.amount ? ` (${care.feeding.amount})` : "";
      tasks.push({ time, type: "feeding", label: `Feed ${care.feeding.food}${amount}` });
    }
  }
  for (const medication of care?.medications || []) {
    for (const time of medication.times) {
      const instructions = medication.instructions ? ` — ${medication.instructions}` : "";
      tasks.push({
        time,
        type: "medication",
        label: `Give ${medication.name} ${medication.dose}${instructions}`,
      });
    }
  }
  tasks.push({ time: null, type: "check", label: "Fresh water, kennel clean and a welfare check" });
  // Timed tasks in time order (feeding before medication at the
  // same minute, so tablets hidden in food go with the meal);
  // the untimed check sits last.
  return tasks.sort((a, b) => {
    if (a.time === null) return 1;
    if (b.time === null) return -1;
    return a.time.localeCompare(b.time) || a.type.localeCompare(b.type);
  });
}

// The sheet for one date: every pet actually in the building
// that day. A pet still checked in past its booked collection
// date is still in a kennel, so it stays on today's sheet; for a
// future date past check-out it is expected to have gone home.
// Booked-but-not-arrived, cancelled and collected pets never
// appear — nobody feeds a pet that is not here.
export function careSheetFor(bookings, date, today) {
  const pets = bookings
    .filter(
      (booking) =>
        booking.status === "checked_in" &&
        booking.actualCheckInDate <= date &&
        (date < booking.checkOutDate || date <= today),
    )
    .sort((a, b) => a.petName.localeCompare(b.petName) || a.id - b.id)
    .map((booking) => {
      const care = booking.care || null;
      return {
        bookingId: booking.id,
        petName: booking.petName,
        petType: booking.petType,
        breed: booking.breed || null,
        ownerName: booking.ownerName,
        checkOutDate: booking.checkOutDate,
        overdue: date >= booking.checkOutDate,
        careDetailsMissing: care === null,
        hasAllergies: care?.hasAllergies === true,
        allergies: care?.allergies || [],
        careNotes: care?.careNotes || null,
        vetName: care?.vetName || null,
        vetPhone: care?.vetPhone || null,
        tasks: tasksFor(booking),
      };
    });
  const count = (type) =>
    pets.reduce((total, pet) => total + pet.tasks.filter((task) => task.type === type).length, 0);
  return {
    date,
    pets,
    summary: {
      petsIn: pets.length,
      feedingTasks: count("feeding"),
      medicationTasks: count("medication"),
      petsWithAllergies: pets.filter((pet) => pet.hasAllergies).length,
      petsMissingCareDetails: pets.filter((pet) => pet.careDetailsMissing).length,
    },
  };
}
