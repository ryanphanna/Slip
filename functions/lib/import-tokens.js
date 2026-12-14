const admin = require('firebase-admin');
const crypto = require('node:crypto');
const { isAllowed } = require('./allowlist');
const { invalidArgument, notFound } = require('./errors');

const TOKEN_PREFIX = 'slip_pat_';
// Import tokens can only add receipts; read tokens can only look them up;
// read-and-add tokens (for your own assistant) can do both.
// Token docs from before scopes existed have `receipts:write` (or nothing),
// which both mean import. Any other stored value is not a working token.
const SCOPE = 'receipts:write';
const READ_SCOPE = 'receipts:read';
const READ_WRITE_SCOPE = 'receipts:readwrite';
const SCOPES = [SCOPE, READ_SCOPE, READ_WRITE_SCOPE];
const ACCESS_BY_SCOPE = { [SCOPE]: 'import', [READ_SCOPE]: 'read', [READ_WRITE_SCOPE]: 'readwrite' };
const SCOPE_BY_ACCESS = { read: READ_SCOPE, readwrite: READ_WRITE_SCOPE };
const scopeOf = (stored) => (stored == null ? SCOPE : stored);
const LAST_USED_THROTTLE_MS = 60 * 1000;
const MAX_ACTIVE_TOKENS = 10;

// Tokens are TOKEN_PREFIX + 32 random bytes in base64url (43 chars). Anything
// else cannot be one of ours, so it can be rejected without any I/O.
const TOKEN_SHAPE = /^slip_pat_[A-Za-z0-9_-]{43}$/;
function isWellFormedToken(token) {
  return typeof token === 'string' && TOKEN_SHAPE.test(token);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function publicId(hash) {
  return hash.slice(0, 16);
}

// Only the SHA-256 hash is stored (doc id). The raw token is returned once.
// `access` is what the web app sends: 'read' makes a read-only token, 'readwrite' a
// read-and-add token, anything else an import token, so no arbitrary scope string is ever stored.
async function createToken({ from, uid, label, access }) {
  const scope = SCOPE_BY_ACCESS[access] || SCOPE;
  const clean = typeof label === 'string' ? label.trim().slice(0, 60) : '';
  const db = admin.firestore();
  const existing = await db.collection('import_tokens').where('from', '==', from).get();
  if (existing.docs.filter((d) => !d.get('revokedAt')).length >= MAX_ACTIVE_TOKENS) {
    throw invalidArgument(`You can have at most ${MAX_ACTIVE_TOKENS} active tokens. Revoke one first.`);
  }
  const token = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  const hash = hashToken(token);
  await db.collection('import_tokens').doc(hash).set({
    from,
    uid,
    label: clean || 'AI assistant',
    scope,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    lastUsedAt: null,
    revokedAt: null,
  });
  return { token, id: publicId(hash), label: clean || 'AI assistant', access: ACCESS_BY_SCOPE[scope] };
}

async function listTokens(from) {
  const snapshot = await admin.firestore().collection('import_tokens').where('from', '==', from).get();
  return snapshot.docs
    .map((doc) => ({
      id: publicId(doc.id),
      label: doc.get('label'),
      access: ACCESS_BY_SCOPE[scopeOf(doc.get('scope'))] || 'import',
      createdAt: doc.get('createdAt')?.toMillis?.() || null,
      lastUsedAt: doc.get('lastUsedAt')?.toMillis?.() || null,
      revoked: Boolean(doc.get('revokedAt')),
    }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

async function revokeToken(from, id) {
  const snapshot = await admin.firestore().collection('import_tokens').where('from', '==', from).get();
  const match = snapshot.docs.find((doc) => publicId(doc.id) === String(id));
  if (!match) throw notFound('Token not found');
  await match.ref.set({ revokedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  return { id: String(id), revoked: true };
}

// Resolves a raw bearer token to its account. Returns null for anything
// unknown or revoked; never reveals which.
async function authenticateToken(rawToken) {
  if (!isWellFormedToken(rawToken)) return null;
  const hash = hashToken(rawToken);
  const ref = admin.firestore().collection('import_tokens').doc(hash);
  const doc = await ref.get();
  if (!doc.exists || doc.get('revokedAt')) return null;
  const scope = scopeOf(doc.get('scope'));
  if (!SCOPES.includes(scope)) return null;
  // Tokens stop working if the number is removed from the allowlist.
  if (!isAllowed(doc.get('from'))) return null;

  // The token is only valid while its Firebase user still owns the phone number.
  try {
    const user = await admin.auth().getUser(doc.get('uid'));
    if (!user.phoneNumber || user.phoneNumber !== doc.get('from')) return null;
  } catch {
    return null;
  }

  const lastUsed = doc.get('lastUsedAt')?.toMillis?.() || 0;
  if (Date.now() - lastUsed > LAST_USED_THROTTLE_MS) {
    await ref.set({ lastUsedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
  }
  return { tokenId: publicId(hash), from: doc.get('from'), uid: doc.get('uid'), scope };
}

module.exports = { isWellFormedToken, TOKEN_PREFIX, SCOPE, READ_SCOPE, READ_WRITE_SCOPE, MAX_ACTIVE_TOKENS, hashToken, createToken, listTokens, revokeToken, authenticateToken };
