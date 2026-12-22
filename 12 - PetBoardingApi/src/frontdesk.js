import { STATUSES } from "./lifecycle.js";
import { DAY_MS, formatDate, parseDate, PET_TYPES } from "./validate.js";

// Front-desk reads: finding a booking in the book, and the
// morning summary. Pure functions over the booking list — the
// HTTP layer only maps query strings in and errors out.

const LIST_PARAMS = new Set(["status", "owner", "pet", "petType", "inOn"]);

// Parse GET /pet-bookings query params. Unknown params are
// refused rather than ignored: a front desk that typo'd
// ?onwer=nguyen and got the whole book back would think the
// filter worked. Returns { errors, value }.
export function parseListFilters(searchParams) {
  const errors = [];
  for (const key of searchParams.keys()) {
    if (!LIST_PARAMS.has(key)) errors.push(`unknown query parameter: ${key}`);
  }
  const value = { status: null, owner: null, pet: null, petType: null, inOn: null };

  const status = searchParams.get("status");
  if (status !== null) {
    if (!STATUSES.includes(status)) {
      errors.push(`status must be one of: ${STATUSES.join(", ")}`);
    } else value.status = status;
  }
  for (const field of ["owner", "pet"]) {
    const raw = searchParams.get(field);
    if (raw !== null) {
      const cleaned = raw.trim().replace(/\s+/g, " ");
      if (!cleaned) errors.push(`${field} must not be blank`);
      else if (cleaned.length > 80) errors.push(`${field} must be 80 characters or fewer`);
      else value[field] = cleaned.toLowerCase();
    }
  }
  const petType = searchParams.get("petType");
  if (petType !== null) {
    if (!PET_TYPES.includes(petType)) {
      errors.push(`petType must be one of: ${PET_TYPES.join(", ")}`);
    } else value.petType = petType;
  }
  const inOn = searchParams.get("inOn");
  if (inOn !== null) {
    if (parseDate(inOn) === null) {
      errors.push("inOn must be a real date in YYYY-MM-DD format");
    } else value.inOn = inOn;
  }
  return { errors, value: errors.length ? null : value };
}

// Owner/pet match as case-insensitive substrings — the front
// desk remembers "Nguyen" or "Bisc", not the exact spelling on
// the form. inOn is the night stayed, same rule as capacity:
// check-in night counts, collection day does not. A cancelled
// stay was never in, so inOn never matches one; a checked-out
// stay still matches its past nights, so history stays findable
// (combine with ?status= to narrow further).
export function filterBookings(bookings, filters) {
  return bookings.filter((booking) => {
    if (filters.status && booking.status !== filters.status) return false;
    if (filters.owner && !booking.ownerName.toLowerCase().includes(filters.owner)) return false;
    if (filters.pet && !booking.petName.toLowerCase().includes(filters.pet)) return false;
    if (filters.petType && booking.petType !== filters.petType) return false;
    if (filters.inOn) {
      if (booking.status === "cancelled") return false;
      if (!(booking.checkInDate <= filters.inOn && filters.inOn < booking.checkOutDate)) {
        return false;
      }
    }
    return true;
  });
}

const brief = (booking) => ({
  id: booking.id,
  petName: booking.petName,
  petType: booking.petType,
  ownerName: booking.ownerName,
  status: booking.status,
  checkInDate: booking.checkInDate,
  checkOutDate: booking.checkOutDate,
});

const byCheckIn = (a, b) =>
  a.checkInDate.localeCompare(b.checkInDate) || a.id - b.id;

// The morning front-desk summary for one date (default today
// in Sydney at the HTTP layer):
// - arrivals: booked pets due in that date;
// - overdueArrivals: still `booked` with a check-in date
//   already past — a no-show nobody has chased yet;
// - collections: checked-in pets due out that date;
// - overdueCollections: checked in past their booked
//   collection date, still in the building;
// - tonight: kennel occupancy that night (booked + checked
//   in, the same count capacity uses) and places free;
// - week: the same occupancy for the next 7 nights from the
//   date, with the tightest night named, so "can we take one
//   more over Christmas?" is answered in one read.
export function frontDeskSummary(bookings, date, capacityPerNight) {
  const active = bookings.filter(
    (b) => b.status === "booked" || b.status === "checked_in",
  );
  const occupancyOn = (night) =>
    active.filter((b) => b.checkInDate <= night && night < b.checkOutDate).length;

  const arrivals = bookings
    .filter((b) => b.status === "booked" && b.checkInDate === date)
    .sort(byCheckIn)
    .map(brief);
  const overdueArrivals = bookings
    .filter((b) => b.status === "booked" && b.checkInDate < date)
    .sort(byCheckIn)
    .map(brief);
  const collections = bookings
    .filter((b) => b.status === "checked_in" && b.checkOutDate === date)
    .sort(byCheckIn)
    .map(brief);
  const overdueCollections = bookings
    .filter((b) => b.status === "checked_in" && b.checkOutDate < date)
    .sort(byCheckIn)
    .map(brief);

  const start = parseDate(date);
  const week = Array.from({ length: 7 }, (_, i) => {
    const night = formatDate(start + i * DAY_MS);
    const booked = occupancyOn(night);
    return {
      date: night,
      booked,
      placesFree: Math.max(0, capacityPerNight - booked),
    };
  });
  const tightest = week.reduce((a, b) => (b.booked > a.booked ? b : a), week[0]);

  const countsByStatus = Object.fromEntries(
    STATUSES.map((status) => [
      status,
      bookings.filter((b) => b.status === status).length,
    ]),
  );

  return {
    date,
    capacityPerNight,
    petsInBuilding: bookings.filter((b) => b.status === "checked_in").length,
    arrivals,
    overdueArrivals,
    collections,
    overdueCollections,
    tonight: {
      date,
      booked: week[0].booked,
      placesFree: week[0].placesFree,
    },
    week,
    tightestNight: tightest.date,
    minPlacesFreeThisWeek: tightest.placesFree,
    countsByStatus,
  };
}
