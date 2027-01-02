const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const socketIo = require('socket.io');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { startRelay } = require('./turn-relay');
const { accountId } = require('./accounts');
const { answerRoomSearches } = require('./find-room');
const config = require(process.env.CONFIG_FILE || './config.json'); // public values: the apps get them too

const app = express();

// ---------- Room state ----------
const MAX_ROOM_SIZE = 6;
// ONLINE=1: reachable over the internet, behind a host that handles HTTPS.
// Otherwise: a phone or PC on the riders' own hotspot, with its own certificate.
const ONLINE = process.env.ONLINE === '1';
// Online, riders have accounts. On a hotspot there is no internet to check them with.
const ACCOUNTS = ONLINE && !!config.firebase.projectId;
// Anyone can reach an online server, so its codes are too long to guess.
const CODE_LENGTH = ONLINE ? 6 : 4;
const MAX_WRONG_CODES = 10; // per connection
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I/L/O/0/1 (shout-proof)
// How long a disconnected rider's seat (and voice mesh) is held while their
// phone has the screen off / is in a tunnel. Rebindable in tests.
// `REJOIN_GRACE_MS=0` is honored (seat reaped immediately).
const graceEnv = parseInt(process.env.REJOIN_GRACE_MS, 10);
const REJOIN_GRACE_MS = Number.isFinite(graceEnv) ? Math.max(0, graceEnv) : 120000;
const rooms = new Map(); // code -> { code, hostId, locked, members: Map<socketId, {name, online, rejoinToken}> }

function cleanText(raw, max) {
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// What the others see of a rider. The photo is a small JPEG as a data: address.
function cleanProfile({ name, bike, photo } = {}) {
  const ok = typeof photo === 'string' && photo.length <= 30000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(photo);
  return { name: cleanText(name, 24) || 'Rider', bike: cleanText(bike, 40), photo: ok ? photo : '' };
}

function makeCode() {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return out;
}

// Secret handed to a member on join: proves "the same rider is back" after
// their socket was killed (screen off, tunnel, OS backgrounding). Only ever
// sent in the create/join/rejoin response — never broadcast to other riders.
function makeToken() {
  return crypto.randomBytes(16).toString('hex');
}

function memberList(room) {
  const list = [];
  for (const [id, m] of room.members) {
    list.push({ id, name: m.name, bike: m.bike, photo: m.photo, online: !!m.online, isHost: id === room.hostId });
  }
  return list;
}

// Shared tail of member removal: empty-room cleanup, member-left notification
// and host promotion (longest-standing member takes over). Callers must have
// already deleted the member entry from room.members.
function afterRemoval(room, removedId, { notifyLeft = true } = {}) {
  if (room.members.size === 0) {
    rooms.delete(room.code);
    console.log(`Room ${room.code} closed (empty).`);
    return;
  }
  if (notifyLeft) {
    io.to('room:' + room.code).emit('room:member-left', { id: removedId });
  }
  if (room.hostId === removedId) {
    const [nextHostId] = room.members.keys(); // Map keeps insertion order
    room.hostId = nextHostId;
    io.to('room:' + room.code).emit('room:host-changed', {
      newHostId: nextHostId,
      members: memberList(room),
    });
    console.log(`Host of room ${room.code} promoted: ${nextHostId}`);
  }
}

// Remove a member from their room. Handles: empty-room cleanup,
// host promotion (longest-standing member takes over) and notifications.
function removeMember(socket, { notifyLeft = true } = {}) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.data.roomCode = null;
  socket.leave('room:' + code);
  if (!room || !room.members.has(socket.id)) return;

  const m = room.members.get(socket.id);
  if (m && m.reapTimer) clearTimeout(m.reapTimer);
  room.members.delete(socket.id);
  afterRemoval(room, socket.id, { notifyLeft });
}

// ---------- IP detection (hotspot-friendly) ----------
function getLocalIPAddress() {
  const interfaces = os.networkInterfaces();
  for (const pass of [/wlan|ap|swlan|p2p|rndis/i, /./]) {
    for (const interfaceName in interfaces) {
      for (const networkAddress of interfaces[interfaceName]) {
        if (networkAddress.family === 'IPv4' && !networkAddress.internal && pass.test(interfaceName)) {
          return networkAddress.address;
        }
      }
    }
  }
  return '127.0.0.1';
}

