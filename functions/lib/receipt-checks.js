const { validateReceipt, dateLooksWrong, correctedReceiptYear, totalsLookWrong, itemsLookMissing } = require('./validate');
const { findDuplicate, findPossibleDuplicate } = require('./store');
const { CHECK_FIELDS, isFlagged } = require('./check-fields');

// The checks every new receipt goes through, whichever way it arrives (text
// message, retry from Notifications, AI import), so a fix lands everywhere at
// once (CIV-1132). The Target import keeps its own audit flow.

// A reader's result (or an import payload) as a clean receipt.
function readReceipt(raw) {
  const receipt = validateReceipt(raw);
  if (raw.confidence != null) receipt.confidence = raw.confidence;
  return receipt;
}

const DISCOUNT_NOTE = 'item prices are before a discount; the total is right';

// Items add up to more than the subtotal, but subtotal + tax is the total: a
// discount the receipt didn't list per item (Tim Hortons offers, Multi-Save).
// Still marked, but the web app shows it as nothing to do (CIV-1194).
function discountNotItemized({ items, subtotal, tax, total }) {
  if (!Array.isArray(items) || typeof subtotal !== 'number' || typeof total !== 'number') return false;
  const sum = items.reduce((acc, item) => acc + (typeof item.price === 'number' ? item.price : 0), 0);
  const near = (a, b) => Math.abs(a - b) <= 0.05;
  return Math.abs(sum) > Math.abs(subtotal) + 0.05 && near(subtotal + (typeof tax === 'number' ? tax : 0), total);
}

// A photo read with a year misread 1-3 years early (RYN-73): the receipt with
// the corrected date, plus marks that keep it flagged and remember what was
// read, or null when nothing needs correcting.
function correctMisreadYear(receipt, receivedAt = new Date()) {
  const date = correctedReceiptYear(receipt.date, receivedAt);
  if (!date) return null;
  return { receipt: { ...receipt, date }, flags: { dateNeedsCheck: true, dateCorrectedFrom: receipt.date } };
}

// "Check this" marks. `fromPhotos`: only a photo read with no items is
// suspicious; pasted texts and AI imports often have none.
function checkFlags(receipt, { receivedAt = new Date(), fromPhotos = false } = {}) {
  return {
    ...(receipt.date == null || dateLooksWrong(receipt.date, receivedAt) ? { dateNeedsCheck: true } : {}),
    ...(totalsLookWrong(receipt) ? { totalsNeedCheck: true, ...(discountNotItemized(receipt) ? { checkNote: DISCOUNT_NOTE } : {}) } : {}),
    ...(fromPhotos && itemsLookMissing(receipt) ? { itemsNeedCheck: true } : {}),
  };
}

// Resend check, possible-duplicate check and check marks. Returns
// { duplicateId } for a resend that must not be saved, otherwise { flags }
// to save with the receipt. `skipResendCheck`: a retry is the user asking
// again on purpose. `excludeId`: the receipt being re-read, which is not a
// duplicate of itself.
async function checkReceipt(receipt, from, { receivedAt, fromPhotos, messageSid, messagePart, skipResendCheck = false, excludeId } = {}) {
  if (!skipResendCheck) {
    const duplicateId = await findDuplicate(receipt, from, { messageSid, messagePart });
    if (duplicateId) return { duplicateId };
  }
  const possibleDuplicateOf = await findPossibleDuplicate(receipt, from, { excludeId });
  return {
    duplicateId: null,
    flags: {
      ...checkFlags(receipt, { receivedAt, fromPhotos }),
      ...(possibleDuplicateOf ? { possibleDuplicate: true, possibleDuplicateOf } : {}),
    },
  };
}

// Plain-language notes for the flags, for the text-message reply. The
// missing-items mark stays quiet (CIV-432).
function flagNotes(receipt, flags) {
  return [
    ...(flags.possibleDuplicate ? ['Possible duplicate of an earlier receipt.'] : []),
    ...(flags.dateNeedsCheck && receipt.date
      ? [flags.dateCorrectedFrom
        ? `Check the date: read as ${flags.dateCorrectedFrom}, saved as ${receipt.date}.`
        : `Check the date: ${receipt.date} looks wrong.`]
      : []),
    ...(flags.totalsNeedCheck ? ['Check the amounts: the items, tax and total don\'t add up.'] : []),
  ];
}

module.exports = { readReceipt, correctMisreadYear, checkFlags, checkReceipt, flagNotes, CHECK_FIELDS, isFlagged, discountNotItemized, DISCOUNT_NOTE };
