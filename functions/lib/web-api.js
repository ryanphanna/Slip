const admin = require('firebase-admin');
const { validateReceipt, normalizeEditPatch, normalizeItemPatch, dateAfterArrival, EDITABLE_FIELDS } = require('./validate');
const { CHECK_FIELDS, isFlagged, checkReceipt } = require('./receipt-checks');
const { saveReceipt, checkRateLimit } = require('./store');
const { getSettings, updateSettings } = require('./settings');
const { requireAuth, loadOwnedDoc } = require('./web-auth');
const { ownerPhone } = require('./allowlist');
const { normalizePhone } = require('./phones');
const { downloadImage } = require('./image-store');
const importTokens = require('./import-tokens');
const { monthStatsFromDocs, loadAllReceipts, isMonthKey, shiftMonthKey, topMerchants, yearStatsFromDocs, spendingYears, subscriptionsFromDocs } = require('./query');
const { pointsFromDocs } = require('./loyalty');
const { accountsFromDocs } = require('./accounts');
const { removeReceipt } = require('./receipt-delete');
const { invalidArgument, resourceExhausted } = require('./errors');
const { merchantKey } = require('./merchant-key');
const { isStatementEntry } = require('./statement-entry');
const { explanationNote } = require('./explanations');
const { getAllBudgets, budgetRows, checkBudgetInput, setBudget } = require('./budget');
const { isSpending, SPENDING_CATEGORIES, VALID_CATEGORIES } = require('./categories');

const EXPLANATION_MAX_LENGTH = 300;
const NOTE_MAX_LENGTH = 300;
const MERCHANT_MAX_LENGTH = 120;
// Most receipts one CSV export returns (RYN-864); the web app says when it was cut short.
const EXPORT_MAX_RECEIPTS = 5000;
const VISIBLE_FAILURE_STATUSES = new Set(['failed', 'pending', '', 'resolved', 'duplicate', 'retrying']);

function cleanPatch(data) {
  return Object.fromEntries(Object.entries(data || {}).filter(([key]) => EDITABLE_FIELDS.has(key)));
}

function serializeDoc(doc) {
  const data = doc.data();
  return { id: doc.id, ...data };
}

function receiptQuery(db, uid, phone) {
  // `from` keeps historical records visible until the migration script has run.
  return db.collection('receipts').where('from', '==', phone).orderBy('createdAt', 'desc');
}

// Photos as data URLs for the browser; a missing photo is left out.
async function loadImageUrls(paths) {
  const results = await Promise.allSettled(paths.map(downloadImage));
  return results.filter((result) => result.status === 'fulfilled')
    .map(({ value }) => `data:${value.mimeType};base64,${value.base64}`);
}

async function listReceipts(request) {
  const { uid, phone } = requireAuth(request);
  const db = admin.firestore();
  const options = request.data || {};
  const limit = Math.min(Math.max(Number(options.limit) || 25, 1), 100);
  let query = receiptQuery(db, uid, phone);
  if (options.cursor) query = query.startAfter(admin.firestore.Timestamp.fromMillis(Number(options.cursor)));
  query = query.limit(limit + 1);

  if (options.category) query = query.where('category', '==', String(options.category));
  if (options.merchant) query = query.where('merchantKey', '==', merchantKey(options.merchant));
  if (options.startDate) query = query.where('date', '>=', String(options.startDate));
  if (options.endDate) query = query.where('date', '<=', String(options.endDate));

  const snapshot = await query.get();
  const docs = snapshot.docs.slice(0, limit);
  const lastCreatedAt = docs.at(-1)?.get('createdAt');
  return {
    receipts: docs.map(serializeDoc),
    hasMore: snapshot.docs.length > limit,
    nextCursor: lastCreatedAt?.toMillis?.() || null,
    accountUid: uid,
  };
}

async function getReceipt(request) {
  const { phone } = requireAuth(request);
  const id = String(request.data?.id || '');
  if (!id) throw invalidArgument('Receipt id is required');
  const doc = await loadOwnedDoc('receipts', id, phone);
  return serializeDoc(doc);
}

// Check marks in an edit: each may only be cleared (sent as null), never set.
// Returns the marks to delete.
function checkFieldClears(patch) {
  const cleared = [];
  for (const field of CHECK_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(patch || {}, field)) continue;
    if (patch[field] !== null) throw invalidArgument('Check marks can only be cleared');
    cleared.push(field);
  }
  return cleared;
}

