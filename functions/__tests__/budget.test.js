const { createFakeFirestore } = require('../test-helpers/fake-firestore');

let fake;
jest.mock('firebase-admin', () => ({ firestore: jest.fn() }));

const admin = require('firebase-admin');
const { setBudget, getBudget, getAllBudgets, getBudgetReport, getBudgetStatus } = require('../lib/budget');

beforeEach(() => {
  fake = createFakeFirestore();
  admin.firestore.mockReturnValue(fake.db);
  admin.firestore.FieldValue = fake.db.FieldValue;
});

function seedReceipt(id, data) {
  const map = fake.store.receipts || (fake.store.receipts = new Map());
  map.set(id, { createdAt: fake.db.Timestamp.fromMillis(Date.now()), ...data });
}

describe('setBudget / getBudget / getAllBudgets', () => {
  it('stores a trimmed category and floors a negative limit to zero', async () => {
    const result = await setBudget('+1', '  Grocery  ', -5);
    expect(result).toEqual({ category: 'Grocery', limit: 0 });
    const stored = await getBudget('+1', '  Grocery  ');
    expect(stored).toMatchObject({ from: '+1', category: 'Grocery', limit: 0 });
  });

  it('returns null for a budget that was never set', async () => {
    expect(await getBudget('+1', 'Health')).toBeNull();
  });

  it('only returns budgets belonging to the given sender', async () => {
    await setBudget('+1', 'Grocery', 200);
    await setBudget('+2', 'Grocery', 999);
    const budgets = await getAllBudgets('+1');
    expect(budgets).toHaveLength(1);
    expect(budgets[0]).toMatchObject({ from: '+1', limit: 200 });
  });

  it('treats a non-numeric limit as zero', async () => {
    const result = await setBudget('+1', 'Grocery', 'not-a-number');
    expect(result.limit).toBe(0);
  });
});

describe('getBudgetReport', () => {
  it('reports spend, remaining, and percentage for a budgeted category', async () => {
    await setBudget('+1', 'Grocery', 200);
    seedReceipt('r1', { from: '+1', total: 50, category: 'Grocery' });
    const report = await getBudgetReport('+1');
    expect(report).toEqual([{ category: 'Grocery', limit: 200, spent: 50, remaining: 150, percentage: 25 }]);
  });

  it('matches spend to a budget category case-insensitively', async () => {
    await setBudget('+1', 'grocery', 100);
    seedReceipt('r1', { from: '+1', total: 40, category: 'Grocery' });
    const report = await getBudgetReport('+1');
    expect(report[0]).toMatchObject({ spent: 40, remaining: 60 });
  });

  it('reports zero spend for a budget with no matching receipts this month', async () => {
    await setBudget('+1', 'Health', 100);
    const report = await getBudgetReport('+1');
    expect(report[0]).toEqual({ category: 'Health', limit: 100, spent: 0, remaining: 100, percentage: 0 });
  });

  it('lists spending in an unbudgeted category with a negative remaining and zero limit', async () => {
    seedReceipt('r1', { from: '+1', total: 30, category: 'Entertainment' });
    const report = await getBudgetReport('+1');
    expect(report).toEqual([{ category: 'Entertainment', limit: 0, spent: 30, remaining: -30, percentage: 0 }]);
  });

  it('does not divide by zero when a budget limit is zero but has spend', async () => {
    await setBudget('+1', 'Grocery', 0);
    seedReceipt('r1', { from: '+1', total: 10, category: 'Grocery' });
    const report = await getBudgetReport('+1');
    expect(report[0].percentage).toBe(0);
  });

  it('excludes receipts from before the start of this month', async () => {
    await setBudget('+1', 'Grocery', 100);
    const lastMonth = new Date();
    lastMonth.setMonth(lastMonth.getMonth() - 1);
    seedReceipt('old', { from: '+1', total: 999, category: 'Grocery', createdAt: fake.db.Timestamp.fromMillis(lastMonth.getTime()) });
    const report = await getBudgetReport('+1');
    expect(report[0].spent).toBe(0);
  });
});

