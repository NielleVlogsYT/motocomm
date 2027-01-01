/* How the fallback route sounds when the network delivers in bursts. No browser needed. Run: npm run test:voice */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RATE = 48000;
const file = process.argv[2] || path.join(__dirname, '../public/js/pcm-worklet.js');
const classes = {};
vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
  sampleRate: RATE, Int16Array, Float32Array, Math,
  AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (m) => { if (m.data) this.sent.push(m); } }; this.sent = []; } },
  registerProcessor: (name, c) => { classes[name] = c; },
});

// Plays `speaks(t)` through sender, network and player; returns what comes out.
function ride({ seconds, speaks, stalls, options }) {
  const sender = new classes['pcm-sender']();
  const player = new classes['pcm-player']({ processorOptions: options });
  const out = new Float32Array(seconds * RATE);
  const onWay = [];
  let maxHeld = 0;
  for (let at = 0; at + 128 <= out.length; at += 128) {
    const t = at / RATE;
    const block = new Float32Array(128);
    for (let i = 0; i < 128; i++) block[i] = speaks(t) ? 0.2 * Math.sin(2 * Math.PI * 440 * (at + i) / RATE) : 0;
    sender.process([[block], []]);
    for (const m of sender.sent.splice(0)) onWay.push(m);
    // During a stall nothing arrives; afterwards everything does at once.
    if (!stalls.some(([from, to]) => t >= from && t < to)) for (const m of onWay.splice(0)) player.port.onmessage({ data: m });
    player.process([], [[out.subarray(at, at + 128)]]);
    maxHeld = Math.max(maxHeld, player.held / player.rate);
  }
  return { out, maxHeld, endHeld: player.held / player.rate };
}
// Stretches without sound, in ms, between two moments.
function gaps(out, from, to) {
  const found = [];
  let quiet = 0;
  for (let at = from * RATE; at < to * RATE; at += 240) {
    let peak = 0;
    for (let i = 0; i < 240; i++) peak = Math.max(peak, Math.abs(out[at + i]));
    if (peak < 0.05) quiet += 5;
    else { if (quiet) found.push(quiet); quiet = 0; }
  }
  if (quiet) found.push(quiet);
  return found;
}
let seed = 7;
const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const unsteady = [];
for (let t = 1; t < 60; t += 1 + random() * 2) unsteady.push([t, t + 0.1 + random() * 0.25]);

module.exports = { ride, gaps, unsteady };
if (require.main === module) {
  const voice = { limit: 0.5, buffer: 0.12, most: 0.6 };
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  let failed = 0;
  const check = (name, ok, detail) => { if (!ok) failed++; console.log(`  ${ok ? '✓' : '✗ FAIL:'} ${name} (${detail})`); };

  const steady = ride({ seconds: 20, speaks: () => true, stalls: [], options: voice });
  check('steady network: no gaps', gaps(steady.out, 1, 20).length === 0, `${gaps(steady.out, 1, 20).length} gaps`);

  const bad = ride({ seconds: 60, speaks: () => true, stalls: unsteady, options: voice });
  const g = gaps(bad.out, 1, 60);
  check(`network stalling ${unsteady.length} times for 0.10-0.35 s: few gaps`, g.length <= 4, `${g.length} gaps, ${sum(g)} ms lost in 59 s`);
  check('and the delay stays below 0.6 s', bad.maxHeld < 0.6, `${bad.maxHeld.toFixed(2)} s at most`);

  const calm = ride({ seconds: 60, speaks: () => true, stalls: unsteady.filter(([t]) => t < 20), options: voice });
  check('once the network is calm again the delay shrinks', calm.endHeld < 0.25, `${calm.endHeld.toFixed(2)} s`);

  const words = ride({ seconds: 20, speaks: (t) => t % 1 < 0.7, stalls: [], options: voice });
  const w = gaps(words.out, 1.5, 19.5);
  check('pauses between words keep their length', w.length <= 20 && w.every((x) => x > 250 && x < 350), `${Math.min(...w)}-${Math.max(...w)} ms, want 300`);

  const talk = ride({ seconds: 60, speaks: (t) => t % 1 < 0.7, stalls: unsteady, options: voice });
  const cuts = gaps(talk.out, 1, 60).length - 59; // one pause per second belongs there
  check('talking on the unsteady network: few words cut', cuts <= 6, `${cuts} cuts in 59 words`);
  process.exit(failed ? 1 : 0);
}
