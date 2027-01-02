// A phone on the same network finds a room by its code.
process.env.PORT = '0';
const assert = require('assert');
const dgram = require('dgram');
const { io } = require('socket.io-client');
const { FIND_PORT } = require('../find-room');
const server = require('../server.js');

(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  const host = io(`https://localhost:${port}`, { rejectUnauthorized: false });
  const { code } = await new Promise((r) => host.emit('room:create', { name: 'A' }, r));
  const udp = dgram.createSocket('udp4');
  const answers = [];
  udp.on('message', (m) => answers.push(m.toString()));
  for (const text of ['MOTOCOMM?XXXX', 'hello', `MOTOCOMM?${code}`]) udp.send(text, FIND_PORT, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 500));
  assert.deepStrictEqual(answers, [`MOTOCOMM!${code}:${port}`]);
  console.log('finding rooms: ok');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