describe('budget month uses the printed date', () => {
  it('counts a receipt in the month printed on it, not the month it was sent', async () => {
    await setBudget('+1', 'Grocery', 100);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 15);
    seedReceipt('late', { from: '+1', total: 40, category: 'Grocery', date: `${lastMonth.getFullYear()}-${pad(lastMonth.getMonth() + 1)}-15` });
    seedReceipt('now', { from: '+1', total: 25, category: 'Grocery', date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01` });
    const report = await getBudgetReport('+1');
    expect(report[0].spent).toBe(25);
  });
});

describe('budgets with mixed currencies', () => {
  it('only CAD spend counts toward a CAD budget; other currencies are reported separately', async () => {
    await setBudget('+1', 'Grocery', 200);
    seedReceipt('r1', { from: '+1', category: 'Grocery', total: 50 });
    seedReceipt('r2', { from: '+1', category: 'Grocery', total: 999, currency: 'USD' });
    const { report, otherSpend } = await getBudgetStatus('+1');
    expect(report).toEqual([{ category: 'Grocery', limit: 200, spent: 50, remaining: 150, percentage: 25 }]);
    expect(otherSpend).toEqual({ USD: expect.objectContaining({ total: 999, count: 1 }) });
    expect(await getBudgetReport('+1')).toEqual(report);
  });
});

describe('Transfer and Income budgets (CIV-1189)', () => {
  it('refuses a budget on Transfer or Income', async () => {
    await expect(setBudget('+1', 'Transfer', 100)).rejects.toThrow("isn't counted as spending");
    await expect(setBudget('+1', 'income', 100)).rejects.toThrow("isn't counted as spending");
    expect(await getAllBudgets('+1')).toEqual([]);
  });

  it('leaves Transfer and Income entries out of budget spend', async () => {
    await setBudget('+1', 'Grocery', 200);
    seedReceipt('r1', { from: '+1', total: 50, category: 'Grocery' });
    seedReceipt('r2', { from: '+1', total: 900, category: 'Transfer' });
    seedReceipt('r3', { from: '+1', total: 3000, category: 'Income' });
    const { report } = await getBudgetStatus('+1');
    expect(report).toEqual([{ category: 'Grocery', limit: 200, spent: 50, remaining: 150, percentage: 25 }]);
  });
});

describe('getCategoryBudgetStatus', () => {
  const { getCategoryBudgetStatus, spentIn } = require('../lib/budget');

  it('returns limit, spent and rounded remaining for a budgeted category', async () => {
    await setBudget('+1', 'Grocery', 100);
    seedReceipt('r1', { from: '+1', total: 23.333, category: 'Grocery' });
    expect(await getCategoryBudgetStatus('+1', 'grocery')).toEqual({ category: 'Grocery', limit: 100, spent: 23.33, remaining: 76.67 });
  });

  it('returns null when the category has no budget or a zero limit', async () => {
    expect(await getCategoryBudgetStatus('+1', 'Grocery')).toBeNull();
    await setBudget('+1', 'Dining', 0);
    expect(await getCategoryBudgetStatus('+1', 'Dining')).toBeNull();
  });

  it('checkBudgetInput resolves the category and checks the limit', () => {
    const { checkBudgetInput } = require('../lib/budget');
    expect(checkBudgetInput('groceries', '250.5')).toEqual({ category: 'Grocery', limit: 250.5 });
    expect(checkBudgetInput('Dining', 0)).toEqual({ category: 'Takeout/Dining', limit: 0 });
    expect(checkBudgetInput('Snacks', 10)).toEqual({ error: 'unknown-category' });
    expect(checkBudgetInput('income', 10)).toEqual({ error: 'not-spending', category: 'Income' });
    expect(checkBudgetInput('Grocery', -1).error).toBe('bad-limit');
    expect(checkBudgetInput('Grocery', '').error).toBe('bad-limit');
    expect(checkBudgetInput('Grocery', null).error).toBe('bad-limit');
  });

  it('budgetRows lists budgets first, then unbudgeted spending', () => {
    const { budgetRows } = require('../lib/budget');
    expect(budgetRows([{ category: 'Grocery', limit: 100 }], { grocery: 120, Health: 5 })).toEqual([
      { category: 'Grocery', limit: 100, spent: 120, remaining: -20, percentage: 120 },
      { category: 'Health', limit: 0, spent: 5, remaining: -5, percentage: 0 },
    ]);
  });

  it('spentIn matches category names regardless of case', () => {
    expect(spentIn({ Grocery: 12.5 }, 'GROCERY')).toBe(12.5);
    expect(spentIn({ Grocery: 12.5 }, 'Dining')).toBe(0);
    expect(spentIn(undefined, 'Dining')).toBe(0);
  });
});
