// Run with `npm test` in web/ (node --test). The web app keeps its own copies
// of a few server lists; these tests fail when the two drift apart. The server
// files loaded here have no requires, so no functions/ install is needed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { accountGapsLabel, monthLabel, CATEGORIES, CHECK_FIELDS, SPENDING_CATEGORIES, budgetLabel, dateReadAs, flagReasons, isFlagged, localToday, manualPurchase, statementCharge } from './format.js';

const require = createRequire(import.meta.url);
const server = {
  ...require('../../functions/lib/categories.js'),
  ...require('../../functions/lib/check-fields.js'),
};

test('CATEGORIES matches the server category list', () => {
  assert.deepEqual(CATEGORIES, server.VALID_CATEGORIES);
});

test('SPENDING_CATEGORIES matches the server spending categories', () => {
  assert.deepEqual(SPENDING_CATEGORIES, server.SPENDING_CATEGORIES);
});

test('budgetLabel says what is left or how far over', () => {
  assert.equal(budgetLabel({ remaining: 12.5 }), '$12.50 left');
  assert.equal(budgetLabel({ remaining: 0 }), '$0.00 left');
  assert.equal(budgetLabel({ remaining: -5.1 }), '$5.10 over');
});

test('CHECK_FIELDS matches the server check fields', () => {
  assert.deepEqual(CHECK_FIELDS, server.CHECK_FIELDS);
});

test('isFlagged agrees with the server for every check mark', () => {
  const marked = (field, value = true) => ({ merchant: 'Loblaws', [field]: value });
  const cases = [
    {},
    { merchant: 'Loblaws', total: 12.5 },
    ...server.CHECK_FIELDS.map((field) => marked(field)),
    ...server.CHECK_FIELDS.map((field) => marked(field, false)),
    marked('possibleDuplicateOf', 'abc123'),
    marked('checkNote', 'Looks off'),
    marked('statementReview', { charge: { amount: 5 } }),
    Object.fromEntries(server.CHECK_FIELDS.map((field) => [field, true])),
  ];
  for (const receipt of cases) {
    assert.equal(isFlagged(receipt), server.isFlagged(receipt), JSON.stringify(receipt));
  }
});

test('statementCharge shows the account, date, amount and description, never a long number', () => {
  assert.equal(statementCharge(null), null);
  assert.equal(statementCharge({}), null);
  const charge = statementCharge({ account: 'Amex Cobalt', date: '2025-06-21', amount: 51.13, description: 'LAMAISONSIMONS' });
  assert.equal(charge.line, 'Amex Cobalt · June 21, 2025 · $51.13');
  assert.equal(charge.description, 'LAMAISONSIMONS');
  assert.equal(statementCharge({ account: 'Visa 4520123498761234', amount: '9.5' }).line, 'Visa …1234 · $9.50');
});

test('dateReadAs shows the year Slip corrected, and nothing otherwise (RYN-929)', () => {
  assert.equal(dateReadAs({ date: '2026-11-02', dateCorrectedFrom: '2024-11-02' }), 'read as Nov 2, 2024');
  assert.equal(dateReadAs({ date: '2026-11-02' }), '');
  assert.equal(dateReadAs({ date: '2026-11-02', dateCorrectedFrom: '2026-11-02' }), '');
  assert.equal(dateReadAs(null), '');
  const [reason] = flagReasons({ date: '2026-11-02', dateNeedsCheck: true, dateCorrectedFrom: '2024-11-02' });
  assert.equal(reason.text, 'Check the date: read as Nov 2, 2024');
  assert.equal(flagReasons({ date: '2026-11-02', dateNeedsCheck: true })[0].text, 'Check the date');
});

test('manualPurchase trims the form and leaves out an empty note (RYN-870)', () => {
  assert.deepEqual(manualPurchase({ merchant: '  Corner Store ', date: '2026-11-02', total: '12.50', category: 'Grocery', note: ' paid cash ' }),
    { merchant: 'Corner Store', date: '2026-11-02', total: 12.5, category: 'Grocery', note: 'paid cash' });
  assert.deepEqual(manualPurchase({ merchant: '', date: '', total: '', category: '', note: '  ' }),
    { merchant: '', date: '', total: null, category: '' });
  assert.equal(manualPurchase({ total: '1,234' }).total, '1,234');
});

test('localToday is the device\'s calendar date', () => {
  assert.equal(localToday(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
});

test('monthLabel and accountGapsLabel name the months an account had no charges (RYN-871)', () => {
  assert.equal(monthLabel('2026-10'), 'Oct 2026');
  assert.equal(monthLabel('2026-01'), 'Jan 2026');
  assert.equal(accountGapsLabel([]), '');
  assert.equal(accountGapsLabel(['2026-08']), 'No charges in Aug 2026');
  assert.equal(accountGapsLabel(['2025-12', '2026-02']), 'No charges in Dec 2025 or Feb 2026');
  assert.equal(accountGapsLabel(['2026-01', '2026-02', '2026-05']), 'No charges in 3 months between Jan 2026 and May 2026');
});
