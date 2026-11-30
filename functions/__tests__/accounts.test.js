const { createFakeFirestore } = require('../test-helpers/fake-firestore');

let fake;
jest.mock('firebase-admin', () => ({ firestore: jest.fn(), storage: jest.fn() }));

const admin = require('firebase-admin');
const { accountsFromDocs, accountKind, lastFour } = require('../lib/accounts');
const { getAccounts } = require('../lib/web-api');

process.env.ALLOWED_PHONES = '+14165551234,+14165559999';
const FROM = '+14165551234';
const OTHER = '+14165559999';
const AUTH = { auth: { uid: 'user-1', token: { phone_number: FROM } } };
const NOW = new Date(2026, 10, 30, 12); // Nov 30 2026: last month is October

const line = (account, date, extra = {}) => ({
  statement: { account, date, amount: 10, description: 'SECRET STORE 123' },
  importSource: { tokenId: 'statement-upload', client: 'statement' },
  ...extra,
});

describe('accountsFromDocs (RYN-871)', () => {
  it('groups statement lines by account with dates, months, gaps and counts', () => {
    const accounts = accountsFromDocs([
      line('Amex Cobalt', '2026-07-03'),
      line('Amex Cobalt', '2026-07-20'),
      line('Amex Cobalt', '2026-10-05'),
      line('Simplii No Fee Chequing', '2026-11-02'),
      { date: '2026-08-01', total: 5, merchant: 'Photo only' },
    ], NOW);
    expect(accounts).toEqual([
      {
        name: 'Simplii No Fee Chequing', kind: 'chequing', last4: null,
        firstDate: '2026-11-02', lastDate: '2026-11-02', months: ['2026-11'], gaps: [], chargeCount: 1, noStatementSince: null,
      },
      {
        name: 'Amex Cobalt', kind: 'credit card', last4: null,
        firstDate: '2026-07-03', lastDate: '2026-10-05', months: ['2026-07', '2026-10'], gaps: ['2026-08', '2026-09'], chargeCount: 3, noStatementSince: null,
      },
    ]);
  });

  it('counts a receipt matched to a statement line, so that month is not a gap', () => {
    const [account] = accountsFromDocs([
      line('MBNA Mastercard', '2026-08-10'),
      { merchant: 'Loblaws', date: '2026-09-11', total: 40, statement: { account: 'MBNA Mastercard', date: '2026-09-12', amount: 40, description: 'LOBLAWS' } },
      line('MBNA Mastercard', '2026-10-01'),
    ], NOW);
    expect(account.gaps).toEqual([]);
    expect(account.months).toEqual(['2026-08', '2026-09', '2026-10']);
    expect(account.chargeCount).toBe(3);
  });

  it('dates months by the statement line, not the receipt', () => {
    const [account] = accountsFromDocs([{ date: '2026-10-31', statement: { account: 'Amex Cobalt', date: '2026-11-01' } }], NOW);
    expect(account.months).toEqual(['2026-11']);
  });

  it('marks an account with nothing since before last month', () => {
    const accounts = accountsFromDocs([
      line('Amex Marriott Bonvoy', '2025-12-20'),
      line('Amex Marriott Bonvoy', '2026-09-30'),
      line('Amex Cobalt', '2026-10-31'),
    ], NOW);
    expect(accounts.find((a) => a.name === 'Amex Marriott Bonvoy').noStatementSince).toBe('2026-09');
    expect(accounts.find((a) => a.name === 'Amex Cobalt').noStatementSince).toBeNull();
    // Gaps run across a year end.
    expect(accounts.find((a) => a.name === 'Amex Marriott Bonvoy').gaps).toHaveLength(8);
    expect(accounts.find((a) => a.name === 'Amex Marriott Bonvoy').gaps[0]).toBe('2026-01');
  });

  it('keeps only the last 4 digits of a label that still carries a number', () => {
    const [account] = accountsFromDocs([line('Simplii No Fee Chequing 123458956', '2026-11-01')], NOW);
    expect(account).toMatchObject({ name: 'Simplii No Fee Chequing', last4: '8956', kind: 'chequing' });
    expect(JSON.stringify(account)).not.toContain('12345');
    expect(lastFour('Amex Cobalt')).toBeNull();
    expect(lastFour('Card 12')).toBeNull();
  });

  it('keeps two same-named accounts apart by their saved last 4', () => {
    const at = (last4, date) => ({ statement: { account: 'Simplii No Fee Chequing', accountLast4: last4, date } });
    const accounts = accountsFromDocs([at('8956', '2026-10-01'), at('1250', '2026-10-02'), at('8956', '2026-10-03')], NOW);
    expect(accounts.map((a) => [a.name, a.last4, a.chargeCount])).toEqual([
      ['Simplii No Fee Chequing', '8956', 2],
      ['Simplii No Fee Chequing', '1250', 1],
    ]);
  });

  it('shows older name variants under one name, ignoring case', () => {
    const accounts = accountsFromDocs([
      line('Amex Marriott', '2026-09-01'),
      line('AMEX MARRIOTT', '2026-09-15'),
      line('Amex Marriott Bonvoy', '2026-10-01'),
      line('Simplii chequing', '2026-10-02'),
      line('Simplii No Fee Chequing', '2026-10-03'),
    ], NOW);
    expect(accounts.map((a) => [a.name, a.chargeCount, a.kind])).toEqual([
      ['Simplii No Fee Chequing', 2, 'chequing'],
      ['Amex Marriott Bonvoy', 3, 'credit card'],
    ]);
  });

  it('folds lines with no last 4 into the only account of that name that has one', () => {
    const at = (last4, date) => ({ statement: { account: 'Simplii Cash Back', ...(last4 ? { accountLast4: last4 } : {}), date } });
    const accounts = accountsFromDocs([at(null, '2026-07-10'), at('5331', '2026-10-01'), at(null, '2026-08-10')], NOW);
    expect(accounts).toEqual([expect.objectContaining({
      name: 'Simplii Cash Back', last4: '5331', chargeCount: 3, firstDate: '2026-07-10',
      months: ['2026-07', '2026-08', '2026-10'], gaps: ['2026-09'],
    })]);
    expect(accounts[0].accountNotKnown).toBeUndefined();
  });

  it('keeps lines with no last 4 apart when the name has several accounts, with no gaps or warning', () => {
    const at = (account, last4, date) => ({ statement: { account, ...(last4 ? { accountLast4: last4 } : {}), date } });
    const accounts = accountsFromDocs([
      at('Simplii No Fee Chequing', '8956', '2026-10-01'),
      at('Simplii No Fee Chequing', '1250', '2026-10-02'),
      at('Simplii chequing', null, '2025-01-05'),
      at('Simplii No Fee Chequing', null, '2025-06-05'),
    ], NOW);
    expect(accounts.map((a) => [a.name, a.last4, a.chargeCount])).toEqual([
      ['Simplii No Fee Chequing', '1250', 1],
      ['Simplii No Fee Chequing', '8956', 1],
      ['Simplii No Fee Chequing, account not known', null, 2],
    ]);
    const unknown = accounts.at(-1);
    expect(unknown).toMatchObject({ kind: 'chequing', accountNotKnown: true, gaps: [], noStatementSince: null, firstDate: '2025-01-05', lastDate: '2025-06-05' });
  });

  it('leaves a name with no last 4 anywhere as one row', () => {
    const accounts = accountsFromDocs([line('Amex Cobalt', '2026-10-01'), line('Amex Cobalt', '2026-10-02')], NOW);
    expect(accounts).toEqual([expect.objectContaining({ name: 'Amex Cobalt', last4: null, chargeCount: 2 })]);
    expect(accounts[0].accountNotKnown).toBeUndefined();
  });

  it('skips lines with no account or no usable date', () => {
    expect(accountsFromDocs([
      line('', '2026-11-01'),
      line('Amex Cobalt', null),
      line('Amex Cobalt', 'Nov 1'),
      { statement: null },
      null,
    ], NOW)).toEqual([]);
  });

  it('reads chequing and savings as bank accounts, everything else as a card', () => {
    expect(accountKind('Simplii Savings')).toBe('chequing');
    expect(accountKind('Simplii Cash Back')).toBe('credit card');
  });
});

