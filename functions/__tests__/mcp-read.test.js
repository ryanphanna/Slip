const { createFakeFirestore } = require('../test-helpers/fake-firestore');

jest.mock('firebase-admin', () => ({ firestore: jest.fn(), storage: jest.fn(), auth: jest.fn() }));
jest.mock('../lib/receipt', () => ({ parseReceiptFromBase64: jest.fn(), parseReceiptFromText: jest.fn() }));
jest.mock('../lib/gemini', () => ({ PROMPT: '', parseReceiptFromBase64: jest.fn(), parseReceiptFromText: jest.fn(), parseReceiptFromUrl: jest.fn() }));

const admin = require('firebase-admin');
const tokens = require('../lib/import-tokens');
const { handleMcp } = require('../lib/mcp');
const { setBudget } = require('../lib/budget');
const { createImportToken, listImportTokens } = require('../lib/web-api');
const { SEARCH_MAX_LIMIT, ITEMS_PER_RECEIPT } = require('../lib/mcp-read-tools');

const PHONE_A = '+14165551111';
const PHONE_B = '+14165552222';
process.env.ALLOWED_PHONES = `${PHONE_A},${PHONE_B}`;

let fake;
let users;
beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 9, 20, 12), doNotFake: ['nextTick', 'setImmediate'] }); // Oct 20 2026
  fake = createFakeFirestore();
  users = new Map();
  admin.auth.mockReturnValue({
    getUser: async (uid) => {
      if (!users.has(uid)) throw new Error('auth/user-not-found');
      return { uid, phoneNumber: users.get(uid) };
    },
  });
  admin.firestore.mockReturnValue(fake.db);
  admin.firestore.FieldValue = fake.db.FieldValue;
  admin.firestore.Timestamp = fake.db.Timestamp;
});
afterEach(() => jest.useRealTimers());

async function mint(phone, access, uid = `u-${phone}-${access || 'import'}`) {
  users.set(uid, phone);
  return (await tokens.createToken({ from: phone, uid, label: 'test', access })).token;
}

const rpc = (token, method, params) => handleMcp({
  method: 'POST',
  headers: { authorization: `Bearer ${token}` },
  body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) },
});
const callTool = (token, name, args = {}) => rpc(token, 'tools/call', { name, arguments: args });
const listTools = async (token) => (await rpc(token, 'tools/list')).body.result.tools.map((t) => t.name);

function seed(id, data) {
  const map = fake.store.receipts || (fake.store.receipts = new Map());
  map.set(id, { from: PHONE_A, createdAt: fake.db.Timestamp.fromMillis(Date.now()), imagePaths: [`receipts/${id}.jpg`], ...data });
}

function seedOctober() {
  seed('a', { date: '2026-10-02', total: 50, merchant: 'Costco', category: 'Grocery', items: [{ name: 'Milk', price: 30, quantity: 2 }, { name: 'Soap', price: 20 }] });
  seed('b', { date: '2026-10-05', total: 12.5, merchant: 'Shoppers Drug Mart', category: 'Health', loyaltyPointsBalance: 25000, loyaltyPointsEarned: 500 });
  seed('c', { date: '2026-10-06', total: 45, merchant: 'Target', category: 'Shopping', currency: 'USD' });
  seed('d', { date: '2026-10-07', total: 900, merchant: 'Visa payment', category: 'Transfer' });
  seed('e', { date: '2026-10-08', total: 3000, merchant: 'Employer', category: 'Income' });
  seed('f', { date: '2026-09-28', total: 20, merchant: 'Costco', category: 'Grocery', items: [{ name: 'Bread', price: 20 }] });
  seed('x', { from: PHONE_B, date: '2026-10-03', total: 777, merchant: 'Someone Else', category: 'Grocery', loyaltyPointsBalance: 999999 });
}

const READ = ['get_monthly_spending', 'search_receipts', 'get_budget_status', 'get_points', 'get_accounts'];

