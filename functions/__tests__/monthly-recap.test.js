const { createFakeFirestore } = require('../test-helpers/fake-firestore');

let fake;
jest.mock('firebase-admin', () => ({ firestore: jest.fn(), storage: jest.fn() }));
jest.mock('../lib/twilio', () => ({ sendSms: jest.fn() }));
jest.mock('../lib/receipt', () => ({ parseReceiptFromBase64: jest.fn(), parseReceiptFromText: jest.fn() }));

const admin = require('firebase-admin');
const { sendSms } = require('../lib/twilio');
const { sendMonthlyDigest } = require('../lib/digest');
const { getMonthlyRecap } = require('../lib/web-api');
const { shiftMonthKey, isMonthKey, getMonthlyStats, getSpendingStats } = require('../lib/query');
const { round2 } = require('../lib/money');

process.env.ALLOWED_PHONES = '+14165551234,+14165559999';
const FROM = '+14165551234';
const OTHER = '+14165559999';
const AUTH = { auth: { uid: 'user-1', token: { phone_number: FROM } } };
const OTHER_AUTH = { auth: { uid: 'user-2', token: { phone_number: OTHER } } };

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 9, 3, 12) }); // Oct 3 2026: "last month" is September
  fake = createFakeFirestore();
  admin.firestore.mockReturnValue(fake.db);
  admin.firestore.FieldValue = fake.db.FieldValue;
  admin.firestore.Timestamp = fake.db.Timestamp;
  sendSms.mockReset();
  sendSms.mockResolvedValue();
});
afterEach(() => jest.useRealTimers());

function seed(id, data) {
  const map = fake.store.receipts || (fake.store.receipts = new Map());
  map.set(id, { from: FROM, createdAt: fake.db.Timestamp.fromMillis(Date.now()), ...data });
}

function seedMixedMonth() {
  seed('a', { date: '2026-09-02', total: 50, merchant: 'Costco', category: 'Grocery', items: [{ name: 'Milk', price: 30 }, { name: 'Soap', price: 15, category: 'Household' }] });
  seed('b', { date: '2026-09-15', total: 20.1, merchant: 'costco', category: 'Grocery' });
  seed('c', { date: '2026-09-30', total: 12.34, merchant: 'Shoppers', category: 'Health', currency: 'CAD' });
  seed('d', { date: '2026-09-10', total: 45, merchant: 'Target', category: 'Shopping', currency: 'USD' });
  seed('e', { date: '2026-09-11', total: 30, merchant: 'Fnac', category: 'Home', currency: 'EUR' });
  seed('f', { date: null, total: 99, merchant: 'No date', category: 'Other' });
  seed('g', { date: '2026-10-01', total: 70, merchant: 'Next month', category: 'Grocery' });
  seed('h', { date: '2026-08-31', total: 10, merchant: 'Metro', category: 'Grocery' });
  seed('i', { date: '2026-08-05', total: 25, merchant: 'Shoppers', category: 'Health' });
  seed('x', { from: OTHER, date: '2026-09-05', total: 1000, merchant: 'Someone else', category: 'Grocery' });
}

