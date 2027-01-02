// A stand-in for Google's login and profile database, for tests without internet.
// Answers the same requests as the Firebase emulators and signs real tokens.
const crypto = require('crypto');
const http = require('http');
const { KEYS_URL } = require('../accounts');

const PROJECT = 'test-project';
const config = { server: '', firebase: { apiKey: 'test-key', projectId: PROJECT, googleClientId: '' } };
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const keys = [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }];

function token(uid, change = {}, key = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const text = `${part({ alg: 'RS256', kid: 'k1', ...change.header })}.${part({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, iat: now, exp: now + 3600, ...change.body })}`;
  return `${text}.${crypto.sign('RSA-SHA256', Buffer.from(text), key).toString('base64url')}`;
}

// The server under test fetches Google's keys from here.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, o) => (String(url) === KEYS_URL
  ? Promise.resolve(new Response(JSON.stringify({ keys }), { headers: { 'cache-control': 'max-age=60' } })) : realFetch(url, o));

const accounts = new Map(); // email -> { uid, password }
const profiles = new Map(); // uid -> Firestore fields
const uidOf = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url')).sub;

/** Answers one request: { status, body }. `url` is the real Google address or a path holding it. */
function answer(method, url, text, headers) {
  const fail = (status, message) => ({ status, body: { error: { code: status, message } } });
  const auth = headers.authorization;
  if (text && !/json|urlencoded/.test(headers['content-type'])) return fail(400, 'Invalid content-type'); // as the real one
  const json = () => JSON.parse(text || '{}');
  const login = (email, uid) => ({ status: 200, body: { localId: uid, email, idToken: token(uid), refreshToken: `refresh-${uid}`, expiresIn: '3600' } });
  if (url.includes('accounts:signUp')) {
    const { email, password } = json();
    if (accounts.has(email)) return fail(400, 'EMAIL_EXISTS');
    if (password.length < 6) return fail(400, 'WEAK_PASSWORD : Password should be at least 6 characters');
    accounts.set(email, { uid: `u${accounts.size + 1}`, password });
    return login(email, accounts.get(email).uid);
  }
  if (url.includes('accounts:signInWithPassword')) {
    const { email, password } = json();
    const a = accounts.get(email);
    return a && a.password === password ? login(email, a.uid) : fail(400, 'INVALID_LOGIN_CREDENTIALS');
  }
  if (url.includes('accounts:sendOobCode')) return { status: 200, body: { email: json().email } };
  if (url.includes('securetoken.googleapis.com')) {
    const uid = new URLSearchParams(text).get('refresh_token').replace('refresh-', '');
    return { status: 200, body: { id_token: token(uid), refresh_token: `refresh-${uid}`, expires_in: '3600', user_id: uid } };
  }
  const uid = /documents\/users\/(\w+)/.exec(url)?.[1];
  if (!uid || uidOf((auth || '').replace('Bearer ', '') || token('')) !== uid) return fail(403, 'PERMISSION_DENIED');
  if (method === 'PATCH') profiles.set(uid, json().fields);
  return profiles.has(uid) ? { status: 200, body: { fields: profiles.get(uid) } } : fail(404, 'NOT_FOUND');
}

/** The same over HTTP, for the app on an emulator. */
function serve() {
  return http.createServer((req, res) => {
    let text = '';
    req.on('data', (d) => { text += d; }).on('end', () => {
      const { status, body } = answer(req.method, req.url, text, req.headers);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  }).listen(0);
}

/** And for a page in Playwright. */
async function intercept(context) {
  await context.route(/^https:\/\/(identitytoolkit|securetoken|firestore)\.googleapis\.com\//, async (route) => {
    const req = route.request();
    const { status, body } = answer(req.method(), req.url(), req.postData(), req.headers());
    await route.fulfill({ status, json: body, headers: { 'access-control-allow-origin': '*' } });
  });
}

module.exports = { config, token, serve, intercept, otherKey: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey };
