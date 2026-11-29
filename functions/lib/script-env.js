const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Config for the local scripts in scripts/: values from the environment, then
// functions/.env, then Firebase secrets (via the firebase CLI).

const FUNCTIONS_ENV_PATH = path.join(__dirname, '..', '.env');

// Copies KEY=value lines from a .env file into process.env, never
// overwriting a value that is already set. A missing file is fine.
function loadDotenv(filePath = FUNCTIONS_ENV_PATH) {
  if (!fs.existsSync(filePath)) return;

  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match || process.env[match[1]]) continue;

    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

function getEnv(name, fallback = '') {
  return process.env[name] || fallback;
}

// A Firebase secret (version SMOKE_SECRET_VERSION, default 1), or '' when the
// CLI isn't available or the secret doesn't exist.
function getSecret(name) {
  const version = process.env.SMOKE_SECRET_VERSION || '1';
  try {
    return execFileSync('firebase', ['functions:secrets:access', `${name}@${version}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (_) {
    return '';
  }
}

function getConfig(name, fallback = '') {
  return getEnv(name) || getSecret(name) || fallback;
}

function requireConfig(name) {
  const value = getConfig(name);
  if (!value) {
    throw new Error(`Missing required config: ${name}`);
  }
  return value;
}

module.exports = { loadDotenv, getEnv, getSecret, getConfig, requireConfig, FUNCTIONS_ENV_PATH };
