const mockDocGet = jest.fn();
const mockDocSet = jest.fn();
const mockDoc = jest.fn(() => ({ get: mockDocGet, set: mockDocSet }));
const mockCollection = jest.fn(() => ({ doc: mockDoc }));

jest.mock('firebase-admin', () => {
  const firestore = jest.fn(() => ({ collection: mockCollection }));
  firestore.FieldValue = { serverTimestamp: () => 'timestamp' };
  return { firestore };
});

const { settingsId, getSettings, updateSettings } = require('../lib/settings');

describe('settings', () => {
  beforeEach(() => jest.clearAllMocks());

  it('settingsId keeps only letters and digits', () => {
    expect(settingsId('+1 (416) 555-1234')).toBe('14165551234');
    expect(settingsId('')).toBe('unknown');
    expect(settingsId(undefined)).toBe('unknown');
  });

  it('getSettings returns the defaults when nothing is saved', async () => {
    mockDocGet.mockResolvedValue({ exists: false });
    await expect(getSettings('+14165551234')).resolves.toEqual({ monthlyDigestEnabled: true });
    expect(mockCollection).toHaveBeenCalledWith('settings');
    expect(mockDoc).toHaveBeenCalledWith('14165551234');
  });

  it('getSettings lays saved values over the defaults', async () => {
    mockDocGet.mockResolvedValue({ exists: true, data: () => ({ monthlyDigestEnabled: false, from: '+14165551234' }) });
    await expect(getSettings('+14165551234')).resolves.toEqual({ monthlyDigestEnabled: false, from: '+14165551234' });
  });

  it('updateSettings merges the setting with the sender and a timestamp', async () => {
    await expect(updateSettings('+14165551234', { monthlyDigestEnabled: false, other: 'ignored' }))
      .resolves.toEqual({ monthlyDigestEnabled: false });
    expect(mockDoc).toHaveBeenCalledWith('14165551234');
    expect(mockDocSet).toHaveBeenCalledWith(
      { monthlyDigestEnabled: false, from: '+14165551234', updatedAt: 'timestamp' },
      { merge: true },
    );
  });

  it('updateSettings refuses anything but a boolean, without saving', async () => {
    for (const patch of [{}, null, { monthlyDigestEnabled: 'no' }, { monthlyDigestEnabled: 0 }]) {
      await expect(updateSettings('+14165551234', patch)).rejects.toMatchObject({ code: 'invalid-argument' });
    }
    expect(mockDocSet).not.toHaveBeenCalled();
  });
});
