#!/usr/bin/env node
/**
 * Fill `statement.accountLast4` on statement lines saved before the import
 * kept it (RYN-871), so same-named accounts (the two Simplii chequing
 * accounts) stop showing as one.
 *
 * Nothing stored on a saved line can tell those accounts apart: the label,
 * the idempotency key and the description carry no account digits. And a
 * re-run of upload-statements skips lines already in Slip without touching
 * them. So this reads the same statement files, finds each line's saved
 * field the way a re-run does (within the same account label only), and
 * fills the file's last 4 digits on fields that have none. Only the last 4.
 *
 * Dry run by default; --save writes. Takes the same files, --phone,
 * --accounts and --since as upload-statements.js.
 *
 * Usage:
 *   node scripts/backfill-account-last4.js <files or folders> --phone +14165551234 [--accounts accounts.json] [--since 2023-01-01]          (dry run)
 *   node scripts/backfill-account-last4.js <files or folders> --phone +14165551234 [--accounts accounts.json] --save
 */
const fs = require('fs');
const path = require('path');
const { initializeAdminApp } = require('../lib/admin');
const { listFiles, readStatementFiles } = require('../lib/statement-files');
const { planLast4Backfill } = require('../lib/statement-import');

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const save = args.includes('--save');
const phone = option('--phone');
const accountsFile = option('--accounts');
const since = option('--since');
const targets = args.filter((arg, index) => !arg.startsWith('--') && !['--phone', '--accounts', '--since'].includes(args[index - 1]));

if (!phone || !/^\+\d{10,15}$/.test(phone) || targets.length === 0) {
  console.error('Usage: node scripts/backfill-account-last4.js <files or folders> --phone +14165551234 [--accounts accounts.json] [--save]');
  process.exit(1);
}

const BATCH = 400;

async function main() {
  const found = accountsFile || targets.map((t) => path.join(String(t).replace(/^~/, process.env.HOME), 'accounts.json')).find((f) => fs.existsSync(f));
  const accounts = found ? JSON.parse(fs.readFileSync(found, 'utf8')) : {};
  const read = readStatementFiles(targets.flatMap((target) => listFiles(target)), { accounts, labelPdfs: true });
  const transactions = since ? read.transactions.filter((t) => t.date >= since) : read.transactions;

  initializeAdminApp();
  const admin = require('firebase-admin');
  const db = admin.firestore();
  const snap = await db.collection('receipts').where('from', '==', phone).get();
  const docs = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const fills = planLast4Backfill(transactions, docs);

  // Per saved account: lines in the files with last 4, fields filled now,
  // and fields still without last 4 after this run.
  const filled = new Set(fills.map((f) => f.doc.id));
  const rows = {};
  const row = (name) => (rows[name] = rows[name] || { fileLines: 0, toFill: 0, alreadyHave: 0, stillMissing: 0 });
  transactions.filter((t) => t.accountLast4).forEach((t) => { row(`${t.account.replace(/\s*\d{3,}\s*/g, ' ').trim()} ${t.accountLast4}`).fileLines++; });
  fills.forEach((f) => { row(`${f.doc.statement.account} ${f.accountLast4}`).toFill++; });
  for (const doc of docs.filter((d) => d.statement?.account)) {
    if (doc.statement.accountLast4) row(`${doc.statement.account} ${doc.statement.accountLast4}`).alreadyHave++;
    else if (!filled.has(doc.id)) row(`${doc.statement.account} (no last 4)`).stillMissing++;
  }
  console.log(`${transactions.length} file lines, ${docs.length} receipts; ${fills.length} saved lines to fill`);
  console.table(rows);

  if (!save) {
    console.log('Dry run: nothing saved. Add --save to save.');
    return;
  }
  let written = 0;
  for (let i = 0; i < fills.length; i += BATCH) {
    const batch = db.batch();
    fills.slice(i, i + BATCH).forEach((f) => batch.update(db.collection('receipts').doc(f.doc.id), { 'statement.accountLast4': f.accountLast4 }));
    await batch.commit();
    written += Math.min(BATCH, fills.length - i);
  }
  console.log(`Saved: ${written} lines filled.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
