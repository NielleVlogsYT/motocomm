/*
 * Voice mesh test: real Chromium pages with a fake microphone, checking that
 * audio energy actually arrives on the other rider's voice stream.
 * Needs server.key/server.crt and Playwright, which is deliberately not a
 * dependency (riders run `npm install` on Termux):
 *   npm install --no-save playwright && npx playwright install chromium
 *   npm run test:voice
 *   ONLINE=1 node test/voice-mesh.js   (the online mode)
 */
process.env.PORT = process.env.PORT || '0';
const { chromium } = require('playwright');
const server = require('../server.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inRoom = () => !!(state.roomCode && state.myId);
const goLive = (p) => p.click('#voiceBtn');
const dropSocket = (p) => p.evaluate(() => { socket.disconnect(); });
const resumeSocket = (p) => p.evaluate(() => { socket.connect(); });
async function refresh(p) { await p.reload(); await p.waitForFunction(inRoom); }

// True once voice energy grows on a stream that is playing in this page.
const hears = (p) => p.evaluate(async () => {
  const energy = async () => {
    let sum = 0;
    for (const w of state.peers.values()) {
      const track = w.audioEl && w.audioEl.srcObject && w.audioEl.srcObject.getAudioTracks()[0];
      if (!track) continue;
      (await w.pc.getStats()).forEach((s) => {
        if (s.type === 'inbound-rtp' && s.trackIdentifier === track.id) sum += s.totalAudioEnergy || 0;
      });
    }
    return sum;
  };
  const before = await energy();
  let viaServer = false;
  for (let i = 0; i < 50; i++) { // the fake microphone only beeps now and then
    await new Promise((r) => setTimeout(r, 50));
    for (const pl of pcmPlayers.values()) if (pl.voice && analyserRms(pl.voice.analyser) > 0.01) viaServer = true;
  }
  return viaServer || (await energy()) > before;
});

// [name, steps, should A hear B, should B hear A]
const bothLive = async (a, b) => { await goLive(a); await sleep(500); await goLive(b); await sleep(1500); };
const relayOnly = (p) => p.evaluate(() => {
  const send = sendSignal;
  sendSignal = (to, kind, c) => {
    if (kind === 'candidate' && !/ typ relay /.test(c.candidate)) return;
    if (kind === 'description') c.sdp = c.sdp.replace(/^a=candidate:(?!.* typ relay ).*\r\n/gm, '');
    send(to, kind, c);
  };
});
// No WebRTC link at all: voice has to take the page's own connection.
const noLink = (p) => p.evaluate(() => {
  const send = sendSignal;
  sendSignal = (to, kind, c) => {
    if (kind === 'candidate') return;
    if (kind === 'description') c.sdp = c.sdp.replace(/^a=candidate:.*\r\n/gm, '');
    send(to, kind, c);
  };
});
const SCENARIOS = [
  ['no link at all: voice goes through the server', async (a, b) => { await noLink(a); await noLink(b); await bothLive(a, b); await sleep(6000); }, true, true],
  ['no link at all, B only listens on standby', async (a, b) => { await noLink(a); await noLink(b); await goLive(a); await sleep(6500); }, false, true],
  ['no link at all, B drops and resumes', async (a, b) => {
    await noLink(a); await noLink(b); await bothLive(a, b); await sleep(5000); await dropSocket(b); await sleep(500); await resumeSocket(b); await sleep(6000);
  }, true, true],
  ['no direct path between the phones: voice uses the relay', async (a, b) => { await relayOnly(a); await relayOnly(b); await bothLive(a, b); }, true, true],
  ['both go live', bothLive, true, true],
  ['both go live at the same instant', (a, b) => Promise.all([goLive(a), goLive(b)]), true, true],
  ['B refreshes on standby and stays there', async (a, b) => { await goLive(a); await sleep(1500); await refresh(b); }, false, true],
  ['B refreshes while live and is live again', async (a, b) => { await bothLive(a, b); await refresh(b); }, true, true],
  ['B goes live, then standby', async (a, b) => { await bothLive(a, b); await goLive(b); }, false, true],
  ['B goes standby, then live again', async (a, b) => { await bothLive(a, b); await goLive(b); await goLive(b); }, true, true],
  ['B drops and resumes mid-call', async (a, b) => { await bothLive(a, b); await dropSocket(b); await sleep(1000); await resumeSocket(b); }, true, true],
  ['A goes live while B is dropped, B returns on standby', async (a, b) => {
    await dropSocket(b); await sleep(300); await goLive(a); await sleep(1000); await resumeSocket(b);
  }, false, true],
  ['A goes live while B is dropped, then B goes live', async (a, b) => {
    await dropSocket(b); await sleep(300); await goLive(a); await sleep(1000); await resumeSocket(b); await sleep(700); await goLive(b);
  }, true, true],
  ['A goes live while B is dropped, then B goes live (host id order flipped)', async (b, a) => {
    await dropSocket(b); await sleep(300); await goLive(a); await sleep(1000); await resumeSocket(b); await sleep(700); await goLive(b);
  }, true, true],
  ['B taps GO LIVE while dropped', async (a, b) => {
    await goLive(a); await sleep(1500); await dropSocket(b); await sleep(300); await goLive(b); await sleep(1000); await resumeSocket(b);
  }, true, true],
  ['A drops and resumes, then B goes live from standby', async (a, b) => {
    await goLive(a); await sleep(1500); await dropSocket(a); await sleep(500); await resumeSocket(a); await sleep(700); await goLive(b);
  }, true, true],
  ['both drop and resume', async (a, b) => {
    await bothLive(a, b); await dropSocket(a); await dropSocket(b); await sleep(800); await resumeSocket(a); await sleep(400); await resumeSocket(b);
  }, true, true],
];

(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const base = `${process.env.ONLINE ? 'http' : 'https'}://localhost:${server.address().port}`;
  const browser = await chromium.launch({
    args: [
      // Chrome is phasing out edits to the local description; fail on them like a phone with that rule on.
      '--force-fieldtrials=WebRTC-NoSdpMangleAllowForTesting/Enabled/',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    ],
  });

  async function open() {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['microphone'] });
    const page = await ctx.newPage();
    await page.goto(base);
    return page;
  }
  async function run([name, steps, aHearsB, bHearsA]) {
    const a = await open();
    const b = await open();
    let got;
    try {
      await a.fill('#hostName', 'A'); await a.press('#hostName', 'Enter'); await a.waitForFunction(inRoom);
      await b.fill('#joinName', 'B'); await b.fill('#joinCode', await a.evaluate(() => state.roomCode));
      await b.press('#joinCode', 'Enter'); await b.waitForFunction(inRoom);
      await steps(a, b);
      await sleep(3000);
      got = await Promise.all([hears(a), hears(b)]);
    } catch (e) { got = [e.message.split('\n')[0]]; }
    await a.context().close(); await b.context().close();
    const ok = got[0] === aHearsB && got[1] === bHearsA;
    console.log(`  ${ok ? '✓' : '✗ FAIL:'} ${name}${ok ? '' : ` (A hears B, B hears A: got ${got}, want ${[aHearsB, bHearsA]})`}`);
    return ok;
  }

  const results = [];
  const queue = SCENARIOS.filter(([, steps]) => !(process.env.ONLINE && /relayOnly/.test(steps))); // online there is no UDP relay
  await Promise.all([1, 2, 3, 4].map(async () => { while (queue.length) results.push(await run(queue.shift())); }));
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH:', e.message); process.exit(1); });
