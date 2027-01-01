/*
 * Minimal TURN relay (RFC 5766 subset): UDP over IPv4, one shared login.
 * Just what browsers need to pass encrypted WebRTC audio through this server
 * when two phones can't reach each other directly.
 */
const crypto = require('crypto');
const dgram = require('dgram');

const COOKIE = 0x2112a442;
const REALM = 'motocomm';
const USER = 'rider';
const LIFETIME_S = 600;
const PERMISSION_MS = 300000;

const ALLOCATE = 0x003, REFRESH = 0x004, PERMISSION = 0x008, CHANNEL_BIND = 0x009;
const BINDING_REQUEST = 0x001, SEND_INDICATION = 0x016, DATA_INDICATION = 0x017;
const SUCCESS = 0x100, ERROR = 0x110;
const A = {
  USERNAME: 0x006, INTEGRITY: 0x008, ERROR_CODE: 0x009, CHANNEL: 0x00c, LIFETIME: 0x00d, PEER: 0x012,
  DATA: 0x013, REALM: 0x014, NONCE: 0x015, RELAYED: 0x016, FAMILY: 0x017, TRANSPORT: 0x019, MAPPED: 0x020,
};

function attr(type, value) {
  const v = Buffer.from(value);
  const out = Buffer.alloc(4 + Math.ceil(v.length / 4) * 4);
  out.writeUInt16BE(type, 0);
  out.writeUInt16BE(v.length, 2);
  v.copy(out, 4);
  return out;
}

function uint32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

// XOR-encoded IPv4 address, as used by every address attribute we send.
function xorAddress({ address, port }) {
  const b = Buffer.alloc(8);
  b[1] = 1;
  b.writeUInt16BE(port ^ (COOKIE >>> 16), 2);
  address.split('.').forEach((n, i) => { b[4 + i] = Number(n) ^ (COOKIE >>> (24 - i * 8)); });
  return b;
}

function readPeer(v) {
  if (v.length !== 8 || v[1] !== 1) return null; // not IPv4
  return {
    address: [0, 1, 2, 3].map((i) => (v[4 + i] ^ (COOKIE >>> (24 - i * 8))) & 255).join('.'),
    port: v.readUInt16BE(2) ^ (COOKIE >>> 16),
  };
}

function message(type, txId, attrs, key) {
  const body = Buffer.concat(attrs);
  const head = Buffer.alloc(20);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(body.length + (key ? 24 : 0), 2);
  head.writeUInt32BE(COOKIE, 4);
  txId.copy(head, 8);
  const msg = Buffer.concat([head, body]);
  if (!key) return msg;
  return Buffer.concat([msg, attr(A.INTEGRITY, crypto.createHmac('sha1', key).update(msg).digest())]);
}

// -> { type, txId, attrs: [[type, value]], get, signedBy(key) } or null if malformed
function parse(buf) {
  if (buf.length < 20 || buf.readUInt32BE(4) !== COOKIE || buf.readUInt16BE(2) + 20 > buf.length) return null;
  const attrs = [];
  let integrityAt = -1;
  for (let o = 20; o + 4 <= buf.length;) {
    const type = buf.readUInt16BE(o);
    const len = buf.readUInt16BE(o + 2);
    if (o + 4 + len > buf.length) return null;
    if (type === A.INTEGRITY) integrityAt = o;
    attrs.push([type, buf.subarray(o + 4, o + 4 + len)]);
    if (type === A.INTEGRITY) break; // whatever follows is not signed
    o += 4 + Math.ceil(len / 4) * 4;
  }
  const get = (type) => (attrs.find((a) => a[0] === type) || [])[1];
  return {
    type: buf.readUInt16BE(0),
    txId: Buffer.from(buf.subarray(8, 20)),
    attrs,
    get,
    signed: integrityAt >= 0,
    signedBy(key) {
      const signedPart = Buffer.from(buf.subarray(0, integrityAt));
      signedPart.writeUInt16BE(integrityAt + 4, 2); // length as it was when signed: up to and including INTEGRITY
      const want = crypto.createHmac('sha1', key).update(signedPart).digest();
      const got = get(A.INTEGRITY);
      return got.length === want.length && crypto.timingSafeEqual(got, want);
    },
  };
}

