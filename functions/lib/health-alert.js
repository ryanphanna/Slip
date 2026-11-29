const admin = require('firebase-admin');
const { GEMINI_ACCOUNT_ERROR } = require('./errors');
const { getSettings } = require('./settings');

// Texts the owner when receipt reading looks broken. Silent when healthy, and
// each kind of problem is texted at most once per ALERT_REPEAT_MS.
const LOOKBACK_MS = 24 * 60 * 60 * 1000;
const ALERT_REPEAT_MS = 24 * 60 * 60 * 1000;
const MIN_FAILURES = 3;          // fewer failures than this never alert on their own
const FAILURE_RATE_ALERT = 0.5;  // share of receipt attempts that failed
const FAILURE_STREAK_ALERT = 3;  // this many failures in a row, newest first
const WEBHOOK_FAILURES_ALERT = 1;
const STATE_COLLECTION = 'system';
const STATE_DOC = 'health_alert';

const millis = (value) => value?.toMillis?.() ?? (value instanceof Date ? value.getTime() : Number(value) || 0);

// failures: [{ createdAtMs, error }], receipts: [{ createdAtMs }]
function evaluateHealth({ failures = [], receipts = [], webhookFailures = [], geminiKeyMissing = false }) {
  const problems = [];

  const attempts = [
    ...failures.map(f => ({ at: f.createdAtMs, failed: true })),
    ...receipts.map(r => ({ at: r.createdAtMs, failed: false })),
  ].sort((a, b) => b.at - a.at);
  let streak = 0;
  while (streak < attempts.length && attempts[streak].failed) streak += 1;
  const rate = attempts.length ? failures.length / attempts.length : 0;
  if (failures.length >= MIN_FAILURES && (rate >= FAILURE_RATE_ALERT || streak >= FAILURE_STREAK_ALERT)) {
    problems.push({
      kind: 'failures',
      message: `${failures.length} of ${attempts.length} receipts failed in the last 24h${streak >= FAILURE_STREAK_ALERT ? ` (last ${streak} in a row)` : ''}.`,
    });
  }

  const geminiErrors = failures.filter(f => GEMINI_ACCOUNT_ERROR.test(f.error || ''));
  if (geminiKeyMissing) {
    problems.push({ kind: 'gemini', message: 'Gemini API key is missing.' });
  } else if (geminiErrors.length) {
    problems.push({
      kind: 'gemini',
      message: `Gemini key or quota error on ${geminiErrors.length} receipt(s): ${String(geminiErrors[0].error).slice(0, 120)}`,
    });
  }

  if (webhookFailures.length >= WEBHOOK_FAILURES_ALERT) {
    problems.push({
      kind: 'webhook',
      message: `Twilio couldn't reach the sms webhook for ${webhookFailures.length} text(s) (error 11200). Run npm run check:webhook-health.`,
    });
  }

  return problems;
}

function pickAlertsToSend(problems, lastSentByKind = {}, now = Date.now()) {
  return problems.filter(p => !(lastSentByKind[p.kind] && now - lastSentByKind[p.kind] < ALERT_REPEAT_MS));
}

function buildAlertText(problems) {
  return `Slip health check: receipt reading may be broken.\n${problems.map(p => `- ${p.message}`).join('\n')}`;
}

async function loadRecent(db, collection, sinceMs) {
  const snap = await db.collection(collection).where('createdAt', '>=', new Date(sinceMs)).get();
  return snap.docs.map(doc => ({ createdAtMs: millis(doc.get('createdAt')), error: doc.get('error') }));
}

// listWebhookFailures(sinceMs) -> 11200 messages; if it throws, that check is
// skipped (logged) and the Firestore-based checks still run.
async function runHealthAlert({ phone, sendSms, listWebhookFailures, geminiKeyMissing = false, now = Date.now(), logger = console }) {
  const db = admin.firestore();
  const sinceMs = now - LOOKBACK_MS;
  const [failures, receipts] = await Promise.all([
    loadRecent(db, 'processing_failures', sinceMs),
    loadRecent(db, 'receipts', sinceMs),
  ]);

  let webhookFailures = [];
  if (listWebhookFailures) {
    try {
      webhookFailures = await listWebhookFailures(sinceMs);
    } catch (error) {
      logger.error('Health check: Twilio message list failed', { error: error.message });
    }
  }

  const problems = evaluateHealth({ failures, receipts, webhookFailures, geminiKeyMissing });
  const stateRef = db.collection(STATE_COLLECTION).doc(STATE_DOC);
  const stateSnap = await stateRef.get();
  const lastSentByKind = (stateSnap.exists && stateSnap.data().lastSentAt) || {};
  const toSend = pickAlertsToSend(problems, lastSentByKind, now);
  const result = { problems: problems.map(p => p.kind), sent: [] };

  if (!toSend.length) return result;
  if (!phone) {
    logger.error('Health check found problems but has no phone to text', { kinds: toSend.map(p => p.kind) });
    return result;
  }

  // Turned off in Settings: still logged, never texted or marked as sent.
  const { healthAlertEnabled } = await getSettings(phone);
  if (healthAlertEnabled === false) {
    logger.info('Health check found problems; alert texts are off in Settings', { kinds: toSend.map(p => p.kind) });
    return { ...result, muted: true };
  }

  await sendSms(phone, buildAlertText(toSend));
  const lastSentAt = { ...lastSentByKind };
  for (const p of toSend) lastSentAt[p.kind] = now;
  await stateRef.set({ lastSentAt }, { merge: true });
  return { ...result, sent: toSend.map(p => p.kind) };
}

module.exports = {
  LOOKBACK_MS, ALERT_REPEAT_MS, MIN_FAILURES, FAILURE_RATE_ALERT, FAILURE_STREAK_ALERT, WEBHOOK_FAILURES_ALERT,
  GEMINI_ACCOUNT_ERROR, evaluateHealth, pickAlertsToSend, buildAlertText, runHealthAlert,
};
