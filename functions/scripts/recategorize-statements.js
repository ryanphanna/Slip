#!/usr/bin/env node
/**
 * Re-reads saved statement entries left in Other with no subCategory (the
 * import's fallback) with today's naming rules (RYN-902), so entries saved
 * before a rule existed get the category a new import would give them: cloud
 * and software bills, McDonald's named by street, card cash back as Income.
 * Entries the user changed (another category, a subCategory, a new name)
 * keep what they have. Applies the account's statement_rules first, as the
 * import does. Dry run unless --save.
 *
 * Usage:
 *   node scripts/recategorize-statements.js --phone +14165551234          (dry run)
 *   node scripts/recategorize-statements.js --phone +14165551234 --save
 */
const { initializeAdminApp } = require('../lib/admin');
const { recategorize, learnedFromDocs } = require('../lib/statement-import');

const args = process.argv.slice(2);
const phone = args.includes('--phone') ? args[args.indexOf('--phone') + 1] : null;
const save = args.includes('--save');

if (!phone || !/^\+\d{10,15}$/.test(phone)) {
  console.error('Usage: node scripts/recategorize-statements.js --phone +14165551234 [--save]');
  process.exit(1);
}

async function main() {
  initializeAdminApp();
  const admin = require('firebase-admin');
  const db = admin.firestore();
  const [receiptSnap, ruleSnap] = await Promise.all([
    db.collection('receipts').where('from', '==', phone).get(),
    db.collection('statement_rules').where('from', '==', phone).get(),
  ]);
  const docs = receiptSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  // Oldest rule first, as upload-statements.js applies them.
  const time = (doc) => doc.get('createdAt')?.toMillis?.() || 0;
  const rules = [...ruleSnap.docs].sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id))
    .map((doc) => { const { from, createdAt, ...rule } = doc.data(); return rule; });
  const learned = learnedFromDocs(docs);

  const changes = docs.map((doc) => ({ doc, update: recategorize(doc, { rules, learned }) })).filter((c) => c.update);
  const byCategory = {};
  changes.forEach(({ update }) => {
    const name = `${update.category}${update.subCategory ? `/${update.subCategory}` : ''}`;
    byCategory[name] = (byCategory[name] || 0) + 1;
  });
  console.log(`${changes.length} statement entries in Other would change:`, byCategory);
  for (const { doc, update } of changes) {
    const name = update.merchant ? ` (${doc.merchant} -> ${update.merchant})` : ` (${doc.merchant})`;
    console.log(`  ${doc.date} ${doc.total}${name} -> ${update.category}${update.subCategory ? `/${update.subCategory}` : ''}`);
  }

  if (!save) {
    console.log('\nDry run: nothing saved. Add --save to save.');
    return;
  }
  for (let i = 0; i < changes.length; i += 400) {
    const batch = db.batch();
    changes.slice(i, i + 400).forEach(({ doc, update }) => batch.update(db.collection('receipts').doc(doc.id), update));
    await batch.commit();
  }
  console.log(`\nSaved ${changes.length}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
