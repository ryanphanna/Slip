// Text commands (TOTAL, SUMMARY, LAST, BUDGET, greetings, help). Each handler
// returns the reply text; the webhook in index.js sends it. A message that is
// not a command returns null and is read as a receipt.
const logger = require('firebase-functions/logger');
const { getMonthlyStats, getSpendingStats, getLastReceipt } = require('./query');
const { setBudget, getBudgetReport, getBudgetStatus, checkBudgetInput } = require('./budget');
const { SPENDING_CATEGORIES } = require('./categories');
const { formatMoney, alsoSpentLine, currencyOf } = require('./money');
const config = require('./config');

// A random "Whoops!"-style opener for error replies.
const oops = () => config.ERROR_OPENERS[Math.floor(Math.random() * config.ERROR_OPENERS.length)];

// TOTAL (last 30 days), TOTAL MONTH, TOTAL YEAR. `command` is upper-cased.
async function totalReply(from, command) {
  const now = new Date();
  let startDate = null;
  let label = 'All Time';

  if (command === 'TOTAL MONTH') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    label = now.toLocaleString('default', { month: 'long' });
  } else if (command === 'TOTAL YEAR') {
    startDate = new Date(now.getFullYear(), 0, 1);
    label = String(now.getFullYear());
  } else {
    // TOTAL or TOTAL 30 → last 30 days
    startDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    label = 'Last 30 days';
  }

  const stats = await getSpendingStats(from, startDate);
  const receiptWord = stats.count === 1 ? 'receipt' : 'receipts';
  const hint = command === 'TOTAL' ? '\n\nSend TOTAL MONTH or TOTAL YEAR for other ranges.' : '';
  const alsoSpent = alsoSpentLine(stats.byCurrency);
  let message = `${label}: ${formatMoney(stats.total)} (${stats.count} ${receiptWord})${alsoSpent ? `\n${alsoSpent}` : ''}${hint}`;

  try {
    const report = await getBudgetReport(from);
    if (Array.isArray(report)) {
      const activeBudgets = report.filter(r => r.limit > 0);
      if (activeBudgets.length === 0) {
        message += '\n\n💡 Tip: Send BUDGET Grocery 500 to set category-specific budgets.';
      }
    }
  } catch (budgetErr) {
    logger.error('Failed to fetch budget report for tip check', { error: budgetErr.message });
  }

  return message;
}

async function summaryReply(from) {
  const stats = await getMonthlyStats(from);
  const breakdown = Object.entries(stats.categories)
    .sort((a, b) => b[1] - a[1])
    .map(([cat, amt]) => `${cat}: ${formatMoney(amt)}`)
    .join('\n');
  const alsoSpent = alsoSpentLine(stats.byCurrency);
  return `${stats.month} Summary:\n${breakdown}\n\nTotal: ${formatMoney(stats.total)}${alsoSpent ? `\n\n${alsoSpent}` : ''}`;
}

async function lastReply(from) {
  const last = await getLastReceipt(from);
  if (!last) return 'No receipts found.';
  const date = last.date || 'unknown date';
  return `Last: ${last.merchant} — ${formatMoney(last.total || 0, currencyOf(last))} on ${date} (${last.category})`;
}

async function budgetStatusReply(from) {
  const { report, otherSpend } = await getBudgetStatus(from);
  const activeBudgets = report.filter(r => r.limit > 0);
  if (activeBudgets.length === 0) return 'No active budgets. Set one via: BUDGET <category> <limit>';
  const lines = activeBudgets
    .map(r => `${r.category}: ${formatMoney(r.spent)} / ${formatMoney(r.limit)} (${r.percentage}%)`)
    .join('\n');
  const alsoSpent = alsoSpentLine(otherSpend, { note: 'not counted in budgets' });
  return `Monthly Budgets:\n${lines}${alsoSpent ? `\n\n${alsoSpent}` : ''}`;
}

// BUDGET <category> <limit>. `text` is the message as typed (not upper-cased),
// so the category keeps its spelling for the error reply.
async function setBudgetReply(from, text) {
  const parts = text.split(/\s+/);
  const limitStr = parts[parts.length - 1];
  const limit = parseFloat(limitStr);

  if (parts.length >= 3 && !isNaN(limit) && limit >= 0) {
    const typedCategory = parts.slice(1, -1).join(' ');
    const checked = checkBudgetInput(typedCategory, limit);
    if (checked.error === 'unknown-category') {
      return `${oops()} I don't know the category "${typedCategory}". Use one of: ${SPENDING_CATEGORIES.join(', ')}.`;
    }
    if (checked.error === 'not-spending') {
      return `${checked.category} isn't counted as spending, so it can't have a budget. Use one of: ${SPENDING_CATEGORIES.join(', ')}.`;
    }
    if (!checked.error) {
      await setBudget(from, checked.category, checked.limit);
      return `Budget set: ${checked.category} limit is now ${formatMoney(checked.limit)}.`;
    }
  }
  return `${oops()} That didn't look right. Try: BUDGET <category> <limit> (e.g., BUDGET Grocery 500)`;
}

// The reply to a text command, or null when `body` is not a command.
async function commandReply(from, body) {
  const text = (body || '').trim();
  const command = text.toUpperCase();

  if (command === 'TOTAL' || command.startsWith('TOTAL ')) return totalReply(from, command);
  if (command === 'SUMMARY') return summaryReply(from);
  if (command === 'LAST') return lastReply(from);
  if (command === 'BUDGET') return budgetStatusReply(from);
  if (command.startsWith('BUDGET ')) return setBudgetReply(from, text);
  if (config.GREETING_KEYWORDS.includes(command)) return config.ONBOARDING_MESSAGE;
  if (config.COMMAND_KEYWORDS.includes(command)) return config.COMMANDS_MESSAGE;
  return null;
}

module.exports = { commandReply, oops };
