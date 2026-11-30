// Finds and reads statement files from disk into deduplicated transactions
// (CIV-1186). Shared by scripts/read-statements.js and
// scripts/upload-statements.js. File names often carry account digits, so
// nothing returned here keeps a file name with its prefix.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const statements = require('./statements');

// Earlier outputs and folders that are not statements.
const SKIP_NAMES = [/^spending-v3-/, /^simplii-8956-review\.csv$/, /^\./];
const SKIP_FOLDERS = [/Simplii Court Case/i];

const monthOf = (date) => (date ? date.slice(0, 7) : null);

function monthsBetween(first, last) {
  const months = [];
  let [year, month] = first.split('-').map(Number);
  const [endYear, endMonth] = last.split('-').map(Number);
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  return months;
}

// Every statement file under a folder (or the file itself).
function listFiles(target) {
  const full = path.resolve(String(target).replace(/^~/, process.env.HOME));
  if (fs.statSync(full).isFile()) return /\.(pdf|csv)$/i.test(full) ? [full] : [];
  if (SKIP_FOLDERS.some((re) => re.test(full))) return [];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP_NAMES.some((re) => re.test(entry.name))) return [];
    const child = path.join(full, entry.name);
    if (entry.isDirectory()) return listFiles(child);
    return /\.(pdf|csv)$/i.test(entry.name) ? [child] : [];
  }).sort();
}

// iCloud placeholders hang any read until downloaded, so they are listed only.
function notDownloaded(file) {
  try {
    return execFileSync('stat', ['-f', '%Sf', file], { encoding: 'utf8' }).includes('dataless');
  } catch {
    return false;
  }
}

function pdfText(file) {
  return execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', timeout: 60000, maxBuffer: 50 * 1024 * 1024 });
}

// The label for a file from its name prefix ("41001 - 03 2026.csv"), or null.
function prefixLabel(file, accounts) {
  const prefix = Object.keys(accounts || {}).find((key) => path.basename(file).startsWith(`${key} `));
  return prefix ? accounts[prefix] : null;
}

// The label for a file from its parent folder ("Simplii Chequing 8956/"),
// or null: a key naming the folder exactly, a folder that is already one of
// the labels, or a key that is a whole word of the folder name ("8956").
// The label always comes from `accounts`, so it stays as saved in Slip.
function folderLabel(file, accounts) {
  const folder = path.basename(path.dirname(file));
  const list = accounts || {};
  if (list[folder]) return list[folder];
  const lower = folder.toLowerCase();
  const asLabel = Object.values(list).find((value) => String(value).toLowerCase() === lower);
  if (asLabel) return asLabel;
  const words = lower.split(/\s+/);
  const key = Object.keys(list).find((k) => words.includes(k.toLowerCase()));
  return key ? list[key] : null;
}

// File-name prefix first (as before), then the folder.
const accountLabel = (file, accounts) => prefixLabel(file, accounts) || folderLabel(file, accounts);

// The account's last 4 digits (RYN-871), so two accounts with the same name
// stay apart once saved: from the label ("Simplii No Fee Chequing 8956"), a
// 4-digit file-name prefix ("5331 2026-11.pdf") or the folder ("Simplii Cash
// Back Visa 5331/"). Only exactly 4 digits count; null when none says.
function accountLast4(file, accounts, label) {
  const four = (text) => (String(text || '').match(/(?:^|\s)(\d{4})$/) || [])[1] || null;
  const prefix = Object.keys(accounts || {}).find((key) => path.basename(file).startsWith(`${key} `));
  return four(label) || (prefix && /^\d{4}$/.test(prefix) ? prefix : null) || four(path.basename(path.dirname(file)));
}

// Reads one file. `accounts` maps a file-name prefix to a label. CSVs name no
// account, so they need one; with `labelPdfs`, a PDF's prefix label also
// wins over the label read from its text.
function readFile(file, { accounts = {}, labelPdfs = false } = {}) {
  const folder = path.dirname(file);
  const ext = path.extname(file).slice(1).toLowerCase();
  const entry = { folder, format: null, account: null, sha256: null, period: null, dateRange: null, parsed: false, note: null };
  if (notDownloaded(file)) {
    entry.format = `${ext} (not downloaded from iCloud)`;
    entry.monthHint = (path.basename(file).match(/^(\d{4})-(\d{2})\.pdf$/) || []).slice(1).join('-') || null;
    return { entry };
  }
  entry.sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const named = accountLabel(file, accounts);

  if (ext === 'csv') {
    const text = fs.readFileSync(file, 'utf8');
    entry.format = statements.csvFormat(text);
    if (entry.format === 'unknown-csv') {
      entry.note = 'CSV header not recognised; not read';
      return { entry };
    }
    // An Amex CSV doesn't say which card it is; an MBNA one has one card.
    entry.account = named || (entry.format === 'mbna-csv' ? statements.MBNA_LABEL : null);
    if (!entry.account) {
      entry.note = 'no label for this file in --accounts; not read';
      return { entry };
    }
    const parse = entry.format === 'mbna-csv' ? statements.parseMbnaCsv : statements.parseAmexCsv;
    const transactions = parse(text, { account: entry.account, sourceFile: null });
    return { entry, transactions, kind: 'csv' };
  }

  let text;
  try {
    text = pdfText(file);
  } catch (err) {
    entry.format = 'pdf (pdftotext failed)';
    entry.note = String(err.message).split('\n')[0];
    return { entry };
  }
  const described = statements.describeStatement(text);
  entry.format = described.format;
  entry.account = (labelPdfs && named) || described.label;
  entry.period = described.period || null;
  if (described.noActivity) entry.note = 'no activity in this period';
  const parsers = {
    'amex-pdf': statements.parseAmexPdf,
    'simplii-chequing-pdf': statements.parseSimpliiChequingPdf,
    'simplii-visa-pdf': statements.parseSimpliiVisaPdf,
    'mbna-pdf': statements.parseMbnaPdf,
  };
  if (parsers[described.format]) {
    const result = parsers[described.format](text, { sourceFile: null });
    entry.period = result.period;
    entry.reconciliation = result.reconciliation;
    if (labelPdfs && named) result.transactions.forEach((t) => { t.account = named; });
    return { entry, transactions: result.transactions, statements: result.statements, kind: 'pdf' };
  }
  if (described.format === 'unreadable-pdf') entry.note = 'text uses a font encoding pdftotext cannot decode; not covered';
  else entry.note = 'format listed only, not parsed';
  return { entry };
}

