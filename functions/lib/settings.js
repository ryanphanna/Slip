const admin = require('firebase-admin');
const { invalidArgument } = require('./errors');

// healthAlertEnabled: the text when receipt reading looks broken (sent only to
// the owner, lib/health-alert.js).
const DEFAULT_SETTINGS = { monthlyDigestEnabled: true, healthAlertEnabled: true };
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS);

function settingsId(phone) {
  return String(phone || 'unknown').replace(/[^a-zA-Z0-9]/g, '');
}

async function getSettings(phone) {
  const doc = await admin.firestore().collection('settings').doc(settingsId(phone)).get();
  return { ...DEFAULT_SETTINGS, ...(doc.exists ? doc.data() : {}) };
}

// Saves the switches in `patch` (other keys are ignored) and returns every
// setting, so one switch saved never resets another on screen.
async function updateSettings(phone, patch) {
  const settings = {};
  for (const key of SETTING_KEYS) {
    if (patch?.[key] === undefined) continue;
    if (typeof patch[key] !== 'boolean') throw invalidArgument(`${key} must be a boolean`);
    settings[key] = patch[key];
  }
  if (!Object.keys(settings).length) {
    throw invalidArgument(`Send at least one of ${SETTING_KEYS.join(', ')} as a boolean`);
  }
  await admin.firestore().collection('settings').doc(settingsId(phone)).set({
    ...settings,
    from: phone,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
  return getSettings(phone);
}

module.exports = { DEFAULT_SETTINGS, settingsId, getSettings, updateSettings };
