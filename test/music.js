/* Shared music, and coming back from another app. Setup: see test/voice-mesh.js. Run: npm run test:voice */
process.env.PORT = process.env.PORT || '0';
const net = require('net');
const { chromium } = require('playwright');
const server = require('../server.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)';
let failed = 0;
function check(name, got, want) {
  if (got !== want) failed++;
  console.log(`  ${got === want ? '✓' : '✗ FAIL:'} ${name}${got === want ? '' : ` (got ${got}, want ${want})`}`);
}

function tone(hz) { // 30 s at half of full level
  const rate = 48000, n = rate * 30, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(16384 * Math.sin(2 * Math.PI * hz * i / rate), 44 + i * 2);
  return b;
}
const noLink = (p) => p.evaluate(() => {
  const send = sendSignal;
  sendSignal = (to, kind, c) => {
    if (kind === 'candidate') return;
    if (kind === 'description') c.sdp = c.sdp.replace(/^a=candidate:.*\r\n/gm, '');
    send(to, kind, c);
  };
});
// Lowest and highest level of the other rider's music over a few seconds; 1 = as it was sent.
const musicLevel = (p, ms = 2000) => p.evaluate(async (time) => {
  const gains = [...pcmPlayers.values()].map((x) => x.music && x.music.gain)
    .concat([...state.peers.values()].map((w) => w.musicGain)).filter(Boolean);
  const taps = gains.map((g) => { const a = audioCtx.createAnalyser(); a.fftSize = 2048; g.connect(a); return a; });
  const buf = new Float32Array(2048);
  let low = Infinity, high = 0;
  for (const end = performance.now() + time; performance.now() < end;) {
    await new Promise((r) => setTimeout(r, 40));
    let power = 0;
    for (const a of taps) { a.getFloatTimeDomainData(buf); power += buf.reduce((s, v) => s + v * v, 0) / buf.length; }
    const level = Math.sqrt(power) / 0.354;
    low = Math.min(low, level); high = Math.max(high, level);
  }
  return { low, high };
}, ms);
const hears = async (p, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    if (await p.evaluate(() => [...pcmPlayers.values()].some((x) => x.voice && analyserRms(x.voice.analyser) > 0.01))) return true;
  }
  return false;
};

(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  // Two browsers, because one opens at most 16 microphones.
  const browsers = await Promise.all([1, 2].map(() => chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })));

  async function pair({ agents = [], link = true, portB = port } = {}) {
    const pages = [];
    browsers.reverse();
    const [browser] = browsers;
    for (const [i, at] of [port, portB].entries()) {
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['microphone'], ...(agents[i] && { userAgent: agents[i] }) });
      const page = await ctx.newPage();
      await page.goto(`https://localhost:${at}`);
      if (!link) await noLink(page);
      pages.push(page);
    }
    const [a, b] = pages;
    await a.fill('#hostName', 'A'); await a.press('#hostName', 'Enter'); await a.waitForFunction(() => state.roomCode);
    await b.fill('#joinName', 'B'); await b.fill('#joinCode', await a.evaluate(() => state.roomCode));
    await b.press('#joinCode', 'Enter'); await b.waitForFunction(() => state.roomCode);
    for (const p of pages) { await p.click('#voiceBtn'); await p.waitForFunction(() => state.online); }
    return pages;
  }
  async function play(a, hz) {
    await a.setInputFiles('#musicFile', { name: 'tone.wav', mimeType: 'audio/wav', buffer: tone(hz) });
    await a.click('#playPauseBtn');
    await sleep(2500);
  }
  async function fullLevel(name, options, hz = 1000) {
    const [a, b] = await pair(options);
    await a.click('#muteBtn'); await b.click('#muteBtn'); // nobody talks, so nothing may lower the music
    await sleep(options.link === false ? 7000 : 2500);
    await play(a, hz);
    const { low, high } = await musicLevel(b);
    check(`${name}: music arrives at full level, without gaps`, low > 0.8 && high < 1.1 || `${low.toFixed(2)}-${high.toFixed(2)}`, true);
  }
  async function ducking(name, options) {
    const [a, b] = await pair(options);
    await sleep(2500);
    await b.click('#muteBtn');
    // The fake mic only beeps for a moment, easily missed between two looks; talk for longer.
    await a.evaluate(() => { const o = audioCtx.createOscillator(); o.frequency.value = 300; const g = audioCtx.createGain(); g.gain.value = 0.2; o.connect(g); g.connect(micGainNode); o.start(); });
    await play(a, 1000);
    const { low } = await musicLevel(b);
    check(`${name}: music dips to 25% while A talks, not lower`, low > 0.2 && low < 0.35 || low.toFixed(2), true);
  }
  async function deadLink() {
    const pipes = new Set();
    const proxy = net.createServer((c) => {
      const u = net.connect(port, 'localhost');
      const pipe = { cut: false };
      pipes.add(pipe);
      for (const [from, to] of [[c, u], [u, c]]) {
        from.on('data', (d) => { if (!pipe.cut) to.write(d); });
        from.on('error', () => {});
        from.on('close', () => { if (!pipe.cut) to.destroy(); });
      }
    });
    await new Promise((r) => proxy.listen(0, r));
    const [a, b] = await pair({ link: false, portB: proxy.address().port });
    await sleep(7000);
    for (const pipe of pipes) pipe.cut = true; // as after a paused page: dead, but nobody is told
    await sleep(1000);
    await b.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await sleep(5000);
    check('back from another app with a dead connection: B hears A within 8 s', await hears(b, 3000), true);
    check('and A hears B', await hears(a, 3000), true);
  }
  async function unloaded() {
    const [, b] = await pair();
    await b.click('#muteBtn');
    await b.reload();
    await b.waitForFunction(() => /Tap the screen/.test($('roomStatus').textContent), null, { timeout: 8000 }).catch(() => {});
    await b.mouse.click(5, 5);
    await b.waitForFunction(() => state.online, null, { timeout: 5000 }).catch(() => {});
    check('page unloaded in the background: one tap anywhere and B is live again', await b.evaluate(() => state.online), true);
    check('and still muted', await b.evaluate(() => state.muted && micGainNode.gain.value === 0 && $('muteBtn').textContent.trim()), 'Unmute mic');
  }

  async function bridged() {
    const [a] = await pair();
    await sleep(2500);
    const sends = (linkState) => a.evaluate((s) => {
      const { pc } = [...state.peers.values()][0];
      if (s) { Object.defineProperty(pc, 'connectionState', { value: s, configurable: true }); pc.onconnectionstatechange(); }
      return viaServer.size;
    }, linkState);
    check('direct link up: nothing goes through the server', await sends(), 0);
    check('link drops: voice takes the server at once', await sends('disconnected'), 1);
    check('link is back: voice leaves the server', await sends('connected'), 0);
  }

  await Promise.all([
    bridged(),
    fullLevel('direct link', {}),
    fullLevel('direct link, from an iPhone', { agents: [IPHONE] }),
    fullLevel('through the server', { link: false }, 9000), // 9 kHz is lost at voice quality
    fullLevel('through the server, two iPhones', { link: false, agents: [IPHONE, IPHONE] }),
    ducking('direct link', {}),
    ducking('direct link, two iPhones', { agents: [IPHONE, IPHONE] }),
    deadLink(),
    unloaded(),
  ]);
  await Promise.all(browsers.map((b) => b.close()));
  console.log(`\n${failed ? `${failed} failed` : 'all passed'}`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH:', e.message); process.exit(1); });
