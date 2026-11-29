const { merchantKey } = require('../lib/merchant-key');

describe('merchantKey', () => {
  it('trims and lower-cases a merchant name', () => {
    expect(merchantKey('  Costco Wholesale ')).toBe('costco wholesale');
    expect(merchantKey('TARGET')).toBe('target');
  });

  it('is null when there is no name', () => {
    expect(merchantKey(null)).toBeNull();
    expect(merchantKey(undefined)).toBeNull();
    expect(merchantKey('')).toBeNull();
  });

  it('keys a non-string filter value as text', () => {
    expect(merchantKey(7)).toBe('7');
  });
});