// ---------- HTTP ----------
const server = ONLINE ? http.createServer(app) : https.createServer({
  key: fs.readFileSync(path.join(__dirname, 'server.key')),
  cert: fs.readFileSync(path.join(__dirname, 'server.crt')),
}, app);
const io = socketIo(server, {
  pingInterval: 20000,
  // Tolerate ~80 s of network silence (Android throttles a screen-off phone's
  // radio) before declaring a rider dead. Their seat is then held for the
  // rejoin grace window on top of this.
  pingTimeout: 60000,
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/config.json', (req, res) => {
  res.set('Cache-Control', 'no-cache').json({ online: ONLINE, firebase: ACCOUNTS ? config.firebase : null });
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Lets a page that was left open across an update notice that it is outdated.
const appVersion = crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'index.html'))).digest('hex');

// ---------- Voice relay (TURN) ----------
// Phones on a hotspot can't always reach each other directly (the phone that
// IS the hotspot may hide that address from its browser; some hotspots block
// guest-to-guest traffic). Every rider can reach this server, so it relays the
// encrypted audio when no direct path works.
const relays = new Map(); // server IP a rider connected to -> ICE server entry
const relayPassword = crypto.randomBytes(16).toString('hex');

// Online, phones find each other with public STUN servers. Most web hosts can't
// run our UDP relay; without TURN_URL the audio falls back to this server.
const onlineIceServers = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
if (process.env.TURN_URL) {
  onlineIceServers.push({ urls: process.env.TURN_URL, username: process.env.TURN_USERNAME, credential: process.env.TURN_PASSWORD });
}

function iceServersFor(ip) {
  if (ONLINE) return onlineIceServers;
  // UDP, same number as the HTTPS port
  if (!relays.has(ip)) relays.set(ip, startRelay({ ip, port: server.address().port, password: relayPassword }));
  return [relays.get(ip)];
}

// Cuts off a connection that keeps guessing room codes.
function wrongCode(socket, cb, reason) {
  cb({ ok: false, reason });
  socket.data.wrongCodes = (socket.data.wrongCodes || 0) + 1;
  if (socket.data.wrongCodes >= MAX_WRONG_CODES) socket.disconnect(true);
}

