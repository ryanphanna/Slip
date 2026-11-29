// Errors with a `.code` the callers can act on. Plain Error objects (no
// subclass), so `name`, `instanceof` and message handling stay the same.

// Codes the web callables pass through to the browser as-is. Anything else
// (including the MCP-only codes below) becomes 'internal'. Every entry must be
// a code Firebase's HttpsError accepts.
const CALLABLE_CODES = Object.freeze([
  'unauthenticated',
  'not-found',
  'invalid-argument',
  'permission-denied',
  'failed-precondition',
  'resource-exhausted',
]);

// Codes the MCP endpoint shows to the caller verbatim.
const MCP_CODES = Object.freeze(['invalid-argument', 'rate-limited', 'conflict']);

function appError(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details) error.details = details;
  return error;
}

const unauthenticated = (message) => appError('unauthenticated', message);
const permissionDenied = (message) => appError('permission-denied', message);
const invalidArgument = (message, details) => appError('invalid-argument', message, details);
const notFound = (message) => appError('not-found', message);
const failedPrecondition = (message) => appError('failed-precondition', message);
const resourceExhausted = (message) => appError('resource-exhausted', message);
const rateLimited = (message) => appError('rate-limited', message);
const conflict = (message) => appError('conflict', message);

// A Gemini error caused by the account, not the receipt: a bad or missing key,
// no permission, or quota used up. SDK errors look like "[429 Too Many
// Requests] Resource has been exhausted (e.g. check quota)" or
// "[400 Bad Request] API key not valid".
const GEMINI_ACCOUNT_ERROR = /\[(401|403|429)\b|quota|RESOURCE_EXHAUSTED|resource has been exhausted|API[_ ]key|PERMISSION_DENIED/i;
const isGeminiAccountError = (error) => GEMINI_ACCOUNT_ERROR.test(error?.message || String(error || ''));

// The HttpsError code a callable should report for this error.
function callableCode(error) {
  return CALLABLE_CODES.includes(error?.code) ? error.code : 'internal';
}

module.exports = {
  CALLABLE_CODES,
  MCP_CODES,
  appError,
  unauthenticated,
  permissionDenied,
  invalidArgument,
  notFound,
  failedPrecondition,
  resourceExhausted,
  rateLimited,
  conflict,
  callableCode,
  GEMINI_ACCOUNT_ERROR,
  isGeminiAccountError,
};
