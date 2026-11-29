const { isAllowed } = require('../lib/allowlist');

describe('isAllowed', () => {
  const originalAllowedPhones = process.env.ALLOWED_PHONES;

  afterEach(() => {
    if (originalAllowedPhones === undefined) {
      delete process.env.ALLOWED_PHONES;
      return;
    }
    process.env.ALLOWED_PHONES = originalAllowedPhones;
  });

  it('fails closed when ALLOWED_PHONES is missing', () => {
    delete process.env.ALLOWED_PHONES;
    expect(isAllowed('+14165551234')).toBe(false);
  });

  it('allows only exact listed phones', () => {
    process.env.ALLOWED_PHONES = '+14165551234,+14165559876';
    expect(isAllowed('+14165551234')).toBe(true);
    expect(isAllowed('+14165550000')).toBe(false);
  });
});

describe('allowed phone helpers', () => {
  const { allowedPhones, ownerPhone, parsePhones } = require('../lib/allowlist');
  const originalAllowedPhones = process.env.ALLOWED_PHONES;

  afterEach(() => {
    if (originalAllowedPhones === undefined) delete process.env.ALLOWED_PHONES;
    else process.env.ALLOWED_PHONES = originalAllowedPhones;
  });

  it('parsePhones trims and drops empty entries', () => {
    expect(parsePhones(' +14165551234 , ,+14165559876,')).toEqual(['+14165551234', '+14165559876']);
    expect(parsePhones('')).toEqual([]);
    expect(parsePhones(undefined)).toEqual([]);
  });

  it('allowedPhones lists every number in order', () => {
    process.env.ALLOWED_PHONES = '+14165551234, +14165559876';
    expect(allowedPhones()).toEqual(['+14165551234', '+14165559876']);
  });

  it('ownerPhone is the first number', () => {
    process.env.ALLOWED_PHONES = '+14165559876,+14165551234';
    expect(ownerPhone()).toBe('+14165559876');
  });

  it('returns nothing when ALLOWED_PHONES is unset', () => {
    delete process.env.ALLOWED_PHONES;
    expect(allowedPhones()).toEqual([]);
    expect(ownerPhone()).toBeNull();
  });
});
