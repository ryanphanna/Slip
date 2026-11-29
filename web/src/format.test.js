// Run with `npm test` in web/ (node --test). The web app keeps its own copies
// of a few server lists; these tests fail when the two drift apart. The server
// files loaded here have no requires, so no functions/ install is needed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { CATEGORIES, CHECK_FIELDS, SPENDING_CATEGORIES, budgetLabel, isFlagged, statementCharge } from './format.js';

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
