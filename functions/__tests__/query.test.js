const mockGet = jest.fn();
const mockLimit = jest.fn(() => ({ get: mockGet }));
const mockOrderBy = jest.fn(() => ({ limit: mockLimit }));
const mockWhere = jest.fn(() => ({ where: mockWhere, orderBy: mockOrderBy, get: mockGet }));
const mockCollection = jest.fn(() => ({ where: mockWhere }));

jest.mock('firebase-admin', () => ({
  firestore: jest.fn(() => ({
    collection: mockCollection,
  })),
}));

const { getLastReceipt, getLastMonthStats, subscriptionsFromDocs } = require('../lib/query');

describe('receipt queries', () => {
  afterEach(() => jest.useRealTimers());

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('loads the latest receipt for the sender directly', async () => {
    const latestReceipt = { merchant: 'FreshCo', from: '+14165551234' };
    mockGet.mockResolvedValue({
      empty: false,
      docs: [{ data: () => latestReceipt }],
    });

    await expect(getLastReceipt('+14165551234')).resolves.toBe(latestReceipt);
    expect(mockCollection).toHaveBeenCalledWith('receipts');
    expect(mockWhere).toHaveBeenCalledWith('from', '==', '+14165551234');
    expect(mockOrderBy).toHaveBeenCalledWith('createdAt', 'desc');
    expect(mockLimit).toHaveBeenCalledWith(1);
  });

  it('returns null when the sender has no receipts', async () => {
    mockGet.mockResolvedValue({ empty: true, docs: [] });

    await expect(getLastReceipt('+14165550000')).resolves.toBeNull();
  });

  it('uses the receipt purchase date for the monthly recap', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-15T12:00:00'));
    mockGet.mockResolvedValue({
      docs: [
        { data: () => ({ date: '2026-08-12', total: 12, category: 'Grocery' }) },
      ],
    });

    await expect(getLastMonthStats('+14165551234')).resolves.toEqual({
      total: 12,
      categories: { Grocery: 12 },
      count: 1,
      month: 'August',
      monthKey: '2026-08',
    });
    expect(mockWhere).toHaveBeenCalledWith('from', '==', '+14165551234');
  });
});

