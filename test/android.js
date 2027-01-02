/*
 * A ride between the Android app on a connected phone or emulator and a rider
 * in the web app (Chromium with a fake, beeping microphone).
 * Needs server.key/server.crt, adb and Playwright:
 *   (cd android && ./gradlew assembleDebug assembleDebugAndroidTest)
 *   npm install --no-save playwright && npx playwright install chromium
 *   HOST=10.0.2.2 node test/android.js   (10.0.2.2 is this computer, seen from an emulator)
 */
process.env.PORT = process.env.PORT || '0';
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const { chromium } = require('playwright');
const server = require('../server.js');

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
  for (const w of state.peers.values()) (await w.pc.getStats()).forEach((s) => {
    if (s.type === 'inbound-rtp') { got.packets += s.packetsReceived; got.energy += s.totalAudioEnergy || 0; }
  });
  return got;
});

async function ride(browser, link) {
  console.log(`\n— ${link === 'server' ? 'no direct link: sound through the server' : 'direct link, and screen off'} —`);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['microphone'] });
  const page = await ctx.newPage();
  if (link === 'server') await page.addInitScript(blockCalls);
  await page.goto(`https://localhost:${server.address().port}`);
  await page.evaluate(() => {
    window.heard = { voice: 0, music: 0 }; // loud moments that came through the server
    setInterval(() => {
      for (const p of pcmPlayers.values()) for (const kind of ['voice', 'music']) if (p[kind] && analyserRms(p[kind].analyser) > 0.01) window.heard[kind]++;
    }, 100);
    let timesLive = 0;
    socket.on('voice:state', ({ online }) => { // the phone's test expects me to leave after its second GO LIVE
      if (online && ++timesLive === 2) setTimeout(() => { socket.emit('room:leave'); teardown(''); }, 8000);
    });
  });
  await page.fill('#hostName', 'Webby'); await page.press('#hostName', 'Enter');
  await page.waitForFunction(() => state.roomCode && state.myId);
  const room = await page.evaluate(() => state.roomCode);
  await page.click('#voiceBtn');

  adb('shell', 'pm', 'clear', 'com.motocomm.app');
  const phone = spawn('adb', ['shell', 'am', 'instrument', '-w', '-e', 'class', 'com.motocomm.app.RideTest', '-e', 'server', `https://${HOST}:${server.address().port}`,
    '-e', 'room', room, '-e', 'link', link, '-e', 'screenOff', link === 'server' ? '0' : '1', 'com.motocomm.app.test/androidx.test.runner.AndroidJUnitRunner']);
  let report = '';
  phone.stdout.on('data', (d) => { report += d; });
  let done = false;
  const finished = new Promise((r) => phone.on('exit', () => { done = true; r(); }));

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
  for (const shot of ['1-lobby', '2-room']) {
    try { adb('pull', `/sdcard/Android/data/com.motocomm.app/files/${shot}.png`, `${OUT}/${link}-${shot}.png`); } catch { /* the test stopped before it */ }
  }

  for (const f of fs.readdirSync(OUT).filter((n) => n.startsWith(link))) { // TEMP
    const v = await browser.newPage({ viewport: { width: 400, height: 890 } });
    await v.setContent(`<body style="margin:0"><img width=400 src="data:image/png;base64,${fs.readFileSync(`${OUT}/${f}`, 'base64')}">`);
    console.log('SHOT', f); console.log((await v.screenshot({ type: 'jpeg', quality: 60 })).toString('base64'));
  } // TEMP

  const grew = (list, key, by = 0) => list.length > 1 && Math.max(...list.map((s) => s[key])) > list[0][key] + by;
  const asleep = samples.filter((s) => s.screen && s.screen !== 'Awake');
  const checks = [['the ride on the phone', /OK \(1 test\)/.test(report)], ['web rider hears the phone\'s music', grew(samples, 'music')]];
  if (link === 'server') checks.push(['web rider hears the phone\'s voice', grew(samples, 'voice')]);
  else checks.push(['web rider hears the phone\'s voice', grew(samples, 'energy', 0.05)],
    ['voice keeps flowing with the screen off', asleep.length > 5 && grew(asleep, 'energy', 0.05)], ['music keeps flowing with the screen off', grew(asleep, 'music')]);
  for (const [name, ok] of checks) console.log(`  ${ok ? '✓' : '✗ FAIL:'} ${name}`);
  await ctx.close();
  return checks.every(([, ok]) => ok);
}

(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  adb('install', '-r', `${APK}/debug/app-debug.apk`);
  adb('install', '-r', `${APK}/androidTest/debug/app-debug-androidTest.apk`);
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  let ok = true;
  for (const link of ['direct', 'server']) ok = await ride(browser, link) && ok;
  await browser.close();
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('TEST CRASH:', e); process.exit(1); });
