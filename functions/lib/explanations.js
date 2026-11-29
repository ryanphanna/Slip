// "Explain this charge" notes on flagged receipts (CIV-1186, RYN-868). The
// web app saves each note with the marks it answers, so whoever acts on it
// later (scripts/explanations.js lists them) sees what the note was about
// even after the marks change. Nothing here clears a mark: acting on a note
// needs judgment, and clearing a statement mark early would let the next
// statement import add that charge again.
const { CHECK_FIELDS, isFlagged } = require('./check-fields');

// The marks set on a receipt, as plain lines, with the card charge for a
// statement mark.
function explanationMarks(receipt) {
  return CHECK_FIELDS.filter((field) => receipt[field] && field !== 'possibleDuplicateOf').map((field) => {
    if (field === 'possibleDuplicate') return `possibleDuplicate of ${receipt.possibleDuplicateOf || '?'}`;
    if (field === 'checkNote') return `checkNote: ${receipt.checkNote}`;
    if (field === 'statementReview') {
      const { reason, charge } = receipt.statementReview;
      const c = charge ? ` (charge ${charge.date} ${charge.amount} ${charge.description} on ${charge.account})` : '';
      return `statementReview: ${reason || ''}${c}`;
    }
    return field;
  });
}

// The note to save for `text` on `receipt`, or null when there is no text.
function explanationNote(receipt, text, at) {
  if (!text) return null;
  return { text, at, marks: explanationMarks(receipt) };
}

// Flagged receipts with a note, oldest date first.
function explainedReceipts(receipts) {
  return receipts.filter((r) => isFlagged(r) && r.explanation?.text)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

module.exports = { explanationMarks, explanationNote, explainedReceipts };
