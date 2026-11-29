const fs = require('fs');
const os = require('os');
const path = require('path');
const admin = require('firebase-admin');

// Polyfill firebase-admin v14 top-level service getters for compatibility
if (!admin.firestore) {
  const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
  admin.firestore = getFirestore;
  admin.firestore.FieldValue = FieldValue;
  admin.firestore.Timestamp = Timestamp;
}
if (!admin.auth) {
  // Lazy, as in index.js: scripts that look up accounts (replay, owner backfill) need it.
  admin.auth = (...args) => require('firebase-admin/auth').getAuth(...args);
}
if (!admin.storage) {
  const { getStorage } = require('firebase-admin/storage');
  admin.storage = getStorage;
}


function resolveServiceAccountPath() {
  const candidates = [
    process.env.GOOGLE_APPLICATION_CREDENTIALS,
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
    path.join(__dirname, '..', 'serviceAccountKey.json'),
    path.join(__dirname, '..', '..', 'serviceAccountKey.json'),
    // Ryan's Mac keeps keys in ~/Developer/Credentials (never in the repo).
    path.join(os.homedir(), 'Developer', 'Credentials', 'Firebase for Slip.json'),
  ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return '';
}

function initializeAdminApp() {
  const storageBucket = process.env.FIREBASE_STORAGE_BUCKET || 'slip-c742b.firebasestorage.app';
  const serviceAccountPath = resolveServiceAccountPath();
  if (serviceAccountPath) {
    const credential = admin.cert(require(serviceAccountPath));
    admin.initializeApp({ credential, storageBucket });

    return { admin, credentialSource: serviceAccountPath };
  }

  admin.initializeApp({ storageBucket });
  return { admin, credentialSource: 'application-default-credentials' };
}

module.exports = { initializeAdminApp };
