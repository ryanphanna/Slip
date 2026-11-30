// Read-only MCP tools for a `receipts:read` token. Every number comes from the
// same functions the web app, texts and recap use (printed-date months, CAD
// totals with other currencies apart, Transfer and Income left out), and every
// lookup is limited to the token's own account. Results are built field by
// field, so phone numbers, photo paths and other stored fields never leave.
const { loadAllReceipts, monthStatsFromDocs, topMerchants, countedDate, dateKey, isMonthKey, monthName } = require('./query');
const { getBudgetStatus } = require('./budget');
const { pointsFromDocs } = require('./loyalty');
const { accountsFromDocs } = require('./accounts');
const { formatMoney, alsoSpentLine, DEFAULT_CURRENCY, currencyOf } = require('./money');
const { resolveCategory, VALID_CATEGORIES } = require('./categories');
const { normalizeMerchant } = require('./validate');
const { invalidArgument } = require('./errors');

const SEARCH_DEFAULT_LIMIT = 10;
const SEARCH_MAX_LIMIT = 50;
const ITEMS_PER_RECEIPT = 20;
const QUERY_MAX_LENGTH = 100;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const READ_TOOLS = [
  {
    name: 'get_monthly_spending',
    description: 'Spending for one calendar month by category, with the top stores. Months follow the date printed on each receipt. Totals are CAD; other currencies are listed separately and never added in. Transfer and Income are not spending and are left out.',
    inputSchema: {
      type: 'object',
      properties: { month: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$', description: 'Month as YYYY-MM. Defaults to the current month.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'search_receipts',
    description: `Find receipts, newest first, by text (store, category or item name), date range and category. Returns at most ${SEARCH_MAX_LIMIT}. Lists Transfer and Income entries too, which are not spending: use get_monthly_spending for totals.`,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: QUERY_MAX_LENGTH, description: 'Text to match against the store, category, subcategory or item names.' },
        startDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'First day, YYYY-MM-DD (inclusive), by the date printed on the receipt.' },
        endDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Last day, YYYY-MM-DD (inclusive).' },
        category: { type: 'string', description: `One of: ${VALID_CATEGORIES.join(', ')}.` },
        limit: { type: 'integer', minimum: 1, maximum: SEARCH_MAX_LIMIT, description: `How many to return. Defaults to ${SEARCH_DEFAULT_LIMIT}.` },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_budget_status',
    description: 'This month\'s budget for each category: limit, spent and remaining (CAD). Categories with spending but no budget are included with a limit of 0.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_points',
    description: 'Loyalty points balance per program (PC Optimum, Scene+ and others), from the latest receipt that printed one, with what it is worth at least and points earned in the last six months.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_accounts',
    description: 'Cards and bank accounts seen in imported statements: kind, first and last line dates, months covered, months in between with no lines, number of lines, and the last month seen when nothing has come in since before last month. Only the last 4 digits of an account are kept; last4 is null for lines saved before they were. When such lines could belong to more than one account of that name, they are listed apart as "<name>, account not known" with accountNotKnown true.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

async function receiptData(from) {
  return (await loadAllReceipts(from)).map((doc) => ({ id: doc.id, ...doc.data() }));
}

const otherCurrencies = (byCurrency) => Object.fromEntries(Object.entries(byCurrency || {})
  .map(([code, v]) => [code, { total: v.total, count: v.count }]));

async function monthlySpending(from, args = {}) {
  const monthKey = args.month == null ? dateKey(new Date()).slice(0, 7) : args.month;
  if (!isMonthKey(monthKey)) throw invalidArgument('month must look like 2026-09');
  const { docs, total, categories, count, byCurrency } = monthStatsFromDocs(await receiptData(from), monthKey);
  const data = {
    month: monthKey,
    total,
    currency: DEFAULT_CURRENCY,
    receiptCount: count,
    categories: Object.entries(categories).sort(([, a], [, b]) => b - a).map(([category, amount]) => ({ category, amount })),
    topStores: topMerchants(docs).map(({ name, total: amount, count: visits }) => ({ store: name, total: amount, visits })),
    ...(byCurrency ? { alsoSpent: otherCurrencies(byCurrency) } : {}),
  };
  const label = `${monthName(monthKey)} ${monthKey.slice(0, 4)}`;
  const lines = [`${label}: ${formatMoney(total)} across ${count} ${count === 1 ? 'receipt' : 'receipts'}.`];
  if (data.categories.length) lines.push(data.categories.map((c) => `${c.category} ${formatMoney(c.amount)}`).join(', '));
  const also = alsoSpentLine(byCurrency);
  if (also) lines.push(also);
  return { text: lines.join('\n'), data };
}

function receiptSummary(doc) {
  const items = Array.isArray(doc.items) ? doc.items : [];
  return {
    id: doc.id,
    date: countedDate(doc),
    merchant: doc.merchant ? normalizeMerchant(doc.merchant) : null,
    total: typeof doc.total === 'number' ? doc.total : null,
    currency: currencyOf(doc),
    category: doc.category || null,
    subCategory: doc.subCategory || null,
    items: items.slice(0, ITEMS_PER_RECEIPT).map((item) => ({
      name: typeof item?.name === 'string' ? item.name : null,
      price: typeof item?.price === 'number' ? item.price : null,
      ...(typeof item?.quantity === 'number' ? { quantity: item.quantity } : {}),
    })),
    ...(items.length > ITEMS_PER_RECEIPT ? { moreItems: items.length - ITEMS_PER_RECEIPT } : {}),
  };
}

async function searchReceipts(from, args = {}) {
  const { query, startDate, endDate, category, limit } = args;
  if (query != null && typeof query !== 'string') throw invalidArgument('query must be text');
  if (startDate != null && !(typeof startDate === 'string' && DAY.test(startDate))) throw invalidArgument('startDate must look like 2026-09-01');
  if (endDate != null && !(typeof endDate === 'string' && DAY.test(endDate))) throw invalidArgument('endDate must look like 2026-09-30');
  let wanted = null;
  if (category != null) {
    wanted = resolveCategory(category);
    if (!wanted) throw invalidArgument(`Unknown category. Use one of: ${VALID_CATEGORIES.join(', ')}`);
  }
  const max = Math.min(Math.max(Math.floor(Number(limit)) || SEARCH_DEFAULT_LIMIT, 1), SEARCH_MAX_LIMIT);
  const needle = (query || '').trim().slice(0, QUERY_MAX_LENGTH).toLowerCase();

  const matches = (await receiptData(from)).filter((doc) => {
    const day = countedDate(doc);
    if ((startDate || endDate) && day == null) return false;
    if (startDate && day < startDate) return false;
    if (endDate && day > endDate) return false;
    if (wanted && resolveCategory(doc.category) !== wanted) return false;
    if (!needle) return true;
    const text = [doc.merchant && normalizeMerchant(doc.merchant), doc.category, doc.subCategory,
      ...(Array.isArray(doc.items) ? doc.items.map((item) => item?.name) : [])];
    return text.some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
  });
  matches.sort((a, b) => (countedDate(b) || '').localeCompare(countedDate(a) || '')
    || (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

  const receipts = matches.slice(0, max).map(receiptSummary);
  const data = { matched: matches.length, returned: receipts.length, hasMore: matches.length > receipts.length, receipts };
  const shown = receipts.slice(0, 5).map((r) => `${r.date || 'no date'} ${r.merchant || 'Unknown store'} ${r.total == null ? '' : formatMoney(r.total, r.currency)}`.trim());
  const text = [`${matches.length} matching ${matches.length === 1 ? 'receipt' : 'receipts'}${data.hasMore ? `, showing ${receipts.length}` : ''}.`, ...shown].join('\n');
  return { text, data };
}

async function budgetStatus(from) {
  const { report, otherSpend } = await getBudgetStatus(from);
  const budgets = report.map(({ category, limit, spent, remaining, percentage }) => ({ category, limit, spent, remaining, percentage }));
  const data = { month: dateKey(new Date()).slice(0, 7), currency: DEFAULT_CURRENCY, budgets, ...(Object.keys(otherSpend).length ? { alsoSpent: otherCurrencies(otherSpend) } : {}) };
  const withLimit = budgets.filter((b) => b.limit > 0);
  const lines = withLimit.length
    ? withLimit.map((b) => `${b.category}: ${formatMoney(b.spent)} of ${formatMoney(b.limit)} (${b.percentage}%)`)
    : ['No budgets set.'];
  const also = alsoSpentLine(otherSpend, { note: 'not counted in budgets' });
  if (also) lines.push(also);
  return { text: lines.join('\n'), data };
}

async function points(from) {
  const programs = pointsFromDocs(await receiptData(from)).map((p) => ({
    program: p.name,
    balance: p.balance,
    balanceDate: p.balanceDate,
    balanceStore: p.balanceStore,
    worthAtLeast: p.worthAtLeast,
    stores: p.stores,
    earnedByMonth: p.earnedByMonth,
  }));
  const withBalance = programs.filter((p) => p.balance != null);
  const text = withBalance.length
    ? withBalance.map((p) => `${p.program}: ${p.balance.toLocaleString('en-CA')} points${p.worthAtLeast != null ? ` (at least ${formatMoney(p.worthAtLeast)})` : ''} as of ${p.balanceDate}`).join('\n')
    : 'No points balances found on your receipts.';
  return { text, data: { programs } };
}

async function accounts(from) {
  const list = accountsFromDocs(await receiptData(from));
  const text = list.length
    ? list.map((a) => `${a.name}${a.last4 ? ` ending ${a.last4}` : ''} (${a.kind}): ${a.firstDate} to ${a.lastDate}, ${a.chargeCount} ${a.chargeCount === 1 ? 'line' : 'lines'}${a.noStatementSince ? `, nothing since ${a.noStatementSince}` : ''}`).join('\n')
    : 'No imported statements found.';
  return { text, data: { accounts: list } };
}

const HANDLERS = {
  get_monthly_spending: monthlySpending,
  search_receipts: searchReceipts,
  get_budget_status: budgetStatus,
  get_points: points,
  get_accounts: accounts,
};

// Returns { text, data } for a read tool. Throws invalid-argument for bad input.
async function runReadTool(name, from, args) {
  if (args != null && (typeof args !== 'object' || Array.isArray(args))) throw invalidArgument('arguments must be an object');
  return HANDLERS[name](from, args || {});
}

module.exports = { READ_TOOLS, runReadTool, SEARCH_MAX_LIMIT, ITEMS_PER_RECEIPT };
