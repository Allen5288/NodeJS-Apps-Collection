import { DAY_MS, formatDate, parseDate } from "./validate.js";

// The kennels hold a fixed number of pets per night. Capacity is
// counted per night stayed (check-in night up to, not including,
// the collection day), so a pet collected on Sunday morning frees
// Sunday night for the next arrival. Only `booked` and `checked_in` stays hold a
// kennel, so check-outs and cancellations free space by
// construction, while a pet already in the building keeps its place.
export const DEFAULT_CAPACITY_PER_NIGHT = 20;

// For each night of the requested stay, count booked pets already
// in. The tightest (fullest) night decides what is still free:
// bookings that overlap the window but not each other do not stack.
export function capacityFor(bookings, checkInDate, checkOutDate, capacityPerNight) {
  const start = parseDate(checkInDate);
  const end = parseDate(checkOutDate);
  let peakBooked = 0;
  let tightestNight = checkInDate;
  for (let night = start; night < end; night += DAY_MS) {
    const booked = bookings.filter(
      (booking) =>
        (booking.status === "booked" || booking.status === "checked_in") &&
        parseDate(booking.checkInDate) <= night &&
        night < parseDate(booking.checkOutDate),
    ).length;
    if (booked > peakBooked) {
      peakBooked = booked;
      tightestNight = formatDate(night);
    }
  }
  return {
    checkInDate,
    checkOutDate,
    capacityPerNight,
    peakBooked,
    available: Math.max(0, capacityPerNight - peakBooked),
    tightestNight,
  };
}
