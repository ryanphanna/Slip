// Loading receipts files an AI assistant made from receipt emails
// (docs/AI_RECEIPTS.md) through the AI import path (lib/import-receipt.js),
// for scripts/import-email-receipts.js. Firestore is read once up front
// (loadState); planImport decides every receipt without Firestore, so the dry
// run reports exactly what --save does.
//
// What the AI import alone would get wrong for a backlog: a purchase already
// saved from a card statement (a statement entry, no receipt behind it) would
// be counted twice, and a receipt already texted in under another store
// spelling or a day apart would not be noticed. So before saving:
//   - a receipt matching a statement entry's charge by amount and store
//     (lib/statement-import's matchToReceipts, as a statement import links
//     charges to receipts) takes over that charge: it gets the entry's
//     `statement` field, so a statement re-run sees the charge as linked,
//     and the entry is removed
//   - a receipt that looks like one loaded earlier from an email under
//     another key is skipped
//   - a receipt that looks like one already in Slip (texted, photo, or an
//     earlier import), or like an unclear statement charge, is saved marked
//     as a possible duplicate of it, for the person to check

const crypto = require('crypto');
const { validateImport } = require('./import-schema');
const { readReceipt } = require('./receipt-checks');
const { canonical } = require('./import-receipt');
const { isRealDate } = require('./validate');
const { matchExisting, lineTotalItems } = require('./email-file');
const { matchToReceipts } = require('./statement-import');
const { isStatementEntry } = require('./statement-entry');
const { merchantKey } = require('./merchant-key');

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

// The import_idempotency doc id importReceipt claims for a key.
const claimId = (from, key) => `${sha(from).slice(0, 24)}_${sha(key)}`;
// The payload hash importReceipt stores on a claim.
const payloadHash = (payload) => sha(canonical({ ...payload, idempotencyKey: undefined }));

const DECISIONS = ['invalid', 'already-in-slip', 'skipped-loaded', 'link-statement', 'possible-duplicate', 'new'];

// A receipt saved by an earlier import (an email file or an AI assistant),
// not a statement entry and not texted in.
const emailLoaded = (doc) => Boolean(doc.importSource) && !isStatementEntry(doc);

// One file entry as a create_receipt payload, plus when the email arrived (so
// an old receipt isn't marked as a wrong date). `client` replaces
// source.client so these imports can be told apart; the assistant's own name
// is kept as source.model when it sent none.
function readEntry(entry, { client } = {}) {
  const { emailDate, ...receipt } = entry || {};
  const original = receipt.source && typeof receipt.source === 'object' ? receipt.source : {};
  if (client) {
    const model = original.model || original.client;
    receipt.source = { client, ...(typeof model === 'string' && model ? { model } : {}) };
  } else if (!receipt.source) {
    receipt.source = { client: 'email-file' };
  }
  if (receipt.schemaVersion === undefined) receipt.schemaVersion = 1;
  if (receipt.items) receipt.items = lineTotalItems(receipt);
  const receivedAt = isRealDate(emailDate) ? new Date(`${emailDate}T12:00:00`) : undefined;
  return { receipt, original: entry, receivedAt };
}

// A receipts file's entries. Top-level keys other than `receipts` and
// `skipped` (such as `source`) are ignored.
function readFile(data) {
  return {
    receipts: Array.isArray(data?.receipts) ? data.receipts : [],
    skipped: Array.isArray(data?.skipped) ? data.skipped : [],
  };
}

// The account's receipts and the claims for `keys`, read only.
async function loadState(db, from, keys) {
  const snap = await db.collection('receipts').where('from', '==', from).get();
  const docs = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const claims = new Map();
  const list = [...new Set(keys.filter((key) => typeof key === 'string' && key))];
  for (let i = 0; i < list.length; i += 300) {
    const part = list.slice(i, i + 300);
    const snaps = await db.getAll(...part.map((key) => db.collection('import_idempotency').doc(claimId(from, key))));
    snaps.forEach((s, index) => {
      if (s.exists) claims.set(part[index], { receiptId: s.get('receiptId') || null, payloadHash: s.get('payloadHash') || null, duplicate: Boolean(s.get('duplicate')) });
    });
  }
  return { docs, claims };
}

