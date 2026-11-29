// Parsing for comma-separated phone lists (ALLOWED_PHONES, REPLAY_FROM).
// No dependencies, so runtime-health and scripts can use it without loading
// the allowlist (which itself depends on runtime-health).

function normalizePhone(phone) {
  if (typeof phone !== 'string') return '';
  return phone.trim();
}

// "+1416..., +1647..." -> ['+1416...', '+1647...'].
function parsePhones(raw) {
  return String(raw || '')
    .split(',')
    .map(normalizePhone)
    .filter(Boolean);
}

module.exports = { normalizePhone, parsePhones };
