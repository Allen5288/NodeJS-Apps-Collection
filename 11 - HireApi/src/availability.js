// availability.js — can the shop actually hire this out?
// Day 1 priced a booking; day 2 stops the counter promising the
// same concrete mixer to three customers on Saturday. The shop
// owns a fixed fleet, so availability is arithmetic over the
// hire book: for each day of the requested hire, add up the
// quantities already booked out, and the tightest day decides.
// Checking only the total overlap would be wrong — two bookings
// that overlap the request but not each other do not stack.

const FLEET = [
  { equipmentName: 'Concrete mixer 3.5cu ft', owned: 4 },
  { equipmentName: 'Plate compactor', owned: 3 },
  { equipmentName: 'Generator 3.5kVA', owned: 2 },
  { equipmentName: 'Extension ladder 6m', owned: 5 },
  { equipmentName: 'Floor sander', owned: 2 },
  { equipmentName: 'Jackhammer', owned: 3 },
  { equipmentName: 'Wheelbarrow', owned: 10 },
  { equipmentName: 'Pressure washer', owned: 3 },
];

// The counter types names by hand, so matching ignores case and
// extra spaces — "concrete  mixer 3.5cu ft" is the same mixer.
// The catalogue spelling is what gets stored on the booking.
function normaliseName(name) {
  return typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').toLowerCase() : '';
}

function fleetEntry(equipmentName) {
  const wanted = normaliseName(equipmentName);
  return FLEET.find((entry) => normaliseName(entry.equipmentName) === wanted) || null;
}

function eachDate(startDate, endDate) {
  const dates = [];
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const last = new Date(`${endDate}T00:00:00Z`);
  while (cursor <= last) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

// Only `booked` hires hold equipment. Later days add returned /
// cancelled; those must not keep blocking the fleet, so the
// status check lives here rather than at every call site.
function bookedOn(bookings, equipmentName, date) {
  const wanted = normaliseName(equipmentName);
  return bookings
    .filter(
      (booking) =>
        booking.status === 'booked' &&
        normaliseName(booking.equipmentName) === wanted &&
        booking.startDate <= date &&
        date <= booking.endDate,
    )
    .reduce((sum, booking) => sum + booking.quantity, 0);
}

// Returns null for equipment the shop does not own (the caller
// turns that into a validation error naming the catalogue), or
// { equipmentName, owned, peakBooked, peakDate, available } for
// the requested window. `available` is what can still go out on
// every day of the window, which is the only number the counter
// can safely promise.
function availability(bookings, equipmentName, startDate, endDate) {
  const entry = fleetEntry(equipmentName);
  if (!entry) return null;
  let peakBooked = 0;
  let peakDate = startDate;
  for (const date of eachDate(startDate, endDate)) {
    const booked = bookedOn(bookings, entry.equipmentName, date);
    if (booked > peakBooked) {
      peakBooked = booked;
      peakDate = date;
    }
  }
  return {
    equipmentName: entry.equipmentName,
    owned: entry.owned,
    peakBooked,
    peakDate,
    available: Math.max(0, entry.owned - peakBooked),
  };
}

export { FLEET, normaliseName, fleetEntry, eachDate, bookedOn, availability };
