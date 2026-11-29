const { checkFlags, correctMisreadYear, flagNotes, discountNotItemized, DISCOUNT_NOTE, isFlagged } = require('../lib/receipt-checks');

const when = new Date('2026-10-20T12:00:00');

describe('discountNotItemized', () => {
  it('is true when items are before a discount but subtotal + tax is the total', () => {
    expect(discountNotItemized({ items: [{ price: 4.49 }], subtotal: 2, tax: 0.1, total: 2.1 })).toBe(true);
  });

  it('is false when the total itself is off', () => {
    expect(discountNotItemized({ items: [{ price: 4.49 }], subtotal: 2, tax: 0.1, total: 3 })).toBe(false);
  });

  it('is false when items add up to less than the subtotal', () => {
    expect(discountNotItemized({ items: [{ price: 1 }], subtotal: 2, tax: 0.1, total: 2.1 })).toBe(false);
  });
});

describe('checkFlags', () => {
  it('marks a hidden discount with a note saying the total is right', () => {
    const flags = checkFlags({ date: '2026-10-20', items: [{ price: 4.49 }], subtotal: 2, tax: 0.1, total: 2.1 }, { receivedAt: when });
    expect(flags).toEqual({ totalsNeedCheck: true, checkNote: DISCOUNT_NOTE });
    expect(isFlagged(flags)).toBe(true);
  });

  it('gives no note when the amounts are simply wrong', () => {
    const flags = checkFlags({ date: '2026-10-20', items: [{ price: 2 }], subtotal: 2, tax: 0.1, total: 5 }, { receivedAt: when });
    expect(flags).toEqual({ totalsNeedCheck: true });
  });
});

describe('correctMisreadYear (RYN-73)', () => {
  it('returns the corrected receipt with marks that keep it flagged', () => {
    const fixed = correctMisreadYear({ merchant: 'Indigo', date: '2024-10-18' }, when);
    expect(fixed).toEqual({
      receipt: { merchant: 'Indigo', date: '2026-10-18' },
      flags: { dateNeedsCheck: true, dateCorrectedFrom: '2024-10-18' },
    });
    expect(correctMisreadYear({ date: '2026-10-18' }, when)).toBeNull();
  });

  it('says what was read in the text reply', () => {
    expect(flagNotes({ date: '2026-10-18' }, { dateNeedsCheck: true, dateCorrectedFrom: '2024-10-18' }))
      .toEqual(['Check the date: read as 2024-10-18, saved as 2026-10-18.']);
    expect(flagNotes({ date: '2019-08-26' }, { dateNeedsCheck: true }))
      .toEqual(['Check the date: 2019-08-26 looks wrong.']);
  });
});
