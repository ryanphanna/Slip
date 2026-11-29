const admin = require('firebase-admin');
const { DEFAULT_CURRENCY, currencyOf, round2 } = require('./money');
const { isSpending, isSpendingCategory } = require('./categories');
const { normalizeMerchant } = require('./validate');

function findLatestReceiptForSender(snapshotDocs, from) {
  for (const doc of snapshotDocs) {
    if (doc.get('from') === from) return doc.data();
  }
  return null;
}

function aggregateOneCurrency(docs) {
  let total = 0;
  const categories = {};

  for (const d of docs) {
    if (d.total == null) continue;
    total += d.total;

    if (Array.isArray(d.items) && d.items.length > 0) {
      let sumItems = 0;
      for (const item of d.items) {
        // A Transfer or Income item on a spending receipt counts under the receipt's category.
        const itemCat = (isSpendingCategory(item.category) && item.category) || d.category || 'Other';
        const itemPrice = item.price || 0;
        categories[itemCat] = (categories[itemCat] || 0) + itemPrice;
        sumItems += itemPrice;
      }
      // Allocate the difference (tax/tips/rounding) to the main category
      const diff = d.total - sumItems;
      if (Math.abs(diff) > 0.001) {
        const mainCat = d.category || 'Other';
        categories[mainCat] = (categories[mainCat] || 0) + diff;
      }
    } else {
      const cat = d.category || 'Other';
      categories[cat] = (categories[cat] || 0) + d.total;
    }
  }

  // Round values to 2 decimal places
  const roundedCategories = {};
  for (const [cat, amt] of Object.entries(categories)) {
    roundedCategories[cat] = round2(amt);
  }

  return {
    total: round2(total),
    categories: roundedCategories,
  };
}

// Totals are CAD (missing currency = CAD). Other currencies are never added in;
// they appear only under `byCurrency` as { total, categories, count } (key
// omitted when there are none). Transfer and Income entries are skipped.
function aggregateSpendingByCategory(docs) {
  const primary = [];
  const others = {};
  for (const d of docs.filter(isSpending)) {
    const code = currencyOf(d);
    if (code === DEFAULT_CURRENCY) primary.push(d);
    else (others[code] = others[code] || []).push(d);
  }
  const result = aggregateOneCurrency(primary);
  const codes = Object.keys(others);
  if (codes.length > 0) {
    result.byCurrency = {};
    for (const code of codes) {
      result.byCurrency[code] = { ...aggregateOneCurrency(others[code]), count: others[code].length };
    }
  }
  return result;
}

// Receipt count for the CAD headline, so "$X across N receipts" matches X.
function countPrimary(docs) {
  return docs.filter((d) => isSpending(d) && currencyOf(d) === DEFAULT_CURRENCY).length;
}

// SUMMARY: this month by printed date, the same rule as the recap page.
async function getMonthlyStats(from) {
  const monthKey = dateKey(new Date()).slice(0, 7);
  const docs = (await loadAllReceipts(from)).map((doc) => doc.data());
  const { docs: _monthDocs, ...stats } = monthStatsFromDocs(docs, monthKey);
  return stats;
}

// TOTAL: filtered on the printed date, so a receipt sent in a later month
// still counts in the month it was bought.
async function getSpendingStats(from, startDate) {
  const all = (await loadAllReceipts(from)).map((doc) => doc.data());
  const start = startDate ? dateKey(startDate) : null;
  const docs = start ? all.filter((d) => { const day = countedDate(d); return day != null && day >= start; }) : all;
  const { total, categories, byCurrency } = aggregateSpendingByCategory(docs);
  return { total, categories, count: countPrimary(docs), ...(byCurrency ? { byCurrency } : {}) };
}

async function getLastReceipt(from) {
  const db = admin.firestore();
  const snapshot = await db.collection('receipts')
    .where('from', '==', from)
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();

  return snapshot.empty ? null : snapshot.docs[0].data();
}

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function isMonthKey(value) {
  return typeof value === 'string' && MONTH_KEY.test(value);
}

