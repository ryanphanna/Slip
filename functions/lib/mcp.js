const { authenticateToken, isWellFormedToken, SCOPE, READ_SCOPE, READ_WRITE_SCOPE } = require('./import-tokens');
const { importReceipt } = require('./import-receipt');
const { INPUT_SCHEMA } = require('./import-schema');
const { READ_TOOLS, runReadTool } = require('./mcp-read-tools');
const { MCP_CODES } = require('./errors');

const MAX_BODY_BYTES = 64 * 1024;
const PROTOCOL_VERSION = '2025-03-26';

const TOOL = {
  name: 'create_receipt',
  description: 'Save one structured receipt to the Slip account this token belongs to. Read the receipt yourself and submit the fields; Slip does no image parsing on this path. Reuse the same idempotencyKey when retrying.',
  inputSchema: INPUT_SCHEMA,
};

// A token sees and can call only its own scope's tools: import tokens can
// only add receipts, read tokens can only look them up, read-and-add tokens
// get both sets.
const TOOLS_BY_SCOPE = { [SCOPE]: [TOOL], [READ_SCOPE]: READ_TOOLS, [READ_WRITE_SCOPE]: [...READ_TOOLS, TOOL] };
const toolsFor = (scope) => TOOLS_BY_SCOPE[scope] || [];

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const toolText = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });

const MAX_AUTH_HEADER_LENGTH = 300;

function bearer(headers) {
  const value = headers?.authorization || headers?.Authorization || '';
  if (typeof value !== 'string' || value.length > MAX_AUTH_HEADER_LENGTH) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(value);
  return match ? match[1] : null;
}

// Connectors like claude.ai can't send a header, so the token may also ride in
// the link: /t/<token>/mcp (first choice) or ?key=<token> on the plain endpoint.
// Order: path, Bearer header, ?key=. A malformed token anywhere is rejected, never
// replaced by a later source. Nothing here is ever logged or echoed back.
const PATH_TOKEN = /^\/t\/([^/]+)\/mcp\/?$/;

function extractToken({ path, headers, query }) {
  if (typeof path === 'string' && path.startsWith('/t/')) {
    const match = PATH_TOKEN.exec(path);
    return match ? match[1] : null;
  }
  const fromHeader = bearer(headers);
  if (fromHeader) return fromHeader;
  const key = query?.key;
  return typeof key === 'string' && key.length <= MAX_AUTH_HEADER_LENGTH ? key : null;
}

// One response for every kind of bad credential (missing, malformed, unknown,
// revoked, no longer allowed), so callers learn nothing about which it was.
const UNAUTHORIZED = () => ({
  status: 401,
  headers: { 'WWW-Authenticate': 'Bearer realm="slip"' },
  body: rpcError(null, -32001, 'Invalid or revoked token'),
});

// Stateless MCP over HTTP (JSON responses). Returns { status, body, headers? }.
async function handleMcp({ method, headers, body, rawLength, path, query }) {
  if (method !== 'POST') return { status: 405, headers: { Allow: 'POST' }, body: rpcError(null, -32000, 'Use POST') };
  // Everything up to the token lookup is free of I/O, so junk requests are
  // turned away before they can occupy the single instance.
  const size = rawLength > 0 ? rawLength : JSON.stringify(body || '').length;
  if (size > MAX_BODY_BYTES) {
    return { status: 413, body: rpcError(null, -32600, 'Request too large') };
  }

  const token = extractToken({ path, headers, query });
  if (!isWellFormedToken(token)) return UNAUTHORIZED();

  const identity = await authenticateToken(token);
  if (!identity) return UNAUTHORIZED();

  if (!body || Array.isArray(body) || typeof body !== 'object' || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    return { status: 400, body: rpcError(body?.id, -32600, 'Invalid JSON-RPC request') };
  }
  const { id, method: rpc, params } = body;

  if (id === undefined) return { status: 202, body: null }; // notification

  switch (rpc) {
    case 'initialize':
      return { status: 200, body: rpcResult(id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'slip', version: '1' } }) };
    case 'ping':
      return { status: 200, body: rpcResult(id, {}) };
    case 'tools/list':
      return { status: 200, body: rpcResult(id, { tools: toolsFor(identity.scope) }) };
    case 'tools/call': {
      const tool = toolsFor(identity.scope).find((t) => t.name === params?.name);
      if (!tool) return { status: 200, body: rpcError(id, -32602, 'Unknown tool') };
      if (tool !== TOOL) {
        try {
          const { text, data } = await runReadTool(tool.name, identity.from, params.arguments);
          // Summary first, then the same data as JSON for clients that ignore structuredContent.
          return { status: 200, body: rpcResult(id, { content: [{ type: 'text', text }, { type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false }) };
        } catch (err) {
          return { status: 200, body: rpcResult(id, toolText(err.code === 'invalid-argument' ? err.message : 'Could not look that up. Try again later.', true)) };
        }
      }
      try {
        const result = await importReceipt(identity, params.arguments);
        return { status: 200, body: rpcResult(id, { ...toolText(JSON.stringify(result)), structuredContent: result }) };
      } catch (err) {
        const known = MCP_CODES.includes(err.code);
        return { status: 200, body: rpcResult(id, toolText(known ? err.message : 'Could not save the receipt. Try again later.', true)) };
      }
    }
    default:
      return { status: 200, body: rpcError(id, -32601, 'Method not found') };
  }
}

module.exports = { handleMcp, extractToken, MAX_BODY_BYTES };