// What an existing receipt is, for the report.
function kindOf(doc) {
  if (isStatementEntry(doc)) return 'statement charge';
  if (!doc.importSource) return 'texted or photo';
  return `import (${doc.importSource.client || 'unknown'})`;
}

// A statement entry's saved charge in the transaction shape matchToReceipts
// takes. Transfers and income never match a receipt.
function chargeOf(doc) {
  const s = doc.statement;
  const bucket = doc.category === 'Transfer' ? 'transfer' : doc.category === 'Income' ? 'income' : 'spend';
  return { date: s.date, amount: Number(s.amount), description: s.description || doc.merchant || '', account: s.account, bucket, doc };
}

// The fields of an earlier import of the same email worth a look when they differ.
const KEY_FIELDS = ['merchant', 'date', 'total', 'currency', 'type', 'category'];
const sameValue = (field, a, b) => (field === 'merchant'
  ? merchantKey(a || '') === merchantKey(b || '')
  : field === 'total' ? Math.abs(Number(a) - Number(b)) < 0.005 : (a ?? null) === (b ?? null));

// Decisions --save saves.
const SAVED = ['link-statement', 'possible-duplicate', 'new'];

const sameExact = (a, b) => a.merchantKey === b.merchantKey && a.total === b.total && a.date === b.date;

