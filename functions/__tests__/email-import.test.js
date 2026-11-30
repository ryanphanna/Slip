const { createFakeFirestore } = require('../test-helpers/fake-firestore');

jest.mock('firebase-admin', () => ({ firestore: jest.fn(), storage: jest.fn(), auth: jest.fn() }));

const admin = require('firebase-admin');
const { importReceipt } = require('../lib/import-receipt');
const {
  readEntry, readFile, loadState, planImport, summarize, reportCsv, saveRow, claimId, payloadHash,
} = require('../lib/email-import');

const PHONE = '+14165551111';

let fake;
beforeEach(() => {
  fake = createFakeFirestore();
  admin.firestore.mockReturnValue(fake.db);
  admin.firestore.FieldValue = fake.db.FieldValue;
  admin.auth.mockReturnValue({ getUserByPhoneNumber: async () => { throw new Error('auth/user-not-found'); } });
});

const raw = (over = {}) => ({
  emailDate: '2026-10-15',
  idempotencyKey: `<msg-${Math.random().toString(36).slice(2)}@mail>`,
  merchant: 'No Frills',
  date: '2026-10-15',
  currency: 'CAD',
  total: 46.92,
  type: 'purchase',
  category: 'Grocery',
  isSubscription: false,
  source: { client: 'instinct' },
  ...over,
});
const entries = (...list) => list.map((r, index) => ({ file: '2026-10.json', index, ...readEntry(r, { client: 'outlook-file' }) }));
const texted = (over = {}) => ({ id: 't1', from: PHONE, merchant: 'No Frills', merchantKey: 'no frills', date: '2026-10-15', total: 46.92, currency: 'CAD', ...over });
const stmtEntry = (over = {}) => ({
  id: 's1', from: PHONE, merchant: 'Jimmy\'s Coffee', merchantKey: 'jimmy\'s coffee', date: '2026-09-19', total: 9.06, currency: 'CAD', category: 'Takeout/Dining',
  importSource: { client: 'statement', tokenId: 'statement-upload' },
  statement: { account: 'Amex Cobalt', date: '2026-09-19', amount: 9.06, description: 'JIMMY\'S COFFEE TORONTO' },
  ...over,
});

describe('readEntry / readFile', () => {
  test('fills the import fields, sets the client and keeps the assistant as model', () => {
    const { receipt, receivedAt } = readEntry(raw({ idempotencyKey: 'k-12345678' }), { client: 'outlook-file' });
    expect(receipt.emailDate).toBeUndefined();
    expect(receipt.schemaVersion).toBe(1);
    expect(receipt.source).toEqual({ client: 'outlook-file', model: 'instinct' });
    expect(receivedAt.toISOString().slice(0, 10)).toBe('2026-10-15');
  });

  test('ignores extra top-level keys such as source', () => {
    expect(readFile({ source: 'outlook', receipts: [raw()], skipped: [{}] })).toEqual({ receipts: [expect.any(Object)], skipped: [{}] });
  });
});

