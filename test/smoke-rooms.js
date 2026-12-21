// Smoke test for room-based signaling (run: npm test)
// Spins up the real HTTPS server on an ephemeral port and drives it with
// socket.io-client. Generates dev certs first if they are missing, so a
// fresh clone passes `npm test` without running `npm run certs`.
const { io } = require('socket.io-client');
const https = require('https');
const fs = require('fs');
const path = require('path');

process.env.REJOIN_GRACE_MS = '400'; // short grace window so expiry tests run fast

// Certs are gitignored; server.js reads them unconditionally. A fresh clone
// would otherwise crash with ENOENT before a single assertion runs.
const KEY = path.join(__dirname, '..', 'server.key');
const CRT = path.join(__dirname, '..', 'server.crt');

const agent = new https.Agent({ rejectUnauthorized: false });
let passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log('  ✓ ' + label); }
  else { failed++; console.log('  ✗ FAIL: ' + label); }
}
const emit = (sock, ev, data) => new Promise((res) => sock.emit(ev, data, res));
const waitFor = (sock, ev, timeoutMs = 4000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout waiting ' + ev)), timeoutMs);
    sock.once(ev, (d) => { clearTimeout(t); res(d); });
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!fs.existsSync(KEY) || !fs.existsSync(CRT)) {
    const selfsigned = require('selfsigned'); // promise-based in v5 — await it
    const pems = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], { days: 365 });
    fs.writeFileSync(KEY, pems.private);
    fs.writeFileSync(CRT, pems.cert);
    console.log('(generated self-signed dev certs — `npm run certs` regenerates them)');
  }

  // Port 0 = OS-assigned ephemeral port: `npm test` never collides with a
  // server that is already running on :3443 (or any other port).
  process.env.PORT = '0';
  const server = require('../server.js');

  // Wait for the real bind instead of guessing a sleep, then aim the client
  // at the port the OS actually handed us.
  await new Promise((res, rej) => {
    if (server.listening) return res();
    server.once('listening', res);
    server.once('error', rej);
  });
  const URL = `https://localhost:${server.address().port}`;
  const connect = () => io(URL, { agent, transports: ['websocket'], rejectUnauthorized: false });

  console.log('— room lifecycle —');
  const host = connect();
  const created = await emit(host, 'room:create', { name: 'Dennes' });
  ok(created.ok && /^[A-Z0-9]{4}$/.test(created.code), 'create returns a 4-char code');
  ok(created.members.length === 1 && created.members[0].isHost, 'creator is host');

  const badCode = null; // (covered by badJoin below)
  const joiner = connect();
  const badJoin = await emit(joiner, 'room:join', { code: 'ZZZZ', name: 'X' });
  ok(badJoin.ok === false && badJoin.reason, 'unknown code rejected with reason');

  const riders = [joiner];
  const joinRes = await emit(joiner, 'room:join', { code: created.code, name: 'Rider1' });
  ok(joinRes.ok && joinRes.members.length === 2, 'joiner joined and sees 2 members');
  for (const name of ['Marco', 'Ana', 'Bea', 'Cody']) {
    const s = connect();
    riders.push(s);
    const r = await emit(s, 'room:join', { code: created.code, name });
    ok(r.ok, name + ' joined');
  }
  const seventh = connect();
  const fullRes = await emit(seventh, 'room:join', { code: created.code, name: 'Extra' });
  ok(fullRes.ok === false && /full/i.test(fullJoinReason(fullRes)), '7th rider rejected (full)');
  seventh.disconnect();

  console.log('— signaling relay —');
  const offerPromise = waitFor(host, 'voice:signal');
  riders[0].emit('voice:signal', { to: created.selfId, kind: 'description', payload: { type: 'offer', sdp: 'x' } });
  const got = await offerPromise;
  ok(got.from === riders[0].id && got.kind === 'description', 'targeted relay reaches host with from-id');

  const outsider = connect();
  outsider.emit('voice:signal', { to: created.selfId, kind: 'description', payload: { type: 'offer', sdp: 'y' } });
  let leaked = false;
  host.once('voice:signal', () => { leaked = true; });
  await sleep(300);
  ok(!leaked, 'signals from non-members are dropped');
  outsider.disconnect();

  console.log('— host powers —');
  const lockRes = await emit(host, 'host:lock', { locked: true });
  const lockedJoin = connect();
  const lr = await emit(lockedJoin, 'room:join', { code: created.code, name: 'Late' });
  ok(lockRes.ok && lr.ok === false && /locked/i.test(lr.reason), 'locked room rejects new joins');
  lockedJoin.disconnect();
  await emit(host, 'host:lock', { locked: false });

  const kickedPromise = waitFor(riders[1], 'room:kicked');
  const leftPromise = waitFor(host, 'room:member-left');
  const kickRes = await emit(host, 'host:kick', { target: riders[1].id });
  await Promise.all([kickedPromise, leftPromise]);
  ok(kickRes.ok, 'host kicked a rider; rider + room notified');
  riders[1].disconnect();

  const memberKick = await emit(riders[0], 'host:kick', { target: riders[2].id });
  ok(memberKick.ok === false, 'non-host kick denied');

  console.log('— disconnect resilience —');
  const hostChange = waitFor(riders[0], 'room:host-changed');
  host.disconnect(); // simulate host crash
  const hc = await hostChange;
  ok(hc.newHostId === riders[0].id, 'host promotion goes to longest-standing member');
  ok(hc.members.every((m) => m.isHost === (m.id === hc.newHostId)), 'member list flags exactly one host');

  console.log('— screen-off rejoin (grace seat) —');
  const ghost = connect();
  const ghostCreate = await emit(ghost, 'room:create', { name: 'Ghost' });
  ok(ghostCreate.ok && typeof ghostCreate.rejoinToken === 'string', 'create returns a rejoin token');
  const mate = connect();
  const mateJoin = await emit(mate, 'room:join', { code: ghostCreate.code, name: 'Mate' });
  ok(mateJoin.ok && typeof mateJoin.rejoinToken === 'string', 'join returns a rejoin token');
  ghost.emit('voice:state', { online: true }); // no ack handler server-side
  await sleep(60);
  const backEvt = waitFor(mate, 'room:member-rejoined', 2000);
  ghost.disconnect(); // "screen off" — socket dies, seat is held for the grace window
  await sleep(60);
  const ghost2 = connect();
  const rejoinRes = await emit(ghost2, 'room:rejoin', { code: ghostCreate.code, token: ghostCreate.rejoinToken });
  ok(rejoinRes.ok && rejoinRes.resumed === true, 'fast rejoin rebinds the held seat (resumed)');
  ok(rejoinRes.hostId === ghost2.id, 'host status survives the rebind');
  ok(rejoinRes.members.length === 2 && rejoinRes.members.some((m) => m.name === 'Ghost' && m.online), 'seat kept name and live state');
  const back = await backEvt;
  ok(back.oldId === ghostCreate.selfId && back.id === ghost2.id && back.online === true, 'room told others the rider is back (oldId -> new id)');

  console.log('— rejoin preserves host-promotion seniority —');
  // The seat rebind must not move the rider to the end of the insertion
  // order: the first member is always the next host.
  const sHost = connect();
  const sCreate = await emit(sHost, 'room:create', { name: 'SH' });
  const sA = connect();
  const sAJoin = await emit(sA, 'room:join', { code: sCreate.code, name: 'A' });
  const sB = connect();
  await emit(sB, 'room:join', { code: sCreate.code, name: 'B' });
  sA.disconnect(); // screen off...
  await sleep(60);
  const sA2 = connect();
  const sARe = await emit(sA2, 'room:rejoin', { code: sCreate.code, token: sAJoin.rejoinToken, name: 'A' });
  ok(sARe.ok && sARe.resumed === true, 'A rebound to the held seat');
  const promo = waitFor(sA2, 'room:host-changed');
  sHost.disconnect(); // host crashes — A (older than B) must take over
  const hc2 = await promo;
  ok(hc2.newHostId === sA2.id, 'promotion still respects original join order after a rebind');
  sA2.disconnect();
  sB.disconnect();

  console.log('— rebind evicts a stale half-open socket —');
  // Same rider, fresh socket, while the server still lists the old connection
  // as alive: the rebind must close the abandoned socket so it cannot linger
  // in the room's broadcast channel.
  const sOld = connect();
  const sOldCreate = await emit(sOld, 'room:create', { name: 'ST' });
  const sNew = connect();
  const sNewRe = await emit(sNew, 'room:rejoin', { code: sOldCreate.code, token: sOldCreate.rejoinToken, name: 'ST' });
  ok(sNewRe.ok && sNewRe.resumed === true, 'seat rebound to the new socket');
  await sleep(200); // eviction + close must propagate to the old client
  ok(!sOld.connected, 'stale previous socket evicted by the server');
  sNew.disconnect();

  console.log('— rejoin grace expiry —');
  const wisp = connect();
  const wispCreate = await emit(wisp, 'room:create', { name: 'Wisp' });
  wisp.disconnect();
  await sleep(1000); // 400 ms grace + slack for slow machines (timers never fire early)
  const probe = connect();
  const probeJoin = await emit(probe, 'room:join', { code: wispCreate.code, name: 'Probe' });
  ok(probeJoin.ok === false, 'expired seat is reaped and the empty room closes');

  const lateHost = connect();
  const lateCreate = await emit(lateHost, 'room:create', { name: 'Host-L' });
  const lateMate = connect();
  const lateMateJoin = await emit(lateMate, 'room:join', { code: lateCreate.code, name: 'Mate-L' });
  const lateLeft = waitFor(lateHost, 'room:member-left', 2000);
  lateMate.disconnect();
  await sleep(1000); // seat must be reaped before the fresh-join fallback assert
  const leftEvt = await lateLeft;
  ok(leftEvt.id === lateMateJoin.selfId, 'expired seat broadcasts member-left after the grace window');

  const lateMate2 = connect();
  const lateRejoin = await emit(lateMate2, 'room:rejoin', { code: lateCreate.code, token: lateMateJoin.rejoinToken, name: 'Mate-L' });
  ok(lateRejoin.ok && lateRejoin.resumed === false, 'rejoin after expiry falls back to a fresh join');
  ok(lateRejoin.members.length === 2 && typeof lateRejoin.rejoinToken === 'string', 'fresh rejoin occupies a slot with a new token');

  console.log('— kicked rider cannot use rejoin —');
  const kHost = connect();
  const kCreate = await emit(kHost, 'room:create', { name: 'KH' });
  const kVictim = connect();
  const kJoin = await emit(kVictim, 'room:join', { code: kCreate.code, name: 'KV' });
  await emit(kHost, 'host:kick', { target: kJoin.selfId });
  const kRejoin = await emit(kVictim, 'room:rejoin', { code: kCreate.code, token: kJoin.rejoinToken, name: 'KV' });
  ok(kRejoin.ok === false && /removed/i.test(kRejoin.reason), 'kicked token is rejected');
  kVictim.disconnect();

  console.log('— kicking a ghost seat (socket already dead, grace window) —');
  const gHost = connect();
  const gCreate = await emit(gHost, 'room:create', { name: 'GH' });
  const gGhost = connect();
  const gJoin = await emit(gGhost, 'room:join', { code: gCreate.code, name: 'GG' });
  gGhost.disconnect(); // socket dead, seat still held
  const gKick = await emit(gHost, 'host:kick', { target: gJoin.selfId });
  ok(gKick.ok === true, 'host can kick a grace-held ghost seat without crashing');
  const gAfter = await emit(gHost, 'room:rejoin', { code: gCreate.code, token: gJoin.rejoinToken, name: 'GG' });
  ok(gAfter.ok === false, 'ghost token is dead too (cannot rebind after being kicked)');

  console.log('— end room —');
  const endedPromise = waitFor(riders[0], 'room:ended');
  await emit(riders[0], 'host:end', null);
  const ended = await endedPromise;
  ok(!!ended.reason, 'end-room notifies everyone');

  console.log(`\n${passed} passed, ${failed} failed`);
  riders.forEach((s) => s.disconnect());
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH:', e.message); process.exit(1); });

function fullJoinReason(res) { return (res && res.reason) || ''; }