describe('getAccounts callable (RYN-871)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    fake = createFakeFirestore();
    admin.firestore.mockReturnValue(fake.db);
    admin.firestore.FieldValue = fake.db.FieldValue;
    admin.firestore.Timestamp = fake.db.Timestamp;
  });
  afterEach(() => jest.useRealTimers());

  function seed(id, data) {
    const map = fake.store.receipts || (fake.store.receipts = new Map());
    map.set(id, { from: FROM, createdAt: fake.db.Timestamp.fromMillis(Date.now()), merchant: 'Store', total: 10, ...data });
  }

  it("lists only the caller's accounts, without statement descriptions", async () => {
    seed('a', line('Amex Cobalt', '2026-10-05'));
    seed('b', line('Amex Cobalt', '2026-08-05'));
    seed('x', { ...line('Someone Else Visa', '2026-10-05'), from: OTHER });
    const result = await getAccounts({ ...AUTH, data: {} });
    expect(result.accounts).toEqual([expect.objectContaining({ name: 'Amex Cobalt', chargeCount: 2, gaps: ['2026-09'], noStatementSince: null })]);
    const text = JSON.stringify(result);
    expect(text).not.toContain('Someone Else');
    expect(text).not.toContain('SECRET STORE');
  });

  it('requires sign-in and an allowed phone', async () => {
    await expect(getAccounts({ auth: null, data: {} })).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(getAccounts({ auth: { uid: 'u', token: { phone_number: '+14165550000' } }, data: {} })).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