describe('planImport', () => {
  test('rejects what the import schema rejects, grouped by reason', () => {
    const rows = planImport(entries(raw({ total: 'x' }), raw({ date: '2026-02-30' }), raw({ total: 1.234 })));
    expect(rows.map((r) => r.decision)).toEqual(['invalid', 'invalid', 'invalid']);
    expect(summarize(rows).invalidReasons).toEqual({
      'total must be a number': 1,
      'date must be a real calendar date in YYYY-MM-DD format': 1,
      'total must have at most 2 decimal places': 1,
    });
  });

  test('a claimed key is already in Slip, noting changed data and deleted receipts', () => {
    const [a, b] = [raw({ idempotencyKey: 'key-aaaaaaaa' }), raw({ idempotencyKey: 'key-bbbbbbbb', merchant: 'Loblaws' })];
    const claims = new Map([
      ['key-aaaaaaaa', { receiptId: 't1', payloadHash: payloadHash(readEntry(a).receipt) }],
      ['key-bbbbbbbb', { receiptId: 'gone', payloadHash: 'other' }],
    ]);
    const rows = planImport(entries(a, b), { docs: [texted()], claims });
    expect(rows.map((r) => [r.decision, r.matchId, r.note])).toEqual([
      ['already-in-slip', 't1', ''],
      ['already-in-slip', 'gone', 'that receipt has since been deleted; saved receipt differs in other details'],
    ]);
  });

  test('an earlier read of the same email with another total is named', () => {
    const a = raw({ idempotencyKey: 'key-cccccccc', total: 50 });
    const rows = planImport(entries(a), { docs: [texted({ type: 'purchase', category: 'Grocery', importSource: { client: 'hark' } })], claims: new Map([['key-cccccccc', { receiptId: 't1', payloadHash: 'other' }]]) });
    expect(rows[0]).toMatchObject({ decision: 'already-in-slip', matchKind: 'import (hark)', note: 'saved receipt differs: total' });
  });

  test('a texted receipt under another spelling a day apart is a possible duplicate', () => {
    const rows = planImport(entries(raw({ merchant: 'NO FRILLS #3120', date: '2026-10-16' })), { docs: [texted()] });
    expect(rows[0]).toMatchObject({ decision: 'possible-duplicate', matchId: 't1', matchKind: 'texted or photo' });
  });

  test('links to a statement entry for the same charge', () => {
    const rows = planImport(entries(raw({ merchant: 'Jimmy\'s Coffee', date: '2026-09-19', total: 9.06, category: 'Takeout/Dining' })), { docs: [stmtEntry()] });
    expect(rows[0]).toMatchObject({ decision: 'link-statement', matchId: 's1', statement: stmtEntry().statement });
  });

  test('a refund only links to a refund line', () => {
    const docs = [stmtEntry({ statement: { ...stmtEntry().statement, amount: -9.06 }, total: -9.06 })];
    const purchase = planImport(entries(raw({ merchant: 'Jimmy\'s Coffee', date: '2026-09-19', total: 9.06 })), { docs });
    const refund = planImport(entries(raw({ merchant: 'Jimmy\'s Coffee', date: '2026-09-19', total: 9.06, type: 'refund' })), { docs });
    expect(purchase[0].decision).not.toBe('link-statement');
    expect(refund[0].decision).toBe('link-statement');
  });

  test('transfers and income entries are never linked', () => {
    const rows = planImport(entries(raw({ merchant: 'Jimmy\'s Coffee', date: '2026-09-19', total: 9.06 })), { docs: [stmtEntry({ category: 'Transfer', merchant: 'Card payment', merchantKey: 'card payment' })] });
    expect(rows[0].decision).toBe('new');
  });

  test('same store with a different amount is an unclear charge: possible duplicate, not linked', () => {
    const rows = planImport(entries(raw({ merchant: 'Jimmy\'s Coffee', date: '2026-09-19', total: 8 })), { docs: [stmtEntry()] });
    expect(rows[0]).toMatchObject({ decision: 'possible-duplicate', matchId: 's1', matchKind: 'statement charge' });
  });

  test('a texted receipt wins over a statement entry', () => {
    const docs = [stmtEntry(), texted({ merchant: 'Jimmy\'s Coffee', merchantKey: 'jimmy\'s coffee', date: '2026-09-19', total: 9.06 })];
    const rows = planImport(entries(raw({ merchant: 'Jimmy\'s Coffee', date: '2026-09-19', total: 9.06 })), { docs });
    expect(rows[0]).toMatchObject({ decision: 'possible-duplicate', matchId: 't1' });
  });

  test('a second identical receipt in the run is a possible duplicate of the first; each statement charge links once', () => {
    const coffee = { merchant: 'Jimmy\'s Coffee', date: '2026-09-19', total: 9.06 };
    const rows = planImport(entries(raw(coffee), raw(coffee)), { docs: [stmtEntry()] });
    expect(rows.map((r) => r.decision)).toEqual(['link-statement', 'possible-duplicate']);
    expect(rows[1]).toMatchObject({ matchKind: 'this run', matchId: rows[0].entry.receipt.idempotencyKey });
  });

  test('nothing like it in Slip is new; the CSV has one line per receipt', () => {
    const rows = planImport(entries(raw({ merchant: 'Costco, "Etobicoke"' })), { docs: [texted({ total: 5 })] });
    expect(rows[0].decision).toBe('new');
    const csv = reportCsv(rows).trim().split('\n');
    expect(csv[0]).toBe('file,entry,date,merchant,total,currency,decision,matchedDocId,matchedKind,note,idempotencyKey');
    expect(csv[1]).toContain('"Costco, ""Etobicoke"""');
    expect(csv[1]).toContain(',new,');
  });
});

