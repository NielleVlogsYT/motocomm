/* Audio for the fallback voice route: PCM over the page's own connection. */

const HANGOVER = 12; // silent chunks still sent after a sound (~0.5 s), so pauses between words don't drain the listener's buffer

// Input 0 = mic, input 1 = music. Posts ~40 ms mono Int16 chunks, skipping long silence.
class PcmSender extends AudioWorkletProcessor {
  constructor() {
    super();
    // 24 kHz keeps voices crisp; music keeps the full range.
    this.lanes = [['voice', 24000], ['music', 48000]].map(([kind, wanted]) => {
      const step = Math.max(1, Math.floor(sampleRate / wanted));
      const rate = sampleRate / step;
      const size = Math.round(rate * 0.04);
      return { kind, step, rate, size, out: new Int16Array(size), n: 0, sum: 0, k: 0, peak: 0, left: 0 };
    });
  }

  process(inputs) {
    this.lanes.forEach((lane, i) => {
      const channels = inputs[i] || [];
      if (!channels.length) return;
      for (let s = 0; s < channels[0].length; s++) {
        let x = 0;
        for (const c of channels) x += c[s] / channels.length;
        lane.sum += x; // averaging while stepping down doubles as a low-pass filter
        if (++lane.k < lane.step) continue;
        const v = Math.max(-1, Math.min(1, lane.sum / lane.step));
        lane.sum = 0; lane.k = 0;
        lane.peak = Math.max(lane.peak, Math.abs(v));
        lane.out[lane.n++] = v * 32767;
        if (lane.n < lane.size) continue;
        if (lane.peak > 0.001) lane.left = HANGOVER + 1;
        if (lane.left > 0) {
          lane.left--;
          this.port.postMessage({ kind: lane.kind, rate: lane.rate, end: !lane.left, data: lane.out.slice().buffer });
        }
        lane.n = 0; lane.peak = 0;
      }
    });
    return true;
  }
}

// Plays received chunks as one continuous stream, behind a small jitter buffer.
class PcmPlayer extends AudioWorkletProcessor {
  constructor({ processorOptions: { limit, buffer, most } }) {
    super();
    this.limit = limit; // loudest sample allowed, protects the rider's ears
    this.least = buffer;
    this.buffer = buffer; // seconds queued before playing starts; grows when the network stalls
    this.ended = true; // the sender went silent, so running empty is not a stall
    this.calm = 0; // seconds since the last stall
    this.fade = 0;
    this.most = most; // seconds it may fall behind
    this.level = 0;
    this.queue = []; // Float32Array chunks
    this.held = 0; // samples queued
    this.pos = 0; // read position inside queue[0]
    this.last = 0;
    this.rate = 16000;
    this.playing = false;
    this.open = true;
    this.port.onmessage = ({ data }) => {
      if (!data) { this.open = false; return; }
      this.rate = data.rate;
      const pcm = new Int16Array(data.data);
      this.queue.push(Float32Array.from(pcm, (v) => v / 32768));
      this.held += pcm.length;
      this.ended = data.end;
      // Catch up where nobody hears it: skip silence while there is more queued than needed.
      if (this.queue.length > 1 && this.held > this.rate * (this.buffer + 0.08) && pcm.every((v) => Math.abs(v) < 33)) {
        this.held -= this.queue.pop().length;
      }
      // Too far behind: jump ahead to the newest audio.
      while (this.queue.length > 1 && this.held > this.rate * this.most) this.drop();
    };
  }

  drop() {
    this.held -= this.queue.shift().length;
    this.pos = 0;
  }

  process(inputs, outputs) {
    const out = outputs[0][0];
    if (!this.playing && this.held >= this.rate * this.buffer) this.playing = true;
    this.calm += out.length / sampleRate;
    if (this.calm > 10) { this.calm = 0; this.buffer = Math.max(this.least, this.buffer * 0.8); }
    // Without silence to skip, catch up by playing 1% faster, too little to notice.
    const speed = (this.held > this.rate * (this.buffer + 0.1) ? 1.01 : 1) * this.rate / sampleRate;
    for (let i = 0; i < out.length; i++) {
      while (this.queue.length && this.pos >= this.queue[0].length) {
        const over = this.pos - this.queue[0].length;
        this.drop();
        this.pos = over;
      }
      if (!this.queue.length && this.playing) {
        this.playing = false;
        this.fade = 0;
        if (!this.ended) { this.port.postMessage('stall'); this.calm = 0; this.buffer = Math.min(this.most * 0.6, this.buffer * 1.5); }
      }
      if (!this.playing) { this.last *= 0.98; out[i] = this.last; continue; }
      const now = this.queue[0];
      const at = Math.floor(this.pos);
      const next = at + 1 < now.length ? now[at + 1] : this.queue[1] ? this.queue[1][0] : now[at];
      const x = now[at] + (next - now[at]) * (this.pos - at);
      this.level = Math.max(Math.abs(x), this.level * 0.9998);
      this.fade = Math.min(1, this.fade + 0.005);
      this.last = out[i] = x * this.fade * Math.min(1, this.limit / this.level || 1);
      this.pos += speed;
    }
    return this.open;
  }
}

registerProcessor('pcm-sender', PcmSender);
registerProcessor('pcm-player', PcmPlayer);