// The user's note on a flagged receipt, for a later processing pass to act on.
// Returns undefined (not sent), null (clear it) or the trimmed text.
function explanationText(patch) {
  if (!Object.prototype.hasOwnProperty.call(patch || {}, 'explanation')) return undefined;
  const value = patch.explanation;
  if (value === null) return null;
  if (typeof value !== 'string') throw invalidArgument('Explanation must be text');
  const text = value.trim();
  if (text.length > EXPLANATION_MAX_LENGTH) throw invalidArgument(`Explanation must be ${EXPLANATION_MAX_LENGTH} characters or fewer`);
  return text || null;
}

async function updateReceipt(request) {
  const { phone } = requireAuth(request);
  const id = String(request.data?.id || '');
  if (!id) throw invalidArgument('Receipt id is required');
  const snapshot = await loadOwnedDoc('receipts', id, phone);
  const { ref } = snapshot;

  const rawPatch = request.data?.patch;
  const cleared = checkFieldClears(rawPatch);
  const explanation = explanationText(rawPatch);
  const patch = normalizeEditPatch(cleanPatch(rawPatch));
  const next = validateReceipt({ ...snapshot.data(), ...patch });
  // Recompute on every edit so the search/duplicate key always follows the merchant.
  next.merchantKey = merchantKey(next.merchant);
  const { FieldValue, Timestamp } = admin.firestore;
  // Saving an explanation leaves the marks alone; only clearing removes them.
  // The note keeps the marks it answers (lib/explanations).
  const notes = explanation === undefined ? {}
    : { explanation: explanationNote(snapshot.data(), explanation, Timestamp.fromMillis(Date.now())) };
  const deletes = Object.fromEntries(cleared.map((field) => [field, FieldValue.delete()]));
  const writtenNotes = notes.explanation === null ? { explanation: FieldValue.delete() } : notes;
  await ref.set({ ...next, ...writtenNotes, ...deletes, editedAt: FieldValue.serverTimestamp() }, { merge: true });
  // Cleared fields come back as null so the web app drops them from its copy.
  return { id, ...next, ...notes, ...Object.fromEntries(cleared.map((field) => [field, null])) };
}

// A purchase typed in by hand on the web app, such as one paid in cash
// (RYN-870): merchant, date, total, category and an optional note. Saved
// like any receipt (same validation, owner, rate limit and possible-duplicate
// check) with `source: 'manual'` and no photo. No resend check: it ignores the
// date, so typing in a backlog (the same coffee on Nov 1 and Nov 3) would drop
// the second one; the form's Save button is disabled while saving instead.
// The date was typed, not read, so it isn't marked for checking; a future
// date is rejected instead.
async function addReceipt(request) {
  const { uid, phone } = requireAuth(request);
  const data = request.data || {};
  const merchant = typeof data.merchant === 'string' ? data.merchant.trim() : '';
  if (!merchant) throw invalidArgument('Merchant is required');
  if (merchant.length > MERCHANT_MAX_LENGTH) throw invalidArgument(`Merchant must be ${MERCHANT_MAX_LENGTH} characters or fewer`);
  if (data.date == null || data.date === '') throw invalidArgument('Date is required');
  const { date, total } = normalizeEditPatch({ date: data.date, total: data.total });
  if (dateAfterArrival(date)) throw invalidArgument("Date can't be in the future");
  if (!(total > 0)) throw invalidArgument('Total must be more than 0');
  if (!VALID_CATEGORIES.includes(data.category)) throw invalidArgument(`Category must be one of: ${VALID_CATEGORIES.join(', ')}`);
  if (data.note != null && typeof data.note !== 'string') throw invalidArgument('Note must be text');
  const note = (data.note || '').trim();
  if (note.length > NOTE_MAX_LENGTH) throw invalidArgument(`Note must be ${NOTE_MAX_LENGTH} characters or fewer`);

  const limit = await checkRateLimit(phone);
  if (limit.exceeded) throw resourceExhausted('Too many receipts saved recently. Try again later.');
  const receipt = validateReceipt({ merchant, date, total, category: data.category, currency: 'CAD', type: 'purchase', items: [] });
  const { flags } = await checkReceipt(receipt, phone, { skipResendCheck: true });
  const { dateNeedsCheck, ...marks } = flags;
  const id = await saveReceipt(receipt, phone, null, [], {
    ...marks,
    source: 'manual',
    ...(note ? { note } : {}),
    ownerUid: uid,
  });
  return serializeDoc(await admin.firestore().collection('receipts').doc(id).get());
}

// Deletes one of the caller's receipts and its unused photos (RYN-865).
// Someone else's receipt reads as not found, the same as getReceipt.
async function deleteReceipt(request) {
  const { phone } = requireAuth(request);
  const id = String(request.data?.id || '');
  if (!id) throw invalidArgument('Receipt id is required');
  const doc = await loadOwnedDoc('receipts', id, phone);
  await removeReceipt(admin.firestore(), id, doc.data());
  return { id, deleted: true };
}

