const admin = require('firebase-admin');
const { aggregateSpendingByCategory, currentMonthDocs } = require('./query');
const { isSpendingCategory, resolveCategory } = require('./categories');
const { round2 } = require('./money');

function getDocId(from, category) {
  const safeFrom = (from || 'unknown').replace(/[^a-zA-Z0-9]/g, '');
  const safeCategory = (category || 'Other').toLowerCase().replace(/[^a-zA-Z0-9]/g, '');
  return `${safeFrom}_${safeCategory}`;
}

async function setBudget(from, category, limit) {
  const db = admin.firestore();
  const docId = getDocId(from, category);
  const cleanCategory = (category || 'Other').trim();
  // Transfer and Income are not spending, so a budget on them never fills.
  if (!isSpendingCategory(cleanCategory)) throw new Error(`No budgets for ${cleanCategory}: it isn't counted as spending.`);
  const cleanLimit = Math.max(0, Number(limit) || 0);

  await db.collection('budgets').doc(docId).set({
    from: from.trim(),
    category: cleanCategory,
    limit: cleanLimit,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return { category: cleanCategory, limit: cleanLimit };
}

// What was typed for a budget (BUDGET text or the web app): the canonical
// category and limit, or `error` ('unknown-category', 'not-spending',
// 'bad-limit') saying what was wrong. A limit of 0 means no budget.
function checkBudgetInput(typedCategory, limit) {
  const category = resolveCategory(typedCategory);
  if (!category) return { error: 'unknown-category' };
  if (!isSpendingCategory(category)) return { error: 'not-spending', category };
  const value = typeof limit === 'string' && limit.trim() ? Number(limit) : limit;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return { error: 'bad-limit', category };
  return { category, limit: round2(value) };
}

async function getBudget(from, category) {
  const db = admin.firestore();
  const docId = getDocId(from, category);
  const doc = await db.collection('budgets').doc(docId).get();
  return doc.exists ? doc.data() : null;
}

// This month's spend in `category` from aggregateSpendingByCategory's
// `categories` map, matching the name case-insensitively (0 when none).
function spentIn(categories, category) {
  const wanted = String(category || '').toLowerCase();
  const key = Object.keys(categories || {}).find(k => k.toLowerCase() === wanted);
  return key ? categories[key] : 0;
}

async function getAllBudgets(from) {
  const db = admin.firestore();
  const snapshot = await db.collection('budgets')
    .where('from', '==', from)
    .get();
  return snapshot.docs.map(doc => doc.data());
}

// One row per budget, then one per unbudgeted category with spending, from a
// `categories` spend map (aggregateSpendingByCategory). Pure, so the BUDGET
// text (this month) and the recap page (any month) build rows the same way.
function budgetRows(budgets, spentMap) {
  const budgeted = new Set(budgets.map((b) => b.category.toLowerCase()));
  const report = budgets.map((b) => {
    const spent = spentIn(spentMap, b.category);
    return {
      category: b.category,
      limit: b.limit,
      spent,
      remaining: round2(b.limit - spent),
      percentage: b.limit > 0 ? Math.round((spent / b.limit) * 100) : 0,
    };
  });
  for (const [cat, spent] of Object.entries(spentMap || {})) {
    if (!budgeted.has(cat.toLowerCase())) {
      report.push({ category: cat, limit: 0, spent, remaining: round2(-spent), percentage: 0 });
    }
  }
  return report;
}

// Budgets are CAD limits: only CAD spend counts toward them. Spend in other
// currencies is returned separately as `otherSpend` ({ USD: { total, count } }).
async function getBudgetStatus(from) {
  const budgets = await getAllBudgets(from);
  // Current month's receipts, by printed date (sent date when none was read)
  const docs = await currentMonthDocs(from);
  const { categories: spentMap, byCurrency } = aggregateSpendingByCategory(docs);
  return { report: budgetRows(budgets, spentMap), otherSpend: byCurrency || {} };
}

// One category's budget this month for a receipt confirmation, or null when
// it has no budget above 0. Reads the month's receipts only when there is one.
async function getCategoryBudgetStatus(from, category) {
  const budget = await getBudget(from, category);
  if (!budget || !(budget.limit > 0)) return null;
  const { categories } = aggregateSpendingByCategory(await currentMonthDocs(from));
  const spent = spentIn(categories, category);
  return { category: budget.category, limit: budget.limit, spent, remaining: round2(budget.limit - spent) };
}

async function getBudgetReport(from) {
  return (await getBudgetStatus(from)).report;
}

module.exports = { setBudget, checkBudgetInput, budgetRows, getBudget, getAllBudgets, getBudgetReport, getBudgetStatus, getCategoryBudgetStatus, spentIn };
