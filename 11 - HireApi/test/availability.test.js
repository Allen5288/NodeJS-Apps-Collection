// availability.test.js — the fleet arithmetic on its own, no
// server: peak day decides, name matching forgives typing, and
// only booked hires hold equipment.

import test from 'node:test';
import assert from 'node:assert/strict';
import { availability, bookedOn, fleetEntry } from '../src/availability.js';

function booking(equipmentName, quantity, startDate, endDate, status = 'booked') {
  return { equipmentName, quantity, startDate, endDate, status };
}

test('empty book: everything owned is available', () => {
  const result = availability([], 'Concrete mixer 3.5cu ft', '2026-12-18', '2026-12-20');
  assert.equal(result.owned, 4);
  assert.equal(result.peakBooked, 0);
  assert.equal(result.available, 4);
});

test('overlapping bookings stack; the peak day decides', () => {
  const bookings = [
    booking('Concrete mixer 3.5cu ft', 2, '2026-12-18', '2026-12-19'),
    booking('Concrete mixer 3.5cu ft', 1, '2026-12-19', '2026-12-21'),
  ];
  const result = availability(bookings, 'Concrete mixer 3.5cu ft', '2026-12-18', '2026-12-21');
  assert.equal(result.peakBooked, 3);
  assert.equal(result.peakDate, '2026-12-19');
  assert.equal(result.available, 1);
});

test('bookings that overlap the window but not each other do not stack', () => {
  const bookings = [
    booking('Generator 3.5kVA', 1, '2026-12-18', '2026-12-18'),
    booking('Generator 3.5kVA', 1, '2026-12-20', '2026-12-20'),
  ];
  const result = availability(bookings, 'Generator 3.5kVA', '2026-12-18', '2026-12-20');
  assert.equal(result.peakBooked, 1);
  assert.equal(result.available, 1);
});

test('a fully booked day leaves zero, never negative', () => {
  const bookings = [booking('Floor sander', 2, '2026-12-18', '2026-12-20')];
  const result = availability(bookings, 'Floor sander', '2026-12-19', '2026-12-19');
  assert.equal(result.available, 0);
});

test('name matching ignores case and extra spaces, catalogue spelling wins', () => {
  assert.equal(fleetEntry('  concrete   MIXER 3.5cu ft ').equipmentName, 'Concrete mixer 3.5cu ft');
  const bookings = [booking('CONCRETE MIXER 3.5CU FT', 3, '2026-12-18', '2026-12-18')];
  assert.equal(bookedOn(bookings, 'Concrete mixer 3.5cu ft', '2026-12-18'), 3);
});

test('unknown equipment returns null so the caller can name the catalogue', () => {
  assert.equal(availability([], 'Crane', '2026-12-18', '2026-12-19'), null);
  assert.equal(fleetEntry('Crane'), null);
});

test('only booked hires hold equipment', () => {
  const bookings = [
    booking('Jackhammer', 3, '2026-12-18', '2026-12-20', 'returned'),
    booking('Jackhammer', 3, '2026-12-18', '2026-12-20', 'cancelled'),
  ];
  const result = availability(bookings, 'Jackhammer', '2026-12-18', '2026-12-20');
  assert.equal(result.available, 3);
});

test('other equipment and other dates do not count', () => {
  const bookings = [
    booking('Wheelbarrow', 10, '2026-12-18', '2026-12-20'),
    booking('Pressure washer', 3, '2026-12-01', '2026-12-02'),
  ];
  const result = availability(bookings, 'Pressure washer', '2026-12-18', '2026-12-20');
  assert.equal(result.available, 3);
});