// Decides each entry (from readEntry, with `file` and `index`), in order.
// Returns rows { entry, decision, errors, matchId, matchKind, note, normalized,
// statement (for link-statement) }. A later receipt in the run that is the
// same store, amount and date as an earlier one is matched to it by key
// (matchKind 'this run').
function planImport(entries, { docs = [], claims = new Map() } = {}) {
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  const real = docs.filter((doc) => !isStatementEntry(doc));
  const statementEntries = docs.filter((doc) => isStatementEntry(doc) && doc.statement
    && doc.statement.date && Number.isFinite(Number(doc.statement.amount)));

  const rows = entries.map((entry) => ({ entry, decision: null, errors: [], matchId: null, matchKind: null, note: '' }));

  // 1. Schema, as the AI import checks it.
  for (const row of rows) {
    const { errors } = validateImport(row.entry.receipt);
    if (errors.length) { row.decision = 'invalid'; row.errors = errors; continue; }
    const normalized = readReceipt(row.entry.receipt);
    row.normalized = { ...normalized, merchantKey: merchantKey(normalized.merchant) };
  }

  // 2. The same email already imported (its key is claimed).
  for (const row of rows) {
    if (row.decision) continue;
    const claim = claims.get(row.entry.receipt.idempotencyKey);
    if (!claim || !claim.receiptId) {
      if (claim) row.note = 'an earlier import of this key did not finish; it will be retried';
      continue;
    }
    row.decision = 'already-in-slip';
    row.matchId = claim.receiptId;
    const doc = byId.get(claim.receiptId);
    row.matchKind = doc ? kindOf(doc) : 'deleted';
    const notes = [];
    if (!doc) notes.push('that receipt has since been deleted');
    const hashes = [payloadHash(row.entry.receipt)];
    if (row.entry.original) hashes.push(payloadHash(readEntry(row.entry.original).receipt));
    if (claim.payloadHash && !hashes.includes(claim.payloadHash)) {
      // Usually another assistant's read of the same email. Only the fields
      // that change spending are named; the saved receipt is left as it is.
      const differs = doc ? KEY_FIELDS.filter((field) => !sameValue(field, doc[field], row.normalized[field])) : [];
      notes.push(differs.length ? `saved receipt differs: ${differs.join(', ')}` : 'saved receipt differs in other details');
      row.differences = differs.filter((field) => field === 'total' || field === 'date')
        .map((field) => ({ field, slip: doc[field], file: row.normalized[field] }));
    }
    row.note = notes.join('; ');
  }

  // 3. Looks like a receipt already in Slip: the same amount and currency, a
  // shared store word and at most 2 days apart (lib/email-file), or the AI
  // import's own possible-duplicate rule (same store key, amount and date).
  // One loaded earlier from an email under another key is that email read
  // again: skipped. One texted in is saved and marked.
  const open = () => rows.filter((row) => !row.decision);
  {
    const list = open();
    const fuzzy = matchExisting(list.map((row) => row.normalized), real);
    list.forEach((row, index) => {
      const doc = fuzzy.get(index) || real.find((d) => sameExact(d, row.normalized));
      if (!doc) return;
      row.decision = emailLoaded(doc) ? 'skipped-loaded' : 'possible-duplicate';
      row.matchId = doc.id;
      row.matchKind = kindOf(doc);
      row.note = `${doc.date} ${doc.merchant} ${doc.total}`;
    });
  }

  // 4. A card or bank charge saved from a statement with no receipt: link it,
  // the way a statement import links a charge to a receipt, but only when the
  // store name matches too. A match on amount and date alone is marked.
  {
    const list = open();
    const receipts = list.map((row, index) => ({ ...row.normalized, id: String(index).padStart(6, '0') }));
    const charges = statementEntries.map(chargeOf);
    const { matches, unclear } = matchToReceipts(charges, receipts, { guardReceipts: [] });
    const rowOf = (receipt) => list[Number(receipt.id)];
    for (const m of matches) {
      const row = rowOf(m.receipt);
      if (m.how !== 'store') {
        row.decision = 'possible-duplicate';
        row.matchId = m.transaction.doc.id;
        row.matchKind = 'statement charge';
        row.note = `same amount, store name differs: ${m.transaction.date} ${m.transaction.description} ${m.transaction.amount}`;
        continue;
      }
      row.decision = 'link-statement';
      row.matchId = m.transaction.doc.id;
      row.matchKind = 'statement charge';
      row.statement = m.transaction.doc.statement;
      row.note = `${m.transaction.date} ${m.transaction.description} ${m.transaction.amount}`;
    }
    for (const u of unclear) {
      const row = rowOf(u.receipt);
      if (row.decision) continue;
      row.decision = 'possible-duplicate';
      row.matchId = u.transaction.doc.id;
      row.matchKind = 'statement charge';
      row.note = `${u.reason}: ${u.transaction.date} ${u.transaction.description} ${u.transaction.amount}`;
    }
  }

  // 5. The AI import marks a receipt with the same store key, amount and date
  // as one saved earlier: an earlier receipt in this run, or a statement
  // entry not linked above.
  const saving = [];
  for (const row of rows) {
    if (!SAVED.includes(row.decision) && row.decision) continue;
    const twin = saving.find((other) => sameExact(other.normalized, row.normalized));
    if (!row.decision) {
      const entry = statementEntries.find((d) => sameExact(d, row.normalized));
      if (twin) {
        row.decision = 'possible-duplicate';
        row.matchId = twin.entry.receipt.idempotencyKey;
        row.matchKind = 'this run';
        row.note = `same store, amount and date as ${twin.entry.file} #${twin.entry.index + 1}`;
      } else if (entry) {
        row.decision = 'possible-duplicate';
        row.matchId = entry.id;
        row.matchKind = 'statement charge';
        row.note = `${entry.date} ${entry.merchant} ${entry.total}`;
      } else {
        row.decision = 'new';
      }
    } else if (twin && row.decision === 'link-statement') {
      row.note += `; also the same store, amount and date as ${twin.entry.file} #${twin.entry.index + 1}`;
    }
    saving.push(row);
  }
  return rows;
}

