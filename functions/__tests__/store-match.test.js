const { storeWords, shareWord, sameStore, statementWords, receiptWords, sharesStatementWord } = require('../lib/store-match');

describe('store-match', () => {
  it('storeWords keeps identifying words, drops stop words, accents and punctuation', () => {
    expect([...storeWords('Wingstop Canada')]).toEqual(['wingstop']);
    expect([...storeWords('Café Dépôt #12')]).toEqual(['depot']);
    expect([...storeWords("Tim Horton's 1234")]).toEqual(['tim', 'horton', '1234']);
  });

  it('sameStore needs an exact shared word', () => {
    expect(sameStore('Ferries to Toronto Island Park', 'Toronto Island Ferry')).toBe(true);
    expect(sameStore('Loblaws', 'Loblaw')).toBe(false);
    expect(sameStore('', 'Loblaws')).toBe(false);
  });

  it('statement words also leave out places, numbers and joined apostrophes', () => {
    expect([...statementWords("Tim Horton's #1234 Toronto ON")]).toEqual(['tim', 'hortons']);
    expect([...statementWords('Toronto Island Ferry')]).toEqual(['island', 'ferry']);
  });

  it('receiptWords adds the names statements use for a store', () => {
    expect(receiptWords('Amazon.ca').has('amzn')).toBe(true);
    expect(receiptWords('Shoppers Drug Mart').has('sdm')).toBe(true);
    expect(receiptWords('Metro').has('amzn')).toBe(false);
  });

  it('sharesStatementWord also matches a 4+ letter prefix; shareWord does not by default', () => {
    expect(sharesStatementWord(new Set(['loblaws']), new Set(['loblaw']))).toBe(true);
    expect(sharesStatementWord(new Set(['abc']), new Set(['abcd']))).toBe(false);
    expect(shareWord(new Set(['loblaws']), new Set(['loblaw']))).toBe(false);
  });
});
