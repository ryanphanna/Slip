const admin = require('firebase-admin');
const { isAllowed } = require('./allowlist');
const { unauthenticated, permissionDenied, notFound } = require('./errors');

// The signed-in caller of a web callable: a Firebase Auth user with a verified
// phone that is on the same ALLOWED_PHONES list the SMS path uses.
function requireAuth(request) {
  if (!request.auth?.uid || !request.auth.token?.phone_number) {
    throw unauthenticated('Authentication required');
  }
  // Fails closed if ALLOWED_PHONES is unset.
  if (!isAllowed(request.auth.token.phone_number)) {
    throw permissionDenied('This account is not enabled for Slip');
  }
  return { uid: request.auth.uid, phone: request.auth.token.phone_number };
}

const NOT_FOUND_MESSAGES = {
  receipts: 'Receipt not found',
  processing_failures: 'Processing failure not found',
  items: 'Item not found',
};

// One of the caller's documents. Missing and someone else's read the same
// (not found), so ids can't be probed. Returns the snapshot.
async function loadOwnedDoc(collection, id, phone, message = NOT_FOUND_MESSAGES[collection] || 'Not found') {
  const doc = await admin.firestore().collection(collection).doc(id).get();
  if (!doc.exists || doc.get('from') !== phone) throw notFound(message);
  return doc;
}

module.exports = { requireAuth, loadOwnedDoc, NOT_FOUND_MESSAGES };
