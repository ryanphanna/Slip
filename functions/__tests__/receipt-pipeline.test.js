const { createFakeFirestore } = require('../test-helpers/fake-firestore');

jest.mock('firebase-admin', () => ({ firestore: jest.fn() }));
jest.mock('../lib/receipt', () => ({
  parseReceiptFromBase64: jest.fn(),
  rereadPhotosOnPro: jest.fn(),
  parseReceiptFromText: jest.fn(),
  photoReadNothing: (raw) => !raw || (raw.merchant == null && raw.total == null && (!Array.isArray(raw.items) || raw.items.length === 0)),
}));

const admin = require('firebase-admin');
const { parseReceiptFromBase64, rereadPhotosOnPro, parseReceiptFromText } = require('../lib/receipt');
const { localDateString } = require('../lib/validate');
const {
  readPhotos, readText, checkedReceipt, readPhotoReceipt, rereadUpdate,
} = require('../lib/receipt-pipeline');

const FROM = '+14165551234';
const TODAY = localDateString();
const GOOD = {
  merchant: 'Costco', date: TODAY, total: 23.5, subtotal: 20.8, tax: 2.7, category: 'Grocery',
  items: [{ name: 'Milk', price: 20.8, quantity: 1 }], currency: 'CAD', type: 'purchase', confidence: 0.95,
};
const BLANK = { merchant: null, total: null, items: [] };
const IMAGES = [{ base64: 'abc', mimeType: 'image/jpeg' }];

let fake;
beforeEach(() => {
  fake = createFakeFirestore();
  admin.firestore.mockReturnValue(fake.db);
  admin.firestore.FieldValue = fake.db.FieldValue;
  parseReceiptFromBase64.mockReset();
  rereadPhotosOnPro.mockReset();
  parseReceiptFromText.mockReset();
});

const seed = (id, data) => {
  (fake.store.receipts || (fake.store.receipts = new Map())).set(id, data);
};

describe('readPhotos', () => {
  it('returns the reader\'s result, on the Pro model for a first receipt', async () => {
    parseReceiptFromBase64.mockResolvedValue(GOOD);
    await expect(readPhotos(IMAGES, { isFirstReceipt: true })).resolves.toBe(GOOD);
    expect(parseReceiptFromBase64).toHaveBeenCalledWith(IMAGES, undefined, true);
  });

  it('throws nothing-read rather than return a blank receipt, with the caller\'s message', async () => {
    parseReceiptFromBase64.mockResolvedValue(BLANK);
    await expect(readPhotos(IMAGES)).rejects.toMatchObject({ code: 'nothing-read', message: 'Nothing could be read from the photos' });
    await expect(readPhotos(IMAGES, { nothingMessage: 'Still nothing' })).rejects.toMatchObject({ code: 'nothing-read', message: 'Still nothing' });
  });
});

describe('readText', () => {
  it('returns the reader\'s result for receipt text', async () => {
    parseReceiptFromText.mockResolvedValue(GOOD);
    await expect(readText('COSTCO 23.50', { isFirstReceipt: false })).resolves.toBe(GOOD);
    expect(parseReceiptFromText).toHaveBeenCalledWith('COSTCO 23.50', false);
  });

  it('throws not-a-receipt when the text held nothing', async () => {
    parseReceiptFromText.mockResolvedValue(BLANK);
    await expect(readText('hello')).rejects.toMatchObject({ code: 'not-a-receipt', message: "That text didn't look like a receipt" });
  });
});

describe('checkedReceipt', () => {
  it('cleans the read, keeps its confidence and runs the checks', async () => {
    const { receipt, duplicateId, flags } = await checkedReceipt({ ...GOOD, date: null }, FROM, { fromPhotos: true });
    expect(receipt).toMatchObject({ merchant: 'Costco', total: 23.5, confidence: 0.95 });
    expect(duplicateId).toBeNull();
    expect(flags).toEqual({ dateNeedsCheck: true });
  });

  it('runs the caller\'s work on the clean receipt alongside the checks', async () => {
    const whileChecking = jest.fn(async (clean) => [`photos-for-${clean.merchant}`]);
    const result = await checkedReceipt(GOOD, FROM, { whileChecking });
    expect(whileChecking).toHaveBeenCalledWith(expect.objectContaining({ merchant: 'Costco' }), {});
    expect(result.alongside).toEqual(['photos-for-Costco']);
  });

  it('reports a resend of the same message as a duplicate', async () => {
    seed('old', { from: FROM, messageSid: 'SM1' });
    const { duplicateId } = await checkedReceipt(GOOD, FROM, { messageSid: 'SM1' });
    expect(duplicateId).toBe('old');
  });
});

