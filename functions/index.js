const { onRequest, onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { defineSecret, defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');

// Polyfill firebase-admin v14 top-level service getters for compatibility
if (!admin.firestore) {
  const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
  admin.firestore = getFirestore;
  admin.firestore.FieldValue = FieldValue;
  admin.firestore.Timestamp = Timestamp;
}
if (!admin.auth) {
  // Lazy: firebase-admin/auth pulls in ESM-only deps that break Jest at load time.
  admin.auth = (...args) => require('firebase-admin/auth').getAuth(...args);
}
if (!admin.storage) {
  const { getStorage } = require('firebase-admin/storage');
  admin.storage = getStorage;
}

const { validateTwilioSignature, sendSms } = require('./lib/twilio');
const { isMessageProcessed, checkRateLimit } = require('./lib/store');
const { isAllowed, allowedPhones, ownerPhone } = require('./lib/allowlist');
const { queueReceiptMessage, processQueuedMessage, maskPhone, INBOX } = require('./lib/sms-inbox');
const { commandReply, oops } = require('./lib/sms-commands');
const { sendMonthlyDigest, sendWeeklyBudgetCheck } = require('./lib/digest');
const { summarizeRuntimeHealth } = require('./lib/runtime-health');
const webApi = require('./lib/web-api');
const { retryProcessing } = require('./lib/retry-processing');
const { importTargetReceipts } = require('./lib/target-import');
const { handleMcp } = require('./lib/mcp');
const { purgeOldFailures } = require('./lib/retention');
const { runHealthAlert } = require('./lib/health-alert');
const { checkWebhookHealth } = require('./lib/webhook-health');
const config = require('./lib/config');
const { callableCode } = require('./lib/errors');

admin.initializeApp({
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET || 'slip-c742b.firebasestorage.app',
});

const twilioAccountSid = defineSecret('TWILIO_ACCOUNT_SID');
const twilioAuthToken = defineSecret('TWILIO_AUTH_TOKEN');
const twilioPhoneNumber = defineSecret('TWILIO_PHONE_NUMBER');
const geminiApiKey = defineSecret('GEMINI_API_KEY');
const allowedPhonesSecret = defineSecret('ALLOWED_PHONES');
const webhookUrlSecret = defineSecret('WEBHOOK_URL');

let startupHealthLogged = false;

// Twilio's "received, nothing more to say" answer. Replies go out via sendSms.
function twimlOk(res) {
  res.set('Content-Type', 'text/xml');
  res.send('<Response/>');
}

exports.sms = onRequest(
  {
    secrets: [
      twilioAccountSid,
      twilioAuthToken,
      twilioPhoneNumber,
      geminiApiKey,
      allowedPhonesSecret,
      webhookUrlSecret,
    ],
    timeoutSeconds: config.FUNCTION_TIMEOUT_SECONDS,
    memory: '512MiB',
    concurrency: 1,
    minInstances: 1,
  },

  async (req, res) => {
    if (!startupHealthLogged) {
      logger.info('Startup runtime health', summarizeRuntimeHealth({
        twilioAccountSid,
        twilioAuthToken,
        twilioPhoneNumber,
        geminiApiKey,
        allowedPhones: allowedPhonesSecret,
        webhookUrl: webhookUrlSecret,
      }));
      startupHealthLogged = true;
    }

    if (req.method !== 'POST') {
      res.status(405).send('Method Not Allowed');
      return;
    }

    if (!req.body || typeof req.body !== 'object') {
      res.status(400).send('Bad Request');
      return;
    }

    const from = req.body.From;
    const maskedFrom = maskPhone(from);
    const numMedia = Number.parseInt(req.body.NumMedia || '0', 10);
    const messageSid = req.body.MessageSid;

    if (!from || typeof from !== 'string') {
      logger.warn('Rejected request with missing From value', { messageSid });
      res.status(400).send('Bad Request');
      return;
    }

    if (!Number.isFinite(numMedia) || numMedia < 0) {
      logger.warn('Rejected request with invalid NumMedia', { messageSid, numMedia: req.body.NumMedia });
      res.status(400).send('Bad Request');
      return;
    }

    const allowedSender = isAllowed(from);
    const signatureValid = validateTwilioSignature(req);

    if (!signatureValid) {
      logger.warn('Unauthorized Twilio webhook request', {
        messageSid,
        from: maskedFrom,
        allowedSender,
      });
      res.status(403).send('Forbidden');
      return;
    }


    if (!allowedSender) {
      logger.warn('Rejected request from unlisted number', { messageSid, from: maskedFrom });
      twimlOk(res);
      return;
    }

    // Fail open like the rate limit: a Firestore hiccup must not hang the request.
    // Duplicates are still caught later by the saved-receipt duplicate check.
    let alreadyProcessed = false;
    try {
      alreadyProcessed = await isMessageProcessed(messageSid);
    } catch (err) {
      logger.error('isMessageProcessed failed, continuing without idempotency check', { messageSid, error: err.message });
    }
    if (alreadyProcessed) {
      logger.info('Message already processed (idempotency)', { messageSid });
      twimlOk(res);
      return;
    }

    const rateLimit = await checkRateLimit(from).catch(err => {
      logger.error('checkRateLimit failed, allowing request', { messageSid, error: err.message });
      return null;
    });
    if (rateLimit && (rateLimit === true || rateLimit.exceeded)) {
      const reason = rateLimit.reason || 'hourly';
      logger.warn('Rate limit exceeded', { messageSid, from: maskedFrom, reason });
      const msg = reason === 'daily'
        ? `${oops()} You've hit your daily limit (${config.RATE_LIMIT_PER_DAY} receipts). Come back tomorrow!`
        : `${oops()} Slow down! You've hit the hourly limit (${config.RATE_LIMIT_PER_HOUR} receipts/hr). Try again in a bit.`;
      await sendSms(from, msg);
      twimlOk(res);
      return;
    }


    if (numMedia > config.MAX_MEDIA_ATTACHMENTS) {
      await sendSms(from, `${oops()} I can only handle ${config.MAX_MEDIA_ATTACHMENTS} photos at a time. Try sending one receipt at a time.`);
      twimlOk(res);
      return;
    }

    // Text commands get their reply straight away; anything else is a receipt.
    if (numMedia === 0) {
      const reply = await commandReply(from, req.body.Body);
      if (reply !== null) {
        await sendSms(from, reply);
        twimlOk(res);
        return;
      }
    }

    // Receipt parsing (Gemini) can take longer than Twilio's 15s webhook
    // timeout, and work done after answering may be CPU-throttled. So the text
    // is saved for processSms (below) and Twilio is answered only after that
    // save; the reply arrives via sendSms (RYN-112).
    try {
      const queued = await queueReceiptMessage({ body: req.body, from, messageSid, numMedia });
      if (queued === 'duplicate') logger.info('Message already waiting to be read (idempotency)', { messageSid });
    } catch (err) {
      logger.error('Could not queue receipt text', { messageSid, from: maskedFrom, error: err.message });
      await Promise.resolve(sendSms(from, `${oops()} I couldn't take that receipt just now. Please send it again in a minute.`)).catch(() => {});
    }
    twimlOk(res);
  }
);

// Reads each receipt text the sms webhook saved, saves the receipt(s) and
// texts back. No automatic retries: failures are recorded for Retry in the
// web app instead, and a re-run could save a receipt twice.
exports.processSms = onDocumentCreated(
  {
    document: `${INBOX}/{messageId}`,
    secrets: [twilioAccountSid, twilioAuthToken, twilioPhoneNumber, geminiApiKey, allowedPhonesSecret, webhookUrlSecret],
    timeoutSeconds: config.FUNCTION_TIMEOUT_SECONDS,
    memory: '512MiB',
    concurrency: 1, // like sms: photo buffers and Gemini payloads fill 512MiB
    retry: false,
  },
  (event) => processQueuedMessage(event.data)
);

const SCHEDULED_SECRETS = [twilioAccountSid, twilioAuthToken, twilioPhoneNumber, allowedPhonesSecret];

exports.monthlyDigest = onSchedule(
  { schedule: '0 9 1 * *', timeZone: 'America/Toronto', secrets: SCHEDULED_SECRETS },
  async () => {
    const phones = allowedPhones();
    const results = await Promise.allSettled(phones.map(p => sendMonthlyDigest(p)));
    results.forEach((r, i) => {
      if (r.status === 'rejected') logger.error('Monthly digest failed', { phone: phones[i], error: r.reason?.message });
    });
  }
);

exports.weeklyBudgetCheck = onSchedule(
  { schedule: '0 18 * * 0', timeZone: 'America/Toronto', secrets: SCHEDULED_SECRETS },
  async () => {
    const phones = allowedPhones();
    const results = await Promise.allSettled(phones.map(p => sendWeeklyBudgetCheck(p)));
    results.forEach((r, i) => {
      if (r.status === 'rejected') logger.error('Weekly budget check failed', { phone: phones[i], error: r.reason?.message });
    });
  }
);

// Daily cleanup of finished processing failures (and their now-unused images).
// Dry-run by default: set FAILURE_RETENTION_DRY_RUN=false to actually delete.
const failureRetentionDryRun = defineString('FAILURE_RETENTION_DRY_RUN', { default: 'true' });
exports.purgeOldFailures = onSchedule(
  { schedule: '30 3 * * *', timeZone: 'America/Toronto', timeoutSeconds: 300, memory: '256MiB' },
  async () => {
    const dryRun = failureRetentionDryRun.value() !== 'false';
    try {
      const counts = await purgeOldFailures({ dryRun });
      logger.info('Failure retention run', counts);
    } catch (error) {
      logger.error('Failure retention run failed', { error: error.message });
    }
  }
);

// Texts the owner (first ALLOWED_PHONES number) when receipt reading looks broken:
// a failure spike or streak, Gemini key/quota errors, or Twilio webhook errors.
// Silent when healthy; each problem kind is texted at most once a day. The
// owner can turn the texts off in Settings.
exports.healthAlert = onSchedule(
  { schedule: '0 9,15,21 * * *', timeZone: 'America/Toronto', secrets: [...SCHEDULED_SECRETS, geminiApiKey] },
  async () => {
    try {
      const twilioClient = require('twilio')(twilioAccountSid.value(), twilioAuthToken.value());
      const result = await runHealthAlert({
        phone: ownerPhone(),
        sendSms,
        listWebhookFailures: (sinceMs) => checkWebhookHealth(twilioClient, { sinceMs }),
        geminiKeyMissing: !summarizeRuntimeHealth({ geminiApiKey }).hasGeminiApiKey,
        logger,
      });
      logger.info('Health check run', result);
    } catch (error) {
      logger.error('Health check run failed', { error: error.message });
    }
  }
);

// Browser API. Firestore and Storage remain server-only; every operation is
// scoped to the verified phone number in the Firebase Auth token.
// Callables read ALLOWED_PHONES (via requireAuth), so every one must bind the
// secret. `secrets` adds any others the handler needs (Gemini for retry).
function callable(handler, { secrets = [], ...options } = {}) {
  const wrapped = async (request) => {
    try {
      return await handler(request);
    } catch (error) {
      throw new HttpsError(callableCode(error), error.message || 'Request failed');
    }
  };
  return onCall({ ...options, secrets: [allowedPhonesSecret, ...secrets] }, wrapped);
}

exports.listReceipts = callable(webApi.listReceipts);
exports.getReceipt = callable(webApi.getReceipt);
exports.updateReceipt = callable(webApi.updateReceipt);
exports.addReceipt = callable(webApi.addReceipt);
exports.deleteReceipt = callable(webApi.deleteReceipt);
exports.listFlaggedReceipts = callable(webApi.listFlaggedReceipts);
exports.listStatementCharges = callable(webApi.listStatementCharges);
exports.exportReceipts = callable(webApi.exportReceipts);
exports.getReceiptImageUrls = callable(webApi.getReceiptImageUrls);
exports.listProcessingFailures = callable(webApi.listProcessingFailures);
exports.listNotifications = callable(webApi.listNotifications);
exports.getMonthlyRecap = callable(webApi.getMonthlyRecap);
exports.setCategoryBudget = callable(webApi.setCategoryBudget);
exports.getYearSummary = callable(webApi.getYearSummary);
exports.getSubscriptions = callable(webApi.getSubscriptions);
exports.getAccounts = callable(webApi.getAccounts);
exports.getPoints = callable(webApi.getPoints);
exports.getProcessingFailureImageUrls = callable(webApi.getProcessingFailureImageUrls);
// Gemini parsing can take up to GEMINI_TIMEOUT_MS per attempt; keep well above the
// default. Retry re-reads with Gemini, so it needs the key bound (RYN-75).
exports.retryProcessing = callable(retryProcessing, { timeoutSeconds: config.FUNCTION_TIMEOUT_SECONDS, secrets: [geminiApiKey] });
exports.importTargetReceipts = callable(importTargetReceipts);
exports.listItems = callable(webApi.listItems);
exports.updateItem = callable(webApi.updateItem);
exports.getSettings = callable(webApi.getUserSettings);
exports.updateSettings = callable(webApi.updateUserSettings);
exports.createImportToken = callable(webApi.createImportToken);
exports.listImportTokens = callable(webApi.listImportTokens);
exports.revokeImportToken = callable(webApi.revokeImportToken);

// Remote MCP endpoint for user-owned AI assistants. Import tokens get only
// create_receipt; read-only tokens get only the lookup tools (lib/mcp-read-tools.js).
// The token may also be in the link (/t/<token>/mcp or ?key=) for claude.ai; never log req.url or req.path.
// No Gemini secret is bound, so this path cannot make Gemini calls.
// One request at a time on one instance keeps the hourly rate-limit count race-free.
exports.mcp = onRequest({ memory: '256MiB', concurrency: 1, maxInstances: 1, secrets: [allowedPhonesSecret] }, async (req, res) => {
  try {
    const rawLength = Number(req.headers['content-length']) || (req.rawBody ? req.rawBody.length : 0);
    const result = await handleMcp({ method: req.method, headers: req.headers, body: req.body, rawLength, path: req.path, query: req.query });
    for (const [key, value] of Object.entries(result.headers || {})) res.set(key, value);
    if (result.body === null) return res.status(result.status).end();
    return res.status(result.status).json(result.body);
  } catch (error) {
    logger.error('MCP handler failed', { error: error.message });
    return res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } });
  }
});
