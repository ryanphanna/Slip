const { createFakeFirestore } = require('../test-helpers/fake-firestore');

let fake;
jest.mock('firebase-admin', () => ({ firestore: jest.fn(), auth: jest.fn() }));

const admin = require('firebase-admin');
const { clearOwnerUidCache } = require('../lib/owner-uid');
const { saveReceipt, saveProcessingFailure, findDuplicate, findPossibleDuplicate, isMessageProcessed, checkRateLimit } = require('../lib/store');

beforeEach(() => {
  fake = createFakeFirestore();
  admin.firestore.mockReturnValue(fake.db);
  admin.firestore.FieldValue = fake.db.FieldValue;
  admin.auth.mockReset();
  clearOwnerUidCache();
});

describe('saveReceipt', () => {
  it('normalizes merchantKey and stores expected fields', async () => {
    const id = await saveReceipt({ merchant: 'Metro ', total: 12.5 }, '+1', 'sid-1', ['path/a.jpg']);
    const doc = await fake.db.collection('receipts').doc(id).get();
    expect(doc.data()).toMatchObject({
      merchant: 'Metro ', merchantKey: 'metro', from: '+1', messageSid: 'sid-1', imagePaths: ['path/a.jpg'],
    });
    expect(doc.data().createdAt.toDate()).toBeInstanceOf(Date);
  });

  it('stores a null merchantKey when merchant is missing', async () => {
    const id = await saveReceipt({ total: 5 }, '+1', null);
    const doc = await fake.db.collection('receipts').doc(id).get();
    expect(doc.data().merchantKey).toBeNull();
    expect(doc.data().messageSid).toBeNull();
  });
});

