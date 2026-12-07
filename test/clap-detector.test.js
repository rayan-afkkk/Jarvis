'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ClapDetector = require('../src/renderer/shared/clap-detector');

const SR = 48000;

// Deterministic pseudo random noise.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff - 0.5;
  };
}

function silence(ms, level = 0.002, seed = 1) {
  const r = rng(seed);
  const n = Math.round((ms / 1000) * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = r() * 2 * level;
  return out;
}

function clap(amp = 0.8, seed = 7) {
  // Broadband burst with a fast (~12 ms) exponential decay.
  const r = rng(seed);
  const n = Math.round(0.08 * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = r() * 2 * amp * Math.exp(-i / (0.012 * SR));
  return out;
}

function tone(ms, freq = 220, amp = 0.5) {
  // Sustained voiced sound, like speech or music.
  const n = Math.round((ms / 1000) * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / (0.01 * SR));
    out[i] = amp * env * (Math.sin((2 * Math.PI * freq * i) / SR) + 0.3 * Math.sin((2 * Math.PI * freq * 7 * i) / SR));
  }
  return out;
}

function joinAll(parts) {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const out = new Float32Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function run(signal, sensitivity = 0.6) {
  const events = { claps: [], doubles: [] };
  const d = new ClapDetector({ sampleRate: SR, sensitivity, onClap: (t) => events.claps.push(t), onDoubleClap: (t) => events.doubles.push(t) });
  for (let i = 0; i + 512 <= signal.length; i += 512) d.process(signal.subarray(i, i + 512));
  return events;
}

test('detects a double clap', () => {
  const sig = joinAll([silence(1000), clap(), silence(300, 0.002, 2), clap(0.7, 9), silence(800, 0.002, 3)]);
  const ev = run(sig);
  assert.strictEqual(ev.claps.length, 2);
  assert.strictEqual(ev.doubles.length, 1);
});

test('a single clap is not a double clap', () => {
  const ev = run(joinAll([silence(1000), clap(), silence(1500, 0.002, 4)]));
  assert.strictEqual(ev.claps.length, 1);
  assert.strictEqual(ev.doubles.length, 0);
});

test('claps too far apart do not trigger', () => {
  const ev = run(joinAll([silence(800), clap(), silence(1400, 0.002, 5), clap(0.8, 11), silence(800, 0.002, 6)]));
  assert.strictEqual(ev.doubles.length, 0);
});

test('speech-like sustained sound does not trigger', () => {
  const ev = run(joinAll([silence(800), tone(400), silence(200), tone(500, 180), silence(300), tone(300, 260), silence(800, 0.002, 8)]));
  assert.strictEqual(ev.doubles.length, 0);
});

test('quiet taps are ignored at low sensitivity', () => {
  const ev = run(joinAll([silence(800), clap(0.12), silence(300, 0.002, 2), clap(0.12, 9), silence(800, 0.002, 3)]), 0.1);
  assert.strictEqual(ev.doubles.length, 0);
});

test('a burst of three claps is not a double clap', () => {
  const ev = run(joinAll([silence(800), clap(), silence(250, 0.002, 2), clap(0.8, 9), silence(250, 0.002, 3), clap(0.8, 13), silence(800, 0.002, 4)]));
  assert.ok(ev.doubles.length <= 1, 'never fires twice');
});

function key(amp, seed) {
  // A key press: a short click with a faster decay than a clap.
  const r = rng(seed);
  const n = Math.round(0.03 * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = r() * 2 * amp * Math.exp(-i / (0.004 * SR));
  return out;
}

function typing(keys, seed = 21) {
  const r = rng(seed);
  const parts = [];
  for (let k = 0; k < keys; k++) {
    // Mostly soft keys, with the odd loud one (space bar, enter) that looks like a clap on its own.
    const loud = k % 5 === 2 || k % 7 === 4;
    parts.push(loud ? clap(0.7, seed + k) : key(0.15 + (r() + 0.5) * 0.2, seed + k));
    parts.push(silence(90 + Math.round((r() + 0.5) * 160), 0.002, seed + 100 + k));
  }
  return parts;
}

test('typing on a keyboard does not wake it', () => {
  for (const seed of [21, 33, 47, 58, 69]) {
    const ev = run(joinAll([silence(800), ...typing(40, seed), silence(1200, 0.002, 5)]), 0.9);
    assert.strictEqual(ev.doubles.length, 0, `seed ${seed}`);
  }
});

test('a double clap right after typing stops still works', () => {
  const ev = run(joinAll([silence(500), ...typing(12), silence(900, 0.002, 6), clap(), silence(300, 0.002, 2), clap(0.7, 9), silence(800, 0.002, 3)]));
  assert.strictEqual(ev.doubles.length, 1);
});
