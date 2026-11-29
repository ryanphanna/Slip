const { createFakeFirestore, makeTimestamp } = require('../test-helpers/fake-firestore');

jest.mock('firebase-admin', () => ({ firestore: jest.fn() }));

const admin = require('firebase-admin');
const { runHealthAlert, evaluateHealth, ALERT_REPEAT_MS } = require('../lib/health-alert');
const { findWebhookFailures } = require('../lib/webhook-health');

const NOW = Date.parse('2026-11-28T14:00:00Z');
const HOUR = 60 * 60 * 1000;
const PHONE = '+14165551234';
const ts = (hoursAgo) => makeTimestamp(new Date(NOW - hoursAgo * HOUR));
const logger = { error: jest.fn(), info: jest.fn() };

let fake;
let sendSms;
beforeEach(() => {
  fake = createFakeFirestore();
  admin.firestore.mockReturnValue(fake.db);
  sendSms = jest.fn().mockResolvedValue();
  logger.error.mockClear();
});

const put = (collection, id, data) => {
  (fake.store[collection] || (fake.store[collection] = new Map())).set(id, data);
};
const failure = (id, hoursAgo, error = 'Could not parse receipt') => put('processing_failures', id, { createdAt: ts(hoursAgo), error, status: 'failed' });
const receipt = (id, hoursAgo) => put('receipts', id, { createdAt: ts(hoursAgo) });
const run = (opts = {}) => runHealthAlert({ phone: PHONE, sendSms, logger, now: NOW, ...opts });

describe('health alert', () => {
  it('sends nothing when healthy', async () => {
    receipt('r1', 1); receipt('r2', 2); receipt('r3', 3);
    failure('f1', 4);
    const result = await run({ listWebhookFailures: async () => [] });
    expect(sendSms).not.toHaveBeenCalled();
    expect(result.problems).toEqual([]);
  });

  it('ignores failures older than 24h', async () => {
    failure('f1', 25); failure('f2', 26); failure('f3', 27);
    await run();
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('texts once on a run of failures', async () => {
    receipt('r1', 10); receipt('r2', 9); receipt('r3', 8); receipt('r4', 7);
    failure('f1', 3); failure('f2', 2); failure('f3', 1);
    const result = await run();
    expect(result.sent).toEqual(['failures']);
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(sendSms.mock.calls[0][0]).toBe(PHONE);
    expect(sendSms.mock.calls[0][1]).toMatch(/3 of 7 receipts failed.*last 3 in a row/);
  });

  it('texts on a high failure rate even without a streak', async () => {
    failure('f1', 5); failure('f2', 4); receipt('r1', 3); failure('f3', 2); receipt('r2', 1);
    const result = await run();
    expect(result.sent).toEqual(['failures']);
  });

  it('texts once on a Gemini quota or key error', async () => {
    receipt('r1', 2);
    failure('f1', 1, '[GoogleGenerativeAI Error]: [429 Too Many Requests] Resource has been exhausted (e.g. check quota).');
    const result = await run();
    expect(result.sent).toEqual(['gemini']);
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(sendSms.mock.calls[0][1]).toMatch(/Gemini key or quota error/);
  });

  it('texts when the Gemini key is missing', async () => {
    const result = await run({ geminiKeyMissing: true });
    expect(result.sent).toEqual(['gemini']);
  });

  it('texts once on Twilio webhook errors', async () => {
    const messages = [
      { direction: 'inbound', errorCode: 11200, dateCreated: new Date(NOW - HOUR).toISOString() },
      { direction: 'inbound', errorCode: 11200, dateCreated: new Date(NOW - 30 * HOUR).toISOString() },
      { direction: 'outbound-api', errorCode: 11200, dateCreated: new Date(NOW - HOUR).toISOString() },
    ];
    const listWebhookFailures = jest.fn(async (sinceMs) => findWebhookFailures(messages, sinceMs));
    const result = await run({ listWebhookFailures });
    expect(result.sent).toEqual(['webhook']);
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(sendSms.mock.calls[0][1]).toMatch(/1 text\(s\) \(error 11200\)/);
  });

  it('still checks failures when the Twilio list call throws', async () => {
    failure('f1', 3); failure('f2', 2); failure('f3', 1);
    const result = await run({ listWebhookFailures: async () => { throw new Error('auth'); } });
    expect(result.sent).toEqual(['failures']);
    expect(logger.error).toHaveBeenCalled();
  });

  it('does not repeat the same alert within a day, and repeats after', async () => {
    failure('f1', 3); failure('f2', 2); failure('f3', 1);
    await run();
    await run({ now: NOW + 6 * HOUR });
    expect(sendSms).toHaveBeenCalledTimes(1);
    // Still failing a day later (fresh failures inside the new 24h window).
    failure('f4', -22); failure('f5', -23); failure('f6', -23.5);
    await run({ now: NOW + ALERT_REPEAT_MS });
    expect(sendSms).toHaveBeenCalledTimes(2);
  });

  it('sends a new kind of problem even while another is de-duped', async () => {
    failure('f1', 3); failure('f2', 2); failure('f3', 1);
    await run();
    const result = await run({ now: NOW + HOUR, geminiKeyMissing: true });
    expect(result.sent).toEqual(['gemini']);
    expect(sendSms.mock.calls[1][1]).not.toMatch(/receipts failed/);
  });

  it('records nothing when the text fails, so the next run retries', async () => {
    failure('f1', 3); failure('f2', 2); failure('f3', 1);
    sendSms.mockRejectedValueOnce(new Error('twilio down'));
    await expect(run()).rejects.toThrow('twilio down');
    expect(fake.store.system?.get('health_alert')).toBeUndefined();
    await run({ now: NOW + HOUR });
    expect(sendSms).toHaveBeenCalledTimes(2);
  });

  it('spots a quota error that the photo reader now records as itself (RYN-903)', () => {
    const problems = evaluateHealth({ failures: [{ createdAtMs: NOW, error: '[429 Too Many Requests] Resource has been exhausted (e.g. check quota).' }] });
    expect(problems.map(p => p.kind)).toEqual(['gemini']);
    const viaOcr = evaluateHealth({ failures: [{ createdAtMs: NOW, error: 'OCR text too short for reliable parsing (Pro: Gemini call timed out after 90000ms)' }] });
    expect(viaOcr).toEqual([]);
  });

  it('stays quiet when the owner turned alerts off in Settings (RYN-903)', async () => {
    put('settings', '14165551234', { healthAlertEnabled: false });
    failure('f1', 3); failure('f2', 2); failure('f3', 1);
    const result = await run();
    expect(sendSms).not.toHaveBeenCalled();
    expect(result).toMatchObject({ problems: ['failures'], sent: [], muted: true });
    expect(fake.store.system?.get('health_alert')).toBeUndefined();
    expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/off in Settings/), { kinds: ['failures'] });

    put('settings', '14165551234', { healthAlertEnabled: true });
    expect((await run()).sent).toEqual(['failures']);
  });

  it('does not treat ordinary parse errors as Gemini account errors', () => {
    const problems = evaluateHealth({ failures: [{ createdAtMs: NOW, error: 'OCR text too short for reliable parsing' }] });
    expect(problems).toEqual([]);
  });
});
