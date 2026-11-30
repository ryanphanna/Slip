// Helpers for loading a receipts file made by an AI assistant from receipt
// emails (docs/AI_RECEIPTS.md, CIV-1159).

const { round2 } = require('./money');
const { sameStore } = require('./store-match');

const DAY_MS = 86400000;
const dayGap = (a, b) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;

// A refund's amount as money back, whichever sign the file used: Slip saves
// refunds negative, a file may write them positive with type refund.
const signedTotal = (r) => (r.type === 'refund' || r.total < 0 ? -1 : 1) * Math.abs(r.total);

// Receipts in the file that are already in Slip (texted in, or imported
// another way), where Slip's own duplicate check needs the exact store
// spelling and date. A match is the same amount (a purchase never matches a refund) and currency, a store name
// sharing a word, and a date at most `maxDays` apart. Each existing receipt
// matches at most one file receipt, same-day matches first, so two real
// identical coffees two days apart are not both dropped. Returns a Map of
// file index -> existing receipt.
function matchExisting(receipts, existing, { maxDays = 2 } = {}) {
  const matches = new Map();
  const claimed = new Set();
  const candidates = existing.filter((doc) => doc.date && typeof doc.total === 'number');
  for (const pass of [0, maxDays]) {
    receipts.forEach((receipt, index) => {
      if (matches.has(index) || !receipt.date || typeof receipt.total !== 'number') return;
      const found = candidates.find((doc) => !claimed.has(doc.id)
        && Math.abs(signedTotal(doc) - signedTotal(receipt)) < 0.005
        && (doc.currency || 'CAD') === (receipt.currency || 'CAD')
        && dayGap(doc.date, receipt.date) <= pass
        && sameStore(doc.merchant, receipt.merchant));
      if (found) {
        claimed.add(found.id);
        matches.set(index, found);
      }
    });
  }
  return matches;
}


// Item prices are line totals in Slip. When an assistant wrote unit prices
// with a quantity instead, and only the line totals add up to the subtotal
// (or the total when there is no subtotal and tax), returns the items with
// line totals; otherwise returns them unchanged.
function lineTotalItems(receipt) {
  const items = receipt.items;
  if (!Array.isArray(items) || !items.some((item) => (item.quantity || 1) > 1)) return items;
  const target = typeof receipt.subtotal === 'number' ? receipt.subtotal
    : receipt.tax == null ? receipt.total : null;
  if (typeof target !== 'number') return items;
  const sum = (list) => list.reduce((total, item) => total + (item.price || 0), 0);
  const lines = items.map((item) => ({ ...item, price: round2((item.price || 0) * (item.quantity || 1)) }));
  const close = (a) => Math.abs(a - target) <= 0.05;
  return close(sum(lines)) && !close(sum(items)) ? lines : items;
}

module.exports = { matchExisting, lineTotalItems };
