const admin = require('firebase-admin');
const { aggregateSpendingByCategory, currentMonthDocs } = require('./query');
const { isSpendingCategory } = require('./categories');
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

// Budgets are CAD limits: only CAD spend counts toward them. Spend in other
// currencies is returned separately as `otherSpend` ({ USD: { total, count } }).
async function getBudgetStatus(from) {
  // Get all budgets
  const budgets = await getAllBudgets(from);
  const budgetMap = {};
  for (const b of budgets) {
    budgetMap[b.category.toLowerCase()] = b.limit;
  }

  // Current month's receipts, by printed date (sent date when none was read)
  const docs = await currentMonthDocs(from);
  const { categories: spentMap, byCurrency } = aggregateSpendingByCategory(docs);

  // Combine into status report
  const report = [];
  
  // 1. Add categories with budgets
  for (const b of budgets) {
    const spent = spentIn(spentMap, b.category);
    report.push({
      category: b.category,
      limit: b.limit,
      spent,
      remaining: round2(b.limit - spent),
      percentage: b.limit > 0 ? Math.round((spent / b.limit) * 100) : 0,
    });
  }

  // 2. Add categories that had spending but no budget
  for (const [cat, spent] of Object.entries(spentMap)) {
    if (budgetMap[cat.toLowerCase()] === undefined) {
      report.push({
        category: cat,
        limit: 0,
        spent,
        remaining: round2(-spent),
        percentage: 0,
      });
    }
  }

  return { report, otherSpend: byCurrency || {} };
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

module.exports = { setBudget, getBudget, getAllBudgets, getBudgetReport, getBudgetStatus, getCategoryBudgetStatus, spentIn };
