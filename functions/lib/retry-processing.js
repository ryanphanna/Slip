const admin = require('firebase-admin');
const crypto = require('node:crypto');
const config = require('./config');
const { readReceipt, checkReceipt } = require('./receipt-checks');
const { receiptRecord } = require('./store');
const { parseReceiptFromBase64, parseReceiptFromText, photoReadNothing } = require('./receipt');
const { settingsId } = require('./settings');
const { downloadImages } = require('./image-store');
const { requireAuth } = require('./web-auth');
const {
  appError, invalidArgument, notFound, failedPrecondition, resourceExhausted,
} = require('./errors');

// Retry from Notifications: re-reads a failed receipt's stored photos or
// pasted text and, if it reads, saves the receipt and closes the failure.

const RETRY_CLAIM_STALE_MS = 3 * 60 * 1000;

// Atomically claims a failure for retry: rejects already-recovered or
// in-flight failures and enforces the per-account hourly retry limit, so
// repeated or concurrent calls cannot trigger extra Gemini calls.
async function claimRetry(db, failureRef, phone) {
  const limitRef = db.collection('retry_limits').doc(settingsId(phone));
  return db.runTransaction(async (tx) => {
    const failure = await tx.get(failureRef);
    if (!failure.exists || failure.get('from') !== phone) throw notFound('Processing failure not found');
    const status = failure.get('status');
    if (status === 'recovered') throw failedPrecondition('This receipt was already recovered');
    if (status === 'resolved') throw failedPrecondition('This item was already resolved');
    const startedAt = failure.get('retryStartedAt')?.toMillis?.() || 0;
    if (status === 'retrying' && Date.now() - startedAt < RETRY_CLAIM_STALE_MS) {
      throw failedPrecondition('A retry for this receipt is already in progress');
    }
    const paths = failure.get('imagePaths') || [];
    const sourceText = typeof failure.get('sourceText') === 'string' ? failure.get('sourceText').trim() : '';
    if (paths.length === 0 && !sourceText) throw invalidArgument('This failure has no stored image or text to retry');

    const limit = await tx.get(limitRef);
    const windowStart = limit.exists ? limit.get('windowStart') || 0 : 0;
    const inWindow = Date.now() - windowStart < config.RETRY_RATE_LIMIT_WINDOW_MS;
    const count = inWindow && limit.exists ? limit.get('count') || 0 : 0;
    if (count >= config.RETRY_RATE_LIMIT_PER_HOUR) {
      throw resourceExhausted('Too many retries. Try again later.');
    }
    const claimWindowStart = inWindow && limit.exists ? windowStart : Date.now();
    tx.set(limitRef, { from: phone, windowStart: claimWindowStart, count: count + 1 });

    const previousStatus = status === 'retrying' ? (failure.get('previousStatus') ?? 'failed') : (status ?? 'failed');
    const token = crypto.randomUUID();
    tx.set(failureRef, {
      status: 'retrying',
      // A stale takeover keeps the original pre-retry status, never 'retrying'.
      previousStatus,
      retryToken: token,
      retryWindowStart: claimWindowStart,
      retryStartedAt: admin.firestore.Timestamp.fromMillis(Date.now()),
    }, { merge: true });
    return {
      paths,
      sourceText,
      token,
      messageSid: failure.get('messageSid') || null,
      messagePart: failure.get('messagePart') ?? null,
      previousStatus,
      receivedAt: failure.get('createdAt')?.toDate?.() || new Date(),
      limitRef,
      windowStart: claimWindowStart,
    };
  });
}

async function retryProcessing(request) {
  const { phone } = requireAuth(request);
  const id = String(request.data?.id || '');
  if (!id) throw invalidArgument('Failure id is required');
  const db = admin.firestore();
  const failureRef = db.collection('processing_failures').doc(id);
  const { paths, sourceText, token, messageSid, messagePart, previousStatus, receivedAt, limitRef, windowStart } = await claimRetry(db, failureRef, phone);

  // Only the claim's owner may release it, and only while it is still held;
  // a superseded or finished claim is never overwritten. `refund` returns the
  // rate-limit slot when no Gemini result was obtained.
  const release = ({ refund, status, extra = {} }) => db.runTransaction(async (tx) => {
    const current = await tx.get(failureRef);
    if (current.get('status') !== 'retrying' || current.get('retryToken') !== token) return;
    if (refund) {
      const limit = await tx.get(limitRef);
      if (limit.exists && limit.get('windowStart') === windowStart && (limit.get('count') || 0) > 0) {
        tx.set(limitRef, { count: limit.get('count') - 1 }, { merge: true });
      }
    }
    tx.set(failureRef, {
      status: status || previousStatus,
      retryToken: null,
      ...extra,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  }).catch(() => {});

  // Same rule as the SMS path: an account's very first receipt is parsed on the Pro model.
  let isFirstReceipt = false;
  try {
    const existing = await db.collection('receipts').where('from', '==', phone).limit(1).get();
    isFirstReceipt = existing.empty;
  } catch (_) {
    // Not critical; fall back to the default model.
  }

  let receipt;
  let flags;
  try {
    let raw;
    if (paths.length > 0) {
      const images = await downloadImages(paths);
      raw = await parseReceiptFromBase64(images, undefined, isFirstReceipt);
      // Never save a blank receipt; the failure stays open to retry again.
      if (photoReadNothing(raw)) throw appError('nothing-read', "Still couldn't read anything from these photos");
    } else {
      // Text-only failure: re-parse the pasted text through the same text path SMS uses.
      raw = await parseReceiptFromText(sourceText, isFirstReceipt);
      const extractedNothing = raw.merchant == null && raw.total == null
        && (!Array.isArray(raw.items) || raw.items.length === 0);
      if (extractedNothing) throw appError('not-a-receipt', "That text didn't look like a receipt");
    }
    receipt = readReceipt(raw);
    ({ flags } = await checkReceipt(receipt, phone, { receivedAt, fromPhotos: paths.length > 0, skipResendCheck: true }));
  } catch (error) {
    if (error.code === 'not-a-receipt') {
      // The text was read fine but is not a receipt: retrying can never help, so
      // close the failure instead of leaving it retryable. The Gemini call was
      // made, so the rate-limit slot stays used.
      await release({ refund: false, status: 'resolved', extra: { resolution: 'not-a-receipt' } });
      throw failedPrecondition(error.message);
    }
    if (error.code === 'nothing-read') {
      // The reader ran, so the rate-limit slot stays used.
      await release({ refund: false });
      throw failedPrecondition(error.message);
    }
    await release({ refund: true });
    throw error;
  }

  const receiptRef = db.collection('receipts').doc();
  try {
    await db.runTransaction(async (tx) => {
      const current = await tx.get(failureRef);
      if (current.get('status') !== 'retrying' || current.get('retryToken') !== token) {
        throw failedPrecondition('This retry was superseded');
      }
      tx.set(receiptRef, receiptRecord(receipt, phone, messageSid, paths, {
        ...flags,
        ownerUid: request.auth.uid,
        ...(messagePart != null ? { messagePart } : {}),
        recoveredFromFailure: id,
      }));
      tx.set(failureRef, {
        status: 'recovered',
        recoveredReceiptId: receiptRef.id,
        retryToken: null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    });
  } catch (error) {
    if (error.code !== 'failed-precondition') await release({ refund: false });
    throw error;
  }
  return { id: receiptRef.id, ...receipt, ...flags };
}

module.exports = { retryProcessing, RETRY_CLAIM_STALE_MS };
