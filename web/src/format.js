// Every category the server accepts. Mirrors VALID_CATEGORIES in
// functions/lib/categories.js; Transfer and Income are never counted as spending.
export const CATEGORIES = ['Takeout/Dining', 'Grocery', 'Transport', 'Shopping', 'Entertainment', 'Health', 'Home', 'Other', 'Transfer', 'Income'];
// The categories that count as spending and can have a budget.
export const SPENDING_CATEGORIES = CATEGORIES.filter((name) => name !== 'Transfer' && name !== 'Income');

// "$12.50 left" or "$5.10 over" for a budget row from the recap.
export function budgetLabel(row) {
  return row.remaining < 0 ? `${formatMoney(-row.remaining)} over` : `${formatMoney(row.remaining)} left`;
}

// Empty field -> null (not 0); unparseable text is sent as-is so the server rejects it.
export function amountOrNull(value) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isNaN(n) ? value : n;
}

// Today's date on this device as YYYY-MM-DD, the default for a purchase
// added by hand.
export function localToday(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// What the Add purchase form sends to addReceipt (RYN-870). The server
// checks every field; this only trims text and leaves out an empty note.
export function manualPurchase(draft) {
  const note = String(draft.note || '').trim();
  return {
    merchant: String(draft.merchant || '').trim(),
    date: draft.date || '',
    total: amountOrNull(draft.total),
    category: draft.category || '',
    ...(note ? { note } : {}),
  };
}

export function normalizePhone(value) {
  const digits = String(value || '').replace(/[^\d]/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return String(value || '').trim().replace(/[^\d+]/g, '');
}

// "1 item", "2 items".
export function countLabel(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatMoney(value, currency = 'CAD') {
  if (value == null) return '—';
  return new Intl.NumberFormat('en-CA', { style: 'currency', currency }).format(value);
}

export function formatPurchaseDate(value) {
  if (!value) return 'No date';
  const date = new Date(`${value}T00:00:00`);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];
  return Number.isNaN(date.getTime()) ? value : `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

// The year Slip corrected on a photo receipt (RYN-73, RYN-929): "read as
// Nov 2, 2024", or '' when the date was never corrected.
export function dateReadAs(receipt) {
  const original = receipt?.dateCorrectedFrom;
  if (typeof original !== 'string' || !original || original === receipt.date) return '';
  return `read as ${formatPurchaseDate(original)}`;
}

export function formatListDate(value) {
  if (!value) return 'No date';
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  const full = formatPurchaseDate(value);
  return date.getFullYear() === new Date().getFullYear() ? full.replace(/, \d{4}$/, '') : full;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "2026-10" -> "Oct 2026".
export function monthLabel(monthKey) {
  const [year, month] = String(monthKey || '').split('-').map(Number);
  return SHORT_MONTHS[month - 1] ? `${SHORT_MONTHS[month - 1]} ${year}` : String(monthKey || '');
}

// One account's months with no statement lines, for the Cards & accounts
// list (RYN-871): "No charges in Aug 2026", "No charges in 3 months between Jan 2026 and Mar 2026".
export function accountGapsLabel(gaps) {
  if (!Array.isArray(gaps) || gaps.length === 0) return '';
  if (gaps.length <= 2) return `No charges in ${gaps.map(monthLabel).join(' or ')}`;
  return `No charges in ${gaps.length} months between ${monthLabel(gaps[0])} and ${monthLabel(gaps.at(-1))}`;
}

export function failureDate(createdAt) {
  const seconds = createdAt?.seconds ?? createdAt?._seconds;
  return createdAt?.toDate?.() || (seconds ? new Date(seconds * 1000) : null);
}

export function formatFailureDate(createdAt, numMedia) {
  const date = failureDate(createdAt);
  const source = numMedia > 0 ? 'photo receipt' : 'pasted receipt';
  return `${date ? date.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Unprocessed'} · ${source}`;
}

export function formatFailureRange(failures) {
  const dates = failures.map((failure) => failureDate(failure.createdAt)).filter(Boolean).sort((a, b) => a - b);
  if (!dates.length) return '';
  const format = (date, includeYear = true) => date.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', ...(includeYear ? { year: 'numeric' } : {}) });
  if (dates[0].toDateString() === dates.at(-1).toDateString()) return `from ${format(dates[0])}`;
  const sameYear = dates[0].getFullYear() === dates.at(-1).getFullYear();
  return `from ${format(dates[0], !sameYear)}–${format(dates.at(-1))}`;
}

// Shows the public catalog name when it differs from the name printed on the receipt.
export function hasDistinctPublicName(item) {
  return Boolean(item.publicName && item.name && item.publicName.trim().toLowerCase() !== item.name.trim().toLowerCase());
}

const BAR_COLORS = ['#4a7c59', '#d9873f', '#6f8ba6', '#a8c490', '#c9b48a'];
// Extra colours for the recap page, which shows every category (CIV-1073).
const MORE_BAR_COLORS = ['#8a6d9e', '#b5653d', '#5f9e9a', '#d6a74a', '#7d7f4a', '#b07a8c', '#4f6d7a', '#9c8f7a'];

// Every positive category, largest first with Other last; no collapsing.
export function allCategorySegments(categories) {
  const palette = [...BAR_COLORS, ...MORE_BAR_COLORS];
  return Object.entries(categories || {})
    .filter(([, amount]) => Number.isFinite(amount) && amount > 0)
    .sort((a, b) => (a[0] === 'Other') - (b[0] === 'Other') || b[1] - a[1])
    .map(([name, amount], index) => ({ name, amount, color: palette[index % palette.length] }));
}

// "$40.10 more than August", "$5.00 less than August", "Same as August".
export function comparisonLabel(current, previous, previousMonth) {
  const diff = Math.round(((current || 0) - (previous || 0)) * 100) / 100;
  if (diff === 0) return `Same as ${previousMonth}`;
  return `${formatMoney(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${previousMonth}`;
}

export function categorySegments(categories) {
  const positive = Object.entries(categories || {}).filter(([, amount]) => Number.isFinite(amount) && amount > 0).sort((a, b) => b[1] - a[1]);
  const top = positive.slice(0, 4);
  const rest = positive.slice(4);
  const otherIndex = top.findIndex(([name]) => name === 'Other');
  const restTotal = rest.reduce((sum, [, amount]) => sum + amount, 0);
  if (restTotal > 0) {
    if (otherIndex >= 0) top[otherIndex] = ['Other', top[otherIndex][1] + restTotal];
    else top.push(['Other', restTotal]);
  }
  top.sort((a, b) => (a[0] === 'Other') - (b[0] === 'Other') || b[1] - a[1]);
  return top.map(([name, amount], index) => ({ name, amount, color: BAR_COLORS[index] }));
}

// Check marks set when a receipt is saved (CIV-1194). Mirrors CHECK_FIELDS in
// functions/lib/check-fields.js (format.test.js checks they match).
export const CHECK_FIELDS = ['possibleDuplicate', 'possibleDuplicateOf', 'dateNeedsCheck', 'totalsNeedCheck', 'currencyNeedsCheck', 'itemsNeedCheck', 'statementReview', 'checkNote'];

export function isFlagged(receipt) {
  return Boolean(receipt.possibleDuplicate || receipt.dateNeedsCheck || receipt.totalsNeedCheck
    || receipt.currencyNeedsCheck || receipt.itemsNeedCheck || receipt.statementReview);
}

// "Card charge June 21, $51.13, LAMAISONSIMONS"; missing parts are left out.
export function chargeLabel(charge) {
  if (!charge) return '';
  // Amounts may arrive as numbers or number text.
  const value = typeof charge.amount === 'string' && charge.amount.trim() ? Number(charge.amount) : charge.amount;
  const amount = Number.isFinite(value) ? formatMoney(value) : '';
  const parts = [charge.date ? formatListDate(charge.date) : '', amount, charge.description || ''].filter(Boolean);
  return parts.length ? `Card charge ${parts.join(', ')}` : '';
}

// The card or bank line saved on a receipt by the statement import
// (RYN-868): "Amex Cobalt · Nov 2, 2026 · $51.13" plus the statement's own
// description. Saved accounts carry no card number; any long number is cut
// to its last 4 digits in case one slips through.
export function statementCharge(statement) {
  if (!statement) return null;
  const account = String(statement.account || '').replace(/\d{5,}/g, (digits) => `…${digits.slice(-4)}`).trim();
  const value = typeof statement.amount === 'string' && statement.amount.trim() ? Number(statement.amount) : statement.amount;
  const amount = Number.isFinite(value) ? formatMoney(value) : '';
  const line = [account, statement.date ? formatPurchaseDate(statement.date) : '', amount].filter(Boolean).join(' · ');
  const description = String(statement.description || '');
  return line || description ? { line, description } : null;
}

// Plain reasons for a flagged receipt, one per mark.
export function flagReasons(receipt) {
  const statement = receipt.statementReview;
  return [
    ...(receipt.possibleDuplicate ? [{ key: 'duplicate', text: 'Possible duplicate of an earlier receipt', duplicateOf: receipt.possibleDuplicateOf || null }] : []),
    ...(receipt.dateNeedsCheck ? [{ key: 'date', text: dateReadAs(receipt) ? `Check the date: ${dateReadAs(receipt)}` : 'Check the date' }] : []),
    ...(receipt.totalsNeedCheck ? [{ key: 'totals', text: receipt.checkNote ? `Amounts don't add up: ${receipt.checkNote}` : 'Amounts don\'t add up' }] : []),
    ...(receipt.currencyNeedsCheck ? [{ key: 'currency', text: 'Check the currency' }] : []),
    ...(receipt.itemsNeedCheck ? [{ key: 'items', text: 'Items missing' }] : []),
    ...(statement ? [{ key: 'statement', text: [statement.reason, chargeLabel(statement.charge)].filter(Boolean).join(': ') || 'Check against a card charge' }] : []),
  ];
}

// Flagged, but nothing for the user to do: Slip already knows why (a
// `checkNote`, e.g. item prices printed before a discount), or an
// explanation is waiting to be processed. Shown with a dashed outline.
export function flagNeedsNothing(receipt) {
  if (!isFlagged(receipt)) return false;
  if (receipt.explanation?.text) return true;
  const only = (field) => CHECK_FIELDS.every((other) => other === field || other === 'checkNote' || !receipt[other]);
  return Boolean(receipt.checkNote) && only('totalsNeedCheck');
}

// The short line for a receipt row: the reasons, or a note that an
// explanation is waiting to be processed.
export function flagSummary(receipt) {
  if (!isFlagged(receipt)) return '';
  if (receipt.explanation?.text) return 'Explained, waiting to be processed';
  return flagReasons(receipt).map((reason) => reason.text).join(' · ');
}
