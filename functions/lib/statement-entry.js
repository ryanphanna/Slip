// A Slip entry saved from a bank or card statement line with no receipt
// behind it (CIV-1186): scripts/upload-statements.js saves them through
// importReceipt with this token id and source client. Matched receipts carry
// a `statement` field too, but are real receipts.
const STATEMENT_TOKEN_ID = 'statement-upload';

function isStatementEntry(doc) {
  return doc?.importSource?.tokenId === STATEMENT_TOKEN_ID || doc?.importSource?.client === 'statement';
}

module.exports = { STATEMENT_TOKEN_ID, isStatementEntry };
