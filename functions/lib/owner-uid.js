const admin = require('firebase-admin');

// The Firebase Auth account linked to a phone number, so every saved receipt
// carries the same ownerUid whichever way it arrived (RYN-890). Null when the
// phone has no account or the lookup fails: a missing owner never stops a
// save. Found accounts are cached for the life of the instance; misses are
// looked up again, so a later sign-up is picked up.
const found = new Map();

async function ownerUidFor(phone) {
  if (typeof phone !== 'string' || !phone) return null;
  if (found.has(phone)) return found.get(phone);
  try {
    const user = await admin.auth().getUserByPhoneNumber(phone);
    const uid = user && typeof user.uid === 'string' ? user.uid : null;
    if (uid) found.set(phone, uid);
    return uid;
  } catch (_) {
    return null;
  }
}

// For tests.
function clearOwnerUidCache() {
  found.clear();
}

module.exports = { ownerUidFor, clearOwnerUidCache };
