// server.test.js — InventoryApi tests (Node's built-in test runner).
// Run: node --test
// Each test gets a fresh store in a temp dir, so tests never touch
// the real data/inventory.json and never see each other's items.
// The server is created with a known API key ("test-key"), so the
// write tests send it and the auth tests can try the wrong ones.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';

const TEST_KEY = 'test-key';

function withServer(fn) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-test-'));
    const store = new Store(path.join(dir, 'inventory.json'));
    const server = createServer(store, { apiKey: TEST_KEY });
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

// postItem sends the key by default; pass key: null to send none,
// or key: 'wrong' to send a bad one.
const postItem = (base, body, { key = TEST_KEY } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== null) headers['x-api-key'] = key;
  return fetch(`${base}/items`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
};

const patchItem = (base, id, body, { key = TEST_KEY } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== null) headers['x-api-key'] = key;
  return fetch(`${base}/items/${id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(body),
  });
};

const deleteItem = (base, id, { key = TEST_KEY } = {}) => {
  const headers = {};
  if (key !== null) headers['x-api-key'] = key;
  return fetch(`${base}/items/${id}`, { method: 'DELETE', headers });
};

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
    headers: { 'Content-Type': 'application/json', 'x-api-key': TEST_KEY },
    body: '{not json',
  });
  assert.equal(res.status, 400);
}));

test('PATCH adjusts stock up and down', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  const sold = await patchItem(base, 1, { delta: -3 });
  assert.equal(sold.status, 200);
  assert.equal((await sold.json()).quantity, 9);
  const restocked = await patchItem(base, 1, { delta: 5 });
  assert.equal((await restocked.json()).quantity, 14);
}));

test('PATCH refuses a sale below zero stock', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 2, priceAud: 24 });
  const res = await patchItem(base, 1, { delta: -3 });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, 'insufficient-stock');
}));

test('PATCH on a missing item is 404', withServer(async (base) => {
  const res = await patchItem(base, 99, { delta: 1 });
  assert.equal(res.status, 404);
}));

test('DELETE removes an item, second delete is 404', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  const first = await deleteItem(base, 1);
  assert.equal(first.status, 204);
  const second = await deleteItem(base, 1);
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
  await patchItem(base, 1, { delta: -2 });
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

test('GET /low-stock lists the emptiest first, within the threshold', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  await postItem(base, { name: 'Linen Tea Towel', quantity: 2, priceAud: 12 });
  await postItem(base, { name: 'Ceramic Vase', quantity: 0, priceAud: 45 });
  const res = await fetch(`${base}/low-stock`);
  assert.equal(res.status, 200);
  const low = await res.json();
  assert.deepEqual(low.map((item) => item.name), ['Ceramic Vase', 'Linen Tea Towel']);
  // A tighter threshold drops the tea towel too.
  const strict = await (await fetch(`${base}/low-stock?threshold=1`)).json();
  assert.deepEqual(strict.map((item) => item.name), ['Ceramic Vase']);
}));

test('GET /low-stock rejects a bad threshold', withServer(async (base) => {
  const res = await fetch(`${base}/low-stock?threshold=-1`);
  assert.equal(res.status, 400);
  const nan = await fetch(`${base}/low-stock?threshold=abc`);
  assert.equal(nan.status, 400);
}));

test('GET /summary totals the shelf value', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  await postItem(base, { name: 'Linen Tea Towel', quantity: 2, priceAud: 12 });
  const summary = await (await fetch(`${base}/summary`)).json();
  assert.deepEqual(summary, { totalValueAud: 312, itemCount: 2, totalUnits: 14 });
}));

test('GET /summary on an empty shop is zeros, not an error', withServer(async (base) => {
  const summary = await (await fetch(`${base}/summary`)).json();
  assert.deepEqual(summary, { totalValueAud: 0, itemCount: 0, totalUnits: 0 });
  assert.deepEqual(await (await fetch(`${base}/low-stock`)).json(), []);
}));

test('low-stock follows sales: selling down moves an item onto the list', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 6, priceAud: 24 });
  assert.deepEqual(await (await fetch(`${base}/low-stock`)).json(), []);
  await patchItem(base, 1, { delta: -2 });
  const low = await (await fetch(`${base}/low-stock`)).json();
  assert.equal(low.length, 1);
  assert.equal(low[0].quantity, 4);
}));

// --- Day 4: validation at the boundary + API key auth ----------------------

test('reads stay public: GET endpoints need no key', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  for (const path of ['/items', '/changes', '/low-stock', '/summary']) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200, `${path} should be public`);
  }
}));

test('POST without a key is 401, and with the wrong key is 401', withServer(async (base) => {
  const missing = await postItem(base, { name: 'Mug', quantity: 1, priceAud: 1 }, { key: null });
  assert.equal(missing.status, 401);
  const wrong = await postItem(base, { name: 'Mug', quantity: 1, priceAud: 1 }, { key: 'wrong-key' });
  assert.equal(wrong.status, 401);
  // A shorter key is also just 401 — the constant-time compare must
  // not throw on a length mismatch.
  const short = await postItem(base, { name: 'Mug', quantity: 1, priceAud: 1 }, { key: 'x' });
  assert.equal(short.status, 401);
  // Nothing was written by any of them.
  assert.deepEqual(await (await fetch(`${base}/items`)).json(), []);
}));

test('PATCH and DELETE without a key are 401', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  assert.equal((await patchItem(base, 1, { delta: -1 }, { key: null })).status, 401);
  assert.equal((await deleteItem(base, 1, { key: null })).status, 401);
  // The item is untouched by both.
  assert.equal((await (await fetch(`${base}/items`)).json())[0].quantity, 12);
}));

test('POST rejects an unknown field and names it in details', withServer(async (base) => {
  const res = await postItem(base, { name: 'Mug', quantity: 1, priceAud: 1, reason: 'delivery' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'validation failed');
  assert.ok(body.details.some((detail) => detail.includes('reason')));
}));

test('POST rejects a fractional quantity, a negative price and a blank name', withServer(async (base) => {
  const fractional = await postItem(base, { name: 'Mug', quantity: 1.5, priceAud: 24 });
  assert.equal(fractional.status, 400);
  const negativePrice = await postItem(base, { name: 'Mug', quantity: 1, priceAud: -1 });
  assert.equal(negativePrice.status, 400);
  const stringPrice = await postItem(base, { name: 'Mug', quantity: 1, priceAud: 'free' });
  assert.equal(stringPrice.status, 400);
  const blankName = await postItem(base, { name: '   ', quantity: 1, priceAud: 24 });
  assert.equal(blankName.status, 400);
  assert.deepEqual(await (await fetch(`${base}/items`)).json(), []);
}));

test('POST trims the name before storing it', withServer(async (base) => {
  const res = await postItem(base, { name: '  Stoneware Mug  ', quantity: 1, priceAud: 24 });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).name, 'Stoneware Mug');
}));

test('PATCH rejects an unknown field and a fractional delta', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  const extra = await patchItem(base, 1, { delta: 1, note: 'restock' });
  assert.equal(extra.status, 400);
  assert.ok((await extra.json()).details.some((detail) => detail.includes('note')));
  const fractional = await patchItem(base, 1, { delta: 1.5 });
  assert.equal(fractional.status, 400);
  // The quantity is untouched by both rejected patches.
  assert.equal((await (await fetch(`${base}/items`)).json())[0].quantity, 12);
}));

test('validation reports every problem at once, not just the first', withServer(async (base) => {
  const res = await postItem(base, { name: '', quantity: -1, priceAud: -5, surprise: true });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.ok(body.details.length >= 4);
}));

// --- Day 5: low-stock webhooks + CSV export -------------------------------
// The webhook tests point the API at a tiny local receiver instead
// of a real supplier: the receiver records every POST it gets, so
// the test can say exactly what was sent. Firing is fire-and-
// forget (the PATCH returns before the POST lands), so the tests
// poll the receiver for up to 2 seconds instead of assuming the
// delivery has already happened.

function startReceiver() {
  const received = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      received.push({ url: req.url, body: JSON.parse(raw) });
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
  });
  return new Promise((resolve) =>
    server.listen(0, () =>
      resolve({ server, received, url: `http://localhost:${server.address().port}/hook` }),
    ),
  );
}

