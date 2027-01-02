// Online mode: plain HTTP behind a web host, longer codes, no code guessing.
process.env.ONLINE = '1';
process.env.PORT = '0';
const assert = require('assert');
const { io } = require('socket.io-client');
const server = require('../server.js');

const once = (s, ev) => new Promise((r) => s.once(ev, r));
const ask = (s, ev, data) => new Promise((r) => s.emit(ev, data, r));

(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const url = `http://localhost:${server.address().port}`;
  const connect = () => io(url, { transports: ['websocket'], forceNew: true });

  for (const p of ['/', '/icons/icon-192.png', '/icons/icon-512.png', '/manifest.webmanifest']) {
    assert.strictEqual((await fetch(url + p)).status, 200, p);
  }

  const a = connect();
  const ice = await once(a, 'voice:ice-servers');
  assert.match(JSON.stringify(ice), /stun:/);
  const room = await ask(a, 'room:create', { name: 'A' });
  assert.match(room.code, /^[A-Z2-9]{6}$/);

  const b = connect();
  assert.ok((await ask(b, 'room:join', { code: room.code.toLowerCase(), name: 'B' })).ok);

  const guesser = connect();
  const cut = once(guesser, 'disconnect');
  for (let i = 0; i < 5; i++) {
    assert.ok(!(await ask(guesser, 'room:join', { code: 'XXXX' })).ok);
    assert.ok(!(await ask(guesser, 'room:rejoin', { code: 'XXXX' })).ok);
  }
  await cut;
  assert.ok(a.connected && b.connected);
  console.log('online mode: ok');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