// "2026-01" -> "2025-12"; "2026-09" -> "2026-10" with offset 1.
function shiftMonthKey(monthKey, offset) {
  const [year, month] = monthKey.split('-').map(Number);
  const index = year * 12 + (month - 1) + offset;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

function monthName(monthKey) {
  return MONTH_NAMES[Number(monthKey.slice(5, 7)) - 1];
}

// One month's stats from already-loaded receipt data, filtered on the
// purchase date. This is the single month rule the monthly recap (SMS and
// Notifications card) and the web recap page share, so their numbers match.
// Spending only: the recap page's receipt list matches its headline count.
function monthStatsFromDocs(docs, monthKey) {
  const startDate = `${monthKey}-01`;
  const endDate = `${shiftMonthKey(monthKey, 1)}-01`;
  const monthDocs = docs.filter((doc) => {
    if (!isSpending(doc)) return false;
    const day = countedDate(doc);
    return day != null && day >= startDate && day < endDate;
  });
  const { total, categories, byCurrency } = aggregateSpendingByCategory(monthDocs);
  return { total, categories, count: countPrimary(monthDocs), ...(byCurrency ? { byCurrency } : {}), month: monthName(monthKey), monthKey, docs: monthDocs };
}

const TOP_MERCHANT_LIMIT = 5;

// Where the most CAD went: same `total` field, CAD-only and spending-only
// rules as the recap total, so the list is always a subset of the headline number.
function topMerchants(docs, limit = TOP_MERCHANT_LIMIT) {
  const byKey = new Map();
  for (const doc of docs) {
    if (doc.total == null || !isSpending(doc) || currencyOf(doc) !== DEFAULT_CURRENCY) continue;
    const name = (doc.merchant || '').trim() || 'Unknown merchant';
    const key = name.toLowerCase();
    const entry = byKey.get(key) || { name, total: 0, count: 0 };
    // Same store typed in different case: prefer a capitalized spelling.
    if (entry.name === entry.name.toLowerCase() && name !== name.toLowerCase()) entry.name = name;
    entry.total += doc.total;
    entry.count += 1;
    byKey.set(key, entry);
  }
  return [...byKey.values()]
    .map((entry) => ({ ...entry, total: round2(entry.total) }))
    .filter((entry) => entry.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
    .slice(0, limit);
}

const YEAR_TOP_MERCHANT_LIMIT = 10;

// One year's spending (RYN-869): twelve monthStatsFromDocs months, so each
// bar matches that month's recap, and the year's totals, categories and top
// stores from the same receipts. CAD only; other currencies under byCurrency.
function yearStatsFromDocs(docs, year) {
  const months = [];
  const yearDocs = [];
  for (let month = 1; month <= 12; month += 1) {
    const { docs: monthDocs, categories: _categories, ...stats } = monthStatsFromDocs(docs, `${year}-${String(month).padStart(2, '0')}`);
    months.push(stats);
    yearDocs.push(...monthDocs);
  }
  const { total, categories, byCurrency } = aggregateSpendingByCategory(yearDocs);
  return {
    year,
    total,
    count: countPrimary(yearDocs),
    categories,
    ...(byCurrency ? { byCurrency } : {}),
    months,
    topMerchants: topMerchants(yearDocs, YEAR_TOP_MERCHANT_LIMIT),
  };
}

// Every year with spending on it by counted date, newest first.
function spendingYears(docs) {
  const years = new Set();
  for (const doc of docs) {
    const day = isSpending(doc) ? countedDate(doc) : null;
    if (day) years.add(Number(day.slice(0, 4)));
  }
  return [...years].sort((a, b) => b - a);
}

async function loadAllReceipts(from) {
  const snapshot = await admin.firestore().collection('receipts').where('from', '==', from).get();
  return snapshot.docs;
}

// This month's receipts by counted date (budgets and the weekly budget text).
async function currentMonthDocs(from) {
  const monthKey = dateKey(new Date()).slice(0, 7);
  const docs = (await loadAllReceipts(from)).map((doc) => doc.data());
  return monthStatsFromDocs(docs, monthKey).docs;
}

async function getLastMonthStats(from) {
  const now = new Date();
  const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const monthKey = dateKey(startOfLastMonth).slice(0, 7);
  const docs = (await loadAllReceipts(from)).map((doc) => doc.data());
  const { docs: _monthDocs, ...stats } = monthStatsFromDocs(docs, monthKey);
  return stats;
}

// The day a receipt counts on: its printed date, or the day it was sent when
// no date was read, so undated receipts still show up in monthly numbers.
function countedDate(doc) {
  if (typeof doc.date === 'string') return doc.date;
  const sent = doc.createdAt?.toDate ? doc.createdAt.toDate() : doc.createdAt;
  return sent instanceof Date && !Number.isNaN(sent.getTime()) ? dateKey(sent) : null;
}

function dateKey(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_DAYS = 365.25 / 12;
// How often a charge repeats, from the usual gap in days between charges.
// `upTo` is the longest gap that still counts; `days` is the nominal period.
const FREQUENCIES = [
  { frequency: 'weekly', upTo: 10, days: 7 },
  { frequency: 'every two weeks', upTo: 20, days: 14 },
  { frequency: 'monthly', upTo: 45, days: MONTH_DAYS },
  { frequency: 'every two months', upTo: 75, days: MONTH_DAYS * 2 },
  { frequency: 'every three months', upTo: 135, days: MONTH_DAYS * 3 },
  { frequency: 'twice a year', upTo: 250, days: MONTH_DAYS * 6 },
  { frequency: 'yearly', upTo: 450, days: 365.25 },
];

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const dayNumber = (day) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

// One store's recurring charges, oldest first, as a subscription row. A
// store with one charge so far is taken as monthly.
function subscriptionRow(merchant, charges, today) {
  const latest = charges[charges.length - 1];
  const sameCurrency = charges.filter((c) => currencyOf(c) === currencyOf(latest));
  const typicalAmount = round2(median(sameCurrency.map((c) => c.total)));
  const days = [...new Set(charges.map((c) => c.day))].map(dayNumber);
  const gaps = days.slice(1).map((day, i) => day - days[i]);
  const everyDays = gaps.length ? Math.round(median(gaps)) : null;
  const known = everyDays == null ? FREQUENCIES[2] : FREQUENCIES.find((f) => everyDays <= f.upTo);
  const periodDays = known ? known.days : everyDays;
  const monthlyCost = round2(typicalAmount * (MONTH_DAYS / periodDays));
  return {
    merchant,
    amount: latest.total,
    category: latest.category,
    currency: latest.currency,
    lastBilled: latest.day,
    typicalAmount,
    frequency: known ? known.frequency : 'irregular',
    everyDays,
    chargeCount: charges.length,
    monthlyCost,
    yearlyCost: round2(monthlyCost * 12),
    // Not charged for a period and a half (plus two weeks' slack): may have ended.
    active: today - dayNumber(latest.day) <= periodDays * 1.5 + 14,
  };
}

// Recurring charges (receipts and statement entries tagged isSubscription),
// one row per store, dated by the printed date like every total. Each row has
// the typical amount, how often it repeats, the last charge and the monthly
// and yearly cost. `subscriptions` are the ones still charging, biggest
// monthly cost first; `endedSubscriptions` the ones that seem to have
// stopped. The overhead is the active monthly cost in CAD, other currencies
// apart in `overheadByCurrency`. Transfer, Income and Rent are never subscriptions.
function isRent(data) {
  const is = (v) => typeof v === 'string' && v.trim().toLowerCase() === 'rent';
  return is(data.subCategory) || is(data.merchant);
}

function subscriptionsFromDocs(docs, now = new Date()) {
  const byStore = new Map();
  for (const data of docs) {
    if (data.isSubscription !== true || !data.merchant || data.total == null || !isSpending(data)) continue;
    // A refund from a subscription store is not a charge.
    if (data.type === 'refund') continue;
    // Rent is housing, not a subscription.
    if (isRent(data)) continue;
    const day = countedDate(data);
    if (!day) continue;
    const merchant = normalizeMerchant(data.merchant);
    const key = merchant.toLowerCase();
    const store = byStore.get(key) || { merchant, charges: [] };
    store.charges.push({ ...data, day });
    byStore.set(key, store);
  }
  const today = dayNumber(dateKey(now));
  const rows = [...byStore.values()].map(({ merchant, charges }) => subscriptionRow(merchant, charges.sort((a, b) => a.day.localeCompare(b.day)), today));
  const subscriptions = rows.filter((s) => s.active).sort((a, b) => b.monthlyCost - a.monthlyCost || a.merchant.localeCompare(b.merchant));
  const endedSubscriptions = rows.filter((s) => !s.active).sort((a, b) => b.lastBilled.localeCompare(a.lastBilled));
  const overheadByCurrency = {};
  for (const s of subscriptions) {
    const code = currencyOf(s);
    overheadByCurrency[code] = round2((overheadByCurrency[code] || 0) + s.monthlyCost);
  }
  const { [DEFAULT_CURRENCY]: cadOverhead = 0, ...otherOverhead } = overheadByCurrency;
  return {
    subscriptions,
    endedSubscriptions,
    totalMonthlyOverhead: cadOverhead,
    totalYearlyCost: round2(cadOverhead * 12),
    currency: DEFAULT_CURRENCY,
    ...(Object.keys(otherOverhead).length ? { overheadByCurrency: otherOverhead } : {}),
  };
}

module.exports = { topMerchants, yearStatsFromDocs, spendingYears, getMonthlyStats, getLastMonthStats, monthStatsFromDocs, loadAllReceipts, currentMonthDocs, countedDate, dateKey, isMonthKey, shiftMonthKey, monthName, getSpendingStats, getLastReceipt, findLatestReceiptForSender, aggregateSpendingByCategory, subscriptionsFromDocs };
