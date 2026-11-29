#!/usr/bin/env node
/**
 * Flagged receipts with an explanation left in the web app ("Explain this
 * charge"), for the next processing pass to act on (CIV-1186). Reads only.
 * The web app saves each note with the marks it answered (lib/explanations,
 * RYN-868); those show when the marks have changed since.
 *
 * Usage:
 *   node scripts/explanations.js --phone +14165551234
 */
const { initializeAdminApp } = require('../lib/admin');
const { explanationMarks, explainedReceipts } = require('../lib/explanations');

const args = process.argv.slice(2);
const phone = args.includes('--phone') ? args[args.indexOf('--phone') + 1] : null;

if (!phone || !/^\+\d{10,15}$/.test(phone)) {
  console.error('Usage: node scripts/explanations.js --phone +14165551234');
  process.exit(1);
}

async function main() {
  initializeAdminApp();
  const admin = require('firebase-admin');
  const snap = await admin.firestore().collection('receipts').where('from', '==', phone).get();
  const explained = explainedReceipts(snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
  console.log(`${explained.length} flagged receipt(s) with an explanation.`);
  for (const r of explained) {
    console.log(`\n${r.id}  ${r.date || 'no date'}  ${r.merchant}  ${r.total} ${r.currency || 'CAD'}`);
    const marks = explanationMarks(r);
    marks.forEach((mark) => console.log(`  mark: ${mark}`));
    const answered = r.explanation.marks;
    if (Array.isArray(answered) && answered.join('\n') !== marks.join('\n')) {
      answered.forEach((mark) => console.log(`  mark when explained: ${mark}`));
    }
    console.log(`  explanation: ${r.explanation.text}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
