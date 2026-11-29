// Every "check this" mark a saved receipt can carry, including the
// statement-import mark (CIV-1194). The web app can clear these, never set them.
// No requires: web/src/format.test.js loads this file to check the web copy
// (web/src/format.js) still matches.
const CHECK_FIELDS = [
  'possibleDuplicate', 'possibleDuplicateOf', 'dateNeedsCheck', 'totalsNeedCheck',
  'currencyNeedsCheck', 'itemsNeedCheck', 'statementReview', 'checkNote',
];

// True when a receipt still has a mark to look at.
function isFlagged(receipt) {
  return Boolean(receipt.possibleDuplicate || receipt.dateNeedsCheck || receipt.totalsNeedCheck
    || receipt.currencyNeedsCheck || receipt.itemsNeedCheck || receipt.statementReview);
}

module.exports = { CHECK_FIELDS, isFlagged };