describe('token scopes', () => {
  it('an import token lists and calls only create_receipt', async () => {
    const token = await mint(PHONE_A);
    expect(await listTools(token)).toEqual(['create_receipt']);
    for (const name of READ) {
      const res = await callTool(token, name);
      expect(res.body.error).toMatchObject({ code: -32602, message: 'Unknown tool' });
      expect(res.body.result).toBeUndefined();
    }
  });

  it('a read token lists and calls only the read tools, and cannot save a receipt', async () => {
    const token = await mint(PHONE_A, 'read');
    expect(await listTools(token)).toEqual(READ);
    const res = await callTool(token, 'create_receipt', {
      schemaVersion: 1, idempotencyKey: 'key-0000001', merchant: 'Costco', currency: 'CAD', total: 1, date: '2026-10-01', category: 'Grocery', source: { client: 'claude' },
    });
    expect(res.body.error).toMatchObject({ code: -32602, message: 'Unknown tool' });
    expect(fake.store.receipts?.size || 0).toBe(0);
  });

  it('a read and add token lists both sets and can read and save', async () => {
    seedOctober();
    const token = await mint(PHONE_A, 'readwrite');
    expect(fake.store.import_tokens.get(tokens.hashToken(token)).scope).toBe('receipts:readwrite');
    expect(await listTools(token)).toEqual([...READ, 'create_receipt']);
    const read = await callTool(token, 'get_monthly_spending');
    expect(read.body.result.structuredContent).toMatchObject({ month: '2026-10', total: 62.5 });
    const args = { schemaVersion: 1, idempotencyKey: 'key-0000002', merchant: 'Costco', currency: 'CAD', total: 1, date: '2026-10-01', category: 'Grocery', source: { client: 'claude' } };
    const saved = await callTool(token, 'create_receipt', args);
    expect(saved.body.result.isError).toBe(false);
    const again = await callTool(token, 'create_receipt', args);
    expect(again.body.result.structuredContent.receiptId).toBe(saved.body.result.structuredContent.receiptId);
    expect((await callTool(token, 'nope')).body.error).toMatchObject({ code: -32602 });
  });

  it('old token docs (receipts:write or no scope at all) still work as import tokens', async () => {
    const legacy = await mint(PHONE_A);
    expect(fake.store.import_tokens.get(tokens.hashToken(legacy)).scope).toBe('receipts:write');
    expect(await listTools(legacy)).toEqual(['create_receipt']);
    const noScope = await mint(PHONE_A, undefined, 'u-noscope');
    const doc = fake.store.import_tokens.get(tokens.hashToken(noScope));
    delete doc.scope;
    expect(await listTools(noScope)).toEqual(['create_receipt']);
  });

  it('a token with an unknown stored scope is rejected like any bad token', async () => {
    const token = await mint(PHONE_A, 'read');
    fake.store.import_tokens.get(tokens.hashToken(token)).scope = 'admin';
    const res = await rpc(token, 'tools/list');
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Invalid or revoked token');
  });

  it('the web app creates read tokens only on request and never stores an arbitrary scope', async () => {
    const auth = { auth: { uid: 'ua', token: { phone_number: PHONE_A } } };
    users.set('ua', PHONE_A);
    const read = await createImportToken({ ...auth, data: { label: 'Claude read', access: 'read' } });
    const imp = await createImportToken({ ...auth, data: { label: 'Claude add' } });
    const odd = await createImportToken({ ...auth, data: { label: 'Odd', access: 'receipts:admin' } });
    expect(read.access).toBe('read');
    expect(imp.access).toBe('import');
    expect(odd.access).toBe('import');
    const both = await createImportToken({ ...auth, data: { label: 'Claude both', access: 'readwrite' } });
    expect(both.access).toBe('readwrite');
    const scopes = [...fake.store.import_tokens.values()].map((d) => d.scope).sort();
    expect(scopes).toEqual(['receipts:read', 'receipts:readwrite', 'receipts:write', 'receipts:write']);
    const listed = (await listImportTokens(auth)).tokens;
    expect(Object.fromEntries(listed.map((t) => [t.label, t.access]))).toEqual({ 'Claude read': 'read', 'Claude add': 'import', Odd: 'import', 'Claude both': 'readwrite' });
  });
});

