const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('child_process', () => ({ execFileSync: jest.fn() }));

const { execFileSync } = require('child_process');
const { loadDotenv, getEnv, getSecret, getConfig, requireConfig, FUNCTIONS_ENV_PATH } = require('../lib/script-env');

const KEYS = ['SE_PLAIN', 'SE_DOUBLE', 'SE_SINGLE', 'SE_SET', 'SE_MISSING', 'SMOKE_SECRET_VERSION'];
let dir;

beforeEach(() => {
  for (const key of KEYS) delete process.env[key];
  execFileSync.mockReset();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'script-env-'));
});

afterEach(() => {
  for (const key of KEYS) delete process.env[key];
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('loadDotenv', () => {
  it('reads KEY=value lines, strips quotes, skips comments and keeps values already set', () => {
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, '# comment\nSE_PLAIN=one\nSE_DOUBLE="two words"\nSE_SINGLE=\'three\'\nnot a line\nSE_SET=from-file\n');
    process.env.SE_SET = 'from-env';

    loadDotenv(file);

    expect(process.env.SE_PLAIN).toBe('one');
    expect(process.env.SE_DOUBLE).toBe('two words');
    expect(process.env.SE_SINGLE).toBe('three');
    expect(process.env.SE_SET).toBe('from-env');
  });

  it('ignores a missing file and defaults to functions/.env', () => {
    expect(() => loadDotenv(path.join(dir, 'nope.env'))).not.toThrow();
    expect(FUNCTIONS_ENV_PATH).toBe(path.join(__dirname, '..', '.env'));
  });
});

describe('config lookups', () => {
  it('prefers the environment, then a Firebase secret, then the fallback', () => {
    process.env.SE_SET = 'env';
    expect(getConfig('SE_SET')).toBe('env');
    expect(execFileSync).not.toHaveBeenCalled();

    execFileSync.mockReturnValue('secret\n');
    expect(getConfig('SE_MISSING')).toBe('secret');
    expect(execFileSync).toHaveBeenCalledWith('firebase', ['functions:secrets:access', 'SE_MISSING@1'], expect.any(Object));

    execFileSync.mockImplementation(() => { throw new Error('no CLI'); });
    expect(getConfig('SE_MISSING', 'fallback')).toBe('fallback');
    expect(getEnv('SE_MISSING', 'fb')).toBe('fb');
  });

  it('reads the secret version from SMOKE_SECRET_VERSION', () => {
    process.env.SMOKE_SECRET_VERSION = '3';
    execFileSync.mockReturnValue('v3');
    expect(getSecret('SE_MISSING')).toBe('v3');
    expect(execFileSync.mock.calls[0][1]).toEqual(['functions:secrets:access', 'SE_MISSING@3']);
  });

  it('requireConfig names a missing value', () => {
    execFileSync.mockReturnValue('');
    expect(() => requireConfig('SE_MISSING')).toThrow('Missing required config: SE_MISSING');
  });
});
