const { createFakeFirestore } = require('../test-helpers/fake-firestore');

jest.mock('firebase-admin', () => ({ firestore: jest.fn(), storage: jest.fn(), auth: jest.fn() }));
jest.mock('../lib/receipt', () => ({ parseReceiptFromBase64: jest.fn(), parseReceiptFromText: jest.fn() }));

const PHONE = '+14165551111';
process.env.ALLOWED_PHONES = PHONE;

const admin = require('firebase-admin');
const tokens = require('../lib/import-tokens');
const { handleMcp, extractToken } = require('../lib/mcp');

const T = `slip_pat_${'A'.repeat(43)}`;
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

describe('extractToken', () => {
  it('reads the path, with or without a trailing slash', () => {
    expect(extractToken({ path: `/t/${T}/mcp`, headers: {} })).toBe(T);
    expect(extractToken({ path: `/t/${T}/mcp/`, headers: {} })).toBe(T);
  });
  it('reads the Bearer header, unchanged', () => {
    expect(extractToken({ path: '/', headers: { authorization: `Bearer ${T}` } })).toBe(T);
    expect(extractToken({ headers: { Authorization: `bearer ${T}` } })).toBe(T);
    expect(extractToken({ headers: { authorization: `Basic ${T}` } })).toBe(null);
  });
  it('reads ?key=', () => {
    expect(extractToken({ path: '/', headers: {}, query: { key: T } })).toBe(T);
  });
  it('prefers path, then header, then key', () => {
    const other = `slip_pat_${'B'.repeat(43)}`;
    expect(extractToken({ path: `/t/${T}/mcp`, headers: { authorization: `Bearer ${other}` }, query: { key: other } })).toBe(T);
    expect(extractToken({ path: '/', headers: { authorization: `Bearer ${T}` }, query: { key: other } })).toBe(T);
  });
  it('does not fall back when the path form is wrong', () => {
    expect(extractToken({ path: `/t/${T}/other`, headers: { authorization: `Bearer ${T}` } })).toBe(null);
    expect(extractToken({ path: `/t/${T}`, headers: {}, query: { key: T } })).toBe(null);
  });
  it('returns null with no token, or a non-string key', () => {
    expect(extractToken({ path: '/', headers: {} })).toBe(null);
    expect(extractToken({ path: '/', headers: {}, query: { key: [T, T] } })).toBe(null);
    expect(extractToken({ path: '/', headers: {}, query: { key: 'x'.repeat(1000) } })).toBe(null);
  });
});

describe('handleMcp token sources', () => {
  let token;
  beforeEach(async () => {
    const fake = createFakeFirestore();
    admin.firestore.mockReturnValue(fake.db);
    admin.firestore.FieldValue = fake.db.FieldValue;
    admin.firestore.Timestamp = fake.db.Timestamp;
    admin.auth.mockReturnValue({ getUser: jest.fn(async () => ({ phoneNumber: PHONE })) });
    ({ token } = await tokens.createToken({ from: PHONE, uid: 'u1', label: 'x' }));
  });
  const run = (extra) => handleMcp({ method: 'POST', headers: {}, body: LIST, ...extra });

  it('authenticates from the path, header and key alike', async () => {
    for (const extra of [
      { path: `/t/${token}/mcp` },
      { path: `/t/${token}/mcp/` },
      { path: '/', headers: { authorization: `Bearer ${token}` } },
      { path: '/', query: { key: token } },
    ]) {
      const res = await run(extra);
      expect(res.status).toBe(200);
      expect(res.body.result.tools.map((t) => t.name)).toEqual(['create_receipt']);
    }
  });

  it('rejects malformed, unknown and missing tokens with the same 401, never echoing them', async () => {
    const unknown = `slip_pat_${'Z'.repeat(43)}`;
    for (const extra of [{ path: '/t/nope/mcp' }, { path: `/t/${unknown}/mcp` }, { path: '/', query: { key: 'nope' } }, { path: '/' }]) {
      const res = await run(extra);
      expect(res.status).toBe(401);
      expect(JSON.stringify(res)).not.toMatch(/nope|ZZZZ/);
    }
  });
});
