jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('../lib/query', () => ({
  getMonthlyStats: jest.fn(),
  getSpendingStats: jest.fn(),
  getLastReceipt: jest.fn(),
}));
jest.mock('../lib/budget', () => ({
  setBudget: jest.fn(),
  getBudgetReport: jest.fn(),
  getBudgetStatus: jest.fn(),
  // The real input check, shared with the web app's budget setting.
  checkBudgetInput: jest.requireActual('../lib/budget').checkBudgetInput,
}));

const logger = require('firebase-functions/logger');
const { getMonthlyStats, getSpendingStats, getLastReceipt } = require('../lib/query');
const { setBudget, getBudgetReport, getBudgetStatus } = require('../lib/budget');
const config = require('../lib/config');
const { commandReply, oops } = require('../lib/sms-commands');

const FROM = '+14165551234';
const TIP = '\n\n💡 Tip: Send BUDGET Grocery 500 to set category-specific budgets.';

beforeEach(() => {
  jest.clearAllMocks();
  getBudgetReport.mockResolvedValue([]);
});

describe('commandReply', () => {
  it('returns null for text that is not a command', async () => {
    expect(await commandReply(FROM, 'Coffee 4.50 at Tim Hortons')).toBeNull();
    expect(await commandReply(FROM, '')).toBeNull();
    expect(await commandReply(FROM, undefined)).toBeNull();
    expect(await commandReply(FROM, 'TOTALLY')).toBeNull();
  });

  it('TOTAL covers the last 30 days with a hint and the budget tip', async () => {
    getSpendingStats.mockResolvedValue({ total: 42.5, count: 1 });
    const reply = await commandReply(FROM, ' total ');
    expect(reply).toBe(`Last 30 days: $42.50 (1 receipt)\n\nSend TOTAL MONTH or TOTAL YEAR for other ranges.${TIP}`);
    const since = getSpendingStats.mock.calls[0][1];
    expect(Date.now() - since.getTime()).toBeGreaterThanOrEqual(30 * 24 * 60 * 60 * 1000 - 1000);
  });

  it('TOTAL YEAR starts on January 1 and lists other currencies', async () => {
    getSpendingStats.mockResolvedValue({ total: 100, count: 3, byCurrency: { USD: { total: 45, count: 2 } } });
    getBudgetReport.mockResolvedValue([{ category: 'Grocery', limit: 500 }]);
    const reply = await commandReply(FROM, 'TOTAL YEAR');
    const year = new Date().getFullYear();
    expect(reply).toBe(`${year}: $100.00 (3 receipts)\nAlso spent: US$45.00 (2 receipts)`);
    expect(getSpendingStats.mock.calls[0][1]).toEqual(new Date(year, 0, 1));
  });

  it('TOTAL still replies when the budget tip check fails', async () => {
    getSpendingStats.mockResolvedValue({ total: 0, count: 0 });
    getBudgetReport.mockRejectedValue(new Error('firestore down'));
    const reply = await commandReply(FROM, 'TOTAL MONTH');
    expect(reply).toMatch(/: \$0\.00 \(0 receipts\)$/);
    expect(logger.error).toHaveBeenCalled();
  });

  it('SUMMARY lists categories largest first with the total', async () => {
    getMonthlyStats.mockResolvedValue({ month: 'November', total: 80, categories: { Dining: 30, Grocery: 50 } });
    expect(await commandReply(FROM, 'summary')).toBe('November Summary:\nGrocery: $50.00\nDining: $30.00\n\nTotal: $80.00');
  });

  it('LAST shows the latest receipt in its own currency', async () => {
    getLastReceipt.mockResolvedValue({ merchant: 'Target', total: 12, currency: 'USD', date: '2026-11-01', category: 'Shopping' });
    expect(await commandReply(FROM, 'LAST')).toBe('Last: Target — US$12.00 on 2026-11-01 (Shopping)');
  });

  it('LAST says when there are no receipts', async () => {
    getLastReceipt.mockResolvedValue(null);
    expect(await commandReply(FROM, 'LAST')).toBe('No receipts found.');
  });

  it('BUDGET lists active budgets and other-currency spend', async () => {
    getBudgetStatus.mockResolvedValue({
      report: [
        { category: 'Grocery', limit: 200, spent: 50, percentage: 25 },
        { category: 'Dining', limit: 0, spent: 10, percentage: 0 },
      ],
      otherSpend: { USD: { total: 5, count: 1 } },
    });
    expect(await commandReply(FROM, 'BUDGET')).toBe('Monthly Budgets:\nGrocery: $50.00 / $200.00 (25%)\n\nAlso spent: US$5.00 (not counted in budgets)');
  });

  it('BUDGET with no active budgets explains how to set one', async () => {
    getBudgetStatus.mockResolvedValue({ report: [], otherSpend: {} });
    expect(await commandReply(FROM, 'BUDGET')).toBe('No active budgets. Set one via: BUDGET <category> <limit>');
  });

  it('BUDGET <category> <limit> saves the budget', async () => {
    expect(await commandReply(FROM, 'budget grocery 500')).toBe('Budget set: Grocery limit is now $500.00.');
    expect(setBudget).toHaveBeenCalledWith(FROM, 'Grocery', 500);
  });

  it('BUDGET refuses unknown and non-spending categories and bad input', async () => {
    expect(await commandReply(FROM, 'BUDGET Spaceships 5')).toMatch(/I don't know the category "Spaceships"/);
    expect(await commandReply(FROM, 'BUDGET Income 5')).toMatch(/^Income isn't counted as spending/);
    expect(await commandReply(FROM, 'BUDGET Grocery lots')).toMatch(/That didn't look right/);
    expect(setBudget).not.toHaveBeenCalled();
  });

  it('answers greetings and help keywords from config', async () => {
    expect(await commandReply(FROM, config.GREETING_KEYWORDS[0].toLowerCase())).toBe(config.ONBOARDING_MESSAGE);
    expect(await commandReply(FROM, config.COMMAND_KEYWORDS[0])).toBe(config.COMMANDS_MESSAGE);
  });
});

describe('oops', () => {
  it('picks one of the configured openers', () => {
    for (let i = 0; i < 20; i++) expect(config.ERROR_OPENERS).toContain(oops());
  });
});
