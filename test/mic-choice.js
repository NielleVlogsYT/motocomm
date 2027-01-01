/* Which microphone the app opens. Setup: see test/voice-mesh.js. Run: npm run test:voice */
process.env.PORT = process.env.PORT || '0';
const { chromium } = require('playwright');
const server = require('../server.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(name, got, want) {
  if (got !== want) failed++;
  console.log(`  ${got === want ? '✓' : '✗ FAIL:'} ${name}${got === want ? '' : ` (got ${got}, want ${want})`}`);
}

(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });

  async function open({ plugged, iphone = false }) {
    const ctx = await browser.newContext({
      ignoreHTTPSErrors: true, permissions: ['microphone'],
      ...(iphone && { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)' }),
    });
    const page = await ctx.newPage();
    // Chromium's second fake mic plays the headset; it can be unplugged and can refuse to open.
    await page.addInitScript(([isPlugged, isPhone]) => {
      window.plugged = isPlugged;
      window.refuse = false;
      const md = navigator.mediaDevices;
      const list = md.enumerateDevices.bind(md);
      const gum = md.getUserMedia.bind(md);
      const real = async () => (await list()).filter((d) => d.kind === 'audioinput' && /Input [12]/.test(d.label));
      md.enumerateDevices = async () => (await real()).slice(0, window.plugged ? 2 : 1).map((d, i) => ({
        kind: d.kind, deviceId: d.deviceId,
        label: isPhone ? ['iPhone Microphone', 'JBL Tune 230'][i] : ['Speakerphone', 'Bluetooth headset'][i],
      }));
      md.getUserMedia = async (c) => {
        if (c.audio.deviceId && window.refuse) throw new DOMException('busy', 'NotReadableError');
        if (c.audio.deviceId) return gum(c);
        const mics = await real();
        return mics.length ? gum({ audio: { ...c.audio, deviceId: { exact: mics[0].deviceId } } }) : gum(c);
      };
    }, [plugged, iphone]);
    await page.goto(`https://localhost:${server.address().port}`);
    await page.fill('#hostName', 'A'); await page.press('#hostName', 'Enter');
    await page.waitForFunction(() => state.roomCode);
    await page.click('#voiceBtn'); await page.waitForFunction(() => state.online);
    return page;
  }
  const using = (p) => p.evaluate(async () => {
    const id = micTrack().readyState === 'live' && micTrack().getSettings().deviceId;
    return ((await navigator.mediaDevices.enumerateDevices()).find((d) => d.deviceId === id) || { label: 'none' }).label;
  });
  const plug = async (p, on) => {
    await p.evaluate((v) => { window.plugged = v; navigator.mediaDevices.dispatchEvent(new Event('devicechange')); }, on);
    await sleep(1500);
  };

  await Promise.all([
    (async () => {
      const p = await open({ plugged: true });
      check('Bluetooth headset is chosen on GO LIVE', await using(p), 'Bluetooth headset');
      await p.selectOption('#micSelect', 'Speakerphone'); await sleep(700);
      if (process.env.SHOT) await p.locator('.card-voice').screenshot({ path: process.env.SHOT });
      check('the rider can choose the phone mic instead', await using(p), 'Speakerphone');
      await plug(p, true);
      check('their choice survives a device change', await using(p), 'Speakerphone');
    })(),
    (async () => {
      const p = await open({ plugged: false });
      check('phone mic without a headset', await using(p), 'Speakerphone');
      await plug(p, true);
      check('headset connected mid-ride is picked up', await using(p), 'Bluetooth headset');
      await p.evaluate(() => { const t = micTrack(); t.stop(); window.plugged = false; t.onended(); }); await sleep(700);
      check('headset dies: back to the phone mic', await using(p), 'Speakerphone');
    })(),
    (async () => {
      const p = await open({ plugged: true, iphone: true });
      check('iPhone: headset with its own name is chosen', await using(p), 'JBL Tune 230');
      await sleep(4500);
      check('iPhone: no false "no sound" warning', await p.isHidden('#micHint'), true);
    })(),
    (async () => {
      const p = await open({ plugged: false });
      await p.evaluate(() => { window.refuse = true; });
      await plug(p, true);
      check('headset mic refuses: phone mic keeps working', await using(p), 'Speakerphone');
      const opens = await p.evaluate(async () => {
        let n = 0; const g = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = (c) => { n++; return g(c); };
        navigator.mediaDevices.dispatchEvent(new Event('devicechange')); await new Promise((r) => setTimeout(r, 1500)); return n;
      });
      check('and it is not retried in a loop', opens, 0);
    })(),
  ]);
  await browser.close();
  console.log(`\n${failed ? `${failed} failed` : 'all passed'}`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH:', e.message); process.exit(1); });
