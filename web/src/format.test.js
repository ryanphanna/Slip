// Run with `npm test` in web/ (node --test). The web app keeps its own copies
// of a few server lists; these tests fail when the two drift apart. The server
// files loaded here have no requires, so no functions/ install is needed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { CATEGORIES, CHECK_FIELDS, isFlagged } from './format.js';

const require = createRequire(import.meta.url);
const server = {
  ...require('../../functions/lib/categories.js'),
  ...require('../../functions/lib/check-fields.js'),
};

test('CATEGORIES matches the server category list', () => {
  assert.deepEqual(CATEGORIES, server.VALID_CATEGORIES);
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
