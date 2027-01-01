/* Staying alive in the background. Setup: see test/voice-mesh.js. Run: npm run test:voice */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(name, got, want) {
  if (got !== want) failed++;
  console.log(`  ${got === want ? '✓' : '✗ FAIL:'} ${name}${got === want ? '' : ` (got ${got}, want ${want})`}`);
}

// Stand-ins for the Termux commands: each writes down that it ran.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motocomm-'));
for (const cmd of ['termux-wake-lock', 'termux-wake-unlock']) {
  fs.writeFileSync(path.join(dir, cmd), `#!/bin/sh\necho ${cmd} >> ${dir}/log\n`, { mode: 0o755 });
}
const ran = () => (fs.existsSync(`${dir}/log`) ? fs.readFileSync(`${dir}/log`, 'utf8').trim().split('\n').join(' ') : '');
const PORT = 20000 + Math.floor(Math.random() * 20000);

(async () => {
  const server = spawn('node', [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT, TERMUX_VERSION: '1', PATH: `${dir}:${process.env.PATH}` },
  });
  let out = '';
  server.stdout.on('data', (d) => { out += d; });
  for (let i = 0; i < 50 && !out.includes('stays awake'); i++) await sleep(100);
  check('server on Termux takes the wake lock', ran(), 'termux-wake-lock');

  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  async function open(userAgent) {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['microphone'], ...(userAgent && { userAgent }) });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.locks = 0; window.actions = {};
      navigator.wakeLock.request = async () => { window.locks++; return { released: false, release: async () => { window.locks--; } }; };
      const set = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
      navigator.mediaSession.setActionHandler = (a, f) => { window.actions[a] = f; set(a, f); };
    });
    await page.goto(`https://localhost:${PORT}`);
    return page;
  }
  const enter = async (p) => {
    await p.fill('#hostName', 'A'); await p.press('#hostName', 'Enter');
    await p.waitForFunction(() => state.roomCode); await sleep(500);
  };
  const playing = (p) => p.evaluate(async () => {
    const t = keepAlive.currentTime; await new Promise((r) => setTimeout(r, 400));
    return !keepAlive.paused && keepAlive.currentTime !== t;
  });

  const p = await open();
  check('nothing plays in the lobby', await playing(p), false);
  await enter(p);
  check('keep-alive plays on standby', await playing(p), true);
  check('it is long enough to count as media (5 s)', await p.evaluate(() => keepAlive.duration >= 5), true);
  check('it is very quiet, but not silent', await p.evaluate(async () => {
    const buf = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await (await fetch(keepAlive.src)).arrayBuffer());
    const peak = Math.max(...buf.getChannelData(0).slice(0, 8000));
    return peak > 0.001 && peak < 0.003;
  }), true);
  await p.click('#voiceBtn'); await p.waitForFunction(() => state.online);
  await p.evaluate(() => window.actions.pause());
  check('a pause button does not stop it', await playing(p), true);
  check('Android may turn its screen off', await p.evaluate(() => window.locks), 0);
  // As when another app takes over the sound, and the rider comes back.
  await p.evaluate(() => { keepAlive.pause(); document.dispatchEvent(new Event('visibilitychange')); });
  check('it restarts when the rider comes back', await playing(p), true);
  await p.evaluate(() => {
    let v = 'hidden';
    Object.defineProperty(document, 'visibilityState', { get: () => v });
    document.dispatchEvent(new Event('visibilitychange'));
    v = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(300);
  check('the server log says how the background went', /back after 0 s in the background: page kept running, keep-alive playing, audio running, mic live/.test(out), true);
  await p.evaluate(() => teardown(''));
  check('it stops after leaving the room', await playing(p), false);

  const i = await open('Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)');
  await enter(i);
  await i.evaluate(() => { screenLock = null; window.locks = 0; syncKeepAlive(); syncKeepAlive(); }); await sleep(100);
  check('iPhone: does not lock by itself in a room', await i.evaluate(() => window.locks), 1);
  await i.evaluate(() => teardown('')); await sleep(100);
  check('iPhone: may lock again after leaving', await i.evaluate(() => window.locks), 0);

  await browser.close();
  server.kill('SIGINT');
  await new Promise((r) => server.once('exit', r)); await sleep(300);
  check('Ctrl+C releases the wake lock', ran(), 'termux-wake-lock termux-wake-unlock');
  console.log(`\n${failed ? `${failed} failed` : 'all passed'}`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH:', e.message); process.exit(1); });
