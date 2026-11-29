#!/usr/bin/env node
// Give receipts saved without an owner (texted and AI-imported ones, before
// RYN-890) the Firebase Auth account linked to their phone. Dry run by
// default: prints what it would change. --save writes it. --phone limits it
// to one number.
// Usage: node scripts/backfill-owner-uid.js [--phone +14165551234] [--save]

const BATCH_SIZE = 400;

// Receipts with no ownerUid, grouped by phone: Map(phone -> [doc refs]).
function missingByPhone(docs, onlyPhone) {
  const byPhone = new Map();
  for (const doc of docs) {
    const from = doc.get('from');
    if (doc.get('ownerUid') || typeof from !== 'string' || !from) continue;
    if (onlyPhone && from !== onlyPhone) continue;
    if (!byPhone.has(from)) byPhone.set(from, []);
    byPhone.get(from).push(doc.ref);
  }
  return byPhone;
}

// The account for a phone, or null when it has none. Any other lookup error
// stops the run rather than being read as "no account".
async function accountFor(auth, phone) {
  try {
    return (await auth.getUserByPhoneNumber(phone)).uid;
  } catch (error) {
    if (error && error.code === 'auth/user-not-found') return null;
    throw error;
  }
}

async function backfill({ db, auth, phone = '', save = false, log = console.log }) {
  const snapshot = await db.collection('receipts').get();
  const byPhone = missingByPhone(snapshot.docs, phone);
  const summary = { scanned: snapshot.size, missing: 0, updated: 0, noAccount: 0 };

  for (const [from, refs] of byPhone) {
    summary.missing += refs.length;
    const uid = await accountFor(auth, from);
    const masked = `…${from.slice(-4)}`;
    if (!uid) {
      summary.noAccount += refs.length;
      log(`${masked}: ${refs.length} receipts, no account; left as they are`);
      continue;
    }
    log(`${masked}: ${refs.length} receipts ${save ? 'get' : 'would get'} ownerUid ${uid}`);
    if (!save) continue;
    for (let i = 0; i < refs.length; i += BATCH_SIZE) {
      const batch = db.batch();
      for (const ref of refs.slice(i, i + BATCH_SIZE)) batch.set(ref, { ownerUid: uid }, { merge: true });
      await batch.commit();
    }
    summary.updated += refs.length;
  }

  log(`${summary.scanned} receipts scanned, ${summary.missing} without an owner, ${save ? `${summary.updated} updated` : 'dry run, nothing written (add --save)'}${summary.noAccount ? `, ${summary.noAccount} with no account` : ''}`);
  return summary;
}

async function main() {
  const admin = require('firebase-admin');
  const { initializeAdminApp } = require('../lib/admin');
  const args = process.argv.slice(2);
  const index = args.indexOf('--phone');
  initializeAdminApp();
  await backfill({
    db: admin.firestore(),
    auth: admin.auth(),
    phone: index === -1 ? '' : args[index + 1],
    save: args.includes('--save'),
  });
}

if (require.main === module) {
  main().catch((error) => { console.error(error); process.exit(1); });
}

module.exports = { backfill, missingByPhone };
