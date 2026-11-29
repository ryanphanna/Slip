const admin = require('firebase-admin');
const { classifyImage, RECEIPT_IMAGE_PREFIXES } = require('./image-store');

// Deleting a receipt (RYN-865). Used by the web app's Delete and by
// scripts/delete.js. Callers check who owns the receipt first.
//
// A receipt can carry a statement line: `statement` (a charge matched to it,
// or the statement entry itself) or `statementReview.charge` and `.others`
// (charges that may be it). The statement import skips charges named on a saved receipt,
// so without a record the next import would add the deleted charge back as
// a new entry. Its charges are kept in deleted_statement_charges, which
// scripts/upload-statements.js reads as "already in Slip".

// The tombstone for a receipt with a statement line, or null.
function statementTombstone(id, data) {
  const statement = data.statement || null;
  const others = Array.isArray(data.statementReview?.others) ? data.statementReview.others : [];
  const review = data.statementReview?.charge
    ? { charge: data.statementReview.charge, ...(others.length ? { others } : {}) } : null;
  if (!statement && !review) return null;
  return {
    from: data.from || null,
    receiptId: id,
    ...(statement ? { statement } : {}),
    ...(review ? { statementReview: review } : {}),
  };
}

// Deletes the receipt and every stored photo nothing else uses. Photos go
// after the document, so a photo that fails to delete never leaves a receipt
// without its photo. Returns { deletedImages, sharedImages, skippedImages }.
async function removeReceipt(db, id, data) {
  const tombstone = statementTombstone(id, data);
  if (tombstone) {
    await db.collection('deleted_statement_charges').doc(id)
      .set({ ...tombstone, deletedAt: admin.firestore.FieldValue.serverTimestamp() });
  }
  await db.collection('receipts').doc(id).delete();

  const counts = { deletedImages: 0, sharedImages: 0, skippedImages: 0 };
  const paths = Array.isArray(data.imagePaths) ? data.imagePaths : [];
  if (paths.length === 0) return counts;
  const bucket = admin.storage().bucket();
  for (const path of paths) {
    const verdict = await classifyImage(db, path, { prefixes: RECEIPT_IMAGE_PREFIXES, receiptId: id });
    if (verdict === 'shared') { counts.sharedImages += 1; continue; }
    if (verdict === 'skip') { counts.skippedImages += 1; continue; }
    try {
      await bucket.file(path).delete({ ignoreNotFound: true });
      counts.deletedImages += 1;
    } catch (_) {
      counts.skippedImages += 1;
    }
  }
  return counts;
}

// Tombstones for an account, shaped like receipts for alreadyInSlip.
async function loadStatementTombstones(db, from) {
  const snapshot = await db.collection('deleted_statement_charges').where('from', '==', from).get();
  return snapshot.docs.map((doc) => ({ id: `deleted:${doc.id}`, ...doc.data() }));
}

module.exports = { removeReceipt, statementTombstone, loadStatementTombstones };
