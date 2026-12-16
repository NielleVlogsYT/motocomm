const express = require('express');
const https = require('https');
const fs = require('fs');
const path = require('path');
const socketIo = require('socket.io');
const os = require('os');

const app = express();

// ---------- Room state ----------
const MAX_ROOM_SIZE = 6;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I/L/O/0/1 (shout-proof)
const rooms = new Map(); // code -> { code, hostId, locked, members: Map<socketId, {name, online}> }

function cleanName(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return s || 'Rider';
}

function makeCode() {
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

function memberList(room) {
  const list = [];
  for (const [id, m] of room.members) {
    list.push({ id, name: m.name, online: !!m.online, isHost: id === room.hostId });
  }
  return list;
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

  const wasHost = room.hostId === socket.id;
  room.members.delete(socket.id);

  if (room.members.size === 0) {
    rooms.delete(code);
    console.log(`Room ${code} closed (empty).`);
    return;
  }
  if (notifyLeft) {
    socket.to('room:' + code).emit('room:member-left', { id: socket.id });
  }
  if (wasHost) {
    const [nextHostId] = room.members.keys(); // Map keeps insertion order
    room.hostId = nextHostId;
    io.to('room:' + code).emit('room:host-changed', {
      newHostId: nextHostId,
      members: memberList(room),
    });
    console.log(`Host of room ${code} promoted: ${nextHostId}`);
  }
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
const options = {
  key: fs.readFileSync(path.join(__dirname, 'server.key')),
  cert: fs.readFileSync(path.join(__dirname, 'server.crt')),
};

const server = https.createServer(options, app);
const io = socketIo(server);

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// ---------- Signaling (room-scoped) ----------
io.on('connection', (socket) => {
  console.log('Rider device linked:', socket.id);

  socket.on('room:create', ({ name } = {}, cb = () => {}) => {
    if (typeof cb !== 'function') return;
    let code = null;
    for (let tries = 0; tries < 50; tries++) {
      const candidate = makeCode();
      if (!rooms.has(candidate)) { code = candidate; break; }
    }
    if (!code) return cb({ ok: false, reason: 'Server is busy — could not allocate a room code. Try again.' });

    removeMember(socket, { notifyLeft: true });
    rooms.set(code, {
      code,
      hostId: socket.id,
      locked: false,
      members: new Map([[socket.id, { name: cleanName(name), online: false }]]),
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
    });
  });

  socket.on('room:join', ({ code, name } = {}, cb = () => {}) => {
    if (typeof cb !== 'function') return;
    const norm = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const room = rooms.get(norm);
    if (!room) return cb({ ok: false, reason: 'No room with that code. Check with the host.' });
    if (room.locked) return cb({ ok: false, reason: 'Room is locked by the host.' });
    if (room.members.size >= MAX_ROOM_SIZE) {
      return cb({ ok: false, reason: `Room is full (max ${MAX_ROOM_SIZE} riders).` });
    }

    removeMember(socket, { notifyLeft: true });
    room.members.set(socket.id, { name: cleanName(name), online: false });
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
    });
    socket.to('room:' + norm).emit('room:member-joined', { id: socket.id, name: room.members.get(socket.id).name });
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
    const kickedName = room.members.get(target).name;
    room.members.delete(target);
    io.to(target).socketsLeave('room:' + code);
    io.sockets.sockets.get(target).data.roomCode = null;
    io.to('room:' + code).emit('room:member-left', { id: target }); // include host (initiator)
    cb({ ok: true });
    console.log(`Kicked ${kickedName} (${target}) from room ${code}`);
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
      const s = io.sockets.sockets.get(id);
      if (s) s.data.roomCode = null;
    }
    rooms.delete(code);
    cb({ ok: true });
    console.log(`Room ${code} ended by host.`);
  });

  socket.on('disconnect', () => {
    console.log('Rider disconnected:', socket.id);
    removeMember(socket, { notifyLeft: true });
  });
});

const PORT = process.env.PORT || 3000;
const detectedIP = getLocalIPAddress();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`===================================================`);
  console.log(`🏍️  MotoComm Local Server Successfully Deployed Offline!`);
  console.log(`===================================================`);
  console.log(`1. Ensure your Android Hotspot is Active.`);
  console.log(`2. Instruct Riders to link to your WiFi Hotspot.`);
  console.log(`3. Open browsers on all devices and go EXACTLY to:`);
  console.log(`\n   👉  https://${detectedIP}:${PORT}  👈\n`);
  console.log(`4. First device taps CREATE ROOM, shares the 4-letter code.`);
  console.log(`===================================================`);
});
