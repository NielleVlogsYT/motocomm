// Checks the proof of login (a Firebase ID token) that a rider's app sends.
const crypto = require('crypto');

const KEYS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let keys = [];
let keysUntil = 0;

async function publicKey(kid) {
  if (Date.now() > keysUntil) {
    const res = await fetch(KEYS_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Google keys: ${res.status}`);
    keys = (await res.json()).keys;
    const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') || '');
    keysUntil = Date.now() + (maxAge ? maxAge[1] * 1000 : 3600000);
  }
  return keys.find((k) => k.kid === kid);
}

/** Returns the account's id, or null if the token isn't a valid login for this project. */
async function accountId(idToken, projectId) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3 || idToken.length > 8000) return null;
  let header, body;
  try {
    [header, body] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url')));
  } catch { return null; }
  if (!header || !body || header.alg !== 'RS256') return null;
  const now = Date.now() / 1000;
  if (body.aud !== projectId || body.iss !== `https://securetoken.google.com/${projectId}`) return null;
  if (!(body.exp > now) || !(body.iat <= now + 300) || typeof body.sub !== 'string' || !body.sub) return null;
  const jwk = await publicKey(header.kid);
  if (!jwk) return null;
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  return ok ? body.sub : null;
}

module.exports = { accountId, KEYS_URL };