function summarize(rows) {
  const counts = Object.fromEntries(DECISIONS.map((d) => [d, 0]));
  const invalidReasons = {};
  const duplicateKinds = {};
  const alreadyNotes = {};
  for (const row of rows) {
    counts[row.decision] += 1;
    if (row.decision === 'invalid') {
      // Grouped by reason with the item index taken out.
      for (const error of new Set(row.errors.map((e) => e.replace(/items\[\d+\]/g, 'items[n]')))) {
        invalidReasons[error] = (invalidReasons[error] || 0) + 1;
      }
    }
    if (row.decision === 'possible-duplicate') duplicateKinds[row.matchKind] = (duplicateKinds[row.matchKind] || 0) + 1;
    if (row.decision === 'already-in-slip' && row.note) {
      for (const note of row.note.split('; ')) alreadyNotes[note] = (alreadyNotes[note] || 0) + 1;
    }
  }
  return { total: rows.length, counts, invalidReasons, duplicateKinds, alreadyNotes };
}

const csvCell = (value) => {
  const text = value == null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// Earlier imports of the same email whose amount or date differs from the
// file: Slip's value next to the file's. Nothing is changed.
function differencesCsv(rows) {
  const header = ['file', 'entry', 'merchant', 'field', 'slipValue', 'fileValue', 'receiptId', 'savedBy', 'idempotencyKey'];
  const lines = rows.flatMap((row) => (row.differences || []).map((d) => [row.entry.file, row.entry.index + 1, row.entry.receipt.merchant, d.field, d.slip, d.file, row.matchId, row.matchKind, row.entry.receipt.idempotencyKey]
    .map(csvCell).join(',')));
  return `${[header.join(','), ...lines].join('\n')}\n`;
}

function reportCsv(rows) {
  const header = ['file', 'entry', 'date', 'merchant', 'total', 'currency', 'decision', 'matchedDocId', 'matchedKind', 'note', 'idempotencyKey'];
  const lines = rows.map((row) => {
    const r = row.entry.receipt;
    const note = row.decision === 'invalid' ? row.errors.join('; ') : row.note;
    // Refunds show negative, as saved.
    const amount = row.normalized ? row.normalized.total : r.total;
    return [row.entry.file, row.entry.index + 1, r.date, r.merchant, amount, r.currency, row.decision, row.matchId, row.matchKind, note, r.idempotencyKey]
      .map(csvCell).join(',');
  });
  return `${[header.join(','), ...lines].join('\n')}\n`;
}

// Saves one planned row through the AI import, then applies its decision:
// a linked receipt takes the statement entry's charge and the entry is
// removed (one batch, so a crash never leaves both or neither); a possible
// duplicate is marked with what it may repeat. `savedByKey` maps keys saved
// earlier in this run to receipt ids. Returns { status, receiptId }.
async function saveRow(db, identity, row, { importReceipt, savedByKey = new Map(), FieldValue }) {
  const { receipt, receivedAt } = row.entry;
  const result = await importReceipt(identity, receipt, { receivedAt, skipRateLimit: true, skipResendCheck: true });
  if (result.deduplicated) return { status: 'already', receiptId: result.receiptId };
  if (result.duplicate) return { status: 'duplicate', receiptId: result.receiptId };
  savedByKey.set(receipt.idempotencyKey, result.receiptId);
  const ref = db.collection('receipts').doc(result.receiptId);

  if (row.decision === 'link-statement') {
    const saved = await ref.get();
    const update = { statement: row.statement };
    // The AI import's own check may have marked it a duplicate of the very
    // entry it replaces.
    if (saved.get('possibleDuplicateOf') === row.matchId) {
      update.possibleDuplicate = FieldValue.delete();
      update.possibleDuplicateOf = FieldValue.delete();
    }
    const batch = db.batch();
    batch.update(ref, update);
    batch.delete(db.collection('receipts').doc(row.matchId));
    await batch.commit();
    return { status: 'linked', receiptId: result.receiptId };
  }
  if (row.decision === 'possible-duplicate') {
    const of = row.matchKind === 'this run' ? savedByKey.get(row.matchId) : row.matchId;
    if (of) await ref.update({ possibleDuplicate: true, possibleDuplicateOf: of });
    return { status: 'marked', receiptId: result.receiptId };
  }
  return { status: 'saved', receiptId: result.receiptId };
}

module.exports = { readEntry, readFile, loadState, planImport, summarize, reportCsv, differencesCsv, saveRow, claimId, payloadHash, DECISIONS, SAVED };
