/*
 * A ride between the Android app on a connected phone or emulator and a rider
 * in the web app (Chromium with a fake, beeping microphone).
 * Needs server.key/server.crt, adb and Playwright:
 *   (cd android && ./gradlew assembleDebug assembleDebugAndroidTest)
 *   npm install --no-save playwright && npx playwright install chromium
 *   node test/android.js            (on a network: the phone finds the room by its code, then hosts one itself)
 *   ONLINE=1 node test/android.js   (the online server, with accounts)
 * HOST is this computer as the phone sees it; the default is right for an emulator.
 */
process.env.PORT = process.env.PORT || '0';
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const fake = require('./fake-firebase');
process.env.CONFIG_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'motocomm-')), 'config.json');
fs.writeFileSync(process.env.CONFIG_FILE, JSON.stringify(fake.config));
const server = require('../server.js');

const ONLINE = process.env.ONLINE === '1';
const google = fake.serve();

const HOST = process.env.HOST || '10.0.2.2';
const APK = 'android/app/build/outputs/apk';
const OUT = process.env.OUT || 'android-test';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8' });

// Blocks every direct route, so sound has to go through the server.
const blockCalls = () => {
  const strip = (sdp) => sdp.replace(/^a=candidate:.*\r\n/gm, '');
  const P = RTCPeerConnection.prototype;
  const setRemote = P.setRemoteDescription;
  P.addIceCandidate = async () => {};
  P.setRemoteDescription = function (d) { return setRemote.call(this, { type: d.type, sdp: strip(d.sdp) }); };
  addEventListener('DOMContentLoaded', () => {
    const send = sendSignal;
    sendSignal = (to, kind, c) => {
      if (kind === 'candidate') return;
      send(to, kind, kind === 'description' ? { type: c.type, sdp: strip(c.sdp) } : c);
    };
  });
};

// What the web rider has received from the phone so far.
const received = (p) => p.evaluate(async () => {
  const got = { packets: 0, energy: 0, voice: window.heard.voice, music: window.heard.music };
  for (const w of state.peers.values()) got.debug = [w.streamIds, w.unclassified.length, w.audioEl && [w.audioEl.paused, w.audioEl.currentTime, w.audioEl.srcObject?.id], w.pc.getReceivers().map((r) => [r.track.muted, r.track.readyState]), w.pc.getTransceivers().map((t) => [t.mid, t.currentDirection])]; // TEMPORARY
  for (const w of state.peers.values()) (await w.pc.getStats()).forEach((s) => {
    if (s.type === 'inbound-rtp') { (got.rtp ||= []).push([s.packetsReceived, s.totalAudioEnergy, s.totalSamplesReceived, s.concealedSamples, s.audioLevel]); got.packets += s.packetsReceived; got.energy += s.totalAudioEnergy || 0; }
  });
  return got;
});

const TITLES = {
  direct: 'room found by its code, direct link, and screen off',
  server: 'no direct link: sound through the server',
  host: 'room on the phone itself',
  online: 'online, with accounts',
};

