// Day 4 tests: list filters (customer, equipment, out-on date)
// and GET /summary. Today is pinned so "out today", "due back
// this week" and "overdue" are exact, not date-dependent.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';

const API_KEY = 'test-key-123';
const TODAY = '2026-12-18'; // a Friday

let server;
let baseUrl;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hireapi-filters-'));
  server = createServer(
    new Store(path.join(tmpDir, 'hire-bookings.json')),
    { apiKey: API_KEY, today: TODAY },
  );
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function request(method, pathName, body) {
  const headers = { 'Content-Type': 'application/json', 'x-api-key': API_KEY };
  const res = await fetch(`${baseUrl}${pathName}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

function hire(overrides = {}) {
  return {
    customerName: 'Patel Constructions',
    equipmentName: 'Concrete mixer 3.5cu ft',
    quantity: 1,
    startDate: '2026-12-18',
    endDate: '2026-12-20',
    dailyRateCents: 4500,
    depositCents: 20000,
    ...overrides,
  };
}

describe('HireApi day 4 filters and summary', () => {
  it('seeds three hires: out now, starting later, due back soon', async () => {
    const a = await request('POST', '/hire-bookings', hire({ quantity: 2 }));
    assert.equal(a.status, 201);
    const b = await request('POST', '/hire-bookings', hire({
      customerName: 'Nguyen Landscaping',
      equipmentName: 'Plate compactor',
      startDate: '2026-12-21',
      endDate: '2026-12-22',
      depositCents: 15000,
    }));
    assert.equal(b.status, 201);
    const c = await request('POST', '/hire-bookings', hire({
      customerName: 'Patel Constructions',
      equipmentName: 'Plate compactor',
      startDate: '2026-12-18',
      endDate: '2026-12-19',
      depositCents: 15000,
    }));
    assert.equal(c.status, 201);
  });

  it('filters by customer substring, case-insensitively', async () => {
    const { status, json } = await request('GET', '/hire-bookings?customer=patel');
    assert.equal(status, 200);
    assert.equal(json.length, 2);
    assert.ok(json.every((b) => b.customerName === 'Patel Constructions'));
  });

  it('filters by equipment substring', async () => {
    const { json } = await request('GET', '/hire-bookings?equipment=compactor');
    assert.equal(json.length, 2);
    assert.ok(json.every((b) => b.equipmentName === 'Plate compactor'));
  });

  it('filters by out-on date covering the hire window', async () => {
    const on18 = await request('GET', '/hire-bookings?outOn=2026-12-18');
    assert.equal(on18.json.length, 2);
    const on21 = await request('GET', '/hire-bookings?outOn=2026-12-21');
    assert.equal(on21.json.length, 1);
    assert.equal(on21.json[0].customerName, 'Nguyen Landscaping');
    const on25 = await request('GET', '/hire-bookings?outOn=2026-12-25');
    assert.equal(on25.json.length, 0);
  });

  it('combines filters with status', async () => {
    const { json } = await request(
      'GET', '/hire-bookings?status=booked&customer=patel&equipment=mixer');
    assert.equal(json.length, 1);
    assert.equal(json[0].quantity, 2);
  });

  it('rejects an invalid outOn date with a 400', async () => {
    const { status, json } = await request('GET', '/hire-bookings?outOn=18-12-2026');
    assert.equal(status, 400);
    assert.equal(json.code, 'VALIDATION_ERROR');
  });

  it('summary counts equipment out, deposits held, due back this week', async () => {
    const { status, json } = await request('GET', '/summary');
    assert.equal(status, 200);
    assert.equal(json.date, TODAY);
    // 2 mixers + 1 compactor are out today; the 21st hire is not.
    assert.equal(json.equipmentOut, 3);
    // Deposits: 2x20000 + 15000 + 15000, all still booked.
    assert.equal(json.depositsHeldCents, 70000);
    // All three end by 2026-12-24 (today + 6 days).
    assert.equal(json.hiresDueBackThisWeek, 3);
    assert.equal(json.dueBack.length, 3);
    assert.equal(json.overdueHires, 0);
  });

  it('returned hires drop out of the summary', async () => {
    const list = await request('GET', '/hire-bookings?customer=nguyen');
    const id = list.json[0].id;
    const moved = await request('POST', `/hire-bookings/${id}/cancel`, {});
    assert.equal(moved.status, 200);
    const { json } = await request('GET', '/summary');
    assert.equal(json.depositsHeldCents, 55000);
    assert.equal(json.hiresDueBackThisWeek, 2);
    assert.equal(json.equipmentOut, 3);
  });
});