async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return await predicate();
}

const postWebhook = (base, body, { key = TEST_KEY } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (key !== null) headers['x-api-key'] = key;
  return fetch(`${base}/webhooks`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
};

const deleteWebhook = (base, id, { key = TEST_KEY } = {}) => {
  const headers = {};
  if (key !== null) headers['x-api-key'] = key;
  return fetch(`${base}/webhooks/${id}`, { method: 'DELETE', headers });
};

test('POST /webhooks registers a webhook, GET /webhooks lists it', withServer(async (base) => {
  const res = await postWebhook(base, { url: 'http://localhost:9/hook', threshold: 2 });
  assert.equal(res.status, 201);
  const hook = await res.json();
  assert.equal(hook.id, 1);
  assert.equal(hook.url, 'http://localhost:9/hook');
  assert.equal(hook.threshold, 2);
  assert.equal(hook.lastDelivery, null);
  // No threshold given: the documented default is 5.
  const second = await postWebhook(base, { url: 'https://supplier.example.com/hook' });
  assert.equal((await second.json()).threshold, 5);
  const listed = await (await fetch(`${base}/webhooks`)).json();
  assert.equal(listed.length, 2);
}));

test('POST /webhooks rejects a bad URL, a bad threshold and an unknown field', withServer(async (base) => {
  const ftp = await postWebhook(base, { url: 'ftp://supplier.example.com/hook' });
  assert.equal(ftp.status, 400);
  const bare = await postWebhook(base, { url: 'supplier.example.com/hook' });
  assert.equal(bare.status, 400);
  const negative = await postWebhook(base, { url: 'https://supplier.example.com/hook', threshold: -1 });
  assert.equal(negative.status, 400);
  const fractional = await postWebhook(base, { url: 'https://supplier.example.com/hook', threshold: 2.5 });
  assert.equal(fractional.status, 400);
  const extra = await postWebhook(base, { url: 'https://supplier.example.com/hook', note: 'supplier' });
  assert.equal(extra.status, 400);
  assert.ok((await extra.json()).details.some((detail) => detail.includes('note')));
  assert.deepEqual(await (await fetch(`${base}/webhooks`)).json(), []);
}));

test('POST /webhooks without a key is 401', withServer(async (base) => {
  const res = await postWebhook(base, { url: 'https://supplier.example.com/hook' }, { key: null });
  assert.equal(res.status, 401);
  assert.deepEqual(await (await fetch(`${base}/webhooks`)).json(), []);
}));

test('a sale that crosses the threshold fires the webhook once', withServer(async (base) => {
  const { server: receiver, received, url } = await startReceiver();
  try {
    await postItem(base, { name: 'Stoneware Mug', quantity: 6, priceAud: 24 });
    await postWebhook(base, { url, threshold: 5 });
    const sold = await patchItem(base, 1, { delta: -2 });
    assert.equal(sold.status, 200);
    assert.equal((await sold.json()).quantity, 4);
    assert.ok(await waitFor(() => received.length === 1), 'webhook should fire once');
    const payload = received[0].body;
    assert.equal(payload.event, 'low-stock');
    assert.equal(payload.threshold, 5);
    assert.equal(payload.itemCount, 1);
    assert.equal(payload.items[0].name, 'Stoneware Mug');
    assert.equal(payload.items[0].quantity, 4);
    // The delivery is recorded on the webhook, so the owner can
    // see the supplier got it without asking the supplier.
    assert.ok(await waitFor(async () => {
      const listed = await (await fetch(`${base}/webhooks`)).json();
      return listed[0].lastDelivery !== null && listed[0].lastDelivery.ok === true;
    }));
    const listed = await (await fetch(`${base}/webhooks`)).json();
    assert.equal(listed[0].lastDelivery.status, 200);
  } finally {
    await new Promise((resolve) => receiver.close(resolve));
  }
}));

test('a sale that stays above the threshold fires nothing', withServer(async (base) => {
  const { server: receiver, received, url } = await startReceiver();
  try {
    await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
    await postWebhook(base, { url, threshold: 5 });
    await patchItem(base, 1, { delta: -2 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(received.length, 0);
  } finally {
    await new Promise((resolve) => receiver.close(resolve));
  }
}));

test('a sale that stays below the threshold does not fire again', withServer(async (base) => {
  const { server: receiver, received, url } = await startReceiver();
  try {
    await postItem(base, { name: 'Stoneware Mug', quantity: 6, priceAud: 24 });
    await postWebhook(base, { url, threshold: 5 });
    await patchItem(base, 1, { delta: -2 }); // 6 -> 4: crosses, fires once
    assert.ok(await waitFor(() => received.length === 1));
    await patchItem(base, 1, { delta: -1 }); // 4 -> 3: already low, silent
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(received.length, 1);
  } finally {
    await new Promise((resolve) => receiver.close(resolve));
  }
}));

test('a dead webhook URL does not fail the sale, and the failure is recorded', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 6, priceAud: 24 });
  // Port 1 on localhost refuses connections immediately, so the
  // delivery fails fast instead of waiting out the 5s timeout.
  await postWebhook(base, { url: 'http://127.0.0.1:1/hook', threshold: 5 });
  const sold = await patchItem(base, 1, { delta: -2 });
  assert.equal(sold.status, 200);
  assert.ok(await waitFor(async () => {
    const listed = await (await fetch(`${base}/webhooks`)).json();
    return listed[0].lastDelivery !== null;
  }));
  const listed = await (await fetch(`${base}/webhooks`)).json();
  assert.equal(listed[0].lastDelivery.ok, false);
  assert.equal(typeof listed[0].lastDelivery.error, 'string');
}));

