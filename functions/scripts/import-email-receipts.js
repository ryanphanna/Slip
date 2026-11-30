#!/usr/bin/env node
/**
 * Load receipts files an AI assistant made from a mailbox (format:
 * docs/AI_RECEIPTS.md) through the AI import path: the same schema checks,
 * owner, check marks, idempotency and duplicate checks as create_receipt,
 * without the hourly limits. Before saving, each receipt is compared with
 * what is already in Slip (lib/email-import.js):
 *   already-in-slip     the same email (idempotencyKey) was imported before
 *   link-statement      a card charge saved from a statement with no receipt;
 *                       the receipt takes over that charge and the entry goes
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
 */
const fs = require('fs');
const path = require('path');
const { initializeAdminApp } = require('../lib/admin');
const { readEntry, readFile, loadState, planImport, summarize, reportCsv, saveRow } = require('../lib/email-import');

const VALUE_OPTIONS = ['--phone', '--report', '--client'];
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const save = args.includes('--save');
const phone = option('--phone');
const report = option('--report');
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
  console.log(`  link to statement charge: ${counts['link-statement']}`);
  console.log(`  possible duplicate:     ${counts['possible-duplicate']}`);
  if (counts['possible-duplicate']) console.log(show(duplicateKinds));
  console.log(`  new:                    ${counts.new}`);
  if (report) {
    fs.writeFileSync(report, reportCsv(rows));
    console.log(`Report: ${report}`);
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
    if (row.decision === 'invalid' || row.decision === 'already-in-slip') continue;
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