describe('read tools', () => {
  it('monthly spending matches the recap rules: printed date, CAD only, no Transfer or Income', async () => {
    seedOctober();
    const token = await mint(PHONE_A, 'read');
    const res = await callTool(token, 'get_monthly_spending');
    const { structuredContent: data, content } = res.body.result;
    expect(data).toMatchObject({ month: '2026-10', total: 62.5, currency: 'CAD', receiptCount: 2, alsoSpent: { USD: { total: 45, count: 1 } } });
    expect(data.categories).toEqual([{ category: 'Grocery', amount: 50 }, { category: 'Health', amount: 12.5 }]);
    expect(data.topStores[0]).toEqual({ store: 'Costco', total: 50, visits: 1 });
    expect(content[0].text).toContain('October 2026: $62.50 across 2 receipts.');
    expect(content[0].text).toContain('Also spent: US$45.00 (1 receipt)');
    expect(JSON.parse(content[1].text)).toEqual(data);

    const sept = (await callTool(token, 'get_monthly_spending', { month: '2026-09' })).body.result.structuredContent;
    expect(sept).toMatchObject({ month: '2026-09', total: 20, receiptCount: 1 });
  });

  it('rejects a bad month with a clear message', async () => {
    const token = await mint(PHONE_A, 'read');
    const res = await callTool(token, 'get_monthly_spending', { month: '2026-13' });
    expect(res.body.result).toMatchObject({ isError: true, content: [{ text: 'month must look like 2026-09' }] });
  });

  it('search filters by text, dates and category, newest first, without phone numbers or photo paths', async () => {
    seedOctober();
    const token = await mint(PHONE_A, 'read');
    const all = (await callTool(token, 'search_receipts')).body.result.structuredContent;
    expect(all.matched).toBe(6);
    expect(all.receipts.map((r) => r.id)).toEqual(['e', 'd', 'c', 'b', 'a', 'f']);

    const milk = (await callTool(token, 'search_receipts', { query: 'milk' })).body.result.structuredContent;
    expect(milk.receipts).toEqual([{ id: 'a', date: '2026-10-02', merchant: 'Costco', total: 50, currency: 'CAD', category: 'Grocery', subCategory: null, items: [{ name: 'Milk', price: 30, quantity: 2 }, { name: 'Soap', price: 20 }] }]);

    const costcoOct = (await callTool(token, 'search_receipts', { query: 'costco', startDate: '2026-10-01', endDate: '2026-10-31' })).body.result.structuredContent;
    expect(costcoOct.receipts.map((r) => r.id)).toEqual(['a']);

    const groceries = (await callTool(token, 'search_receipts', { category: 'groceries' })).body.result.structuredContent;
    expect(groceries.receipts.map((r) => r.id)).toEqual(['a', 'f']);

    const raw = JSON.stringify(all);
    expect(raw).not.toContain(PHONE_A);
    expect(raw).not.toContain('imagePaths');
    expect(raw).not.toContain('.jpg');
    expect(raw).not.toContain('Someone Else');
  });

  it('search caps the number of receipts and items returned', async () => {
    for (let i = 0; i < SEARCH_MAX_LIMIT + 10; i++) {
      seed(`r${i}`, { date: '2026-10-01', total: 1, merchant: 'Store', category: 'Other', items: Array.from({ length: ITEMS_PER_RECEIPT + 5 }, (_, n) => ({ name: `item ${n}`, price: 0.01 })) });
    }
    const token = await mint(PHONE_A, 'read');
    const data = (await callTool(token, 'search_receipts', { limit: 1000 })).body.result.structuredContent;
    expect(data).toMatchObject({ matched: SEARCH_MAX_LIMIT + 10, returned: SEARCH_MAX_LIMIT, hasMore: true });
    expect(data.receipts[0].items).toHaveLength(ITEMS_PER_RECEIPT);
    expect(data.receipts[0].moreItems).toBe(5);
    expect((await callTool(token, 'search_receipts')).body.result.structuredContent.returned).toBe(10);
  });

  it('search rejects bad input', async () => {
    const token = await mint(PHONE_A, 'read');
    for (const args of [{ startDate: 'yesterday' }, { endDate: '2026-1-1' }, { category: 'Snacks' }, { query: 5 }]) {
      expect((await callTool(token, 'search_receipts', args)).body.result.isError).toBe(true);
    }
  });

  it('budget status uses this month\'s CAD spending and lists other currencies apart', async () => {
    seedOctober();
    await setBudget(PHONE_A, 'Grocery', 200);
    await setBudget(PHONE_B, 'Grocery', 5);
    const token = await mint(PHONE_A, 'read');
    const { structuredContent: data, content } = (await callTool(token, 'get_budget_status')).body.result;
    expect(data.month).toBe('2026-10');
    expect(data.budgets).toContainEqual({ category: 'Grocery', limit: 200, spent: 50, remaining: 150, percentage: 25 });
    expect(data.budgets.map((b) => b.category)).not.toContain('Transfer');
    expect(data.alsoSpent).toEqual({ USD: { total: 45, count: 1 } });
    expect(content[0].text).toContain('Grocery: $50.00 of $200.00 (25%)');
    expect(content[0].text).toContain('not counted in budgets');
  });

  it('points shows each program\'s latest balance for this account only', async () => {
    seedOctober();
    const token = await mint(PHONE_A, 'read');
    const { structuredContent: data, content } = (await callTool(token, 'get_points')).body.result;
    expect(data.programs).toHaveLength(1);
    expect(data.programs[0]).toMatchObject({ program: 'PC Optimum', balance: 25000, balanceDate: '2026-10-05', worthAtLeast: 25 });
    expect(content[0].text).toContain('PC Optimum');
    expect(JSON.stringify(data)).not.toContain('999999');
  });

  it('accounts lists statement accounts for this account only, without line descriptions (RYN-871)', async () => {
    seed('s1', { date: '2026-10-02', total: 10, merchant: 'Cafe', category: 'Dining', statement: { account: 'Amex Cobalt', date: '2026-10-02', amount: 10, description: 'CAFE SECRET' } });
    seed('s2', { from: PHONE_B, date: '2026-10-02', total: 10, merchant: 'Cafe', statement: { account: 'Other Person Visa', date: '2026-10-02', amount: 10, description: 'X' } });
    const token = await mint(PHONE_A, 'read');
    const { structuredContent: data, content } = (await callTool(token, 'get_accounts')).body.result;
    expect(data.accounts).toEqual([expect.objectContaining({ name: 'Amex Cobalt', kind: 'credit card', chargeCount: 1 })]);
    expect(content[0].text).toContain('Amex Cobalt');
    expect(JSON.stringify(data)).not.toMatch(/CAFE SECRET|Other Person/);
  });

  it('each read token sees only its own account', async () => {
    seedOctober();
    const tokenB = await mint(PHONE_B, 'read');
    const month = (await callTool(tokenB, 'get_monthly_spending')).body.result.structuredContent;
    expect(month).toMatchObject({ total: 777, receiptCount: 1 });
    const search = (await callTool(tokenB, 'search_receipts')).body.result.structuredContent;
    expect(search.receipts.map((r) => r.id)).toEqual(['x']);
  });
});