describe('getMonthlyRecap', () => {
  it('rejects unauthenticated callers', async () => {
    await expect(getMonthlyRecap({ auth: null, data: { month: '2026-09' } })).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it.each([[undefined], [''], ['2026-9'], ['2026-13'], ['2026-00'], ['26-09'], ['2026-09-01'], [202609], [{ month: '2026-09' }], ['2026-09 ']])(
    'rejects a bad month %p as invalid-argument', async (month) => {
      await expect(getMonthlyRecap({ ...AUTH, data: { month } })).rejects.toMatchObject({ code: 'invalid-argument' });
    });

  it('gives the same total, count, categories and other currencies as the monthly recap', async () => {
    seedMixedMonth();
    await sendMonthlyDigest(FROM);
    const notification = [...fake.store.notifications.values()][0];
    expect(notification.monthKey).toBe('2026-09');

    const recap = await getMonthlyRecap({ ...AUTH, data: { month: notification.monthKey } });
    expect(recap.total).toBe(notification.total);
    expect(recap.count).toBe(notification.count);
    expect(recap.categories).toEqual(notification.categories);
    expect(recap.byCurrency).toEqual(notification.byCurrency);
    expect(recap.month).toBe(notification.month);
    expect(sendSms.mock.calls[0][1]).toContain(`$${recap.total.toFixed(2)} across ${recap.count} receipts`);

    expect(recap.total).toBe(82.44);
    expect(recap.categories).toEqual({ Grocery: 55.1, Household: 15, Health: 12.34 });
    expect(Object.keys(recap.byCurrency).sort()).toEqual(['EUR', 'USD']);
  });

  it('includes the previous month for comparison', async () => {
    seedMixedMonth();
    const recap = await getMonthlyRecap({ ...AUTH, data: { month: '2026-09' } });
    expect(recap.previous).toMatchObject({ monthKey: '2026-08', month: 'August', year: 2026, total: 35, count: 2, categories: { Grocery: 10, Health: 25 } });
    expect(recap.previous.docs).toBeUndefined();
  });

  it('lists top stores by CAD spend, merging merchant name case, and skips other currencies', async () => {
    seedMixedMonth();
    const { topMerchants } = await getMonthlyRecap({ ...AUTH, data: { month: '2026-09' } });
    expect(topMerchants).toEqual([
      { name: 'Costco', total: 70.1, count: 2 },
      { name: 'Shoppers', total: 12.34, count: 1 },
    ]);
  });

  it('caps top stores at five', async () => {
    for (let i = 0; i < 8; i += 1) seed(`s${i}`, { date: '2026-09-05', total: 10 + i, merchant: `Store ${i}`, category: 'Other' });
    const { topMerchants } = await getMonthlyRecap({ ...AUTH, data: { month: '2026-09' } });
    expect(topMerchants.map((m) => m.name)).toEqual(['Store 7', 'Store 6', 'Store 5', 'Store 4', 'Store 3']);
  });

  it("returns only the caller's receipts for that month, newest first, including other currencies", async () => {
    seedMixedMonth();
    const recap = await getMonthlyRecap({ ...AUTH, data: { month: '2026-09' } });
    expect(recap.receipts.map((r) => r.id)).toEqual(['c', 'b', 'e', 'd', 'a']);
    expect(recap.receipts[4].items).toHaveLength(2);
    expect(JSON.stringify(recap)).not.toContain('Someone else');

    const other = await getMonthlyRecap({ ...OTHER_AUTH, data: { month: '2026-09' } });
    expect(other.total).toBe(1000);
    expect(other.receipts.map((r) => r.id)).toEqual(['x']);
  });

  it('returns an empty month without failing', async () => {
    const recap = await getMonthlyRecap({ ...AUTH, data: { month: '2025-02' } });
    expect(recap).toMatchObject({ total: 0, count: 0, categories: {}, topMerchants: [], receipts: [], previous: { monthKey: '2025-01', total: 0 } });
    expect(recap.byCurrency).toBeUndefined();
  });

  it('compares January with the December before it', async () => {
    seed('dec', { date: '2025-12-20', total: 40, merchant: 'Metro', category: 'Grocery' });
    seed('jan', { date: '2026-01-04', total: 15, merchant: 'Metro', category: 'Grocery' });
    const recap = await getMonthlyRecap({ ...AUTH, data: { month: '2026-01' } });
    expect(recap.total).toBe(15);
    expect(recap.previous).toMatchObject({ monthKey: '2025-12', month: 'December', year: 2025, total: 40 });
  });
});

describe('SUMMARY text reply', () => {
  it('matches the recap page for the current month when receipts were sent in the month printed on them', async () => {
    jest.setSystemTime(new Date(2026, 9, 20, 12));
    const sent = (day) => fake.db.Timestamp.fromMillis(new Date(2026, 9, day, 12).getTime());
    seed('o1', { date: '2026-10-02', createdAt: sent(2), total: 30, merchant: 'Metro', category: 'Grocery', items: [{ name: 'Bread', price: 4 }, { name: 'Aspirin', price: 9, category: 'Health' }] });
    seed('o2', { date: '2026-10-11', createdAt: sent(11), total: 18.5, merchant: 'Presto', category: 'Transportation' });
    seed('o3', { date: '2026-10-12', createdAt: sent(12), total: 45, merchant: 'Target', category: 'Shopping', currency: 'USD' });
    seed('s', { date: '2026-09-28', createdAt: fake.db.Timestamp.fromMillis(new Date(2026, 8, 28, 12).getTime()), total: 99, merchant: 'Old', category: 'Grocery' });

    const summary = await getMonthlyStats(FROM);
    const recap = await getMonthlyRecap({ ...AUTH, data: { month: '2026-10' } });
    expect(recap.total).toBe(summary.total);
    expect(recap.count).toBe(summary.count);
    expect(recap.categories).toEqual(summary.categories);
    expect(recap.byCurrency).toEqual(summary.byCurrency);
    expect(recap.total).toBe(48.5);
  });
});

describe('counting by printed date', () => {
  // Bought September 28, texted in October 2.
  function seedLateReceipt() {
    jest.setSystemTime(new Date(2026, 9, 20, 12));
    const sent = (month, day) => fake.db.Timestamp.fromMillis(new Date(2026, month, day, 12).getTime());
    seed('late', { date: '2026-09-28', createdAt: sent(9, 2), total: 40, merchant: 'Metro', category: 'Grocery' });
    seed('oct', { date: '2026-10-05', createdAt: sent(9, 5), total: 10, merchant: 'Presto', category: 'Transportation' });
    seed('undated', { date: null, createdAt: sent(9, 6), total: 7, merchant: 'Cafe', category: 'Dining' });
  }

  it('SUMMARY counts a late-sent receipt in the month printed on it', async () => {
    seedLateReceipt();
    const summary = await getMonthlyStats(FROM);
    expect(summary.total).toBe(17);
    expect(summary.count).toBe(2);
    const september = await getMonthlyRecap({ ...AUTH, data: { month: '2026-09' } });
    expect(september.total).toBe(40);
  });

  it('TOTAL MONTH and TOTAL YEAR filter on the printed date', async () => {
    seedLateReceipt();
    const month = await getSpendingStats(FROM, new Date(2026, 9, 1));
    expect(month).toMatchObject({ total: 17, count: 2 });
    const year = await getSpendingStats(FROM, new Date(2026, 0, 1));
    expect(year).toMatchObject({ total: 57, count: 3 });
  });

  it('counts a receipt with no printed date in the month it was sent, on the recap page too', async () => {
    seedLateReceipt();
    const october = await getMonthlyRecap({ ...AUTH, data: { month: '2026-10' } });
    expect(october.total).toBe(17);
    expect(october.categories).toMatchObject({ Dining: 7 });
  });
});

describe('month helpers', () => {
  it('shifts across year boundaries', () => {
    expect(shiftMonthKey('2026-01', -1)).toBe('2025-12');
    expect(shiftMonthKey('2025-12', 1)).toBe('2026-01');
    expect(shiftMonthKey('2026-09', -1)).toBe('2026-08');
  });
  it('accepts only YYYY-MM', () => {
    expect(isMonthKey('2026-09')).toBe(true);
    expect(isMonthKey('2026-13')).toBe(false);
  });
});

describe('Transfer and Income on the recap and text replies (CIV-1189)', () => {
  function seedWithTransfers() {
    seedMixedMonth();
    seed('t1', { date: '2026-09-20', total: 800, merchant: 'Amex payment', category: 'Transfer' });
    seed('t2', { date: '2026-09-25', total: 3000, merchant: 'Employer', category: 'Income' });
    seed('t3', { date: '2026-08-20', total: 25, merchant: 'Tim Hortons', category: 'Transfer' });
    seed('t4', { date: '2026-10-02', total: 50, merchant: 'Savings', category: 'Transfer', currency: 'USD' });
  }

  it('the recap page and card match a month without them', async () => {
    seedMixedMonth();
    const plain = await getMonthlyRecap({ ...AUTH, data: { month: '2026-09' } });
    fake = createFakeFirestore();
    admin.firestore.mockReturnValue(fake.db);
    seedWithTransfers();
    const recap = await getMonthlyRecap({ ...AUTH, data: { month: '2026-09' } });
    const { receipts: plainReceipts, ...plainStats } = plain;
    const { receipts, ...stats } = recap;
    expect(stats).toEqual(plainStats);
    expect(stats).toMatchObject({ total: 82.44, count: 3, previous: { total: 35, count: 2 } });
    expect(receipts.map((r) => r.id)).toEqual(plainReceipts.map((r) => r.id));

    await sendMonthlyDigest(FROM);
    const notification = [...fake.store.notifications.values()][0];
    expect(notification).toMatchObject({ total: 82.44, count: recap.count, categories: recap.categories });
  });

  it('SUMMARY, TOTAL MONTH and TOTAL YEAR leave them out', async () => {
    jest.setSystemTime(new Date(2026, 9, 20, 12));
    seedWithTransfers();
    seed('o1', { date: '2026-10-05', total: 12, merchant: 'Metro', category: 'Grocery' });
    seed('o2', { date: '2026-10-06', total: 2000, merchant: 'Employer', category: 'Income' });
    const summary = await getMonthlyStats(FROM);
    // October: 'g' $70, the undated 'f' $99 and 'o1' $12; the Income and USD Transfer are left out.
    expect(summary).toMatchObject({ total: 181, count: 3, categories: { Grocery: 82, Other: 99 } });
    expect(summary.categories.Income).toBeUndefined();
    expect(summary.byCurrency).toBeUndefined();
    expect(await getSpendingStats(FROM, new Date(2026, 9, 1))).toMatchObject({ total: 181, count: 3 });
    const year = await getSpendingStats(FROM, new Date(2026, 0, 1));
    expect(year.categories.Transfer).toBeUndefined();
    expect(year.categories.Income).toBeUndefined();
  });
});

describe('getYearSummary (RYN-869)', () => {
  const { getYearSummary } = require('../lib/web-api');

  it("matches each month's recap and adds the year up the same way", async () => {
    seedMixedMonth();
    seed('t1', { date: '2026-09-20', total: 800, merchant: 'Amex payment', category: 'Transfer' });
    seed('old', { date: '2025-12-31', total: 40, merchant: 'Metro', category: 'Grocery' });
    const year = await getYearSummary({ ...AUTH, data: { year: 2026 } });
    const september = await getMonthlyRecap({ ...AUTH, data: { month: '2026-09' } });
    expect(year.months).toHaveLength(12);
    expect(year.months[8]).toEqual({ total: september.total, count: september.count, byCurrency: september.byCurrency, month: 'September', monthKey: '2026-09' });
    // Sept $82.44 + Aug $35 + Oct: 'g' $70 and the undated 'f' $99 (sent Oct 3).
    expect(year).toMatchObject({ year: 2026, total: 286.44, count: 7, categories: { Grocery: 135.1, Household: 15, Health: 37.34, Other: 99 } });
    expect(year.categories.Transfer).toBeUndefined();
    expect(Object.keys(year.byCurrency).sort()).toEqual(['EUR', 'USD']);
    expect(year.total).toBe(round2(year.months.reduce((sum, m) => sum + m.total, 0)));
    expect(year.topMerchants[0]).toEqual({ name: 'No date', total: 99, count: 1 });
    expect(year.topMerchants.map((m) => m.name)).not.toContain('Target');
    expect(year.years).toEqual([2026, 2025]);
    expect(JSON.stringify(year)).not.toContain('Someone else');
  });

  it('rejects a year that is not a year and requires sign-in', async () => {
    await expect(getYearSummary({ ...AUTH, data: { year: 'soon' } })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(getYearSummary({ ...AUTH, data: {} })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(getYearSummary({ auth: null, data: { year: 2026 } })).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});

describe('getSubscriptions (RYN-867)', () => {
  const { getSubscriptions } = require('../lib/web-api');

  it("lists only the caller's recurring charges, statement entries included", async () => {
    seed('n1', { date: '2026-08-12', total: 16.99, merchant: 'Netflix', category: 'Entertainment', isSubscription: true });
    seed('n2', { date: '2026-09-12', total: 16.99, merchant: 'Netflix', category: 'Entertainment', isSubscription: true, source: { client: 'statement' } });
    seed('c1', { date: '2026-09-12', total: 80, merchant: 'Costco', category: 'Grocery' });
    seed('x1', { from: OTHER, date: '2026-09-12', total: 99, merchant: 'Someone else', isSubscription: true });
    const result = await getSubscriptions({ ...AUTH, data: {} });
    expect(result.subscriptions).toEqual([expect.objectContaining({ merchant: 'Netflix', chargeCount: 2, lastBilled: '2026-09-12', frequency: 'monthly', monthlyCost: 16.99 })]);
    expect(result.totalMonthlyOverhead).toBe(16.99);
    expect(JSON.stringify(result)).not.toContain('Someone else');
  });

  it('requires sign-in', async () => {
    await expect(getSubscriptions({ auth: null, data: {} })).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});

describe('budgets on the recap (RYN-866)', () => {
  const { setCategoryBudget } = require('../lib/web-api');
  const { getBudgetReport } = require('../lib/budget');

  it("shows each budget against that month's CAD spend, leaving out categories with none", async () => {
    seedMixedMonth();
    await setCategoryBudget({ ...AUTH, data: { category: 'groceries', limit: 50 } });
    await setCategoryBudget({ ...AUTH, data: { category: 'Health', limit: '100' } });
    await setCategoryBudget({ ...AUTH, data: { category: 'Entertainment', limit: 0 } });
    const recap = await getMonthlyRecap({ ...AUTH, data: { month: '2026-09' } });
    expect(recap.budgets).toEqual(expect.arrayContaining([
      { category: 'Grocery', limit: 50, spent: 55.1, remaining: -5.1, percentage: 110 },
      { category: 'Health', limit: 100, spent: 12.34, remaining: 87.66, percentage: 12 },
    ]));
    expect(recap.budgets).toHaveLength(2);
    const august = await getMonthlyRecap({ ...AUTH, data: { month: '2026-08' } });
    expect(august.budgets.find((row) => row.category === 'Grocery')).toMatchObject({ spent: 10, remaining: 40 });
  });

  it('sets the same budget the BUDGET text reads, on the caller only', async () => {
    await setCategoryBudget({ ...OTHER_AUTH, data: { category: 'Grocery', limit: 999 } });
    await expect(setCategoryBudget({ ...AUTH, data: { category: 'Grocery', limit: 300 } }))
      .resolves.toEqual({ category: 'Grocery', limit: 300 });
    expect(await getBudgetReport(FROM)).toEqual([expect.objectContaining({ category: 'Grocery', limit: 300 })]);
    expect(await getBudgetReport(OTHER)).toEqual([expect.objectContaining({ category: 'Grocery', limit: 999 })]);
    const other = await getMonthlyRecap({ ...OTHER_AUTH, data: { month: '2026-09' } });
    expect(other.budgets).toEqual([expect.objectContaining({ limit: 999 })]);
  });

  it.each([
    [{ category: 'Snacks', limit: 10 }, 'Category must be one of'],
    [{ category: 'Transfer', limit: 10 }, "Transfer isn't counted as spending"],
    [{ category: 'Grocery', limit: -1 }, 'Budget must be an amount'],
    [{ category: 'Grocery', limit: 'lots' }, 'Budget must be an amount'],
    [{ category: 'Grocery' }, 'Budget must be an amount'],
  ])('rejects %j', async (data, message) => {
    await expect(setCategoryBudget({ ...AUTH, data })).rejects.toMatchObject({ code: 'invalid-argument', message: expect.stringContaining(message) });
    expect(fake.store.budgets?.size || 0).toBe(0);
  });

  it('requires sign-in', async () => {
    await expect(setCategoryBudget({ auth: null, data: { category: 'Grocery', limit: 10 } })).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});
