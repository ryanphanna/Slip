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

  it('keeps the latest charge per store and adds up the CAD overhead', () => {
    const result = subscriptionsFromDocs([
      { merchant: 'Netflix', total: 19.99, category: 'Entertainment', isSubscription: true, currency: 'CAD', createdAt: sent('2026-06-01T12:00:00Z') },
      { merchant: 'Spotify', total: 10.99, category: 'Entertainment', isSubscription: true, currency: 'CAD', createdAt: sent('2026-06-02T12:00:00Z') },
      { merchant: 'Netflix', total: 16.99, category: 'Entertainment', isSubscription: true, currency: 'CAD', createdAt: sent('2026-05-01T12:00:00Z') },
    ], now);
    expect(result.totalMonthlyOverhead).toBe(30.98);
    expect(result.currency).toBe('CAD');
    expect(result.subscriptions).toEqual(expect.arrayContaining([
      { merchant: 'Netflix', amount: 19.99, category: 'Entertainment', currency: 'CAD', lastBilled: '2026-06-01' },
      { merchant: 'Spotify', amount: 10.99, category: 'Entertainment', currency: 'CAD', lastBilled: '2026-06-02' },
    ]));
    expect(result.subscriptions).toHaveLength(2);
    expect(result).not.toHaveProperty('overheadByCurrency');
  });

  it('leaves out old charges, non-subscriptions, Transfer and Income', () => {
    const result = subscriptionsFromDocs([
      { merchant: 'Gym', total: 50, isSubscription: true, createdAt: sent('2026-03-01T12:00:00Z') },
      { merchant: 'Costco', total: 100, isSubscription: false, createdAt: sent('2026-06-10T12:00:00Z') },
      { merchant: 'Employer', total: 3000, category: 'Income', isSubscription: true, createdAt: sent('2026-06-10T12:00:00Z') },
      { merchant: 'Rogers', total: 100, category: 'Home', isSubscription: true, createdAt: sent('2026-06-10T12:00:00Z') },
      { merchant: 'NoDate', total: 5, isSubscription: true },
    ], now);
    expect(result.subscriptions.map((s) => s.merchant)).toEqual(['Rogers']);
    expect(result.totalMonthlyOverhead).toBe(100);
  });

  it('keeps other currencies out of the CAD overhead', () => {
    const result = subscriptionsFromDocs([
      { merchant: 'GitHub', total: 4, isSubscription: true, currency: 'USD', createdAt: sent('2026-06-10T12:00:00Z') },
    ], now);
    expect(result.totalMonthlyOverhead).toBe(0);
    expect(result.overheadByCurrency).toEqual({ USD: 4 });
  });
});
