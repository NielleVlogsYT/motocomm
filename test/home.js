// The home screen online: account, one-time login, profile, connection choice
// and joining by code. Needs Playwright (setup in voice-mesh.js). SHOTS=folder saves pictures.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium, devices } = require('playwright');
const fake = require('./fake-firebase');

process.env.ONLINE = '1';
process.env.PORT = '0';
process.env.CONFIG_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'motocomm-')), 'config.json');
fs.writeFileSync(process.env.CONFIG_FILE, JSON.stringify(fake.config));
const server = require('../server.js');

(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const url = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const shots = process.env.SHOTS;
  const shot = async (page, name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: `${shots}/${name}.png` }); } };
  const phone = async () => {
    const context = await browser.newContext({ ...devices['Pixel 7'], permissions: ['microphone'] });
    await fake.intercept(context);
    const page = await context.newPage();
    page.on('pageerror', (e) => { console.error(e); process.exit(1); });
    return page;
  };
  const visible = (page, view) => page.waitForSelector(`#view-${view}:not([hidden])`, { timeout: 8000 });
  const says = (page, text) => page.waitForFunction((t) => document.querySelector('#lobbyStatus').textContent.includes(t), text, { timeout: 8000 });

  const a = await phone();
  await a.goto(url);
  await visible(a, 'welcome');
  await shot(a, '1-welcome');
  await a.click('#signUpBtn');
  await a.fill('#authName', 'Marco'); await a.fill('#authBike', 'Honda Click 125');
  await a.fill('#authEmail', 'marco@example.com'); await a.fill('#authPassword', 'short');
  await a.click('#authSubmit');
  await says(a, 'at least 6 characters');
  await a.fill('#authPassword', 'long enough');
  await shot(a, '2-create-account');
  await a.click('#authSubmit');
  await visible(a, 'connect');
  assert.strictEqual(await a.textContent('#welcomeBack'), 'Welcome back, Marco');
  await shot(a, '3-connection');

  // Logged in once, also after closing the app.
  await a.reload();
  await visible(a, 'connect');

  // A photo for the profile, made small.
  await a.click('#profileBtn');
  const png = await a.evaluate(() => { const c = document.createElement('canvas'); c.width = 1200; c.height = 900; const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 1200, 900); g.addColorStop(0, '#1db954'); g.addColorStop(1, '#123'); x.fillStyle = g; x.fillRect(0, 0, 1200, 900); return c.toDataURL().split(',')[1]; });
  await a.setInputFiles('#profilePhoto', { name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await a.waitForSelector('#profileAvatar img');
  await shot(a, '4-profile');
  await a.click('#view-profile button[type=submit]');
  await says(a, 'Profile saved');
  await a.click('[data-via=mobile]');
  await shot(a, '5-create-or-join');
  await a.click('#createRoomBtn');
  await a.waitForFunction(() => state.roomCode);
  const code = await a.evaluate(() => state.roomCode);
  assert.strictEqual(code.length, 6);

  // A second rider opens the invite link, and needs an account first.
  const b = await phone();
  await b.goto(`${url}/?room=${code}`);
  await visible(b, 'welcome');
  await says(b, code);
  await b.click('#logInBtn');
  await b.fill('#authEmail', 'marco@example.com'); await b.fill('#authPassword', 'wrong password');
  await b.press('#authPassword', 'Enter');
  await says(b, 'don’t match');
  await b.click('#authSwitch');
  await b.fill('#authName', 'Lia'); await b.fill('#authEmail', 'lia@example.com');
  await b.click('#authSubmit');
  await visible(b, 'lobby');
  await b.fill('#joinCode', 'ABCD'); await b.click('#joinRoomBtn');
  await says(b, 'room without internet');
  await b.fill('#joinCode', code); await b.click('#joinRoomBtn');
  await b.waitForFunction(() => state.members.size === 2);
  const marco = b.locator('.rider-row', { hasText: 'Marco' });
  assert.match(await marco.textContent(), /Honda Click 125/);
  await marco.locator('.avatar img').waitFor();
  await shot(b, '6-room');

  // A refresh in the room comes back to it; Back asks before leaving.
  await b.reload();
  await b.waitForFunction(() => state.members.size === 2 && !document.querySelector('#roomScreen').hidden);
  await b.goBack({ waitUntil: 'commit' }).catch(() => {});
  await b.click('#confirmOk');
  await visible(b, 'lobby');

  // Log in on another phone brings the profile along.
  const c = await phone();
  await c.goto(url);
  await c.click('#logInBtn');
  await c.fill('#authEmail', 'marco@example.com'); await c.fill('#authPassword', 'long enough');
  await c.press('#authPassword', 'Enter');
  await visible(c, 'connect');
  await c.click('#profileBtn');
  assert.strictEqual(await c.inputValue('#profileBike'), 'Honda Click 125');
  await c.waitForSelector('#profileAvatar img');
  await c.click('#logOutBtn');
  await visible(c, 'welcome');
  await c.reload();
  await visible(c, 'welcome');

  console.log('home screen: ok');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
