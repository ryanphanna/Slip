const { createFakeFirestore } = require('../test-helpers/fake-firestore');
const { backfill } = require('../scripts/backfill-owner-uid');

const PHONE = '+14165551234';
const OTHER = '+14165559999';

function setup() {
  const fake = createFakeFirestore();
  fake.db.collection('receipts');
  return { fake, seed: (id, data) => fake.store.receipts.set(id, data) };
}

const authWith = (byPhone) => ({
  getUserByPhoneNumber: jest.fn(async (phone) => {
    if (byPhone[phone]) return { uid: byPhone[phone] };
    const error = new Error('no user');
    error.code = 'auth/user-not-found';
    throw error;
  }),
});

describe('backfill-owner-uid (RYN-890)', () => {
  it('dry run counts receipts without an owner and writes nothing', async () => {
    const { fake, seed } = setup();
    seed('a', { from: PHONE, total: 1 });
    seed('b', { from: PHONE, total: 2, ownerUid: 'uid-1' });
    seed('c', { from: OTHER, total: 3 });
    const summary = await backfill({ db: fake.db, auth: authWith({ [PHONE]: 'uid-1' }), log: () => {} });
    expect(summary).toEqual({ scanned: 3, missing: 2, updated: 0, noAccount: 1 });
    expect(fake.store.receipts.get('a')).not.toHaveProperty('ownerUid');
  });

  it('--save sets ownerUid only where it is missing and the phone has an account', async () => {
    const { fake, seed } = setup();
    seed('a', { from: PHONE, total: 1 });
    seed('b', { from: PHONE, total: 2, ownerUid: 'uid-kept' });
    seed('c', { from: OTHER, total: 3 });
    const auth = authWith({ [PHONE]: 'uid-1' });
    const summary = await backfill({ db: fake.db, auth, save: true, log: () => {} });
    expect(summary.updated).toBe(1);
    expect(fake.store.receipts.get('a')).toMatchObject({ total: 1, ownerUid: 'uid-1' });
    expect(fake.store.receipts.get('b').ownerUid).toBe('uid-kept');
    expect(fake.store.receipts.get('c')).not.toHaveProperty('ownerUid');
    expect(auth.getUserByPhoneNumber).toHaveBeenCalledTimes(2);
  });

  it('--phone limits it to one number', async () => {
    const { fake, seed } = setup();
    seed('a', { from: PHONE, total: 1 });
    seed('c', { from: OTHER, total: 3 });
    const auth = authWith({ [PHONE]: 'u', [OTHER]: 'v' });
    const summary = await backfill({ db: fake.db, auth, phone: OTHER, save: true, log: () => {} });
    expect(summary).toMatchObject({ missing: 1, updated: 1 });
    expect(fake.store.receipts.get('a')).not.toHaveProperty('ownerUid');
  });

  it('stops on a lookup error other than no account', async () => {
    const { fake, seed } = setup();
    seed('a', { from: PHONE, total: 1 });
    const auth = { getUserByPhoneNumber: jest.fn(async () => { throw new Error('quota'); }) };
    await expect(backfill({ db: fake.db, auth, save: true, log: () => {} })).rejects.toThrow('quota');
    expect(fake.store.receipts.get('a')).not.toHaveProperty('ownerUid');
  });
});
