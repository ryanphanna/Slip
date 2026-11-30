#!/usr/bin/env node
/**
 * Load receipts files an AI assistant made from a mailbox (format:
 * docs/AI_RECEIPTS.md) through the AI import path: the same schema checks,
 * owner, check marks, idempotency and duplicate checks as create_receipt,
 * without the hourly limits. Before saving, each receipt is compared with
 * what is already in Slip (lib/email-import.js):
 *   already-in-slip     the same email (idempotencyKey) was imported before
 *   skipped-loaded      looks like a receipt loaded earlier from an email
 *                       under another key (same amount, store, 2 days)
 *   link-statement      a card charge saved from a statement with no receipt;
 *                       with the same store; the receipt takes over that
 *                       charge (its statement field) and the entry goes
 *   possible-duplicate  looks like a receipt already in Slip (or an unclear
 *                       statement charge, or another receipt in this run);
 *                       saved, marked for checking
 *   new                 saved
 *   invalid             rejected by the import schema
 *
 * Usage:
 *   node scripts/import-email-receipts.js <files...> --phone +14165551234 [--report out.csv]          (dry run)
 *   node scripts/import-email-receipts.js <files...> --phone +14165551234 [--report out.csv] --save
 * --client sets source.client on saved receipts (default outlook-file).
 * --differences out.csv lists earlier imports of the same email whose amount
 * or date differs from the file (they are left as they are).
 */
const fs = require('fs');
const path = require('path');
const { initializeAdminApp } = require('../lib/admin');
const { readEntry, readFile, loadState, planImport, summarize, reportCsv, differencesCsv, saveRow, SAVED } = require('../lib/email-import');

const VALUE_OPTIONS = ['--phone', '--report', '--client', '--differences'];
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const save = args.includes('--save');
const phone = option('--phone');
const report = option('--report');
const differences = option('--differences');
const client = option('--client') || 'outlook-file';
const files = args.filter((arg, index) => !arg.startsWith('--') && !VALUE_OPTIONS.includes(args[index - 1]));

if (!phone || !/^\+\d{10,15}$/.test(phone) || files.length === 0) {
  console.error('Usage: node scripts/import-email-receipts.js <files...> --phone +14165551234 [--report out.csv] [--client name] [--save]');
  process.exit(1);
}

const show = (object) => Object.entries(object).sort((a, b) => b[1] - a[1]).map(([k, v]) => `    ${v}  ${k}`).join('\n');

async function main() {
  const entries = [];
  let skippedByAssistant = 0;
  for (const file of files) {
    const { receipts, skipped } = readFile(JSON.parse(fs.readFileSync(file, 'utf8')));
    skippedByAssistant += skipped.length;
    receipts.forEach((raw, index) => entries.push({ file: path.basename(file), index, ...readEntry(raw, { client }) }));
  }

  initializeAdminApp();
  const admin = require('firebase-admin');
  const db = admin.firestore();
  const state = await loadState(db, phone, entries.map((e) => e.receipt.idempotencyKey));
  const rows = planImport(entries, state);
  const { total, counts, invalidReasons, duplicateKinds, alreadyNotes } = summarize(rows);

  console.log(`${total} receipts in ${files.length} file(s); ${skippedByAssistant} emails skipped by the assistant.`);
  console.log(`  invalid:                ${counts.invalid}`);
  if (counts.invalid) console.log(show(invalidReasons));
  console.log(`  already in Slip (key):  ${counts['already-in-slip']}`);
  if (Object.keys(alreadyNotes).length) console.log(show(alreadyNotes));
  console.log(`  skipped, likely already loaded: ${counts['skipped-loaded']}`);
  console.log(`  link to statement charge: ${counts['link-statement']}`);
  console.log(`  possible duplicate:     ${counts['possible-duplicate']}`);
  if (counts['possible-duplicate']) console.log(show(duplicateKinds));
  console.log(`  new:                    ${counts.new}`);
  if (report) {
    fs.writeFileSync(report, reportCsv(rows));
    console.log(`Report: ${report}`);
  }
  if (differences) {
    fs.writeFileSync(differences, differencesCsv(rows));
    console.log(`Differences: ${differences} (${rows.reduce((n, row) => n + (row.differences || []).length, 0)} lines)`);
  }

  if (!save) {
    console.log('Dry run: nothing saved. Add --save to save.');
    return;
  }

  const { importReceipt } = require('../lib/import-receipt');
  const identity = { from: phone, uid: null, tokenId: 'local-upload' };
  const done = { saved: 0, linked: 0, marked: 0, already: 0, duplicate: 0, failed: 0 };
  const savedByKey = new Map();
  for (const row of rows) {
    if (!SAVED.includes(row.decision)) continue;
    try {
      const { status } = await saveRow(db, identity, row, { importReceipt, savedByKey, FieldValue: admin.firestore.FieldValue });
      done[status] += 1;
    } catch (error) {
      done.failed += 1;
      console.log(`  failed: ${row.entry.file} #${row.entry.index + 1} ${row.entry.receipt.merchant}: ${error.message}`);
    }
  }
  console.log('Saved:', done);
}

main().catch((error) => { console.error(error); process.exit(1); });
