// Online with accounts: only logged-in riders get in, and they bring a profile.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io } = require('socket.io-client');
const fake = require('./fake-firebase');

process.env.ONLINE = '1';
process.env.PORT = '0';
process.env.CONFIG_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'motocomm-')), 'config.json');
fs.writeFileSync(process.env.CONFIG_FILE, JSON.stringify(fake.config));
const server = require('../server.js');

const ask = (s, ev, data) => new Promise((r) => s.emit(ev, data, r));

(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const url = `http://localhost:${server.address().port}`;
  const connect = () => io(url, { transports: ['websocket'], forceNew: true });
  assert.deepStrictEqual(await (await fetch(`${url}/config.json`)).json(), { online: true, firebase: fake.config.firebase });

  const a = connect();
  const now = Math.floor(Date.now() / 1000);
  const bad = {
    missing: undefined,
    nonsense: 'a.b.c',
    expired: fake.token('u1', { body: { exp: now - 5 } }),
    'for another project': fake.token('u1', { body: { aud: 'other' } }),
    'from another issuer': fake.token('u1', { body: { iss: 'https://example.com' } }),
    'signed by someone else': fake.token('u1', {}, fake.otherKey),
    unsigned: fake.token('u1', { header: { alg: 'none' } }),
  };
  for (const [what, idToken] of Object.entries(bad)) {
    assert.ok(!(await ask(a, 'account', { idToken })).ok, `login ${what}`);
    assert.match((await ask(a, 'room:create', { name: 'A' })).reason, /Log in/, `create, login ${what}`);
  }

  assert.ok((await ask(a, 'account', { idToken: fake.token('u1') })).ok);
  const photo = `data:image/jpeg;base64,${'A'.repeat(1000)}`;
  const room = await ask(a, 'room:create', { name: 'A', bike: ' Honda  Click ', photo });
  assert.ok(room.ok);
  assert.deepStrictEqual(room.members.map(({ name, bike, photo: p }) => [name, bike, p]), [['A', 'Honda Click', photo]]);

  const b = connect();
  assert.match((await ask(b, 'room:join', { code: room.code, name: 'B' })).reason, /Log in/);
  assert.match((await ask(b, 'room:rejoin', { code: room.code, name: 'B' })).reason, /Log in/);
  assert.ok((await ask(b, 'account', { idToken: fake.token('u2') })).ok);
  const joined = new Promise((r) => a.once('room:member-joined', r));
  assert.ok((await ask(b, 'room:join', { code: room.code, name: 'B', bike: 'X'.repeat(99), photo: 'data:image/svg+xml;base64,AAAA' })).ok);
  const rider = await joined;
  assert.strictEqual(rider.bike.length, 40);
  assert.strictEqual(rider.photo, '');
  console.log('accounts: ok');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
