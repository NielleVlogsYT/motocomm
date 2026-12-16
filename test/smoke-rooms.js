// Smoke test for room-based signaling (run: npm test)
// Spins up the real HTTPS server on :3443 and drives it with socket.io-client.
const { io } = require('socket.io-client');
const https = require('https');
const fs = require('fs');
const path = require('path');

process.env.PORT = '3443';
require('../server.js');

const URL = 'https://localhost:3443';
const agent = new https.Agent({ rejectUnauthorized: false });
let passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log('  ✓ ' + label); }
  else { failed++; console.log('  ✗ FAIL: ' + label); }
}
const connect = () => io(URL, { agent, transports: ['websocket'], rejectUnauthorized: false });
const emit = (sock, ev, data) => new Promise((res) => sock.emit(ev, data, res));
const waitFor = (sock, ev, timeoutMs = 4000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout waiting ' + ev)), timeoutMs);
    sock.once(ev, (d) => { clearTimeout(t); res(d); });
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await sleep(400); // let the server bind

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
