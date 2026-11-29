// Receipt texts wait in sms_inbox until the processSms function reads them
// (RYN-112). The sms webhook only saves the message and answers Twilio, so it
// never works after its response, when Cloud Run may throttle its CPU. The
// worker is a Firestore trigger with its own full CPU until it returns.
const admin = require('firebase-admin');
const logger = require('firebase-functions/logger');
const { processReceiptMessage } = require('./sms-receipt');

const INBOX = 'sms_inbox';

// Firestore's ALREADY_EXISTS, as the Admin SDK reports it.
const alreadyExists = (err) => err && (err.code === 6 || err.code === 'already-exists' || /ALREADY_EXISTS/.test(err.message || ''));

// Only the Twilio fields processReceiptMessage reads.
function messageFields(body, numMedia) {
  const fields = { Body: typeof body.Body === 'string' ? body.Body : '' };
  for (let i = 0; i < numMedia; i++) {
    for (const key of [`MediaUrl${i}`, `MediaContentType${i}`]) {
      if (typeof body[key] === 'string') fields[key] = body[key];
    }
  }
  return fields;
}

// Saves a receipt text for the worker. Returns 'queued', or 'duplicate' when
// Twilio sent the same message again while the first copy is still waiting.
async function queueReceiptMessage({ body, from, messageSid, numMedia }) {
  const inbox = admin.firestore().collection(INBOX);
  const doc = {
    from,
    messageSid: messageSid || null,
    numMedia,
    body: messageFields(body, numMedia),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  if (!messageSid) {
    await inbox.add(doc);
    return 'queued';
  }
  try {
    await inbox.doc(messageSid).create(doc);
    return 'queued';
  } catch (err) {
    if (alreadyExists(err)) return 'duplicate';
    throw err;
  }
}

function maskPhone(phone) {
  if (!phone || typeof phone !== 'string') return 'unknown';
  const clean = phone.trim();
  if (clean.length <= 4) return clean;
  return `+${'*'.repeat(clean.length - 5)}${clean.slice(-4)}`;
}

// Reads one waiting text (a Firestore snapshot), replies by SMS, then removes
// it. processReceiptMessage records its own failures for retry, so nothing
// here throws and the trigger is never retried (a retry could save twice).
async function processQueuedMessage(snap) {
  if (!snap || !snap.exists) return;
  const { from, messageSid, numMedia, body } = snap.data();
  try {
    await processReceiptMessage({
      body: body || {},
      from,
      maskedFrom: maskPhone(from),
      messageSid: messageSid || snap.id,
      numMedia: Number(numMedia) || 0,
    });
  } catch (err) {
    logger.error('Queued receipt text failed', { messageSid: messageSid || snap.id, error: err.message });
  } finally {
    await snap.ref.delete().catch((err) => {
      logger.error('Could not clear sms_inbox message', { messageSid: messageSid || snap.id, error: err.message });
    });
  }
}

module.exports = { INBOX, queueReceiptMessage, processQueuedMessage, maskPhone, messageFields };