async function ride(browser, kind) {
  console.log(`\n— ${TITLES[kind]} —`);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['microphone'] });
  await fake.intercept(ctx);
  const page = await ctx.newPage();
  if (kind === 'server') await page.addInitScript(blockCalls);
  const listen = () => page.evaluate(() => {
    window.heard = { voice: 0, music: 0 }; // loud moments that came through the server
    setInterval(() => {
      for (const p of pcmPlayers.values()) for (const kind of ['voice', 'music']) if (p[kind] && analyserRms(p[kind].analyser) > 0.01) window.heard[kind]++;
    }, 100);
    let timesLive = 0;
    socket.on('voice:state', ({ online }) => { // the phone's test expects me to leave after its second GO LIVE
      if (online && ++timesLive === 2) setTimeout(() => { socket.emit('room:leave'); teardown(''); }, 8000);
    });
  });
  const phoneArgs = ['-e', 'ride', kind, '-e', 'google', `http://${HOST}:${google.address().port}`, '-e', 'screenOff', kind === 'direct' ? '1' : '0'];

  if (kind !== 'host') {
    await page.goto(`${ONLINE ? 'http' : 'https'}://localhost:${server.address().port}`);
    await listen();
    if (ONLINE) {
      await page.click('#signUpBtn');
      await page.fill('#authName', 'Webby'); await page.fill('#authEmail', 'webby@example.com'); await page.fill('#authPassword', 'long enough');
      await page.click('#authSubmit');
      await page.click('[data-via=mobile]');
      phoneArgs.push('-e', 'server', `http://${HOST}:${server.address().port}`);
    } else await page.fill('#riderName', 'Webby');
    await page.click('#createRoomBtn');
    await page.waitForFunction(() => state.roomCode && state.myId);
    phoneArgs.push('-e', 'room', await page.evaluate(() => state.roomCode));
    await page.click('#voiceBtn');
  }

  adb('shell', 'pm', 'clear', 'com.motocomm.app');
  const phone = spawn('adb', ['shell', 'am', 'instrument', '-w', '-e', 'class', 'com.motocomm.app.RideTest', ...phoneArgs, 'com.motocomm.app.test/androidx.test.runner.AndroidJUnitRunner']);
  let report = '';
  phone.stdout.on('data', (d) => { report += d; });
  let done = false;
  const finished = new Promise((r) => phone.on('exit', () => { done = true; r(); }));

  if (kind === 'host') { // join the phone's own server, like an iPhone that scanned its code
    let room;
    while (!done && !room) {
      await sleep(500);
      try { room = adb('shell', 'cat', '/sdcard/Android/data/com.motocomm.app/files/room.txt').trim().split(' '); } catch { /* not yet */ }
    }
    if (room) {
      const port = adb('forward', 'tcp:0', `tcp:${room[1]}`).trim();
      await page.goto(`https://localhost:${port}/?room=${room[0]}`);
      await listen();
      await page.fill('#riderName', 'Webby');
      await page.click('#joinRoomBtn');
      await page.waitForFunction(() => state.members.size === 2);
      await page.click('#voiceBtn');
    }
  }

  const samples = [];
  while (!done) {
    await Promise.race([sleep(2000), finished]);
    const s = await received(page).catch(() => null);
    const screen = /mWakefulness=(\w+)/.exec(adb('shell', 'dumpsys', 'power'));
    if (s) samples.push({ ...s, screen: screen && screen[1] });
  }
  console.log(report.trim());
  samples.forEach((s) => console.log(JSON.stringify(s)));
  fs.mkdirSync(OUT, { recursive: true });
  for (const shot of ['1-welcome', '2-connection', '3-join', '3-create', '4-invite', '5-room']) {
    try { adb('pull', `/sdcard/Android/data/com.motocomm.app/files/${shot}.png`, `${OUT}/${kind}-${shot}.png`);
      const jpg = await page.evaluate(async (d) => { const i = new Image(); i.src = d; await i.decode(); const c = document.createElement('canvas'); c.width = 540; c.height = 540 * i.height / i.width; c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.8); }, `data:image/png;base64,${fs.readFileSync(`${OUT}/${kind}-${shot}.png`, 'base64')}`); console.log(`SHOT ${kind}-${shot} ${jpg.split(',')[1]}`); // TEMPORARY
    } catch { /* not in this ride */ }
  }

  const grew = (list, key, by = 0) => list.length > 1 && Math.max(...list.map((s) => s[key])) > list[0][key] + by;
  const asleep = samples.filter((s) => s.screen && s.screen !== 'Awake');
  const voice = grew(samples, 'voice') || grew(samples, 'energy', 0.05);
  const checks = [['the ride on the phone', /OK \(1 test\)/.test(report)]];
  if (kind === 'server') checks.push(['web rider hears the phone\'s voice', grew(samples, 'voice')]);
  else checks.push(['web rider hears the phone\'s voice', voice]);
  if (kind === 'host') checks.push(['everyone hears that the ride ended', /ended/.test(await page.evaluate(() => document.querySelector('#lobbyStatus')?.textContent))]);
  else checks.push(['web rider hears the phone\'s music', grew(samples, 'music')]);
  if (kind === 'direct') checks.push(['voice keeps flowing with the screen off', asleep.length > 5 && grew(asleep, 'energy', 0.05)], ['music keeps flowing with the screen off', grew(asleep, 'music')]);
  for (const [name, ok] of checks) console.log(`  ${ok ? '✓' : '✗ FAIL:'} ${name}`);
  console.log(adb('logcat', '-d', '-s', 'motocomm')); adb('logcat', '-c'); // TEMPORARY
  await ctx.close();
  return checks.every(([, ok]) => ok);
}

(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  adb('install', '-r', `${APK}/debug/app-debug.apk`);
  adb('install', '-r', `${APK}/androidTest/debug/app-debug-androidTest.apk`);
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  let ok = true;
  for (const kind of ONLINE ? ['online'] : ['direct', 'server', 'host', 'server', 'host', 'server', 'host', 'host', 'host'] /* TEMPORARY */) ok = await ride(browser, kind) && ok;
  await browser.close();
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('TEST CRASH:', e); process.exit(1); });