test('DELETE /webhooks removes it, second delete is 404, no key is 401', withServer(async (base) => {
  await postWebhook(base, { url: 'https://supplier.example.com/hook' });
  const noKey = await deleteWebhook(base, 1, { key: null });
  assert.equal(noKey.status, 401);
  const first = await deleteWebhook(base, 1);
  assert.equal(first.status, 204);
  const second = await deleteWebhook(base, 1);
  assert.equal(second.status, 404);
  assert.deepEqual(await (await fetch(`${base}/webhooks`)).json(), []);
}));

test('webhooks survive a server restart', withServer(async (base, store, dir) => {
  await postWebhook(base, { url: 'https://supplier.example.com/hook', threshold: 3 });
  const reloaded = new Store(path.join(dir, 'inventory.json'));
  assert.equal(reloaded.listWebhooks().length, 1);
  assert.equal(reloaded.listWebhooks()[0].threshold, 3);
}));

test('GET /export.csv downloads the shelf as CSV, public, quoted properly', withServer(async (base) => {
  await postItem(base, { name: 'Stoneware Mug', quantity: 12, priceAud: 24 });
  await postItem(base, { name: 'Mug, speckled', quantity: 2, priceAud: 28 });
  const res = await fetch(`${base}/export.csv`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="inventory.csv"');
  const text = await res.text();
  const lines = text.trim().split('\n');
  assert.equal(lines[0], 'id,name,quantity,priceAud,lineValueAud');
  assert.equal(lines[1], '1,Stoneware Mug,12,24,288');
  // A comma in the name is quoted, or the spreadsheet reads it
  // as two columns.
  assert.equal(lines[2], '2,"Mug, speckled",2,28,56');
}));

test('GET /export.csv on an empty shop is just the header row', withServer(async (base) => {
  const res = await fetch(`${base}/export.csv`);
  assert.equal(res.status, 200);
  assert.equal((await res.text()).trim(), 'id,name,quantity,priceAud,lineValueAud');
}));