describe('checkedReceipt year correction', () => {
  it('leaves the year of a non-photo read alone', async () => {
    const { receipt, flags } = await checkedReceipt({ ...GOOD, date: '2024-10-19' }, FROM, { receivedAt: new Date('2026-10-21T16:00:00Z') });
    expect(receipt.date).toBe('2024-10-19');
    expect(flags).toEqual({ dateNeedsCheck: true });
  });
});

describe('readPhotoReceipt', () => {
  it('reads photos into a checked receipt, marking a photo with no items', async () => {
    parseReceiptFromBase64.mockResolvedValue({ ...GOOD, items: [], subtotal: null, tax: null });
    const { raw, receipt, flags } = await readPhotoReceipt(IMAGES, FROM);
    expect(raw.confidence).toBe(0.95);
    expect(receipt.merchant).toBe('Costco');
    expect(flags).toEqual({ itemsNeedCheck: true });
  });

  it('judges the date against when the receipt arrived', async () => {
    parseReceiptFromBase64.mockResolvedValue({ ...GOOD, date: '2025-01-10' });
    const late = await readPhotoReceipt(IMAGES, FROM);
    const onTime = await readPhotoReceipt(IMAGES, FROM, { receivedAt: new Date('2025-01-11T12:00:00') });
    expect(late.flags.dateNeedsCheck).toBe(true);
    expect(onTime.flags.dateNeedsCheck).toBeUndefined();
  });

  it('corrects a year read 2 years early on a photo, keeps it flagged and remembers the read (RYN-73)', async () => {
    parseReceiptFromBase64.mockResolvedValue({ ...GOOD, date: '2024-10-19' });
    rereadPhotosOnPro.mockResolvedValue({ ...GOOD, date: '2024-10-19' });
    const { receipt, flags } = await readPhotoReceipt(IMAGES, FROM, { receivedAt: new Date('2026-10-21T16:00:00Z') });
    expect(receipt.date).toBe('2026-10-19');
    expect(flags).toEqual({ dateNeedsCheck: true, dateCorrectedFrom: '2024-10-19' });
  });

  it('checks for duplicates on the corrected date', async () => {
    seed('twin', { from: FROM, merchantKey: 'costco', total: 23.5, date: '2026-10-19' });
    parseReceiptFromBase64.mockResolvedValue({ ...GOOD, date: '2024-10-19' });
    rereadPhotosOnPro.mockResolvedValue({ ...GOOD, date: '2024-10-19' });
    const { flags } = await readPhotoReceipt(IMAGES, FROM, { receivedAt: new Date('2026-10-21T16:00:00Z') });
    expect(flags).toMatchObject({ possibleDuplicate: true, possibleDuplicateOf: 'twin', dateCorrectedFrom: '2024-10-19' });
  });

  it('does not call a receipt being re-read a duplicate of itself', async () => {
    parseReceiptFromBase64.mockResolvedValue(GOOD);
    seed('self', { from: FROM, merchantKey: 'costco', total: 23.5, date: TODAY });
    const reread = await readPhotoReceipt(IMAGES, FROM, { skipResendCheck: true, excludeId: 'self' });
    expect(reread.flags.possibleDuplicate).toBeUndefined();

    seed('other', { from: FROM, merchantKey: 'costco', total: 23.5, date: TODAY });
    const withTwin = await readPhotoReceipt(IMAGES, FROM, { skipResendCheck: true, excludeId: 'self' });
    expect(withTwin.flags).toMatchObject({ possibleDuplicate: true, possibleDuplicateOf: 'other' });
  });
});

