const { createFakeFirestore } = require('../test-helpers/fake-firestore');

jest.mock('firebase-admin', () => ({ firestore: jest.fn() }));

const admin = require('firebase-admin');
const { requireAuth, loadOwnedDoc } = require('../lib/web-auth');

process.env.ALLOWED_PHONES = '+14165551234';
const ME = '+14165551234';

let fake;
beforeEach(() => {
  fake = createFakeFirestore();
  admin.firestore.mockReturnValue(fake.db);
});

const seed = (collection, id, data) => {
  (fake.store[collection] || (fake.store[collection] = new Map())).set(id, data);
};

describe('requireAuth', () => {
  it('returns the uid and phone of an allowlisted caller', () => {
    expect(requireAuth({ auth: { uid: 'u1', token: { phone_number: ME } } })).toEqual({ uid: 'u1', phone: ME });
  });

  it('rejects a caller with no phone, then one not on the list', () => {
    expect(() => requireAuth({ auth: { uid: 'u1', token: {} } })).toThrow(expect.objectContaining({ code: 'unauthenticated' }));
    expect(() => requireAuth({ auth: { uid: 'u1', token: { phone_number: '+19995550000' } } }))
      .toThrow(expect.objectContaining({ code: 'permission-denied' }));
  });
});

describe('loadOwnedDoc', () => {
  it('returns the caller\'s document with its ref', async () => {
    seed('receipts', 'r1', { from: ME, merchant: 'Costco' });
    const doc = await loadOwnedDoc('receipts', 'r1', ME);
    expect(doc.data()).toEqual({ from: ME, merchant: 'Costco' });
    expect(doc.ref.id).toBe('r1');
  });

  it('reads someone else\'s document and a missing one the same way', async () => {
    seed('receipts', 'theirs', { from: '+19995550000' });
    await expect(loadOwnedDoc('receipts', 'theirs', ME)).rejects.toMatchObject({ code: 'not-found', message: 'Receipt not found' });
    await expect(loadOwnedDoc('receipts', 'nope', ME)).rejects.toMatchObject({ code: 'not-found', message: 'Receipt not found' });
  });

  it('names the kind of document in the message', async () => {
    seed('items', 'i1', {});
    seed('processing_failures', 'f1', {});
    await expect(loadOwnedDoc('items', 'i1', ME)).rejects.toThrow('Item not found');
    await expect(loadOwnedDoc('processing_failures', 'f1', ME)).rejects.toThrow('Processing failure not found');
    await expect(loadOwnedDoc('receipts', 'x', ME, 'Gone')).rejects.toThrow('Gone');
  });
});
