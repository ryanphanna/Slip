#!/usr/bin/env node
/**
 * Statement charges of receipts deleted in Slip (deleted_statement_charges,
 * lib/receipt-delete.js). The statement import treats them as already in
 * Slip, so a deleted charge is never added back. Clearing one lets the next
 * import add that charge again. Dry run unless --save.
 *
 * Usage:
 *   node scripts/deleted-charges.js --phone +14165551234                     (list)
 *   node scripts/deleted-charges.js --phone +14165551234 --clear <id>        (dry run)
 *   node scripts/deleted-charges.js --phone +14165551234 --clear <id> --save
 */
const { initializeAdminApp } = require('../lib/admin');

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const phone = option('--phone');
const clear = option('--clear');
const save = args.includes('--save');

if (!phone || !/^\+\d{10,15}$/.test(phone) || (args.includes('--clear') && !clear)) {
  console.error('Usage: node scripts/deleted-charges.js --phone +14165551234 [--clear <id> [--save]]');
  process.exit(1);
}

const money = (n) => (Number(n) < 0 ? `-$${Math.abs(n).toFixed(2)}` : `$${Number(n).toFixed(2)}`);
const charge = (c) => (c ? `${c.date} ${c.account} ${money(c.amount)} ${String(c.description || '').slice(0, 40)}` : '');

function describe(id, data) {
  const lines = [`${id}  receipt ${data.receiptId || '?'}`];
  if (data.statement) lines.push(`  charge: ${charge(data.statement)}`);
  if (data.statementReview?.charge) lines.push(`  possible charge: ${charge(data.statementReview.charge)}`);
  return lines.join('\n');
}

async function main() {
  initializeAdminApp();
  const admin = require('firebase-admin');
  const db = admin.firestore();
  const collection = db.collection('deleted_statement_charges');

  if (!clear) {
    const snap = await collection.where('from', '==', phone).get();
    const docs = [...snap.docs].sort((a, b) => String(a.get('statement')?.date || a.get('statementReview')?.charge?.date || '')
      .localeCompare(String(b.get('statement')?.date || b.get('statementReview')?.charge?.date || '')));
    console.log(`${docs.length} deleted receipt(s) with statement charges.`);
    docs.forEach((doc) => console.log(describe(doc.id, doc.data())));
    return;
  }

  const ref = collection.doc(clear);
  const snap = await ref.get();
  if (!snap.exists || snap.get('from') !== phone) {
    console.error(`No deleted charge record ${clear} for this account.`);
    process.exit(1);
  }
  console.log(describe(snap.id, snap.data()));
  if (!save) {
    console.log('\nDry run: nothing cleared. Add --save to clear it; the next statement import may add this charge again.');
    return;
  }
  await ref.delete();
  console.log('\nCleared.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