describe('second look at an early year on Pro (RYN-73)', () => {
  const ARRIVED = new Date('2026-10-21T16:00:00Z');
  const EARLY = { ...GOOD, date: '2024-10-19' };
  const onPro = (raw) => Object.defineProperty({ ...raw }, 'readOnPro', { value: true });

  it('uses Pro\'s whole read when Pro gets a believable year, with no correction mark', async () => {
    parseReceiptFromBase64.mockResolvedValue(EARLY);
    rereadPhotosOnPro.mockResolvedValue({ ...GOOD, merchant: 'Costco Wholesale', date: '2026-10-19' });
    const { raw, receipt, flags } = await readPhotoReceipt(IMAGES, FROM, { receivedAt: ARRIVED });
    expect(rereadPhotosOnPro).toHaveBeenCalledTimes(1);
    expect(rereadPhotosOnPro).toHaveBeenCalledWith(IMAGES);
    expect(raw.merchant).toBe('Costco Wholesale');
    expect(receipt).toMatchObject({ merchant: 'Costco Wholesale', date: '2026-10-19' });
    expect(flags).toEqual({});
  });

  it('still flags a Pro date the normal checks question, without a correction mark', async () => {
    parseReceiptFromBase64.mockResolvedValue(EARLY);
    rereadPhotosOnPro.mockResolvedValue({ ...GOOD, date: '2026-03-02' });
    const { receipt, flags } = await readPhotoReceipt(IMAGES, FROM, { receivedAt: ARRIVED });
    expect(receipt.date).toBe('2026-03-02');
    expect(flags).toEqual({ dateNeedsCheck: true });
  });

  it('falls back to correcting the year when Pro reads it early too', async () => {
    parseReceiptFromBase64.mockResolvedValue(EARLY);
    rereadPhotosOnPro.mockResolvedValue({ ...GOOD, merchant: 'Other', date: '2025-10-19' });
    const { receipt, flags } = await readPhotoReceipt(IMAGES, FROM, { receivedAt: ARRIVED });
    expect(rereadPhotosOnPro).toHaveBeenCalledTimes(1);
    expect(receipt).toMatchObject({ merchant: 'Costco', date: '2026-10-19' });
    expect(flags).toEqual({ dateNeedsCheck: true, dateCorrectedFrom: '2024-10-19' });
  });

  it('falls back when Pro gives no date or one after the photos arrived', async () => {
    parseReceiptFromBase64.mockResolvedValue(EARLY);
    for (const date of [null, '2026-11-30']) {
      rereadPhotosOnPro.mockResolvedValueOnce({ ...GOOD, date });
      const { receipt, flags } = await readPhotoReceipt(IMAGES, FROM, { receivedAt: ARRIVED });
      expect(receipt.date).toBe('2026-10-19');
      expect(flags).toEqual({ dateNeedsCheck: true, dateCorrectedFrom: '2024-10-19' });
    }
  });

  it('falls back to correcting the year when the Pro re-read fails or times out', async () => {
    parseReceiptFromBase64.mockResolvedValue(EARLY);
    rereadPhotosOnPro.mockRejectedValue(new Error('Gemini call timed out after 30000ms'));
    const { receipt, flags } = await readPhotoReceipt(IMAGES, FROM, { receivedAt: ARRIVED });
    expect(rereadPhotosOnPro).toHaveBeenCalledTimes(1);
    expect(receipt.date).toBe('2026-10-19');
    expect(flags).toEqual({ dateNeedsCheck: true, dateCorrectedFrom: '2024-10-19' });
  });

  it('makes no second call when the first read was already on Pro', async () => {
    parseReceiptFromBase64.mockResolvedValue(onPro(EARLY));
    const first = await readPhotoReceipt(IMAGES, FROM, { receivedAt: ARRIVED, isFirstReceipt: true });
    expect(parseReceiptFromBase64).toHaveBeenCalledWith(IMAGES, undefined, true);
    expect(rereadPhotosOnPro).not.toHaveBeenCalled();
    expect(first.flags).toEqual({ dateNeedsCheck: true, dateCorrectedFrom: '2024-10-19' });
  });

  it('makes no second call for a year that looks fine or a date with no single fix', async () => {
    parseReceiptFromBase64.mockResolvedValue(GOOD);
    await readPhotos(IMAGES);
    parseReceiptFromBase64.mockResolvedValue({ ...GOOD, date: '2024-05-01' });
    await readPhotos(IMAGES, { receivedAt: ARRIVED });
    expect(rereadPhotosOnPro).not.toHaveBeenCalled();
  });

  it('judges the year against when the photos arrived, not now', async () => {
    parseReceiptFromBase64.mockResolvedValue({ ...GOOD, date: '2023-01-10' });
    rereadPhotosOnPro.mockResolvedValue({ ...GOOD, date: '2025-01-10' });
    const { receipt, flags } = await readPhotoReceipt(IMAGES, FROM, { receivedAt: new Date('2025-01-11T12:00:00') });
    expect(rereadPhotosOnPro).toHaveBeenCalledTimes(1);
    expect(receipt.date).toBe('2025-01-10');
    expect(flags.dateNeedsCheck).toBeUndefined();
  });
});

describe('rereadUpdate', () => {
  const DELETE = Symbol('delete');

  it('writes the new read with its search key and clears read marks it no longer raises', () => {
    const update = rereadUpdate({ merchant: ' Metro ', total: 5 }, { totalsNeedCheck: true }, DELETE);
    expect(update).toEqual({
      merchant: ' Metro ', total: 5, merchantKey: 'metro', totalsNeedCheck: true,
      dateNeedsCheck: DELETE, dateCorrectedFrom: DELETE, itemsNeedCheck: DELETE, checkNote: DELETE,
    });
  });

  it('leaves marks a read never sets alone', () => {
    const update = rereadUpdate({ merchant: null }, {}, DELETE);
    expect(update.merchantKey).toBeNull();
    expect(update).not.toHaveProperty('possibleDuplicate');
    expect(update).not.toHaveProperty('statementReview');
    expect(update).not.toHaveProperty('currencyNeedsCheck');
  });
});
