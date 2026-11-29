const mockGet = jest.fn();
const mockGetUserByPhoneNumber = jest.fn();
jest.mock('firebase-admin', () => ({
  initializeApp: jest.fn(),
  firestore: jest.fn(() => ({
    collection: jest.fn(() => ({
      where: jest.fn(() => ({
        limit: jest.fn(() => ({
          get: mockGet,
        })),
      })),
    })),
  })),
  auth: jest.fn(() => ({ getUserByPhoneNumber: mockGetUserByPhoneNumber })),
}));

jest.mock('../lib/admin', () => ({
  initializeAdminApp: jest.fn(),
}));

jest.mock('../lib/twilio', () => ({
  fetchMedia: jest.fn(),
}));

jest.mock('../lib/receipt-pipeline', () => ({
  readPhotoReceipt: jest.fn(),
}));

jest.mock('../lib/store', () => ({
  saveReceipt: jest.fn(),
}));

jest.mock('../lib/image-store', () => ({
  saveImages: jest.fn(),
}));

const { fetchMedia } = require('../lib/twilio');
const { readPhotoReceipt } = require('../lib/receipt-pipeline');
const { saveReceipt } = require('../lib/store');
const { saveImages } = require('../lib/image-store');
const {
  processMessage,
  parseArgs,
  shouldConsiderMessage,
  buildSummaryLine,
} = require('../scripts/replay');

describe('replay helpers', () => {
  it('parses replay flags', () => {
    const args = parseArgs(['--limit', '25', '--since', '2026-05-01', '--from', '+1, +2', '--notify']);

    expect(args).toEqual({
      limit: 25,
      since: '2026-05-01',
      from: ['+1', '+2'],
      notify: true,
    });
  });

  it('filters inbound media messages by sender and date', () => {
    const message = {
      direction: 'inbound',
      from: '+14165551234',
      numMedia: '2',
      dateCreated: '2026-06-01T00:00:00.000Z',
    };

    expect(shouldConsiderMessage(message, ['+14165551234'], Date.parse('2026-05-01T00:00:00.000Z'))).toBe(true);
    expect(shouldConsiderMessage(message, ['+14165550000'], Date.parse('2026-05-01T00:00:00.000Z'))).toBe(false);
    expect(shouldConsiderMessage({ ...message, numMedia: '0' }, ['+14165551234'], Date.parse('2026-05-01T00:00:00.000Z'))).toBe(false);
  });

  it('builds a concise summary line', () => {
    expect(buildSummaryLine({ merchant: 'Target', total: 19.99, category: 'Grocery' }))
      .toBe('Target — $19.99 (Grocery)');
  });
});

describe('replay processMessage', () => {
  const RECEIPT = { merchant: 'Costco', total: 23.5, category: 'Grocery', date: '2026-05-01' };
  const msg = { sid: 'SM1', from: '+14165551234', to: '+15550000000', dateCreated: '2026-05-02T12:00:00.000Z' };
  const client = {
    messages: Object.assign(jest.fn(() => ({ media: { list: async () => [{ uri: '/2010-04-01/Media/ME1.json' }] } })), { create: jest.fn() }),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGet.mockResolvedValue({ empty: true });
    fetchMedia.mockResolvedValue({ headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => Buffer.from('img') });
    saveImages.mockResolvedValue(['receipts-temporary/SM1/0.jpg']);
  });

  it('reads through the shared pipeline and saves with check marks and the owner account', async () => {
    readPhotoReceipt.mockResolvedValue({ receipt: RECEIPT, duplicateId: null, flags: { dateNeedsCheck: true } });
    mockGetUserByPhoneNumber.mockResolvedValue({ uid: 'uid-1' });

    const result = await processMessage(client, msg, { notify: false });

    expect(result.status).toBe('processed');
    expect(readPhotoReceipt).toHaveBeenCalledWith(
      [{ base64: Buffer.from('img').toString('base64'), mimeType: 'image/jpeg' }],
      msg.from,
      { messageSid: 'SM1', receivedAt: new Date(msg.dateCreated) },
    );
    expect(saveImages).toHaveBeenCalledWith(expect.any(Array), 'SM1', RECEIPT, { flagged: false });
    expect(saveReceipt).toHaveBeenCalledWith(RECEIPT, msg.from, 'SM1', ['receipts-temporary/SM1/0.jpg'], { dateNeedsCheck: true, ownerUid: 'uid-1' });
  });

  it('saves without an owner when the phone has no account', async () => {
    readPhotoReceipt.mockResolvedValue({ receipt: RECEIPT, duplicateId: null, flags: {} });
    mockGetUserByPhoneNumber.mockRejectedValue(new Error('auth/user-not-found'));

    await processMessage(client, { ...msg, from: '+14165559999' }, { notify: false });

    expect(saveReceipt).toHaveBeenCalledWith(RECEIPT, '+14165559999', 'SM1', expect.any(Array), {});
  });

  it('skips a duplicate without saving', async () => {
    readPhotoReceipt.mockResolvedValue({ receipt: RECEIPT, duplicateId: 'old-1' });

    await expect(processMessage(client, msg, { notify: false })).resolves.toEqual({ status: 'skipped', reason: 'duplicate', duplicateId: 'old-1' });
    expect(saveReceipt).not.toHaveBeenCalled();
  });
});