// Reads every file, drops failed statements, byte-identical copies and lines
// that appear in two sources. Returns the inventory, the sources kept, the
// duplicate files, and the deduplicated transactions sorted by account and date.
function readStatementFiles(files, options = {}) {
  const inventory = [];
  const sources = [];
  for (const file of files) {
    const { entry, transactions, statements: parts, kind } = readFile(file, options);
    entry.file = path.basename(file).replace(/^\d+ - /, ''); // drop the account-digit prefix
    inventory.push(entry);
    if (!transactions) continue;
    const last4 = accountLast4(file, options.accounts, entry.account);
    if (last4) [...transactions, ...(parts || []).flatMap((p) => p.transactions)].forEach((t) => { t.accountLast4 = last4; });
    const dates = transactions.map((t) => t.date).filter(Boolean).sort();
    entry.dateRange = dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
    entry.parsed = true;
    entry.transactions = transactions.length;
    // A statement's month is the month it closes: the period end for a PDF,
    // the "MM YYYY" or "YYYY-MM" in a CSV's name (its rows start the month
    // before).
    const base = path.basename(file);
    const oldName = base.match(/(\d{2}) (\d{4})\.csv$/i);
    const newName = base.match(/(\d{4})-(\d{2})\.csv$/i);
    const named = oldName || (newName && [newName[0], newName[2], newName[1]]);
    entry.month = entry.period ? monthOf(entry.period.to) : named ? `${named[2]}-${named[1]}` : monthOf(dates[dates.length - 1]);
    // A name whose year disagrees with its rows: keep its month, take the
    // year from the rows.
    const last = dates[dates.length - 1];
    if (named && last && !monthsBetween(monthOf(last), entry.month).slice(0, 3).includes(entry.month)) {
      const year = Number(last.slice(0, 4)) + (Number(named[1]) < Number(last.slice(5, 7)) ? 1 : 0);
      entry.note = `file name says ${entry.month}, rows end ${monthOf(last)}; read as ${year}-${named[1]}`;
      entry.month = `${year}-${named[1]}`;
    }
    entry.sourceFile = `${entry.account} ${entry.month} ${kind}`;
    transactions.forEach((t) => { t.sourceFile = entry.sourceFile; });
    // A file holding several statements (MBNA history) is one source per
    // statement, each checked on its own: a failed one stays out, the others
    // are kept.
    if (parts && parts.length > 1) {
      const kept = parts.filter((p) => p.reconciliation.ok && p.period);
      entry.statements = parts.length;
      entry.note = `${parts.length} statements in this file${kept.length < parts.length ? `, ${parts.length - kept.length} failed to reconcile (left out)` : ''}`;
      kept.forEach((p, index) => {
        const month = monthOf(p.period.to);
        p.transactions.forEach((t) => { t.sourceFile = `${entry.account} ${month} ${kind}`; });
        sources.push({ kind, account: entry.account, month, sha256: `${entry.sha256}#${index}`, transactions: p.transactions });
      });
      continue;
    }
    if (kind === 'pdf' && !entry.reconciliation.ok) continue; // failed statements stay out
    sources.push({ kind, account: entry.account, month: entry.month, sha256: entry.sha256, transactions });
  }

  // Same bytes read twice: keep the first.
  const byHash = new Map();
  const duplicateFiles = [];
  for (const entry of inventory.filter((e) => e.sha256)) {
    if (byHash.has(entry.sha256)) duplicateFiles.push({ account: entry.account, month: entry.month || null, folder: entry.folder, sameAs: byHash.get(entry.sha256).folder });
    else byHash.set(entry.sha256, entry);
  }
  const firstSeen = new Set();
  const uniqueSources = sources.filter((s) => (firstSeen.has(s.sha256) ? false : firstSeen.add(s.sha256)));

  const { transactions, dropped } = statements.dedupeStatements(uniqueSources);
  transactions.sort((a, b) => a.account.localeCompare(b.account) || a.date.localeCompare(b.date));
  return { inventory, uniqueSources, duplicateFiles, transactions, dropped };
}

module.exports = { listFiles, readStatementFiles, folderLabel, accountLabel, accountLast4, monthsBetween, monthOf };