// ---------- Signaling (room-scoped) ----------
io.on('connection', (socket) => {
  console.log('Rider device linked:', socket.id);
  const ip = socket.request.socket.localAddress; // undefined if they already hung up
  if (ip) socket.emit('voice:ice-servers', iceServersFor(ip));
  socket.emit('app:version', appVersion);

  // Proof of login, sent before creating or joining a room online.
  socket.on('account', async ({ idToken } = {}, cb = () => {}) => {
    if (typeof cb !== 'function') return;
    if (!ACCOUNTS) return cb({ ok: true });
    try {
      socket.data.account = await accountId(idToken, config.firebase.projectId);
      cb({ ok: !!socket.data.account });
    } catch (e) {
      console.log('Could not check a login:', e.message);
      cb({ ok: false });
    }
  });
  const loggedOut = () => ACCOUNTS && !socket.data.account;
  const LOG_IN = { ok: false, login: true, reason: 'Log in to create or join a room.' };

  socket.on('room:create', (rider = {}, cb = () => {}) => {
    if (typeof cb !== 'function') return;
    if (loggedOut()) return cb(LOG_IN);
    let code = null;
    for (let tries = 0; tries < 50; tries++) {
      const candidate = makeCode();
      if (!rooms.has(candidate)) { code = candidate; break; }
    }
    if (!code) return cb({ ok: false, reason: 'Server is busy — could not allocate a room code. Try again.' });

    removeMember(socket, { notifyLeft: true });
    const rejoinToken = makeToken();
    rooms.set(code, {
      code,
      hostId: socket.id,
      locked: false,
      members: new Map([[socket.id, { ...cleanProfile(rider), online: false, rejoinToken }]]),
    });
    socket.data.roomCode = code;
    socket.join('room:' + code);
    console.log(`Room ${code} created by ${socket.id}`);
    cb({
      ok: true,
      code,
      selfId: socket.id,
      hostId: socket.id,
      locked: false,
      members: memberList(rooms.get(code)),
      rejoinToken,
    });
  });

  socket.on('room:join', (rider = {}, cb = () => {}) => {
    if (typeof cb !== 'function') return;
    if (loggedOut()) return cb(LOG_IN);
    const norm = String(rider.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const room = rooms.get(norm);
    if (!room) return wrongCode(socket, cb, 'No room with that code. Check with the host.');
    if (room.locked) return cb({ ok: false, reason: 'Room is locked by the host.' });
    if (room.members.size >= MAX_ROOM_SIZE) {
      return cb({ ok: false, reason: `Room is full (max ${MAX_ROOM_SIZE} riders).` });
    }

    removeMember(socket, { notifyLeft: true });
    const rejoinToken = makeToken();
    room.members.set(socket.id, { ...cleanProfile(rider), online: false, rejoinToken });
    socket.data.roomCode = norm;
    socket.join('room:' + norm);
    console.log(`${socket.id} joined room ${norm} (${room.members.size}/${MAX_ROOM_SIZE})`);
    cb({
      ok: true,
      code: norm,
      selfId: socket.id,
      hostId: room.hostId,
      locked: room.locked,
      members: memberList(room),
      rejoinToken,
    });
    socket.to('room:' + norm).emit('room:member-joined', memberList(room).find((m) => m.id === socket.id));
  });

  // A rider whose socket died (screen off, tunnel, OS kill) comes back with
  // their rejoin token. If their seat is still held (grace window), the room
  // rebinds the SAME member entry to the new socket id — the WebRTC mesh on
  // every other phone keeps running untouched, so their audio never drops.
  // If the seat already expired, they come in as a fresh member and their
  // client rebuilds the mesh.
  socket.on('room:rejoin', (rider = {}, cb = () => {}) => {
    if (typeof cb !== 'function') return;
    const { code, token } = rider;
    const norm = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const room = rooms.get(norm);
    if (room && token) {
      for (const [oldId, m] of room.members) {
        if (!m.rejoinToken || m.rejoinToken !== token) continue;
        clearTimeout(m.reapTimer);
        removeMember(socket, { notifyLeft: true }); // hygiene if this socket was somewhere else
        // Re-key the seat WITHOUT moving it: the Map's insertion order is the
        // "longest-standing member" queue used for host promotion, so the
        // rebinding rider must keep their original position.
        const rebound = new Map();
        for (const [id, entry] of room.members) rebound.set(id === oldId ? socket.id : id, entry);
        room.members = rebound;
        // If the seat's previous socket is still registered server-side (a
        // half-open connection this client already abandoned), evict it now:
        // it must not linger in the room's broadcast channel or fire a late
        // disconnect against a seat it no longer owns. Nulling roomCode first
        // makes its disconnect bookkeeping a clean no-op.
        const stale = io.sockets.sockets.get(oldId);
        if (stale) {
          stale.data.roomCode = null;
          stale.disconnect(true);
        }
        if (room.hostId === oldId) room.hostId = socket.id;
        socket.data.roomCode = norm;
        socket.join('room:' + norm);
        console.log(`${socket.id} rebound to ${oldId}'s seat in room ${norm} (${room.members.size}/${MAX_ROOM_SIZE})`);
        cb({
          ok: true,
          code: norm,
          selfId: socket.id,
          hostId: room.hostId,
          locked: room.locked,
          resumed: true,
          members: memberList(room),
        });
        socket.to('room:' + norm).emit('room:member-rejoined', { oldId, id: socket.id, name: m.name, online: !!m.online });
        return;
      }
    }
    if (!room) return wrongCode(socket, cb, 'That room has ended. Create or join another one.');
    if (loggedOut()) return cb(LOG_IN);
    if (token && room.revokedTokens && room.revokedTokens.has(token)) {
      return cb({ ok: false, reason: 'You were removed from this room by the host.' });
    }
    if (room.locked) return cb({ ok: false, reason: 'Room is locked by the host.' });
    if (room.members.size >= MAX_ROOM_SIZE) {
      return cb({ ok: false, reason: `Room is full (max ${MAX_ROOM_SIZE} riders).` });
    }
    removeMember(socket, { notifyLeft: true });
    const rejoinToken = makeToken();
    room.members.set(socket.id, { ...cleanProfile(rider), online: false, rejoinToken });
    socket.data.roomCode = norm;
    socket.join('room:' + norm);
    console.log(`${socket.id} rejoined room ${norm} as a fresh member (${room.members.size}/${MAX_ROOM_SIZE})`);
    cb({
      ok: true,
      code: norm,
      selfId: socket.id,
      hostId: room.hostId,
      locked: room.locked,
      resumed: false,
      members: memberList(room),
      rejoinToken,
    });
    socket.to('room:' + norm).emit('room:member-joined', memberList(room).find((m) => m.id === socket.id));
  });

  socket.on('room:leave', () => removeMember(socket, { notifyLeft: true }));

  // Targeted WebRTC relay: description | candidate | bye, only between room members.
  socket.on('voice:signal', ({ to, kind, payload } = {}) => {
    const code = socket.data.roomCode;
    if (!code || !to || typeof kind !== 'string') return;
    const room = rooms.get(code);
    if (!room || !room.members.has(socket.id) || !room.members.has(to)) return;
    io.to(to).emit('voice:signal', { from: socket.id, kind, payload });
  });

  // A rider's voice connection steps, so problems on a phone show up here.
  socket.on('link:check', (cb) => { if (typeof cb === 'function') cb(); });

  socket.on('voice:log', (text) => {
    const room = rooms.get(socket.data.roomCode);
    const m = room && room.members.get(socket.id);
    if (m && typeof text === 'string') console.log(`[voice] ${m.name} ${text.replace(/[^\x20-\x7e]/g, '?').slice(0, 250)}`);
  });

  // Fallback voice route: audio chunks for riders this one can't link up with.
  socket.on('voice:pcm', ({ to, kind, rate, end, data } = {}) => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);
    if (!room || !room.members.has(socket.id) || !Array.isArray(to)) return;
    if (!['voice', 'music'].includes(kind) || !(rate >= 8000 && rate <= 96000)) return;
    if (!Buffer.isBuffer(data) || data.length % 2 || data.length > 16384) return;
    for (const id of new Set(to.slice(0, MAX_ROOM_SIZE))) {
      const target = id !== socket.id && room.members.has(id) && io.sockets.sockets.get(id);
      // A phone that can't keep up skips audio instead of hearing it late.
      if (target && target.conn.writeBuffer.length < (kind === 'music' ? 12 : 50)) target.emit('voice:pcm', { from: socket.id, kind, rate, end: !!end, data });
    }
  });

  // Presence: am I live on the intercom? (for rider list badges)
  socket.on('voice:state', ({ online } = {}) => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room || !room.members.has(socket.id)) return;
    room.members.get(socket.id).online = !!online;
    socket.to('room:' + code).emit('voice:state', { id: socket.id, online: !!online });
  });

  // ----- Host powers -----
  socket.on('host:kick', ({ target } = {}, cb = () => {}) => {
    if (typeof cb !== 'function') return;
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return cb({ ok: false, reason: 'Only the host can remove riders.' });
    if (!room.members.has(target) || target === socket.id) return cb({ ok: false, reason: 'Rider not found.' });
    io.to(target).emit('room:kicked', { reason: 'Removed by the host.' });
    const kicked = room.members.get(target);
    if (kicked && kicked.reapTimer) clearTimeout(kicked.reapTimer);
    if (kicked && kicked.rejoinToken) {
      // Burn the token so a kicked rider cannot walk back in via room:rejoin.
      (room.revokedTokens = room.revokedTokens || new Set()).add(kicked.rejoinToken);
    }
    if (kicked) console.log(`Kicked ${kicked.name} (${target}) from room ${code}`);
    room.members.delete(target);
    io.to(target).socketsLeave('room:' + code);
    const targetSocket = io.sockets.sockets.get(target); // may be a dead ghost seat (grace window)
    if (targetSocket) targetSocket.data.roomCode = null;
    io.to('room:' + code).emit('room:member-left', { id: target }); // include host (initiator)
    cb({ ok: true });
    console.log(`Kick of ${target} from room ${code} complete.`);
  });

  socket.on('host:lock', ({ locked } = {}, cb = () => {}) => {
    if (typeof cb !== 'function') return;
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return cb({ ok: false, reason: 'Only the host can lock the room.' });
    room.locked = !!locked;
    io.to('room:' + code).emit('room:locked', { locked: room.locked });
    cb({ ok: true, locked: room.locked });
  });

  socket.on('host:end', (unused, cb = () => {}) => {
    if (typeof cb !== 'function') return;
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return cb({ ok: false, reason: 'Only the host can end the room.' });
    io.to('room:' + code).emit('room:ended', { reason: 'Host ended the room. Ride safe! 🏍️' });
    for (const id of room.members.keys()) {
      const m = room.members.get(id);
      if (m && m.reapTimer) clearTimeout(m.reapTimer);
      const s = io.sockets.sockets.get(id);
      if (s) s.data.roomCode = null;
    }
    // Drop every live socket from the dying room's broadcast channel so no
    // zombie membership lingers after the registry entry is gone.
    io.in('room:' + code).socketsLeave('room:' + code);
    rooms.delete(code);
    cb({ ok: true });
    console.log(`Room ${code} ended by host.`);
  });

  socket.on('disconnect', () => {
    console.log('Rider disconnected:', socket.id);
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    const m = room && room.members.get(socket.id);
    if (m && m.rejoinToken) {
      // Screen-off / tunnel / OS kill: hold the rider's seat — and with it the
      // whole voice mesh — for a grace window instead of tearing it down. If
      // they come back in time, room:rejoin rebinds this entry and no other
      // rider ever loses their audio. If not, reap like a normal departure.
      socket.data.roomCode = null;
      m.reapTimer = setTimeout(() => {
        const r = rooms.get(code);
        if (!r || r.members.get(socket.id) !== m) return; // rejoined, or room gone
        console.log(`Seat of ${m.name} (${socket.id}) in room ${code} expired after ${REJOIN_GRACE_MS} ms.`);
        r.members.delete(socket.id);
        afterRemoval(r, socket.id);
      }, REJOIN_GRACE_MS);
      return;
    }
    removeMember(socket, { notifyLeft: true });
  });
});

