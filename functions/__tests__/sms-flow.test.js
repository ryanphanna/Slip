// End-to-end tests of the sms handler against the in-memory fake Firestore.
// Only the outside world is mocked (Twilio, Gemini, image storage).
const { createFakeFirestore, makeTimestamp } = require('../test-helpers/fake-firestore');

jest.mock('firebase-functions/v2/https', () => ({
  onRequest: jest.fn((_o, handler) => handler),
  onCall: jest.fn((...args) => args[args.length - 1]),
  HttpsError: class HttpsError extends Error {},
}));
jest.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: jest.fn((_o, h) => h) }));
jest.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: jest.fn((_o, h) => h) }));
jest.mock('firebase-functions/params', () => ({
  defineSecret: jest.fn(() => ({ value: () => '' })),
  defineString: jest.fn((_n, opts) => ({ value: () => (opts && opts.default) || '' })),
}));
jest.mock('firebase-functions/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('firebase-admin', () => ({ initializeApp: jest.fn(), firestore: jest.fn(), storage: jest.fn(), auth: jest.fn() }));
jest.mock('../lib/twilio', () => ({
  validateTwilioSignature: jest.fn(),
  sendSms: jest.fn(),
  fetchMedia: jest.fn(),
}));
jest.mock('../lib/receipt', () => ({ parseReceiptFromBase64: jest.fn(), parseReceiptFromText: jest.fn(), photoReadNothing: (raw) => !raw || (raw.merchant == null && raw.total == null && (!Array.isArray(raw.items) || raw.items.length === 0)), groupReceiptPhotos: jest.fn(async (images) => [images.map((_, i) => i)]) }));
jest.mock('../lib/image-store', () => ({ saveImages: jest.fn(), saveFailedImages: jest.fn() }));

const FROM = '+14165551234';
process.env.ALLOWED_PHONES = FROM;

const admin = require('firebase-admin');
const { validateTwilioSignature, sendSms, fetchMedia } = require('../lib/twilio');
const { parseReceiptFromBase64, parseReceiptFromText, groupReceiptPhotos } = require('../lib/receipt');
const { saveImages, saveFailedImages } = require('../lib/image-store');
const config = require('../lib/config');
const { sms: smsWebhook, processSms } = require('../index');

// What Firestore does in production: each text the webhook saved to
// sms_inbox starts processSms. Not awaited, like the real trigger, so a test
// can look at the webhook's answer before the receipt is read.
let triggered = new Set();
function runInboxTrigger() {
  const inbox = fake.store.sms_inbox || new Map();
  const fresh = [...inbox.keys()].filter((id) => !triggered.has(id));
  fresh.forEach((id) => triggered.add(id));
  return Promise.all(fresh.map(async (id) => {
    const snap = await fake.db.collection('sms_inbox').doc(id).get();
    return processSms({ data: snap, params: { messageId: id } });
  }));
}
async function sms(req, res) {
  await smsWebhook(req, res);
  runInboxTrigger();
}

let fake;
beforeEach(() => {
  fake = createFakeFirestore();
  triggered = new Set();
  admin.firestore.mockReturnValue(fake.db);
  admin.firestore.FieldValue = fake.db.FieldValue;
  admin.firestore.Timestamp = fake.db.Timestamp;
  jest.clearAllMocks();
  validateTwilioSignature.mockReturnValue(true);
  sendSms.mockResolvedValue();
  saveImages.mockResolvedValue([]);
  saveFailedImages.mockResolvedValue(['receipts-failed/SM1/0.jpg']);
});

const GOOD = {
  merchant: 'Costco', date: '2026-10-01', total: 23.5, subtotal: 20.8, tax: 2.7, category: 'Grocery',
  items: [{ name: 'Milk', price: 20.8, quantity: 1 }], currency: 'CAD', type: 'purchase', confidence: 0.95,
};

const parseReceiptText = () => parseReceiptFromText.mockResolvedValue(GOOD);
const receipts = () => [...(fake.store.receipts || new Map()).entries()];
const failures = () => [...(fake.store.processing_failures || new Map()).entries()];
const seed = (collection, id, data) => {
  (fake.store[collection] || (fake.store[collection] = new Map())).set(id, data);
};

function makeRes() {
  return { status: jest.fn().mockReturnThis(), set: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };
}
function makeReq(body = {}, overrides = {}) {
  return { method: 'POST', headers: {}, body: { From: FROM, MessageSid: 'SM1', NumMedia: '0', Body: '', ...body }, ...overrides };
}
// The handler acks Twilio first and keeps working in the background, so wait for the work to land.
async function waitFor(check, label = 'condition') {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const lastSms = () => sendSms.mock.calls.at(-1)?.[1];
const imageResponse = (bytes = 'img') => ({
  headers: { get: (h) => (h === 'content-length' ? String(bytes.length) : null) },
  arrayBuffer: async () => Buffer.from(bytes),
});

describe('request validation', () => {
  it('rejects non-POST with 405', async () => {
    const res = makeRes();
    await sms(makeReq({}, { method: 'GET' }), res);
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it.each([
    ['missing body', { body: undefined }],
  ])('rejects %s with 400', async (_n, over) => {
    const res = makeRes();
    await sms({ method: 'POST', headers: {}, ...over }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('rejects a missing From and a bad NumMedia with 400', async () => {
    let res = makeRes();
    await sms(makeReq({ From: undefined }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    res = makeRes();
    await sms(makeReq({ NumMedia: '-3' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('rejects a bad Twilio signature with 403 and does nothing', async () => {
    validateTwilioSignature.mockReturnValue(false);
    const res = makeRes();
    await sms(makeReq({ Body: 'hello receipt' }), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(sendSms).not.toHaveBeenCalled();
    expect(parseReceiptFromText).not.toHaveBeenCalled();
  });

  it('silently acks an unlisted sender: no reply, no parsing, no data', async () => {
    const res = makeRes();
    await sms(makeReq({ From: '+14165550000', Body: 'Costco 23.50' }), res);
    expect(res.send).toHaveBeenCalledWith('<Response/>');
    expect(sendSms).not.toHaveBeenCalled();
    expect(parseReceiptFromText).not.toHaveBeenCalled();
    expect(receipts()).toHaveLength(0);
  });

  it('acks a repeated MessageSid without reprocessing (idempotency)', async () => {
    seed('receipts', 'old', { from: FROM, messageSid: 'SM1', createdAt: makeTimestamp(new Date()) });
    const res = makeRes();
    await sms(makeReq({ Body: 'Costco 23.50' }), res);
    expect(res.send).toHaveBeenCalledWith('<Response/>');
    expect(parseReceiptFromText).not.toHaveBeenCalled();
    expect(sendSms).not.toHaveBeenCalled();
    expect(receipts()).toHaveLength(1);
  });

  it('enforces the hourly rate limit with a message and no parsing', async () => {
    for (let i = 0; i < config.RATE_LIMIT_PER_HOUR; i++) {
      seed('receipts', `r${i}`, { from: FROM, createdAt: makeTimestamp(new Date()), merchant: `m${i}` });
    }
    const res = makeRes();
    await sms(makeReq({ MessageSid: 'SMnew', Body: 'Costco 23.50' }), res);
    expect(lastSms()).toMatch(/hourly limit/);
    expect(parseReceiptFromText).not.toHaveBeenCalled();
    expect(receipts()).toHaveLength(config.RATE_LIMIT_PER_HOUR);
  });

  it('refuses too many attachments', async () => {
    const res = makeRes();
    await sms(makeReq({ NumMedia: String(config.MAX_MEDIA_ATTACHMENTS + 1) }), res);
    expect(lastSms()).toMatch(/photos at a time/);
    expect(fetchMedia).not.toHaveBeenCalled();
  });
});

describe('receipt texts wait in sms_inbox (RYN-112)', () => {
  it('answers Twilio only after saving the text, and reads nothing itself', async () => {
    parseReceiptFromText.mockResolvedValue(GOOD);
    const res = makeRes();
    await smsWebhook(makeReq({ Body: 'Costco 23.50', From: FROM, Extra: 'not kept' }), res);
    expect(res.send).toHaveBeenCalledWith('<Response/>');
    expect(parseReceiptFromText).not.toHaveBeenCalled();
    expect(fake.store.sms_inbox.get('SM1')).toMatchObject({ from: FROM, messageSid: 'SM1', numMedia: 0, body: { Body: 'Costco 23.50' } });
    expect(fake.store.sms_inbox.get('SM1').body).toEqual({ Body: 'Costco 23.50' });
  });

  it('keeps only the photo fields the reader needs', async () => {
    await smsWebhook(makeReq({ NumMedia: '1', MediaUrl0: 'https://api.twilio.com/media/1', MediaContentType0: 'image/jpeg', MediaUrl1: 'https://x' }), makeRes());
    expect(fake.store.sms_inbox.get('SM1').body).toEqual({ Body: '', MediaUrl0: 'https://api.twilio.com/media/1', MediaContentType0: 'image/jpeg' });
  });

  it('the trigger saves the receipt, replies, and clears the inbox', async () => {
    parseReceiptFromText.mockResolvedValue(GOOD);
    await smsWebhook(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await runInboxTrigger();
    expect(receipts()).toHaveLength(1);
    expect(lastSms()).toContain('Saved: Costco');
    expect(fake.store.sms_inbox.size).toBe(0);
  });

  it('clears the inbox even when the read fails', async () => {
    parseReceiptFromText.mockRejectedValue(new Error('gemini exploded'));
    await smsWebhook(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await runInboxTrigger();
    expect(failures()).toHaveLength(1);
    expect(fake.store.sms_inbox.size).toBe(0);
  });

  it('a repeat of a text still waiting is answered but not saved again', async () => {
    await smsWebhook(makeReq({ Body: 'Costco 23.50' }), makeRes());
    const res = makeRes();
    await smsWebhook(makeReq({ Body: 'Costco 23.50' }), res);
    expect(res.send).toHaveBeenCalledWith('<Response/>');
    expect(fake.store.sms_inbox.size).toBe(1);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('when the text cannot be saved, asks the sender to resend and still answers Twilio', async () => {
    const realCollection = fake.db.collection.bind(fake.db);
    jest.spyOn(fake.db, 'collection').mockImplementation((name) => (name === 'sms_inbox'
      ? { doc: () => ({ create: async () => { throw new Error('firestore down'); } }) }
      : realCollection(name)));
    const res = makeRes();
    await smsWebhook(makeReq({ Body: 'Costco 23.50' }), res);
    expect(res.send).toHaveBeenCalledWith('<Response/>');
    expect(lastSms()).toMatch(/send it again/);
    expect(parseReceiptFromText).not.toHaveBeenCalled();
  });
});

describe('happy path: pasted text', () => {
  it('acks Twilio before parsing finishes, then saves the receipt and replies', async () => {
    let finish;
    parseReceiptFromText.mockImplementation(() => new Promise((resolve) => { finish = () => resolve(GOOD); }));
    const res = makeRes();
    await sms(makeReq({ Body: 'Costco milk 20.80 tax 2.70 total 23.50' }), res);

    expect(res.send).toHaveBeenCalledWith('<Response/>');
    await waitFor(() => finish, 'parse start');
    expect(receipts()).toHaveLength(0);
    finish();
    await waitFor(() => sendSms.mock.calls.length > 0, 'confirmation sms');

    const [[id, doc]] = receipts();
    expect(doc).toMatchObject({ from: FROM, messageSid: 'SM1', merchant: 'Costco', merchantKey: 'costco', total: 23.5, category: 'Grocery', currency: 'CAD' });
    expect(id).toBeTruthy();
    expect(lastSms()).toContain('Saved: Costco — $23.50 (Grocery, 1 item)');
  });

  it('the first receipt gets the onboarding tip and uses the Pro model flag', async () => {
    parseReceiptFromText.mockResolvedValue(GOOD);
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(parseReceiptFromText).toHaveBeenCalledWith('Costco 23.50', true);
    expect(lastSms()).toContain('Tip: Send TOTAL');
  });

  it('a later receipt does not get the first-receipt tip', async () => {
    seed('receipts', 'prev', { from: FROM, messageSid: 'SM0', createdAt: makeTimestamp(new Date(Date.now() - 1000)), merchant: 'Other', total: 1 });
    parseReceiptFromText.mockResolvedValue(GOOD);
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(parseReceiptFromText).toHaveBeenCalledWith('Costco 23.50', false);
    expect(lastSms()).not.toContain('Tip: Send TOTAL');
  });

  it('flags a low-confidence save, a missing date, and a refund', async () => {
    seed('receipts', 'prev', { from: FROM, createdAt: makeTimestamp(new Date()), merchant: 'x', total: 1 });
    parseReceiptFromText.mockResolvedValue({ ...GOOD, confidence: 0.5, date: null, type: 'refund' });
    await sms(makeReq({ Body: 'Costco refund' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toContain('⚠️ Saved Refund: Costco');
    expect(lastSms()).toContain("Couldn't find a date");
    expect(lastSms()).not.toContain('Check the date');
    const saved = receipts().find(([id]) => id !== 'prev')[1];
    expect(saved.total).toBe(-23.5);
    expect(saved.dateNeedsCheck).toBe(true);
  });

  it('does not flag a pasted text with no items', async () => {
    seed('receipts', 'prev', { from: FROM, createdAt: makeTimestamp(new Date()), merchant: 'x', total: 1 });
    parseReceiptFromText.mockResolvedValue({ ...GOOD, items: [], subtotal: null });
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(receipts().find(([id]) => id !== 'prev')[1].itemsNeedCheck).toBeUndefined();
    expect(lastSms()).not.toContain('Check the items');
  });

  it('a text receipt with no currency is saved as CAD without a currency flag (SMS path unchanged)', async () => {
    seed('receipts', 'prev', { from: FROM, createdAt: makeTimestamp(new Date()), merchant: 'x', total: 1 });
    const { currency, ...noCurrency } = GOOD;
    parseReceiptFromText.mockResolvedValue(noCurrency);
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    const saved = receipts().find(([id]) => id !== 'prev')[1];
    expect(saved.currency).toBe('CAD');
    expect(saved.currencyNeedsCheck).toBeUndefined();
  });

  it('appends budget status when a budget exists for the category', async () => {
    seed('receipts', 'prev', { from: FROM, createdAt: makeTimestamp(new Date()), merchant: 'x', total: 1 });
    seed('budgets', `${FROM.replace(/\D/g, '')}_grocery`, { from: FROM, category: 'Grocery', limit: 100 });
    // Budget status only counts this month's receipts, so date the receipt today.
    parseReceiptFromText.mockResolvedValue({ ...GOOD, date: require('../lib/query').dateKey(new Date()) });
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toContain('Budget: $23.50/$100.00 spent');
  });

  it('drops an immediate resend (same merchant and total within the window) and says so', async () => {
    seed('receipts', 'orig', { from: FROM, merchant: 'Costco', merchantKey: 'costco', total: 23.5, date: '2026-10-01', createdAt: makeTimestamp(new Date(Date.now() - 60 * 1000)) });
    parseReceiptText();
    await sms(makeReq({ MessageSid: 'SMresend', Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toBe('Duplicate: Costco — $23.50 was already logged.');
    expect(receipts()).toHaveLength(1);
  });

  it('saves a same merchant/total/date receipt from earlier in the day and flags it', async () => {
    seed('receipts', 'orig', { from: FROM, merchant: 'Costco', merchantKey: 'costco', total: 23.5, date: '2026-10-01', createdAt: makeTimestamp(new Date(Date.now() - 3 * 60 * 60 * 1000)) });
    parseReceiptText();
    await sms(makeReq({ MessageSid: 'SMlater', Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(receipts()).toHaveLength(2);
    const saved = receipts().find(([id]) => id !== 'orig')[1];
    expect(saved).toMatchObject({ merchant: 'Costco', total: 23.5, messageSid: 'SMlater', possibleDuplicate: true, possibleDuplicateOf: 'orig' });
    expect(lastSms()).toContain('Saved: Costco — $23.50 (Grocery, 1 item)\nPossible duplicate of an earlier receipt.');
    expect(fake.store.receipts.get('orig').possibleDuplicate).toBeUndefined();
  });

  it('does not flag a receipt with a different total or date, or no match at all', async () => {
    seed('receipts', 'orig', { from: FROM, merchant: 'Costco', merchantKey: 'costco', total: 23.5, date: '2026-10-01', createdAt: makeTimestamp(new Date(Date.now() - 3 * 60 * 60 * 1000)) });
    parseReceiptFromText.mockResolvedValueOnce({ ...GOOD, total: 30 });
    await sms(makeReq({ MessageSid: 'SMa', Body: 'Costco 30' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length === 1);
    parseReceiptFromText.mockResolvedValueOnce({ ...GOOD, date: '2026-10-02' });
    await sms(makeReq({ MessageSid: 'SMb', Body: 'Costco 23.50 oct 2' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length === 2);
    expect(receipts()).toHaveLength(3);
    for (const [id, doc] of receipts()) if (id !== 'orig') expect(doc.possibleDuplicate).toBeUndefined();
    expect(sendSms.mock.calls.every(([, msg]) => !/Possible duplicate/.test(msg))).toBe(true);
  });

  it('replies that text which is not a receipt was not saved', async () => {
    parseReceiptFromText.mockResolvedValue({ merchant: null, total: null, items: [] });
    await sms(makeReq({ Body: 'what is the weather' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toMatch(/didn't look like a receipt/);
    expect(receipts()).toHaveLength(0);
    expect(failures()).toHaveLength(0);
  });

  it('asks for a photo or text when the body is empty, and rejects overly long text', async () => {
    await sms(makeReq({ Body: '   ' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length === 1);
    expect(lastSms()).toMatch(/Send me a photo/);
    await sms(makeReq({ MessageSid: 'SM2', Body: 'x'.repeat(config.MAX_BODY_TEXT_LENGTH + 1) }), makeRes());
    await waitFor(() => sendSms.mock.calls.length === 2);
    expect(lastSms()).toMatch(/lot of text/);
    expect(parseReceiptFromText).not.toHaveBeenCalled();
  });
});

describe('happy path: photo', () => {
  const photoBody = { NumMedia: '1', MediaUrl0: 'https://api.twilio.com/media/1', MediaContentType0: 'image/jpeg' };

  it('fetches the image, parses it, stores it, and saves the receipt with its image path', async () => {
    fetchMedia.mockResolvedValue(imageResponse('jpegbytes'));
    parseReceiptFromBase64.mockResolvedValue(GOOD);
    saveImages.mockResolvedValue(['receipts-temporary/SM1/0.jpg']);
    await sms(makeReq(photoBody), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);

    expect(fetchMedia).toHaveBeenCalledWith('https://api.twilio.com/media/1');
    expect(parseReceiptFromBase64.mock.calls[0][0]).toEqual([{ base64: Buffer.from('jpegbytes').toString('base64'), mimeType: 'image/jpeg' }]);
    expect(receipts()[0][1]).toMatchObject({ merchant: 'Costco', imagePaths: ['receipts-temporary/SM1/0.jpg'], messageSid: 'SM1' });
    expect(lastSms()).toContain('Saved: Costco');
  });

  it('flags a photo read with no items without mentioning it in the reply', async () => {
    fetchMedia.mockResolvedValue(imageResponse('jpegbytes'));
    parseReceiptFromBase64.mockResolvedValue({ ...GOOD, items: [], subtotal: null });
    saveImages.mockResolvedValue(['receipts-temporary/SM1/0.jpg']);
    await sms(makeReq(photoBody), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);

    expect(receipts()[0][1]).toMatchObject({ merchant: 'Costco', itemsNeedCheck: true });
    expect(lastSms()).not.toContain('Check the items');
  });

  it('skips unsupported media types and replies when no image is usable', async () => {
    await sms(makeReq({ ...photoBody, MediaContentType0: 'application/pdf' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toMatch(/couldn't read that photo/);
    expect(fetchMedia).not.toHaveBeenCalled();
    expect(parseReceiptFromBase64).not.toHaveBeenCalled();
  });

  it('drops an oversized image', async () => {
    fetchMedia.mockResolvedValue({ headers: { get: () => String(config.MAX_IMAGE_SIZE + 1) }, arrayBuffer: async () => Buffer.from('x') });
    await sms(makeReq(photoBody), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toMatch(/couldn't read that photo/);
    expect(parseReceiptFromBase64).not.toHaveBeenCalled();
  });
});

describe('photos with nothing readable or several receipts', () => {
  const threePhotos = {
    NumMedia: '3',
    MediaUrl0: 'https://api.twilio.com/media/0', MediaContentType0: 'image/jpeg',
    MediaUrl1: 'https://api.twilio.com/media/1', MediaContentType1: 'image/jpeg',
    MediaUrl2: 'https://api.twilio.com/media/2', MediaContentType2: 'image/jpeg',
  };
  const BLANK = { merchant: null, total: null, date: null, items: [], category: 'Other' };
  beforeEach(() => {
    seed('receipts', 'prev', { from: FROM, createdAt: makeTimestamp(new Date()), merchant: 'x', total: 1 });
    fetchMedia.mockImplementation(async (url) => imageResponse(`photo-${url.slice(-1)}`));
  });

  it('records a retryable failure instead of saving a blank receipt', async () => {
    parseReceiptFromBase64.mockResolvedValue(BLANK);
    await sms(makeReq(threePhotos), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);

    expect(receipts().filter(([id]) => id !== 'prev')).toHaveLength(0);
    expect(failures()).toHaveLength(1);
    expect(failures()[0][1]).toMatchObject({ status: 'failed', numMedia: 3 });
    expect(lastSms()).toMatch(/Couldn't read that receipt/);
  });

  it('saves each receipt of a multi-receipt text on its own, with its own photos', async () => {
    groupReceiptPhotos.mockResolvedValueOnce([[0], [1, 2]]);
    parseReceiptFromBase64
      .mockResolvedValueOnce({ ...GOOD, merchant: 'Rexall', total: 5.07, subtotal: 4.49, tax: 0.58, items: [{ name: 'Chips', price: 4.49 }] })
      .mockResolvedValueOnce({ ...GOOD, merchant: 'Loblaws', total: 26.45, subtotal: 26.45, tax: 0, items: [{ name: 'Cheerios', price: 26.45 }] });
    saveImages.mockImplementation(async (images, sid) => images.map((img) => `receipts-temporary/${sid}/${img.index}.jpg`));
    await sms(makeReq(threePhotos), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);

    expect(parseReceiptFromBase64).toHaveBeenCalledTimes(2);
    expect(parseReceiptFromBase64.mock.calls[0][0].map((img) => img.index)).toEqual([0]);
    expect(parseReceiptFromBase64.mock.calls[1][0].map((img) => img.index)).toEqual([1, 2]);
    const saved = receipts().filter(([id]) => id !== 'prev').map(([, r]) => r);
    expect(saved).toHaveLength(2);
    expect(saved).toEqual(expect.arrayContaining([
      expect.objectContaining({ merchant: 'Rexall', messageSid: 'SM1', messagePart: 0, imagePaths: ['receipts-temporary/SM1/0.jpg'] }),
      expect.objectContaining({ merchant: 'Loblaws', messageSid: 'SM1', messagePart: 1, imagePaths: ['receipts-temporary/SM1/1.jpg', 'receipts-temporary/SM1/2.jpg'] }),
    ]));
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(lastSms()).toMatch(/^2 receipts in that message\./);
    expect(lastSms()).toContain('Receipt 1 of 2: Saved: Rexall');
    expect(lastSms()).toContain('Receipt 2 of 2: Saved: Loblaws');
  });

  it('saves the readable receipts and records a failure for the one that read as nothing', async () => {
    groupReceiptPhotos.mockResolvedValueOnce([[0], [1], [2]]);
    parseReceiptFromBase64
      .mockResolvedValueOnce(GOOD)
      .mockResolvedValueOnce(BLANK)
      .mockResolvedValueOnce({ ...GOOD, merchant: 'No Frills', total: 22.67, subtotal: 21.91, tax: 0.76, items: [{ name: 'Naan', price: 21.91 }] });
    saveFailedImages.mockImplementation(async (images, sid) => images.map((img) => `receipts-failed/${sid}/${img.index}.jpg`));
    await sms(makeReq(threePhotos), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);

    expect(receipts().filter(([id]) => id !== 'prev')).toHaveLength(2);
    expect(failures()).toHaveLength(1);
    expect(failures()[0][0]).toBe('SM1-1');
    expect(failures()[0][1]).toMatchObject({ messageSid: 'SM1', messagePart: 1, imagePaths: ['receipts-failed/SM1/1.jpg'], numMedia: 1 });
    expect(lastSms()).toContain("Receipt 2 of 3: couldn't read it. It's in Notifications to retry.");
    expect(lastSms()).toContain('Receipt 3 of 3: Saved: No Frills');
  });
});

describe('error paths in background processing', () => {
  it('records a processing failure and tells the user when parsing throws (returning user)', async () => {
    seed('receipts', 'prev', { from: FROM, createdAt: makeTimestamp(new Date()), merchant: 'x', total: 1 });
    parseReceiptFromText.mockRejectedValue(new Error('gemini exploded'));
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toMatch(/Couldn't read that receipt/);
    expect(failures()).toHaveLength(1);
    expect(failures()[0][1]).toMatchObject({ from: FROM, messageSid: 'SM1', status: 'failed', error: 'gemini exploded', sourceText: 'Costco 23.50' });
    expect(receipts()).toHaveLength(1);
  });

  it('sends the onboarding message instead when a brand-new user fails', async () => {
    parseReceiptFromText.mockRejectedValue(new Error('nope'));
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toBe(config.ONBOARDING_MESSAGE);
    expect(failures()).toHaveLength(1);
  });

  it('keeps the photo for retry when processing fails', async () => {
    fetchMedia.mockResolvedValue(imageResponse('jpegbytes'));
    parseReceiptFromBase64.mockRejectedValue(new Error('vision failed'));
    await sms(makeReq({ NumMedia: '1', MediaUrl0: 'https://api.twilio.com/media/1', MediaContentType0: 'image/jpeg' }), makeRes());
    await waitFor(() => failures().length > 0 && sendSms.mock.calls.length > 0);
    expect(saveFailedImages).toHaveBeenCalled();
    expect(failures()[0][1]).toMatchObject({ imagePaths: ['receipts-failed/SM1/0.jpg'], numMedia: 1 });
    expect(failures()[0][1].sourceText).toBeUndefined();
    expect(receipts()).toHaveLength(0);
  });

  it('still saves the receipt when image storage fails (non-fatal)', async () => {
    fetchMedia.mockResolvedValue(imageResponse('jpegbytes'));
    parseReceiptFromBase64.mockResolvedValue(GOOD);
    saveImages.mockRejectedValue(new Error('bucket down'));
    await sms(makeReq({ NumMedia: '1', MediaUrl0: 'https://api.twilio.com/media/1', MediaContentType0: 'image/jpeg' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(receipts()[0][1]).toMatchObject({ merchant: 'Costco', imagePaths: [] });
    expect(lastSms()).toContain('Saved: Costco');
  });
});

describe('text failures keep the pasted text', () => {
  it('stores the trimmed body text, capped to the SMS text limit', async () => {
    const { saveProcessingFailure } = require('../lib/store');
    await saveProcessingFailure({ from: FROM, messageSid: 'SMcap', error: 'x', sourceText: '  ' + 'a'.repeat(config.MAX_BODY_TEXT_LENGTH + 500) });
    expect(fake.store.processing_failures.get('SMcap').sourceText).toHaveLength(config.MAX_BODY_TEXT_LENGTH);
    await saveProcessingFailure({ from: FROM, messageSid: 'SMblank', error: 'x', sourceText: '   ' });
    expect(fake.store.processing_failures.get('SMblank')).not.toHaveProperty('sourceText');
  });
});

describe('idempotency check failure', () => {
  const logger = require('firebase-functions/logger');

  it('fails open: a Firestore error on the MessageSid lookup does not hang or drop the receipt', async () => {
    const realCollection = fake.db.collection;
    fake.db.collection = (name) => {
      const col = realCollection(name);
      if (name !== 'receipts') return col;
      return Object.assign(Object.create(col), {
        where: (field, op, value) => {
          if (field === 'messageSid') return { limit: () => ({ get: async () => { throw new Error('firestore unavailable'); } }) };
          return col.where(field, op, value);
        },
      });
    };
    parseReceiptFromText.mockResolvedValue(GOOD);
    const res = makeRes();
    await sms(makeReq({ Body: 'Costco 23.50' }), res);
    expect(res.send).toHaveBeenCalledWith('<Response/>');
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(receipts()).toHaveLength(1);
    const logged = logger.error.mock.calls.filter(([msg]) => /isMessageProcessed failed/.test(msg));
    expect(logged).toHaveLength(1);
    expect(logged[0][1]).toMatchObject({ messageSid: 'SM1', error: 'firestore unavailable' });
  });

  it('a duplicate delivery is still stopped by the receipt duplicate check when the lookup fails', async () => {
    seed('receipts', 'orig', { from: FROM, merchant: 'Costco', merchantKey: 'costco', total: 23.5, date: '2026-10-01', messageSid: 'SM1', createdAt: makeTimestamp(new Date(Date.now() - 1000)) });
    const realCollection = fake.db.collection;
    fake.db.collection = (name) => {
      const col = realCollection(name);
      if (name !== 'receipts') return col;
      return Object.assign(Object.create(col), {
        where: (field, op, value) => (field === 'messageSid'
          ? { limit: () => ({ get: async () => { throw new Error('boom'); } }) }
          : col.where(field, op, value)),
      });
    };
    parseReceiptFromText.mockResolvedValue(GOOD);
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toMatch(/^Duplicate: Costco/);
    expect(receipts()).toHaveLength(1);
  });
});

describe('BUDGET category handling', () => {
  const budgets = () => [...(fake.store.budgets || new Map()).values()];

  it.each([
    ['BUDGET grocery 500', 'Grocery'],
    ['BUDGET Groceries 500', 'Grocery'],
    ['budget GROCERY 500', 'Grocery'],
    ['BUDGET takeout 80', 'Takeout/Dining'],
    ['BUDGET Takeout/Dining 80', 'Takeout/Dining'],
  ])('%s saves the canonical category %s', async (body, category) => {
    await sms(makeReq({ Body: body }), makeRes());
    expect(budgets()).toHaveLength(1);
    expect(budgets()[0].category).toBe(category);
    expect(lastSms()).toMatch(new RegExp(`^Budget set: ${category.replace('/', '\\/')} limit is now \\$`));
  });

  it('an unknown category is not saved and the valid names are listed', async () => {
    await sms(makeReq({ Body: 'BUDGET Crypto 100' }), makeRes());
    expect(budgets()).toHaveLength(0);
    expect(lastSms()).toContain('I don\'t know the category "Crypto"');
    expect(lastSms()).toContain('Takeout/Dining, Grocery, Transport, Shopping, Entertainment, Health, Home, Other');
  });

  it('a multi-word unknown category is echoed back and not saved', async () => {
    await sms(makeReq({ Body: 'BUDGET Coffee and snacks 20' }), makeRes());
    expect(budgets()).toHaveLength(0);
    expect(lastSms()).toContain('"Coffee and snacks"');
  });

  it('a budget set through an alias matches spending in that category', async () => {
    await sms(makeReq({ Body: 'BUDGET groceries 100' }), makeRes());
    seed('receipts', 'r1', { from: FROM, category: 'Grocery', total: 40, createdAt: makeTimestamp(new Date()) });
    await sms(makeReq({ MessageSid: 'SMb', Body: 'BUDGET' }), makeRes());
    expect(lastSms()).toContain('Grocery: $40.00 / $100.00 (40%)');
  });
});

describe('failures after the receipt is saved', () => {
  const logger = require('firebase-functions/logger');

  it('text path: a failed confirmation SMS leaves the saved receipt alone and creates no failure row or retry', async () => {
    seed('receipts', 'prev', { from: FROM, createdAt: makeTimestamp(new Date()), merchant: 'x', total: 1 });
    parseReceiptFromText.mockResolvedValue(GOOD);
    sendSms.mockRejectedValue(new Error('twilio down'));
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    await new Promise((r) => setTimeout(r, 30));
    expect(receipts().filter(([id]) => id !== 'prev')).toHaveLength(1);
    expect(failures()).toHaveLength(0);
    expect(sendSms).toHaveBeenCalledTimes(1); // no "couldn't read that receipt" follow-up
    const logged = logger.error.mock.calls.filter(([msg]) => msg === 'Receipt processing failed');
    expect(logged).toHaveLength(1);
    expect(logged[0][1]).toMatchObject({ receiptSaved: true, error: 'twilio down' });
  });

  it('image path: same behavior, and the stored image is not duplicated into failed images', async () => {
    fetchMedia.mockResolvedValue(imageResponse('jpegbytes'));
    parseReceiptFromBase64.mockResolvedValue(GOOD);
    saveImages.mockResolvedValue(['receipts-temporary/SM1/0.jpg']);
    sendSms.mockRejectedValue(new Error('twilio down'));
    await sms(makeReq({ NumMedia: '1', MediaUrl0: 'https://api.twilio.com/media/1', MediaContentType0: 'image/jpeg' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    await new Promise((r) => setTimeout(r, 30));
    expect(receipts()).toHaveLength(1);
    expect(failures()).toHaveLength(0);
    expect(saveFailedImages).not.toHaveBeenCalled();
    expect(sendSms).toHaveBeenCalledTimes(1);
  });

  it('a failure BEFORE the save still records a retryable failure (unchanged)', async () => {
    parseReceiptFromText.mockResolvedValue(GOOD);
    const realCollection = fake.db.collection;
    fake.db.collection = (name) => {
      const col = realCollection(name);
      if (name === 'receipts') return Object.assign(Object.create(col), { add: async () => { throw new Error('write failed'); } });
      return col;
    };
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => failures().length > 0 && sendSms.mock.calls.length > 0);
    expect(failures()[0][1]).toMatchObject({ status: 'failed', error: 'write failed', sourceText: 'Costco 23.50' });
    expect(receipts()).toHaveLength(0);
    expect(lastSms()).toMatch(/^(Welcome to Slip|.*Couldn't read that receipt)/s);
  });
});

describe('text commands', () => {
  it('LAST replies with the most recent receipt, and says so when there are none', async () => {
    await sms(makeReq({ Body: 'LAST' }), makeRes());
    expect(lastSms()).toBe('No receipts found.');
    seed('receipts', 'r1', { from: FROM, createdAt: makeTimestamp(new Date()), merchant: 'IKEA', total: 40, date: '2026-10-02', category: 'Home' });
    await sms(makeReq({ MessageSid: 'SM2', Body: 'last' }), makeRes());
    expect(lastSms()).toBe('Last: IKEA — $40.00 on 2026-10-02 (Home)');
  });

  it('BUDGET <category> <limit> stores the budget', async () => {
    await sms(makeReq({ Body: 'BUDGET Grocery 500' }), makeRes());
    expect(lastSms()).toBe('Budget set: Grocery limit is now $500.00.');
    expect([...fake.store.budgets.values()][0]).toMatchObject({ from: FROM, category: 'Grocery', limit: 500 });
  });

  it('a malformed BUDGET command gets a helpful error', async () => {
    await sms(makeReq({ Body: 'BUDGET Grocery lots' }), makeRes());
    expect(lastSms()).toMatch(/That didn't look right/);
    expect(fake.store.budgets?.size || 0).toBe(0);
  });
});

describe('Transfer and Income in text replies (CIV-1189)', () => {
  const budgets = () => [...(fake.store.budgets || new Map()).values()];
  const now = () => makeTimestamp(new Date());

  it.each([['BUDGET Transfer 100', 'Transfer'], ['BUDGET income 100', 'Income']])('%s is refused with a clear reply', async (body, category) => {
    await sms(makeReq({ Body: body }), makeRes());
    expect(budgets()).toHaveLength(0);
    expect(lastSms()).toBe(`${category} isn't counted as spending, so it can't have a budget. Use one of: Takeout/Dining, Grocery, Transport, Shopping, Entertainment, Health, Home, Other.`);
  });

  it('TOTAL MONTH and BUDGET leave them out', async () => {
    seed('budgets', `${FROM.replace(/\D/g, '')}_grocery`, { from: FROM, category: 'Grocery', limit: 100 });
    seed('receipts', 'g', { from: FROM, category: 'Grocery', total: 40, createdAt: now() });
    seed('receipts', 't', { from: FROM, category: 'Transfer', total: 800, createdAt: now() });
    seed('receipts', 'i', { from: FROM, category: 'Income', total: 3000, createdAt: now() });
    await sms(makeReq({ Body: 'TOTAL MONTH' }), makeRes());
    expect(lastSms()).toContain(': $40.00 (1 receipt)');
    await sms(makeReq({ MessageSid: 'SMb', Body: 'BUDGET' }), makeRes());
    expect(lastSms()).toBe('Monthly Budgets:\nGrocery: $40.00 / $100.00 (40%)');
    await sms(makeReq({ MessageSid: 'SMc', Body: 'SUMMARY' }), makeRes());
    expect(lastSms()).toContain('Total: $40.00');
    expect(lastSms()).not.toMatch(/Transfer|Income/);
  });

  it('the budget line in the save reply leaves them out', async () => {
    seed('budgets', `${FROM.replace(/\D/g, '')}_grocery`, { from: FROM, category: 'Grocery', limit: 100 });
    seed('receipts', 'prev', { from: FROM, createdAt: now(), merchant: 'x', total: 1, category: 'Transfer' });
    parseReceiptFromText.mockResolvedValue({ ...GOOD, date: null });
    await sms(makeReq({ Body: 'Costco 23.50' }), makeRes());
    await waitFor(() => sendSms.mock.calls.length > 0);
    expect(lastSms()).toContain('Budget: $23.50/$100.00 spent');
  });
});
