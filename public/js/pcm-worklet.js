/* Audio for the fallback voice route: PCM over the page's own connection. */

// Input 0 = mic, input 1 = music. Posts ~40 ms mono Int16 chunks, skipping silence.
class PcmSender extends AudioWorkletProcessor {
  constructor() {
    super();
    // Voice is fine at 16 kHz; music keeps the full range.
    this.lanes = [['voice', 16000], ['music', 48000]].map(([kind, wanted]) => {
      const step = Math.max(1, Math.floor(sampleRate / wanted));
      const rate = sampleRate / step;
      const size = Math.round(rate * 0.04);
      return { kind, step, rate, size, out: new Int16Array(size), n: 0, sum: 0, k: 0, peak: 0 };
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
        if (lane.peak > 0.001) this.port.postMessage({ kind: lane.kind, rate: lane.rate, data: lane.out.slice().buffer });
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
    this.buffer = buffer; // seconds queued before playing starts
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
    for (let i = 0; i < out.length; i++) {
      while (this.queue.length && this.pos >= this.queue[0].length) {
        const over = this.pos - this.queue[0].length;
        this.drop();
        this.pos = over;
      }
      if (!this.queue.length) this.playing = false;
      if (!this.playing) { this.last *= 0.98; out[i] = this.last; continue; }
      const now = this.queue[0];
      const at = Math.floor(this.pos);
      const next = at + 1 < now.length ? now[at + 1] : this.queue[1] ? this.queue[1][0] : now[at];
      const x = now[at] + (next - now[at]) * (this.pos - at);
      this.level = Math.max(Math.abs(x), this.level * 0.9998);
      this.last = out[i] = x * Math.min(1, this.limit / this.level || 1);
      this.pos += this.rate / sampleRate;
    }
    return this.open;
  }
}

registerProcessor('pcm-sender', PcmSender);
registerProcessor('pcm-player', PcmPlayer);