describe('saveReceipt owner account (RYN-890)', () => {
  const PHONE = '+14165551234';
  const users = (byPhone) => {
    const getUserByPhoneNumber = jest.fn(async (phone) => {
      if (!byPhone[phone]) throw new Error('auth/user-not-found');
      return { uid: byPhone[phone] };
    });
    admin.auth.mockReturnValue({ getUserByPhoneNumber });
    return getUserByPhoneNumber;
  };
  const saved = async (id) => (await fake.db.collection('receipts').doc(id).get()).data();

  it('saves the phone\'s account as ownerUid, looking it up once', async () => {
    const lookup = users({ [PHONE]: 'uid-1' });
    const first = await saveReceipt({ total: 1 }, PHONE, 'sid-a');
    const second = await saveReceipt({ total: 2 }, PHONE, 'sid-b');
    expect((await saved(first)).ownerUid).toBe('uid-1');
    expect((await saved(second)).ownerUid).toBe('uid-1');
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('leaves ownerUid off when the phone has no account, and looks again next time', async () => {
    const lookup = users({});
    const id = await saveReceipt({ total: 1 }, PHONE, 'sid-a');
    expect(await saved(id)).not.toHaveProperty('ownerUid');
    users({ [PHONE]: 'uid-late' });
    const later = await saveReceipt({ total: 1 }, PHONE, 'sid-b');
    expect((await saved(later)).ownerUid).toBe('uid-late');
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('still saves when the account lookup throws outright', async () => {
    admin.auth.mockImplementation(() => { throw new Error('no auth'); });
    const id = await saveReceipt({ total: 1 }, PHONE, 'sid-a');
    expect(await saved(id)).not.toHaveProperty('ownerUid');
  });

  it('keeps an ownerUid the caller already knows without a lookup', async () => {
    const lookup = users({ [PHONE]: 'uid-1' });
    const id = await saveReceipt({ total: 1 }, PHONE, 'sid-a', [], { ownerUid: 'uid-signed-in' });
    expect((await saved(id)).ownerUid).toBe('uid-signed-in');
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('saveProcessingFailure', () => {
  it('keys the failure doc by messageSid when provided', async () => {
    const id = await saveProcessingFailure({ from: '+1', messageSid: 'sid-9', error: 'boom' });
    expect(id).toBe('sid-9');
    const doc = await fake.db.collection('processing_failures').doc('sid-9').get();
    expect(doc.data()).toMatchObject({ from: '+1', status: 'failed', error: 'boom' });
  });

  it('auto-generates an id when there is no messageSid', async () => {
    const id = await saveProcessingFailure({ from: '+1', error: 'boom' });
    const doc = await fake.db.collection('processing_failures').doc(id).get();
    expect(doc.exists).toBe(true);
    expect(doc.data().error).toBe('boom');
  });

  it('defaults the error message when none is given', async () => {
    const id = await saveProcessingFailure({ from: '+1', messageSid: 'sid-2' });
    const doc = await fake.db.collection('processing_failures').doc(id).get();
    expect(doc.data().error).toBe('Unknown receipt processing error');
  });
});

describe('isMessageProcessed', () => {
  it('returns false for an empty/missing messageSid without querying', async () => {
    expect(await isMessageProcessed(null)).toBe(false);
    expect(await isMessageProcessed('')).toBe(false);
  });

  it('returns true once a receipt with that messageSid exists', async () => {
    await saveReceipt({ merchant: 'Metro', total: 1 }, '+1', 'sid-5');
    expect(await isMessageProcessed('sid-5')).toBe(true);
    expect(await isMessageProcessed('sid-unknown')).toBe(false);
  });
});

describe('findDuplicate', () => {
  it('returns null when merchant or total is missing', async () => {
    expect(await findDuplicate({ merchant: null, total: 5 }, '+1')).toBeNull();
    expect(await findDuplicate({ merchant: 'Metro', total: null }, '+1')).toBeNull();
  });

  it('catches a rapid re-send within the duplicate window', async () => {
    const id = await saveReceipt({ merchant: 'Metro', total: 12.5 }, '+1', 'sid-1');
    const found = await findDuplicate({ merchant: 'Metro', total: 12.5 }, '+1');
    expect(found).toBe(id);
  });

  it('does not flag the same merchant/total for a different sender', async () => {
    await saveReceipt({ merchant: 'Metro', total: 12.5 }, '+1', 'sid-1');
    expect(await findDuplicate({ merchant: 'Metro', total: 12.5 }, '+2')).toBeNull();
  });

  const seedOld = (id, extra = {}) => {
    const map = fake.store.receipts || (fake.store.receipts = new Map());
    map.set(id, {
      merchant: 'Metro', merchantKey: 'metro', total: 12.5, date: '2025-01-01', from: '+1',
      createdAt: { toDate: () => new Date('2020-01-01'), toMillis: () => 0 }, ...extra,
    });
  };

  it('no longer drops a same merchant/total/date receipt saved outside the window (legit repeats)', async () => {
    seedOld('old-1');
    expect(await findDuplicate({ merchant: 'Metro', total: 12.5, date: '2025-01-01' }, '+1')).toBeNull();
  });

  it('treats the same messageSid as a duplicate regardless of age or content', async () => {
    seedOld('old-1', { messageSid: 'SM-same' });
    expect(await findDuplicate({ merchant: 'Other', total: 1 }, '+1', { messageSid: 'SM-same' })).toBe('old-1');
    expect(await findDuplicate({ merchant: 'Other', total: 1 }, '+2', { messageSid: 'SM-same' })).toBeNull();
    expect(await findDuplicate({ merchant: 'Other', total: 1 }, '+1', { messageSid: 'SM-other' })).toBeNull();
  });

  it('returns null when nothing matches', async () => {
    expect(await findDuplicate({ merchant: 'Costco', total: 99 }, '+1')).toBeNull();
  });
});

describe('findPossibleDuplicate', () => {
  const seedOld = (id, extra = {}) => {
    const map = fake.store.receipts || (fake.store.receipts = new Map());
    map.set(id, {
      merchant: 'Metro', merchantKey: 'metro', total: 12.5, date: '2025-01-01', from: '+1',
      createdAt: { toDate: () => new Date('2020-01-01'), toMillis: () => 0 }, ...extra,
    });
  };

  it('finds an earlier receipt with the same merchant, total and date', async () => {
    seedOld('old-1');
    expect(await findPossibleDuplicate({ merchant: 'METRO', total: 12.5, date: '2025-01-01' }, '+1')).toBe('old-1');
  });

  it('ignores a different date, total, merchant or sender', async () => {
    seedOld('old-1');
    expect(await findPossibleDuplicate({ merchant: 'Metro', total: 12.5, date: '2025-01-02' }, '+1')).toBeNull();
    expect(await findPossibleDuplicate({ merchant: 'Metro', total: 13, date: '2025-01-01' }, '+1')).toBeNull();
    expect(await findPossibleDuplicate({ merchant: 'Costco', total: 12.5, date: '2025-01-01' }, '+1')).toBeNull();
    expect(await findPossibleDuplicate({ merchant: 'Metro', total: 12.5, date: '2025-01-01' }, '+2')).toBeNull();
  });

  it('needs merchant, total and date to say anything', async () => {
    seedOld('old-1');
    expect(await findPossibleDuplicate({ merchant: 'Metro', total: 12.5 }, '+1')).toBeNull();
    expect(await findPossibleDuplicate({ merchant: null, total: 12.5, date: '2025-01-01' }, '+1')).toBeNull();
    expect(await findPossibleDuplicate({ merchant: 'Metro', total: null, date: '2025-01-01' }, '+1')).toBeNull();
  });
});

describe('checkRateLimit', () => {
  function seedReceipt(from, createdAtDate, extra = {}) {
    const map = fake.store.receipts || (fake.store.receipts = new Map());
    map.set(`r-${map.size}`, { from, createdAt: { toDate: () => createdAtDate, toMillis: () => createdAtDate.getTime() }, ...extra });
  }

  it('allows a sender under both limits', async () => {
    seedReceipt('+1', new Date());
    expect(await checkRateLimit('+1')).toEqual({ exceeded: false });
  });

  it('flags hourly limit before daily limit when only recent receipts exist', async () => {
    for (let i = 0; i < 25; i++) seedReceipt('+1', new Date());
    expect(await checkRateLimit('+1')).toEqual({ exceeded: true, reason: 'hourly' });
  });

  it('flags the daily limit once total receipts in 24h exceed it, even if older than an hour', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    for (let i = 0; i < 100; i++) seedReceipt('+1', twoHoursAgo);
    expect(await checkRateLimit('+1')).toEqual({ exceeded: true, reason: 'daily' });
  });

  it('does not count statement entries or AI-assistant imports', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    for (let i = 0; i < 150; i++) seedReceipt('+1', twoHoursAgo, { importSource: { tokenId: 'statement-upload', client: 'statement' } });
    for (let i = 0; i < 30; i++) seedReceipt('+1', new Date(), { importSource: { tokenId: 'tok-1', client: 'claude' } });
    for (let i = 0; i < 5; i++) seedReceipt('+1', new Date());
    expect(await checkRateLimit('+1')).toEqual({ exceeded: false });
  });

  it('still counts texted receipts alongside statement entries', async () => {
    for (let i = 0; i < 50; i++) seedReceipt('+1', new Date(), { importSource: { tokenId: 'statement-upload', client: 'statement' } });
    for (let i = 0; i < 25; i++) seedReceipt('+1', new Date(), { source: 'sms' });
    expect(await checkRateLimit('+1')).toEqual({ exceeded: true, reason: 'hourly' });
  });
});