describe('subscriptionsFromDocs', () => {
  const now = new Date('2026-06-15T12:00:00Z');
  const sent = (iso) => ({ toDate: () => new Date(iso) });

  it('gives one row per store with the latest charge, typical amount and cost, and adds up the CAD overhead', () => {
    const result = subscriptionsFromDocs([
      { merchant: 'Netflix', total: 19.99, category: 'Entertainment', isSubscription: true, currency: 'CAD', createdAt: sent('2026-06-01T12:00:00Z') },
      { merchant: 'Spotify', total: 10.99, category: 'Entertainment', isSubscription: true, currency: 'CAD', createdAt: sent('2026-06-02T12:00:00Z') },
      { merchant: 'Netflix', total: 16.99, category: 'Entertainment', isSubscription: true, currency: 'CAD', createdAt: sent('2026-05-01T12:00:00Z') },
    ], now);
    expect(result.totalMonthlyOverhead).toBe(29.48);
    expect(result.totalYearlyCost).toBe(353.76);
    expect(result.currency).toBe('CAD');
    expect(result.subscriptions).toEqual([
      { merchant: 'Netflix', amount: 19.99, category: 'Entertainment', currency: 'CAD', lastBilled: '2026-06-01', typicalAmount: 18.49, frequency: 'monthly', everyDays: 31, chargeCount: 2, monthlyCost: 18.49, yearlyCost: 221.88, active: true },
      // One charge so far: taken as monthly.
      { merchant: 'Spotify', amount: 10.99, category: 'Entertainment', currency: 'CAD', lastBilled: '2026-06-02', typicalAmount: 10.99, frequency: 'monthly', everyDays: null, chargeCount: 1, monthlyCost: 10.99, yearlyCost: 131.88, active: true },
    ]);
    expect(result.endedSubscriptions).toEqual([]);
    expect(result).not.toHaveProperty('overheadByCurrency');
  });

  it('dates charges by the printed date, so imported statement entries land on their charge day', () => {
    const imported = sent('2026-06-14T12:00:00Z');
    const result = subscriptionsFromDocs([
      { merchant: 'Rogers', total: 95, date: '2026-04-03', isSubscription: true, source: { client: 'statement' }, createdAt: imported },
      { merchant: 'Rogers', total: 105, date: '2026-05-03', isSubscription: true, source: { client: 'statement' }, createdAt: imported },
      { merchant: 'Rogers', total: 100, date: '2026-06-03', isSubscription: true, source: { client: 'statement' }, createdAt: imported },
      { merchant: 'Rogers', total: 100, date: '2026-06-05', type: 'refund', isSubscription: true, createdAt: imported },
    ], now);
    expect(result.subscriptions).toEqual([expect.objectContaining({ merchant: 'Rogers', amount: 100, lastBilled: '2026-06-03', typicalAmount: 100, chargeCount: 3, frequency: 'monthly' })]);
  });

  it('works out yearly and weekly charges and their monthly cost', () => {
    const result = subscriptionsFromDocs([
      { merchant: 'Costco Membership', total: 120, date: '2025-07-01', isSubscription: true },
      { merchant: 'Costco Membership', total: 120, date: '2026-07-01', isSubscription: true },
      { merchant: 'Bakery Box', total: 10, date: '2026-05-25', isSubscription: true },
      { merchant: 'Bakery Box', total: 10, date: '2026-06-01', isSubscription: true },
      { merchant: 'Bakery Box', total: 10, date: '2026-06-08', isSubscription: true },
    ], now);
    const byName = Object.fromEntries(result.subscriptions.map((s) => [s.merchant, s]));
    expect(byName['Costco Membership']).toMatchObject({ frequency: 'yearly', monthlyCost: 10, yearlyCost: 120 });
    expect(byName['Bakery Box']).toMatchObject({ frequency: 'weekly', everyDays: 7, monthlyCost: 43.48 });
  });

  it('moves stores that stopped charging to endedSubscriptions, out of the overhead', () => {
    const result = subscriptionsFromDocs([
      { merchant: 'Gym', total: 50, isSubscription: true, createdAt: sent('2026-03-01T12:00:00Z') },
      { merchant: 'Costco', total: 100, isSubscription: false, createdAt: sent('2026-06-10T12:00:00Z') },
      { merchant: 'Employer', total: 3000, category: 'Income', isSubscription: true, createdAt: sent('2026-06-10T12:00:00Z') },
      { merchant: 'Rogers', total: 100, category: 'Home', isSubscription: true, createdAt: sent('2026-06-10T12:00:00Z') },
      { merchant: 'NoDate', total: 5, isSubscription: true },
    ], now);
    expect(result.subscriptions.map((s) => s.merchant)).toEqual(['Rogers']);
    expect(result.endedSubscriptions.map((s) => s.merchant)).toEqual(['Gym']);
    expect(result.endedSubscriptions[0]).toMatchObject({ active: false, lastBilled: '2026-03-01' });
    expect(result.totalMonthlyOverhead).toBe(100);
  });

  it('leaves rent out, by merchant or sub-category, but keeps other Home charges', () => {
    const result = subscriptionsFromDocs([
      { merchant: 'Rent', total: 2000, category: 'Home', subCategory: 'Rent', isSubscription: true, createdAt: sent('2026-06-01T12:00:00Z') },
      { merchant: 'Landlord Co', total: 1800, category: 'Home', subCategory: 'rent', isSubscription: true, createdAt: sent('2026-06-01T12:00:00Z') },
      { merchant: ' rent ', total: 1500, isSubscription: true, createdAt: sent('2026-06-01T12:00:00Z') },
      { merchant: 'Rogers', total: 100, category: 'Home', subCategory: 'Internet', isSubscription: true, createdAt: sent('2026-06-01T12:00:00Z') },
    ], now);
    expect(result.subscriptions.map((s) => s.merchant)).toEqual(['Rogers']);
    expect(result.endedSubscriptions).toEqual([]);
    expect(result.totalMonthlyOverhead).toBe(100);
    expect(result.totalYearlyCost).toBe(1200);
  });

  it('keeps other currencies out of the CAD overhead', () => {
    const result = subscriptionsFromDocs([
      { merchant: 'GitHub', total: 4, isSubscription: true, currency: 'USD', createdAt: sent('2026-06-10T12:00:00Z') },
    ], now);
    expect(result.totalMonthlyOverhead).toBe(0);
    expect(result.overheadByCurrency).toEqual({ USD: 4 });
  });
});
