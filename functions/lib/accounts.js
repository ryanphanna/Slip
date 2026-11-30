// The cards and bank accounts seen in imported statements (RYN-871). Every
// statement line saved in Slip carries `statement: { account, date, amount,
// description }`: the statement entries and the receipts a line was matched
// to. Grouped by that account label; months come from the statement line's
// date, so a month where every charge matched a receipt still counts.
//
// The import saves labels without account digits (statement-import `label`),
// so last 4 is only filled when a label still carries 4 digits, and two
// accounts that differ only by their digits show as one.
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
    const row = byAccount.get(account) || { account, dates: [], months: new Set() };
    row.dates.push(date);
    row.months.add(date.slice(0, 7));
    byAccount.set(account, row);
  }
  const lastMonth = shiftMonthKey(dateKey(now).slice(0, 7), -1);
  return [...byAccount.values()].map(({ account, dates, months }) => {
    dates.sort();
    const covered = [...months].filter(isMonthKey).sort();
    const first = covered[0];
    const last = covered.at(-1);
    return {
      name: displayName(account) || account,
      kind: accountKind(account),
      last4: lastFour(account),
      firstDate: dates[0],
      lastDate: dates.at(-1),
      months: covered,
      gaps: monthsBetween(first, last).filter((month) => !months.has(month)),
      chargeCount: dates.length,
      noStatementSince: last < lastMonth ? last : null,
    };
  }).sort((a, b) => b.lastDate.localeCompare(a.lastDate) || a.name.localeCompare(b.name));
}

module.exports = { accountsFromDocs, accountKind, lastFour };
