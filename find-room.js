// Lets the Android app find a room by its code alone: it asks every address on
// the hotspot or router "who has room ABCD?", and the server that does answers
// with its port. Browsers can't do this, so iPhones scan the QR code instead.
const dgram = require('dgram');

const FIND_PORT = 47624; // also in Network.kt

function answerRoomSearches(rooms, port) {
  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('message', (msg, from) => {
    const code = /^MOTOCOMM\?([A-Z0-9]{4})$/.exec(msg.toString('latin1'))?.[1];
    if (code && rooms.has(code)) udp.send(`MOTOCOMM!${code}:${port}`, from.port, from.address);
  });
  udp.on('error', (err) => {
    console.log(`Riders can't find this server by code alone: ${err.message}`);
    udp.close();
  });
  udp.bind(FIND_PORT);
  udp.unref();
}

module.exports = { answerRoomSearches, FIND_PORT };
