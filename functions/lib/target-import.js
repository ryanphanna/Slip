const admin = require('firebase-admin');
const crypto = require('node:crypto');
const { validateReceipt } = require('./validate');
const { requireAuth } = require('./web-auth');
const { invalidArgument } = require('./errors');
const { merchantKey } = require('./merchant-key');

const TARGET_KEY = merchantKey('Target');

// Target order history import: each order becomes (or updates) one receipt,
// and each line item a canonical entry in the items list.

function canonicalItemId(phone, merchant, item) {
  const identity = item.itemNumber || item.productUrl || item.publicName || item.name;
  return crypto.createHash('sha256').update(`${phone}|${merchant}|${String(identity).trim().toLowerCase()}`).digest('hex').slice(0, 32);
}

async function importTargetReceipts(request) {
  const { uid, phone } = requireAuth(request);
  const records = request.data?.receipts;
  if (!Array.isArray(records) || records.length === 0 || records.length > 100) {
    throw invalidArgument('Provide between 1 and 100 Target receipts');
  }

  const db = admin.firestore();
  const imported = [];
  const skipped = [];
  for (const record of records) {
    if (merchantKey(record.merchant) !== TARGET_KEY || !record.sourceOrderId) {
      throw invalidArgument('Each import record must be a Target receipt with a sourceOrderId');
    }
    const existing = await db.collection('receipts')
      .where('from', '==', phone)
      .where('sourceOrderId', '==', String(record.sourceOrderId))
      .limit(1)
      .get();
    const receipt = validateReceipt({ ...record, merchant: 'Target' });
    const itemWrites = [];
    receipt.items = receipt.items.map((item) => {
      const itemId = canonicalItemId(phone, TARGET_KEY, item);
      itemWrites.push(db.collection('items').doc(itemId).set({
        ...item,
        id: itemId,
        merchant: 'Target',
        merchantKey: TARGET_KEY,
        // The receipt's currency, so the web app can show an item's price
        // without loading its receipt (CIV-434).
        currency: receipt.currency,
        from: phone,
        ownerUid: uid,
        publicName: item.publicName || item.name,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true }));
      return { ...item, itemId };
    });
    await Promise.all(itemWrites);

    const sourceFields = {
      source: 'target',
      sourceOrderId: String(record.sourceOrderId),
      sourceOrderType: record.sourceOrderType === 'in-store' ? 'in-store' : 'online',
      sourceUrl: typeof record.sourceUrl === 'string' ? record.sourceUrl : null,
      sourceInvoiceUrl: typeof record.sourceInvoiceUrl === 'string' ? record.sourceInvoiceUrl : null,
      audited: record.audited === true,
      auditStatus: record.audited === true ? 'audited' : 'needs_review',
      sourceSubtotal: Number.isFinite(Number(record.sourceSubtotal)) ? Number(record.sourceSubtotal) : null,
      sourceTax: Number.isFinite(Number(record.sourceTax)) ? Number(record.sourceTax) : null,
      sourceDiscountTotal: Number.isFinite(Number(record.sourceDiscountTotal)) ? Number(record.sourceDiscountTotal) : null,
      sourceTotal: Number.isFinite(Number(record.sourceTotal)) ? Number(record.sourceTotal) : null,
      auditLineItemsTotal: receipt.items.reduce((sum, item) => sum + (item.lineTotal ?? item.price ?? 0), 0),
      // Saved as CAD when no currency was sent; flag it like an AI import (CIV-434).
      currencyNeedsCheck: record.currency === undefined ? true : admin.firestore.FieldValue.delete(),
    };
    if (!existing.empty) {
      await existing.docs[0].ref.set({ ...receipt, ...sourceFields, merchantKey: TARGET_KEY, editedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      skipped.push({ sourceOrderId: String(record.sourceOrderId), id: existing.docs[0].id, updated: true });
      continue;
    }

    const legacy = receipt.date && receipt.total != null
      ? await db.collection('receipts').where('from', '==', phone).where('merchantKey', '==', TARGET_KEY).where('date', '==', receipt.date).where('total', '==', receipt.total).limit(1).get()
      : { empty: true };
    if (!legacy.empty) {
      await legacy.docs[0].ref.set({ ...sourceFields, ...receipt, merchantKey: TARGET_KEY, editedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      skipped.push({ sourceOrderId: String(record.sourceOrderId), id: legacy.docs[0].id, updated: true });
      continue;
    }

    const ref = db.collection('receipts').doc();
    if (record.currency !== undefined) delete sourceFields.currencyNeedsCheck;
    await ref.set({ ...receipt, ...sourceFields, merchantKey: TARGET_KEY, from: phone, ownerUid: uid, messageSid: null, imagePaths: [], createdAt: admin.firestore.FieldValue.serverTimestamp() });
    imported.push({ sourceOrderId: String(record.sourceOrderId), id: ref.id });
  }
  return { imported, skipped };
}

module.exports = { importTargetReceipts };