// On Termux, stop Android from sleeping the server when the screen turns off.
function keepPhoneAwake() {
  if (!process.env.TERMUX_VERSION) return;
  const run = (cmd) => spawn(cmd, { stdio: 'ignore', detached: true });
  run('termux-wake-lock')
    .on('error', () => console.log('5. Could not keep this phone awake. Run `termux-wake-lock` yourself.'))
    .on('exit', (code) => { if (!code) console.log('5. This phone stays awake for the ride, also with the screen off.'); });
  process.on('SIGINT', () => {
    run('termux-wake-unlock').on('error', () => process.exit()).on('spawn', () => process.exit());
  });
}

const PORT = process.env.PORT || 3000;
const detectedIP = getLocalIPAddress();

// Exported so the smoke test can await the bind and read the chosen port.
module.exports = server;

server.listen(PORT, '0.0.0.0', () => {
  if (ONLINE) return console.log(`MotoComm is online on port ${server.address().port}.`);
  answerRoomSearches(rooms, server.address().port);
  console.log(`===================================================`);
  console.log(`🏍️  MotoComm Local Server Successfully Deployed Offline!`);
  console.log(`===================================================`);
  console.log(`1. Ensure your Android Hotspot is Active.`);
  console.log(`2. Instruct Riders to link to your WiFi Hotspot.`);
  console.log(`3. Open browsers on all devices and go EXACTLY to:`);
  console.log(`\n   👉  https://${detectedIP}:${PORT}  👈\n`);
  console.log(`4. First device taps CREATE ROOM, shares the 4-letter code.`);
  keepPhoneAwake();
  console.log(`===================================================`);
});
