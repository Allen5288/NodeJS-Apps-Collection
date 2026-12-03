// webhooks.js — low-stock webhooks for the InventoryApi case.
// Why this file exists: the owner checks the low-stock list on
// Monday, but a sale on Tuesday can empty the shelf before Monday
// comes. A webhook lets the shop's supplier (or a Slack-style
// notifier) hear about it the moment an item drops below its
// reorder level, instead of at the next manual check.
// Design: this module owns the webhook shape and the HTTP call;
// the store owns persistence (webhooks live in inventory.json
// next to the items); the server decides WHEN to fire — only when
// an item crosses its threshold, never on every sale, so the
// supplier gets one message per crossing, not one per mug sold.
// A failed delivery never fails the stock change that caused it:
// the PATCH already returned 200, so the failure is recorded on
// the webhook (lastDelivery) where the owner can see it.

const WEBHOOK_TIMEOUT_MS = 5000;

// The payload the supplier receives: the event, when it happened,
// which threshold was crossed, and the full low-stock list at that
// threshold — not just the one item — so the supplier can see the
// whole reorder in one message.
function lowStockPayload(items, threshold) {
  return {
    event: 'low-stock',
    generatedAt: new Date().toISOString(),
    threshold,
    itemCount: items.length,
    items: items.map((item) => ({
      id: item.id,
      name: item.name,
      quantity: item.quantity,
      priceAud: item.priceAud,
    })),
  };
}

// POST the payload. Never throws: a dead supplier, a 500 from the
// receiver, or a timeout all come back as { ok: false, ... } so the
// caller can record the outcome instead of crashing the request
// that triggered the fire. The 5-second timeout stops one slow
// supplier from holding the delivery — and the store save after it
// — open forever.
async function postWebhook(url, payload) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export { WEBHOOK_TIMEOUT_MS, lowStockPayload, postWebhook };