async function getReceiptImageUrls(request) {
  const { phone } = requireAuth(request);
  const id = String(request.data?.id || '');
  const doc = await loadOwnedDoc('receipts', id, phone);
  const urls = await loadImageUrls(doc.get('imagePaths') || []);
  return { urls };
}

async function listProcessingFailures(request) {
  const { phone } = requireAuth(request);
  const snapshot = await admin.firestore().collection('processing_failures')
    .where('from', '==', phone)
    .limit(50)
    .get();
  const failures = snapshot.docs.map(serializeDoc)
    .filter((failure) => VISIBLE_FAILURE_STATUSES.has(failure.status || '')
      && ((Array.isArray(failure.imagePaths) && failure.imagePaths.length > 0)
        || (typeof failure.sourceText === 'string' && failure.sourceText.trim().length > 0)))
    // The pasted text stays server-side; the list only says a text retry is possible.
    .map(({ sourceText, ...rest }) => (sourceText ? { ...rest, hasSourceText: true } : rest));
  failures.sort((a, b) => {
    const aTime = a.createdAt?.toMillis?.() || 0;
    const bTime = b.createdAt?.toMillis?.() || 0;
    return bTime - aTime;
  });
  return { failures };
}

async function listNotifications(request) {
  const { phone } = requireAuth(request);
  const snapshot = await admin.firestore().collection('notifications')
    .where('from', '==', phone)
    .orderBy('createdAt', 'desc')
    .limit(50)
    .get();
  return { notifications: snapshot.docs.map(serializeDoc) };
}

