// Only these phone numbers (E.164 format) can submit receipts.
// Set in .env as ALLOWED_PHONES=+14165551234
// Find your number in E.164 format: +1 followed by area code and number, no spaces.
// Missing allowlist config fails closed.
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const { readConfigValue } = require('./runtime-health');
const { normalizePhone, parsePhones } = require('./phones');

const allowedPhonesSecret = defineSecret('ALLOWED_PHONES');

function rawAllowedPhones() {
  return readConfigValue('ALLOWED_PHONES', allowedPhonesSecret).value;
}

// Every number on ALLOWED_PHONES, in order ([] when unset).
function allowedPhones() {
  return parsePhones(rawAllowedPhones());
}

// The owner is the first ALLOWED_PHONES number (null when unset).
function ownerPhone() {
  return allowedPhones()[0] || null;
}

function isAllowed(phone) {
  const raw = rawAllowedPhones();
  if (!raw) {
    logger.error('ALLOWED_PHONES is not set. Rejecting request.');
    return false;
  }

  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) return false;

  return new Set(parsePhones(raw)).has(normalizedPhone);
}

module.exports = { isAllowed, allowedPhones, ownerPhone, parsePhones };