function startRelay({ ip, port, password, lifetime = LIFETIME_S }) {
  const key = crypto.createHash('md5').update(`${USER}:${REALM}:${password}`).digest();
  // shortcut: one nonce per server start, rotate it if the relay ever faces the internet
  const nonce = crypto.randomBytes(16).toString('hex');
  const calls = new Map(); // "ip:port" of a phone -> its relayed call
  const warn = (e) => console.warn('Voice relay:', e.message);

  const main = dgram.createSocket('udp4');
  main.on('error', warn);

  function endCall(id) {
    const call = calls.get(id);
    if (!call) return;
    calls.delete(id);
    call.socket.close();
  }

  function permitted(call, address) {
    return (call.permissions.get(address) || 0) > Date.now();
  }

  // phone -> other rider
  function forward(call, peer, data) {
    if (!call || !call.ready || !peer || !peer.port || !permitted(call, peer.address)) return;
    call.sent++;
    call.socket.send(data, peer.port, peer.address);
  }

  // other rider -> phone
  function deliver(call, from, data) {
    if (!permitted(call, from.address)) { call.refused.add(from.address); return; }
    call.received++;
    const channel = call.channelOf.get(`${from.address}:${from.port}`);
    let out;
    if (channel) {
      const head = Buffer.alloc(4);
      head.writeUInt16BE(channel, 0);
      head.writeUInt16BE(data.length, 2);
      out = Buffer.concat([head, data]);
    } else {
      out = message(DATA_INDICATION, crypto.randomBytes(12), [attr(A.PEER, xorAddress(from)), attr(A.DATA, data)]);
    }
    main.send(out, call.phone.port, call.phone.address);
  }

  main.on('message', (buf, phone) => {
    const id = `${phone.address}:${phone.port}`;
    const call = calls.get(id);

    if (buf.length >= 4 && buf[0] >> 6 === 1) { // ChannelData
      const len = buf.readUInt16BE(2);
      if (call && 4 + len <= buf.length) forward(call, call.channels.get(buf.readUInt16BE(0)), buf.subarray(4, 4 + len));
      return;
    }
    const req = parse(buf);
    if (!req) return;

    if (req.type === SEND_INDICATION) {
      const peer = req.get(A.PEER);
      const data = req.get(A.DATA);
      if (peer && data) forward(call, readPeer(peer), data);
      return;
    }
    const reply = (msg) => main.send(msg, phone.port, phone.address);
    if (req.type === BINDING_REQUEST) {
      reply(message(BINDING_REQUEST | SUCCESS, req.txId, [attr(A.MAPPED, xorAddress(phone))]));
      return;
    }
    if (![ALLOCATE, REFRESH, PERMISSION, CHANNEL_BIND].includes(req.type)) return;

    const ok = (attrs = []) => reply(message(req.type | SUCCESS, req.txId, attrs, key));
    const fail = (code, text, extra = [], signKey = key) => reply(message(req.type | ERROR, req.txId,
      [attr(A.ERROR_CODE, Buffer.concat([Buffer.from([0, 0, Math.floor(code / 100), code % 100]), Buffer.from(text)])), ...extra], signKey));
    const challenge = [attr(A.REALM, REALM), attr(A.NONCE, nonce)];

    if (!req.signed || String(req.get(A.USERNAME)) !== USER || !req.signedBy(key)) return fail(401, 'Unauthorized', challenge, null);
    if (String(req.get(A.NONCE)) !== nonce) return fail(438, 'Stale Nonce', challenge, null);

    if (req.type === ALLOCATE) {
      const granted = (c) => ok([
        attr(A.RELAYED, xorAddress({ address: ip, port: c.socket.address().port })),
        attr(A.MAPPED, xorAddress(phone)),
        attr(A.LIFETIME, uint32(lifetime)),
      ]);
      if (call) {
        if (!call.txId.equals(req.txId)) return fail(437, 'Allocation Mismatch');
        if (call.ready) granted(call); // our answer got lost and the phone asked again
        return;
      }
      if ((req.get(A.TRANSPORT) || [])[0] !== 17) return fail(442, 'Unsupported Transport Protocol');
      if ((req.get(A.FAMILY) || [1])[0] !== 1) return fail(440, 'Address Family not Supported');
      const fresh = {
        phone, txId: req.txId, socket: dgram.createSocket('udp4'), ready: false,
        permissions: new Map(), channels: new Map(), channelOf: new Map(), sent: 0, received: 0, refused: new Set(), expires: Date.now() + lifetime * 1000,
      };
      calls.set(id, fresh);
      setTimeout(() => {
        if (phone.address === ip && !fresh.sent) return; // the server phone asks once per network it has
        console.log(`[relay] ${id}: sent ${fresh.sent}, received ${fresh.received}, allows ${[...fresh.permissions.keys()].join(' ') || 'nobody'}, refused ${[...fresh.refused].join(' ') || 'nobody'}`);
      }, 6000).unref();
      fresh.socket.on('error', (e) => {
        warn(e);
        if (!fresh.ready) { calls.delete(id); fail(508, 'Insufficient Capacity'); }
      });
      fresh.socket.on('message', (data, from) => deliver(fresh, from, data));
      fresh.socket.bind(0, ip, () => { fresh.ready = true; granted(fresh); });
      return;
    }

    if (!call || !call.ready) return fail(437, 'Allocation Mismatch');

    if (req.type === REFRESH) {
      const asked = req.get(A.LIFETIME);
      if (asked && asked.length === 4 && asked.readUInt32BE(0) === 0) {
        endCall(id);
        return ok([attr(A.LIFETIME, uint32(0))]);
      }
      call.expires = Date.now() + lifetime * 1000;
      return ok([attr(A.LIFETIME, uint32(lifetime))]);
    }

    const peers = req.attrs.filter((a) => a[0] === A.PEER).map((a) => readPeer(a[1]));
    if (!peers.length) return fail(400, 'Bad Request');
    if (peers.includes(null)) return fail(443, 'Peer Address Family Mismatch');
    if (req.type === CHANNEL_BIND) {
      const number = req.get(A.CHANNEL) && req.get(A.CHANNEL).length === 4 ? req.get(A.CHANNEL).readUInt16BE(0) : 0;
      const peerId = `${peers[0].address}:${peers[0].port}`;
      const old = call.channels.get(number);
      const taken = (old && `${old.address}:${old.port}` !== peerId) || (call.channelOf.has(peerId) && call.channelOf.get(peerId) !== number);
      if (number < 0x4000 || number > 0x7ffe || taken) return fail(400, 'Bad Request');
      call.channels.set(number, peers[0]);
      call.channelOf.set(peerId, number);
    }
    for (const p of peers) call.permissions.set(p.address, Date.now() + PERMISSION_MS);
    ok();
  });

  main.bind(port, ip);
  const sweep = setInterval(() => {
    for (const [id, call] of calls) if (call.ready && call.expires < Date.now()) endCall(id);
  }, 10000);
  sweep.unref();

  return { urls: `turn:${ip}:${port}?transport=udp`, username: USER, credential: password };
}

module.exports = { startRelay };