// One month's recap for the web recap page (CIV-1073). Uses the same month
// filter and aggregation as the monthly recap SMS / Notifications card.
async function getMonthlyRecap(request) {
  const { phone } = requireAuth(request);
  const monthKey = request.data?.month;
  if (!isMonthKey(monthKey)) {
    throw invalidArgument('Month must look like 2026-09');
  }
  const [snapshots, budgets] = await Promise.all([loadAllReceipts(phone), getAllBudgets(phone)]);
  const all = snapshots.map((doc) => ({ id: doc.id, ...doc.data() }));
  const { docs, ...current } = monthStatsFromDocs(all, monthKey);
  const { docs: _previousDocs, ...previous } = monthStatsFromDocs(all, shiftMonthKey(monthKey, -1));
  // Full receipt documents, the same shape listReceipts returns, because the
  // receipt detail panel edits and saves whatever it is given.
  const receipts = docs.sort((a, b) => (b.date || '').localeCompare(a.date || '')
    || (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
  return {
    ...current,
    year: Number(monthKey.slice(0, 4)),
    previous: { ...previous, year: Number(previous.monthKey.slice(0, 4)) },
    topMerchants: topMerchants(docs),
    // Today's limits against this month's CAD spend (RYN-866). Budgets keep
    // no history, so a past month is measured against the current limit.
    budgets: budgetRows(budgets, current.categories).filter((row) => row.limit > 0),
    receipts,
  };
}

// One year of spending for the web Spending page (RYN-869), with the years
// that have any spending for the year picker.
async function getYearSummary(request) {
  const { phone } = requireAuth(request);
  const year = Number(request.data?.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw invalidArgument('Year must look like 2026');
  const all = (await loadAllReceipts(phone)).map((doc) => doc.data());
  return { ...yearStatsFromDocs(all, year), years: spendingYears(all) };
}

// Recurring charges for the Spending page (RYN-867), from receipts and
// statement entries tagged as subscriptions.
async function getSubscriptions(request) {
  const { phone } = requireAuth(request);
  return subscriptionsFromDocs((await loadAllReceipts(phone)).map((doc) => doc.data()));
}

// The cards and bank accounts seen in the caller's imported statements
// (RYN-871), with the months each covers and the months with no lines.
async function getAccounts(request) {
  const { phone } = requireAuth(request);
  return { accounts: accountsFromDocs((await loadAllReceipts(phone)).map((doc) => doc.data())) };
}

// Sets or changes one of the caller's category budgets, the same as the
// BUDGET text (RYN-866). 0 removes it.
async function setCategoryBudget(request) {
  const { phone } = requireAuth(request);
  const checked = checkBudgetInput(request.data?.category, request.data?.limit);
  if (checked.error === 'unknown-category') throw invalidArgument(`Category must be one of: ${SPENDING_CATEGORIES.join(', ')}`);
  if (checked.error === 'not-spending') throw invalidArgument(`${checked.category} isn't counted as spending, so it can't have a budget`);
  if (checked.error) throw invalidArgument('Budget must be an amount of 0 or more');
  return setBudget(phone, checked.category, checked.limit);
}

// Every receipt with a check mark, for the Flagged filter (CIV-1194). All of
// them, not one page, so the list and its count are complete.
async function listFlaggedReceipts(request) {
  const { phone } = requireAuth(request);
  const snapshots = await loadAllReceipts(phone);
  const receipts = snapshots.map(serializeDoc).filter(isFlagged)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '')
      || (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
  return { receipts };
}

// Spending saved from statements with no receipt behind it, for the "From
// statements, no receipt" filter (RYN-868): purchases never photographed,
// plus rent and bills. Transfers and income are left out. All of them, like
// the Flagged list, so the list and its count are complete.
async function listStatementCharges(request) {
  const { phone } = requireAuth(request);
  const snapshots = await loadAllReceipts(phone);
  const receipts = snapshots.map(serializeDoc).filter((doc) => isStatementEntry(doc) && isSpending(doc))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '')
      || (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
  return { receipts };
}

// Every receipt on the account, for the web CSV export (RYN-864). The web app
// applies the list's current search and filters, so "matching" means the
// same thing as on screen. Capped; `truncated` says when there were more.
async function exportReceipts(request) {
  const { phone } = requireAuth(request);
  const snapshot = await admin.firestore().collection('receipts')
    .where('from', '==', phone)
    .orderBy('createdAt', 'desc')
    .limit(EXPORT_MAX_RECEIPTS + 1)
    .get();
  const docs = snapshot.docs.slice(0, EXPORT_MAX_RECEIPTS);
  return { receipts: docs.map(serializeDoc), truncated: snapshot.docs.length > EXPORT_MAX_RECEIPTS };
}

// Loyalty points per program for the web Points page (CIV-1130).
async function getPoints(request) {
  const { phone } = requireAuth(request);
  const snapshots = await loadAllReceipts(phone);
  return { programs: pointsFromDocs(snapshots.map((doc) => ({ id: doc.id, ...doc.data() }))) };
}

async function getProcessingFailureImageUrls(request) {
  const { phone } = requireAuth(request);
  const id = String(request.data?.id || '');
  const doc = await loadOwnedDoc('processing_failures', id, phone);
  const urls = await loadImageUrls(doc.get('imagePaths') || []);
  return { urls };
}

async function listItems(request) {
  const { phone } = requireAuth(request);
  const snapshot = await admin.firestore().collection('items').where('from', '==', phone).limit(500).get();
  const items = snapshot.docs.map(serializeDoc);
  items.sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
  return { items };
}

async function updateItem(request) {
  const { phone } = requireAuth(request);
  const id = String(request.data?.id || '').trim();
  if (!id) throw invalidArgument('Item id is required');
  const snapshot = await loadOwnedDoc('items', id, phone);
  const { ref } = snapshot;
  const clean = normalizeItemPatch(request.data?.patch);
  await ref.set({ ...clean, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  return { id, ...snapshot.data(), ...clean };
}

// Settings plus receivesHealthAlerts, so only the owner (the one number the
// health alert texts) sees that switch.
function withAlertOwner(settings, phone) {
  const { from, updatedAt, ...shown } = settings;
  return { ...shown, receivesHealthAlerts: Boolean(ownerPhone()) && normalizePhone(phone) === ownerPhone() };
}

async function getUserSettings(request) {
  const { phone } = requireAuth(request);
  return withAlertOwner(await getSettings(phone), phone);
}

async function updateUserSettings(request) {
  const { phone } = requireAuth(request);
  return withAlertOwner(await updateSettings(phone, request.data?.patch), phone);
}

async function createImportToken(request) {
  const { uid, phone } = requireAuth(request);
  return importTokens.createToken({ from: phone, uid, label: request.data?.label, access: request.data?.access });
}

async function listImportTokens(request) {
  const { phone } = requireAuth(request);
  return { tokens: await importTokens.listTokens(phone) };
}

async function revokeImportToken(request) {
  const { phone } = requireAuth(request);
  return importTokens.revokeToken(phone, request.data?.id);
}

module.exports = {
  createImportToken,
  listImportTokens,
  revokeImportToken,
  EDITABLE_FIELDS,
  VISIBLE_FAILURE_STATUSES,
  requireAuth,
  cleanPatch,
  listReceipts,
  getReceipt,
  updateReceipt,
  addReceipt,
  deleteReceipt,
  listFlaggedReceipts,
  listStatementCharges,
  exportReceipts,
  EXPORT_MAX_RECEIPTS,
  getReceiptImageUrls,
  listProcessingFailures,
  listNotifications,
  getMonthlyRecap,
  setCategoryBudget,
  getYearSummary,
  getSubscriptions,
  getAccounts,
  getPoints,
  getProcessingFailureImageUrls,
  listItems,
  updateItem,
  getUserSettings,
  updateUserSettings,
};
