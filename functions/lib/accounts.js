// The cards and bank accounts seen in imported statements (RYN-871). Every
// statement line saved in Slip carries `statement: { account, date, amount,
// description }`: the statement entries and the receipts a line was matched
// to. Grouped by that account label; months come from the statement line's
// date, so a month where every charge matched a receipt still counts.
//
// The import saves labels without account digits (statement-import `label`)
// and the last 4 apart as `statement.accountLast4`, so accounts group by
// name and last 4: "Simplii No Fee Chequing" 8956 and 1250 stay two rows.
// Lines saved before last 4 was kept have none until the backfill fills it
// (scripts/backfill-account-last4.js). Older name variants show under one
// name (ACCOUNT_ALIASES).
const { dateKey, isMonthKey, shiftMonthKey } = require('./query');

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Same test the import uses to read a line as a bank line.
function accountKind(name) {
  return /chequing|savings/i.test(name) ? 'chequing' : 'credit card';
}

// The last 4 digits of a label, never more.
function lastFour(name) {
  const digits = String(name).match(/(\d{4,})\s*$/);
  return digits ? digits[1].slice(-4) : null;
}

const displayName = (name) => String(name).replace(/\s*\d{3,}\s*/g, ' ').replace(/\s+/g, ' ').trim();

// Older lines were saved under other names for the same account. Shown under
// the name on the right; stored data is left as it is. Keys are lower case.
const ACCOUNT_ALIASES = {
  'amex marriott': 'Amex Marriott Bonvoy',
  'simplii chequing': 'Simplii No Fee Chequing',
};

function canonicalName(name) {
  return ACCOUNT_ALIASES[name.toLowerCase()] || name;
}

// Lines with no last 4 under a name whose other lines have one: with one last
// 4 they are that account; with several, which one is not known, so they stay
// their own row (`accountNotKnown`), labelled, with no gaps or warning.
function placeLinesWithoutLastFour(rows) {
  const byName = new Map();
  for (const row of rows) {
    const list = byName.get(row.name) || [];
    list.push(row);
    byName.set(row.name, list);
  }
  const placed = [];
  for (const [name, list] of byName) {
    const unknown = list.find((row) => !row.last4);
    const known = list.filter((row) => row.last4);
    if (!unknown || !known.length) { placed.push(...list); continue; }
    if (known.length === 1) {
      known[0].dates.push(...unknown.dates);
      for (const month of unknown.months) known[0].months.add(month);
      placed.push(known[0]);
      continue;
    }
    placed.push(...known, { ...unknown, name: `${name}, account not known`, accountNotKnown: true });
  }
  return placed;
}

// Months from `first` to `last` (YYYY-MM), inclusive.
function monthsBetween(first, last) {
  const months = [];
  for (let month = first; month <= last; month = shiftMonthKey(month, 1)) months.push(month);
  return months;
}

// One row per account, most recent first: { name, kind, last4, firstDate,
// lastDate, months, gaps, chargeCount, noStatementSince }. `gaps` are months
// between the first and last with no lines (the card may just have gone
// unused). `noStatementSince` is the latest month with lines when that is
// before last month; this month's statement isn't expected yet.
function accountsFromDocs(docs, now = new Date()) {
  const byAccount = new Map();
  for (const doc of docs) {
    const account = typeof doc?.statement?.account === 'string' ? doc.statement.account.trim() : '';
    const date = doc?.statement?.date;
    if (!account || typeof date !== 'string' || !DAY.test(date)) continue;
    const saved = doc.statement.accountLast4;
    const last4 = typeof saved === 'string' && /^\d{4}$/.test(saved) ? saved : lastFour(account);
    const name = canonicalName(displayName(account) || account);
    const key = `${name}|${last4 || ''}`;
    const row = byAccount.get(key) || { name, last4, dates: [], months: new Set() };
    row.dates.push(date);
    row.months.add(date.slice(0, 7));
    byAccount.set(key, row);
  }
  const lastMonth = shiftMonthKey(dateKey(now).slice(0, 7), -1);
  return placeLinesWithoutLastFour([...byAccount.values()]).map(({ name, last4, dates, months, accountNotKnown }) => {
    dates.sort();
    const covered = [...months].filter(isMonthKey).sort();
    const first = covered[0];
    const last = covered.at(-1);
    return {
      name,
      kind: accountKind(name),
      last4,
      firstDate: dates[0],
      lastDate: dates.at(-1),
      months: covered,
      gaps: accountNotKnown ? [] : monthsBetween(first, last).filter((month) => !months.has(month)),
      chargeCount: dates.length,
      noStatementSince: !accountNotKnown && last < lastMonth ? last : null,
      ...(accountNotKnown ? { accountNotKnown: true } : {}),
    };
  }).sort((a, b) => b.lastDate.localeCompare(a.lastDate) || a.name.localeCompare(b.name) || String(a.last4).localeCompare(String(b.last4)));
}

module.exports = { accountsFromDocs, accountKind, lastFour, ACCOUNT_ALIASES };
