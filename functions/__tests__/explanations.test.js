const { explanationMarks, explanationNote, explainedReceipts } = require('../lib/explanations');

describe('explanations (RYN-868)', () => {
  const charge = { account: 'Amex', date: '2026-06-21', amount: 51.13, description: 'LAMAISONSIMONS' };

  it('lists each mark as a plain line, with the duplicate and the card charge', () => {
    const receipt = {
      possibleDuplicate: true, possibleDuplicateOf: 'r0', totalsNeedCheck: true, checkNote: 'discount',
      itemsNeedCheck: false, statementReview: { reason: 'Other store name', charge },
    };
    expect(explanationMarks(receipt)).toEqual([
      'possibleDuplicate of r0', 'totalsNeedCheck',
      'statementReview: Other store name (charge 2026-06-21 51.13 LAMAISONSIMONS on Amex)', 'checkNote: discount',
    ]);
    expect(explanationMarks({ possibleDuplicate: true, statementReview: {} })).toEqual(['possibleDuplicate of ?', 'statementReview: ']);
    expect(explanationMarks({})).toEqual([]);
  });

  it('makes a note with its marks, or none without text', () => {
    expect(explanationNote({ dateNeedsCheck: true }, 'right date', 5)).toEqual({ text: 'right date', at: 5, marks: ['dateNeedsCheck'] });
    expect(explanationNote({ dateNeedsCheck: true }, null, 5)).toBeNull();
    expect(explanationNote({ dateNeedsCheck: true }, '', 5)).toBeNull();
  });

  it('finds flagged receipts with a note, oldest first', () => {
    const list = [
      { id: 'late', date: '2026-05-02', dateNeedsCheck: true, explanation: { text: 'ok' } },
      { id: 'early', date: '2026-01-02', statementReview: { charge }, explanation: { text: 'rent' } },
      { id: 'noNote', date: '2026-02-02', dateNeedsCheck: true },
      { id: 'cleared', date: '2026-03-02', explanation: { text: 'fine' } },
      { id: 'blank', date: '2026-03-02', dateNeedsCheck: true, explanation: { text: '' } },
    ];
    expect(explainedReceipts(list).map((r) => r.id)).toEqual(['early', 'late']);
  });
});
