const { parseReceiptFromBase64, parseReceiptFromText, photoReadNothing } = require('./receipt');
const { readReceipt, correctMisreadYear, checkReceipt } = require('./receipt-checks');
const { appError } = require('./errors');
const { merchantKey } = require('./merchant-key');

// From photos or pasted text to a clean, checked receipt, the same way for
// every path that reads one (text message, retry from Notifications, the
// replay and reparse scripts). Saving stays with the caller, because each
// path stores the result differently.

const NOTHING_READ_MESSAGE = 'Nothing could be read from the photos';
const NOT_A_RECEIPT_MESSAGE = "That text didn't look like a receipt";

// Reads receipt photos. Throws code 'nothing-read' rather than return a blank
// receipt. `isFirstReceipt` reads an account's first receipt on the Pro model.
async function readPhotos(images, { isFirstReceipt = false, nothingMessage = NOTHING_READ_MESSAGE } = {}) {
  const raw = await parseReceiptFromBase64(images, undefined, isFirstReceipt);
  if (photoReadNothing(raw)) throw appError('nothing-read', nothingMessage);
  return raw;
}

// Reads pasted receipt text. Throws code 'not-a-receipt' when the text was
// read but held no merchant, total or items.
async function readText(text, { isFirstReceipt = false } = {}) {
  const raw = await parseReceiptFromText(text, isFirstReceipt);
  const extractedNothing = raw.merchant == null && raw.total == null
    && (!Array.isArray(raw.items) || raw.items.length === 0);
  if (extractedNothing) throw appError('not-a-receipt', NOT_A_RECEIPT_MESSAGE);
  return raw;
}

// A reader's result as a clean receipt plus its checks: { receipt,
// duplicateId, flags } as checkReceipt returns them. `whileChecking(receipt)`
// is optional work that needs the clean receipt (storing its photos); it runs
// alongside the checks and its result comes back as `alongside`.
// A photo read whose year came out 1-3 years early is corrected first, so the
// duplicate checks see the right date, and stays flagged (RYN-73).
// `whileChecking(receipt, marks)` gets the marks known before the checks run.
async function checkedReceipt(raw, from, { whileChecking, ...checkOptions } = {}) {
  const read = readReceipt(raw);
  const corrected = checkOptions.fromPhotos ? correctMisreadYear(read, checkOptions.receivedAt) : null;
  const receipt = corrected ? corrected.receipt : read;
  const [alongside, checks] = await Promise.all([
    whileChecking ? whileChecking(receipt, corrected ? corrected.flags : {}) : undefined,
    checkReceipt(receipt, from, checkOptions),
  ]);
  if (corrected && checks.flags) checks.flags = { ...checks.flags, ...corrected.flags };
  return { receipt, ...checks, alongside };
}

// Photos to a checked receipt in one step. Options are readPhotos' and
// checkReceipt's; `raw` is the reader's result, for its confidence.
async function readPhotoReceipt(images, from, { isFirstReceipt, nothingMessage, ...options } = {}) {
  const raw = await readPhotos(images, { isFirstReceipt, nothingMessage });
  return { raw, ...(await checkedReceipt(raw, from, { fromPhotos: true, ...options })) };
}

// Marks a fresh read raises on its own. A re-read clears any it no longer
// raises; marks from elsewhere (possible duplicate, statement, currency) stay.
const READ_MARKS = ['dateNeedsCheck', 'dateCorrectedFrom', 'totalsNeedCheck', 'itemsNeedCheck', 'checkNote'];

// The fields to write over a saved receipt that was read again: the new read,
// its search key and its marks. `deleteField` is Firestore's FieldValue.delete().
function rereadUpdate(receipt, flags, deleteField) {
  const stale = READ_MARKS.filter((mark) => !Object.prototype.hasOwnProperty.call(flags, mark));
  return {
    ...receipt,
    merchantKey: merchantKey(receipt.merchant),
    ...Object.fromEntries(stale.map((mark) => [mark, deleteField])),
    ...flags,
  };
}

module.exports = {
  readPhotos, readText, checkedReceipt, readPhotoReceipt, rereadUpdate, READ_MARKS, NOTHING_READ_MESSAGE, NOT_A_RECEIPT_MESSAGE,
};
