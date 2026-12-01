// server.test.js — InventoryApi tests (Node's built-in test runner).
// Run: node --test
// Each test gets a fresh store in a temp dir, so tests never touch
// the real data/inventory.json and never see each other's items.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../src/server');
const { Store } = require('../src/store');

function withServer(fn) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-test-'));
    const store = new Store(path.join(dir, 'inventory.json'));
    const server = createServer(store);
    await new Promise((resolve) => server.listen(0, resolve));
    const base = `http://localhost:${server.address().port}`;
    try {
      await fn(base, store, dir);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

const postItem = (base, body) =>
  fetch(`${base}/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

test('GET /items starts empty', withServer(async (base) => {
  const res = await fetch(`${base}/items`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), []);
}));

test('POST /items adds an item and GET lists it', withServer(async (base) => {
  const res = await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.id, 1);
  assert.equal(created.name, 'Stoneware Mug');
  const list = await (await fetch(`${base}/items`)).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].quantity, 12);
}));

test('POST /items rejects a bad body', withServer(async (base) => {
  const res = await postItem(base, { name: '', quantity: -1, priceAud: 24 });
  assert.equal(res.status, 400);
}));

test('POST /items rejects invalid JSON', withServer(async (base) => {
  const res = await fetch(`${base}/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not json',
  });
  assert.equal(res.status, 400);
}));

test('PATCH adjusts stock up and down', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  const sold = await fetch(`${base}/items/1`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ delta: -3 }),
  });
  assert.equal(sold.status, 200);
  assert.equal((await sold.json()).quantity, 9);
  const restocked = await fetch(`${base}/items/1`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ delta: 5 }),
  });
  assert.equal((await restocked.json()).quantity, 14);
}));

test('PATCH refuses a sale below zero stock', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 2, priceAud: 24 });
  const res = await fetch(`${base}/items/1`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ delta: -3 }),
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, 'insufficient-stock');
}));

test('PATCH on a missing item is 404', withServer(async (base) => {
  const res = await fetch(`${base}/items/99`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ delta: 1 }),
  });
  assert.equal(res.status, 404);
}));

test('DELETE removes an item, second delete is 404', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  const first = await fetch(`${base}/items/1`, { method: 'DELETE' });
  assert.equal(first.status, 204);
  const second = await fetch(`${base}/items/1`, { method: 'DELETE' });
  assert.equal(second.status, 404);
}));

test('items survive a server restart', withServer(async (base, store, dir) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  await postItem(base, { name: 'Linen Tea Towel', quantity: 30, priceAud: 12 });
  // A new Store on the same file is what a restart does.
  const reloaded = new Store(path.join(dir, 'inventory.json'));
  assert.equal(reloaded.list().length, 2);
  assert.equal(reloaded.list()[1].name, 'Linen Tea Towel');
}));

test('GET /changes shows the audit trail, newest first', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  await fetch(`${base}/items/1`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ delta: -2 }),
  });
  const changes = await (await fetch(`${base}/changes`)).json();
  assert.equal(changes.length, 2);
  assert.equal(changes[0].type, 'adjusted');
  assert.equal(changes[1].type, 'added');
}));

test('a corrupt store file starts empty and refuses to save', withServer(async (base, store, dir) => {
  const file = path.join(dir, 'inventory.json');
  fs.writeFileSync(file, '{corrupt json', 'utf8');
  const broken = new Store(file);
  assert.equal(broken.list().length, 0);
  assert.throws(() => broken.add('Mug', 1, 1), /corrupt/);
  // The corrupt file is untouched — the shop's data is still there
  // to be repaired, not silently overwritten.
  assert.equal(fs.readFileSync(file, 'utf8'), '{corrupt json');
}));