describe('loadState', () => {
  test('reads the account\'s receipts and claimed keys only', async () => {
    fake.store.receipts = new Map([['t1', texted()], ['x', { from: '+19999999999', total: 1 }]]);
    fake.store.import_idempotency = new Map([[claimId(PHONE, 'key-aaaaaaaa'), { receiptId: 't1', payloadHash: 'h' }]]);
    const { docs, claims } = await loadState(fake.db, PHONE, ['key-aaaaaaaa', 'key-bbbbbbbb']);
    expect(docs.map((d) => d.id)).toEqual(['t1']);
    expect([...claims.entries()]).toEqual([['key-aaaaaaaa', { receiptId: 't1', payloadHash: 'h', duplicate: false }]]);
  });
});

describe('saveRow (through importReceipt)', () => {
  const identity = { from: PHONE, uid: null, tokenId: 'local-upload' };
  const run = async (list) => {
    const { docs, claims } = await loadState(fake.db, PHONE, list.map((e) => e.receipt.idempotencyKey));
    const rows = planImport(list, { docs, claims });
    const savedByKey = new Map();
    const statuses = [];
    for (const row of rows.filter((r) => !['invalid', 'already-in-slip'].includes(r.decision))) {
      statuses.push((await saveRow(fake.db, identity, row, { importReceipt, savedByKey, FieldValue: fake.db.FieldValue })).status);
    }
    return { rows, statuses };
  };
  const saved = () => [...fake.store.receipts.entries()].map(([id, d]) => ({ id, ...d }));

  test('a linked receipt takes over the statement charge, the entry goes, and no duplicate mark is left', async () => {
    const { id, ...entry } = stmtEntry();
    fake.store.receipts = new Map([[id, entry]]);
    const { statuses } = await run(entries(raw({ merchant: 'Jimmy\'s Coffee', date: '2026-09-19', total: 9.06, category: 'Takeout/Dining' })));
    expect(statuses).toEqual(['linked']);
    const docs = saved();
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ merchant: 'Jimmy\'s Coffee', statement: entry.statement, importSource: { client: 'outlook-file', tokenId: 'local-upload' } });
    expect(docs[0].possibleDuplicate).toBeUndefined();
  });

  test('a possible duplicate is saved and marked; a re-run finds every key already in Slip', async () => {
    const { id, ...t } = texted();
    fake.store.receipts = new Map([[id, t]]);
    const list = entries(raw({ merchant: 'No Frills Queen St', date: '2026-10-16' }), raw({ merchant: 'Costco', total: 12 }));
    const { statuses } = await run(list);
    expect(statuses).toEqual(['marked', 'saved']);
    expect(saved().find((d) => d.merchant === 'No Frills Queen St')).toMatchObject({ possibleDuplicate: true, possibleDuplicateOf: 't1' });
    const again = await run(list);
    expect(again.rows.map((r) => r.decision)).toEqual(['already-in-slip', 'already-in-slip']);
    expect(again.rows.map((r) => r.note)).toEqual(['', '']);
  });

  test('a twin in the same run is marked against the receipt saved first', async () => {
    fake.store.receipts = new Map();
    await run(entries(raw({ merchant: 'Costco', total: 12 }), raw({ merchant: 'Costco', total: 12 })));
    const [first, second] = saved();
    expect(second).toMatchObject({ possibleDuplicate: true, possibleDuplicateOf: first.id });
  });
});
