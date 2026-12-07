/* Double-clap detector. Works on mono Float32 frames. Usable in the browser (window.ClapDetector) and in Node tests. */
(function (root) {
  'use strict';

  class ClapDetector {
    /**
     * @param {object} o
     * @param {number} o.sampleRate
     * @param {number} [o.sensitivity] 0..1, higher = triggers on softer claps
     * @param {function} [o.onClap] (timeMs) => void
     * @param {function} [o.onDoubleClap] (timeMs) => void
     */
    constructor(o) {
      this.sampleRate = o.sampleRate;
      this.onClap = o.onClap || function () {};
      this.onDoubleClap = o.onDoubleClap || function () {};
      this.setSensitivity(o.sensitivity == null ? 0.6 : o.sensitivity);
      this.minGapMs = 110;
      this.maxGapMs = 750;
      this.decayWindowMs = 140;
      this.cooldownMs = 1500;
      // A real double clap stands alone: quiet just before it and just after it. Typing is a train of
      // clicks, so any other sharp sound in these windows cancels the double clap.
      this.quietBeforeMs = 500;
      this.quietAfterMs = 380;
      this.reset();
    }

    setSensitivity(s) {
      this.sensitivity = Math.max(0, Math.min(1, Number(s) || 0));
      // Louder room or lower sensitivity -> stricter thresholds.
      this.ratio = 9 - 6 * this.sensitivity; // onset must be this many times above the noise floor
      this.absPeak = 0.35 - 0.27 * this.sensitivity; // minimum sample peak for a clap
    }

    reset() {
      this.timeMs = 0;
      this.floor = 0.004;
      this.prevRms = 0.004;
      this.candidate = null;
      this.lastClapMs = -1e9;
      this.refractoryUntil = 0;
      this.cooldownUntil = 0;
      this.busyUntil = 0;
      this.transients = []; // times of any sharp onset, clap-sized or not
      this.pending = null; // a double clap waiting for the quiet-after window
    }

    /** Feed one frame of samples (Float32Array). */
    process(frame) {
      const n = frame.length;
      const frameMs = (n / this.sampleRate) * 1000;
      let sum = 0;
      let peak = 0;
      let zc = 0;
      let prev = frame[0];
      for (let i = 0; i < n; i++) {
        const v = frame[i];
        sum += v * v;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        if ((v >= 0) !== (prev >= 0)) zc++;
        prev = v;
      }
      const rms = Math.sqrt(sum / n);
      const zcr = zc / n;
      const t = this.timeMs;
      this.timeMs += frameMs;

      // Any sharp rise (even a soft key press) counts as activity.
      if (rms > this.prevRms * 2 && rms > this.floor * 4) {
        const last = this.transients[this.transients.length - 1];
        if (last == null || t - last > 40) this.transients.push(t);
        while (this.transients.length && this.transients[0] < t - 3000) this.transients.shift();
      }
      if (this.pending) {
        const p = this.pending;
        if (this.transients.some((x) => x > p.second + 60)) {
          this.pending = null; // more clicks right after: typing, not a double clap
          this.lastClapMs = -1e9;
        } else if (t - p.second >= this.quietAfterMs) {
          this.pending = null;
          this.cooldownUntil = p.second + this.cooldownMs;
          this.onDoubleClap(p.second);
        }
      }

      // Track an in-flight candidate: a real clap decays quickly.
      if (this.candidate) {
        const c = this.candidate;
        if (rms < c.rms * 0.3) {
          this.candidate = null;
          this._confirm(c.t);
        } else if (t - c.t > this.decayWindowMs) {
          // Sustained sound (speech, music, door slam echo): not a clap.
          this.candidate = null;
          this.busyUntil = t + 250;
        }
        this.prevRms = rms;
        return;
      }

      const isOnset =
        t >= this.refractoryUntil &&
        t >= this.busyUntil &&
        peak >= this.absPeak &&
        rms >= this.floor * this.ratio &&
        rms >= this.prevRms * 2.5 &&
        zcr >= 0.06;

      if (isOnset) {
        this.candidate = { t, rms };
      } else if (rms < this.floor * 3) {
        // Adapt the noise floor only on quiet frames.
        this.floor = Math.max(0.0008, this.floor * 0.995 + rms * 0.005);
      } else if (rms > this.floor * 3 && rms < this.floor * this.ratio) {
        // Ongoing moderate sound: slowly raise the floor so a noisy room is less trigger happy.
        this.floor = this.floor * 0.999 + rms * 0.001;
      }
      this.prevRms = rms;
    }

    _confirm(t) {
      this.refractoryUntil = t + 90;
      if (t < this.cooldownUntil) return;
      this.onClap(t);
      const gap = t - this.lastClapMs;
      if (this.pending) {
        // A third clap before the quiet-after window closed.
        this.pending = null;
        this.lastClapMs = t;
        return;
      }
      if (gap >= this.minGapMs && gap <= this.maxGapMs) {
        const first = this.lastClapMs;
        this.lastClapMs = -1e9;
        const noisyBefore = this.transients.some((x) => x < first - 60 && x > first - this.quietBeforeMs);
        const noisyBetween = this.transients.some((x) => x > first + 60 && x < t - 60);
        if (noisyBefore || noisyBetween) return;
        this.pending = { first, second: t };
      } else {
        this.lastClapMs = t;
      }
    }
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = ClapDetector;
  else root.ClapDetector = ClapDetector;
})(typeof self !== 'undefined' ? self : this);
