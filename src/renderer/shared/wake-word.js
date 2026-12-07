/* "Hey Jarvis" wake word, fully on-device (openWakeWord models run with ONNX Runtime).
   Pipeline per 80 ms of 16 kHz audio: mel spectrogram -> speech embedding -> keyword score.
   Works in the browser (window.WakeWord) and in Node tests. Nothing here touches the network. */
(function (root) {
  'use strict';

  const CHUNK = 1280; // 80 ms at 16 kHz
  const MEL_CONTEXT = 480; // 3 hops of extra audio so the mel frames line up across chunks
  const EMB_WINDOW = 76; // mel frames per embedding
  const FEATURES = 16; // embeddings the keyword model looks at (~1.3 s)

  /** Streaming resampler to 16 kHz (box filter for integer ratios, linear interpolation otherwise). */
  class To16k {
    constructor(rate) {
      this.ratio = rate / 16000;
      this.int = Math.abs(this.ratio - Math.round(this.ratio)) < 1e-6 ? Math.round(this.ratio) : 0;
      this.acc = 0;
      this.n = 0;
      this.pos = 0;
      this.prev = 0;
      this.lp = 0;
    }
    push(frame, out) {
      if (this.int) {
        for (let i = 0; i < frame.length; i++) {
          this.acc += frame[i];
          if (++this.n === this.int) {
            out.push(this.acc / this.int);
            this.acc = 0;
            this.n = 0;
          }
        }
        return;
      }
      const a = Math.min(1, 1 / this.ratio); // gentle low-pass before downsampling
      for (let i = 0; i < frame.length; i++) {
        this.lp += a * (frame[i] - this.lp);
        const cur = this.lp;
        while (this.pos <= 1) {
          out.push(this.prev + (cur - this.prev) * this.pos);
          this.pos += this.ratio;
        }
        this.pos -= 1;
        this.prev = cur;
      }
    }
  }

  class WakeWord {
    /**
     * @param {object} o
     * @param {object} o.ort onnxruntime-web module
     * @param {{mel, emb, kw}} o.models model bytes (Uint8Array/ArrayBuffer) or URLs
     * @param {number} o.sampleRate rate of the frames passed to push()
     * @param {number} [o.threshold] 0..1
     * @param {function} [o.onWake] (score) => void
     * @param {function} [o.onScore] (score) => void, every 80 ms
     */
    constructor(o) {
      this.ort = o.ort;
      this.models = o.models;
      this.threshold = o.threshold == null ? 0.5 : o.threshold;
      this.onWake = o.onWake || function () {};
      this.onScore = o.onScore || null;
      this.rs = new To16k(o.sampleRate);
      this.cooldownMs = 2000;
      this.reset();
    }

    async init() {
      const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
      const load = (m) => this.ort.InferenceSession.create(m, opts);
      [this.mel, this.emb, this.kw] = await Promise.all([load(this.models.mel), load(this.models.emb), load(this.models.kw)]);
      this.ready = true;
      return this;
    }

    reset() {
      this.pending = []; // 16 kHz samples not yet processed
      this.audio = new Float32Array(CHUNK + MEL_CONTEXT); // rolling int16-scale audio for the mel model
      this.melFrames = [];
      for (let i = 0; i < EMB_WINDOW; i++) this.melFrames.push(new Float32Array(32).fill(1));
      this.features = [];
      this.busy = false;
      this.blockedUntil = 0;
      this.clock = 0; // ms of audio seen
      this.lastScore = 0;
    }

    setThreshold(t) {
      this.threshold = Math.max(0.05, Math.min(0.95, Number(t) || 0.5));
    }

    /** Feed one frame of Float32 samples (-1..1). Processing runs asynchronously, one chunk at a time. */
    push(frame) {
      if (!this.ready) return;
      this.rs.push(frame, this.pending);
      if (!this.busy && this.pending.length >= CHUNK) this._drain();
    }

    async _drain() {
      this.busy = true;
      try {
        while (this.pending.length >= CHUNK) {
          const chunk = this.pending.splice(0, CHUNK);
          // Way behind (a busy moment): skip ahead instead of lagging.
          if (this.pending.length > CHUNK * 6) this.pending.splice(0, this.pending.length - CHUNK * 2);
          await this._chunk(chunk);
        }
      } finally {
        this.busy = false;
      }
    }

    /** Score exactly CHUNK samples (exposed for tests). */
    async _chunk(chunk) {
      const ort = this.ort;
      this.audio.copyWithin(0, CHUNK);
      for (let i = 0; i < CHUNK; i++) this.audio[MEL_CONTEXT + i] = Math.max(-32768, Math.min(32767, chunk[i] * 32767));
      this.clock += 80;

      const melOut = await this.mel.run({ [this.mel.inputNames[0]]: new ort.Tensor('float32', this.audio.slice(), [1, this.audio.length]) });
      const m = melOut[this.mel.outputNames[0]].data;
      for (let f = 0; f + 32 <= m.length; f += 32) {
        const row = new Float32Array(32);
        for (let k = 0; k < 32; k++) row[k] = m[f + k] / 10 + 2;
        this.melFrames.push(row);
      }
      if (this.melFrames.length > EMB_WINDOW) this.melFrames.splice(0, this.melFrames.length - EMB_WINDOW);

      const win = new Float32Array(EMB_WINDOW * 32);
      this.melFrames.forEach((r, i) => win.set(r, i * 32));
      const embOut = await this.emb.run({ [this.emb.inputNames[0]]: new ort.Tensor('float32', win, [1, EMB_WINDOW, 32, 1]) });
      this.features.push(Float32Array.from(embOut[this.emb.outputNames[0]].data));
      if (this.features.length > FEATURES) this.features.shift();
      if (this.features.length < FEATURES) return 0;

      const feat = new Float32Array(FEATURES * 96);
      this.features.forEach((r, i) => feat.set(r, i * 96));
      const kwOut = await this.kw.run({ [this.kw.inputNames[0]]: new ort.Tensor('float32', feat, [1, FEATURES, 96]) });
      const score = kwOut[this.kw.outputNames[0]].data[0];
      this.lastScore = score;
      if (this.onScore) this.onScore(score);
      if (score >= this.threshold && this.clock >= this.blockedUntil) {
        this.blockedUntil = this.clock + this.cooldownMs;
        this.onWake(score);
      }
      return score;
    }

    /** Ignore the wake word for a while (e.g. while Jarvis itself is talking). */
    hold(ms) {
      this.blockedUntil = Math.max(this.blockedUntil, this.clock + ms);
    }
  }

  WakeWord.To16k = To16k;
  if (typeof module !== 'undefined' && module.exports) module.exports = WakeWord;
  else root.WakeWord = WakeWord;
})(typeof self !== 'undefined' ? self : this);
