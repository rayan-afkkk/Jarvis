/* Hidden, always-running window: owns the microphone and the voice.
   - idle: waits for "Hey Jarvis" and/or a double clap, both detected on-device
     (audio never leaves the laptop in this mode)
   - recording: captures one spoken command, stops on silence, sends WAV to main
   - speech: plays the natural Gemini voice (PCM from main), or the OS voice as a fallback */
(() => {
  'use strict';
  const api = window.jarvis;

  const state = {
    mode: 'idle', // idle | recording | paused
    ctx: null,
    detector: null,
    config: { clap: false, sensitivity: 0.6, word: true, wordSensitivity: 0.5, followUpSeconds: 8, bargeIn: true, voice: { enabled: true, name: '', rate: 1, pitch: 0.95 } },
    wake: null, // the "Hey Jarvis" detector once loaded
    wakeCheck: null, // right after the wake word: is a command following in the same breath?
    recent: [], // last ~1.5 s of clean audio, so "Hey Jarvis, open Notepad" keeps its start
    idleNoise: 0.006,
    rec: null,
    meter: false,
    lastMeterAt: 0,
    speaking: false,
    speakQueue: 0,
    bargeOn: false, // main arms this while a reply is playing, so talking over Jarvis interrupts it
    barge: { score: 0, noise: 0.01, pre: [] },
    cleanMic: false,
    live: null // realtime conversation: mic audio streams to main as 16 kHz PCM
  };

  const emit = (type, data = {}) => api.send('listener:event', { type, ...data });

  async function tap(ctx, stream, onFrames) {
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'frame-tap');
    src.connect(node);
    // Keep the graph pulling without making sound.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink).connect(ctx.destination);
    node.port.onmessage = (e) => onFrames(e.data);
  }

  async function initAudio() {
    // Raw mic for clap detection: echo cancelling and noise suppression would flatten the clap.
    const raw = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
    });
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    state.ctx = ctx;
    await ctx.audioWorklet.addModule('frame-tap.worklet.js');

    state.detector = new window.ClapDetector({
      sampleRate: ctx.sampleRate,
      sensitivity: state.config.sensitivity,
      onClap: () => emit('clap'),
      onDoubleClap: () => {
        if (state.mode === 'idle' && state.config.clap && !state.speaking) emit('double-clap');
      }
    });

    // Clean mic for speech: echo cancellation removes Jarvis's own voice (so you can talk over it),
    // noise suppression and auto gain make quiet or noisy rooms much easier to understand.
    let clean = null;
    try {
      clean = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
      });
      const st = clean.getAudioTracks()[0].getSettings();
      state.cleanMic = st.echoCancellation !== false;
    } catch {
      clean = null;
    }
    if (clean) {
      await tap(ctx, raw, (f) => onRawFrame(f));
      await tap(ctx, clean, (f) => onSpeechFrame(f));
    } else {
      await tap(ctx, raw, (f) => {
        onRawFrame(f);
        onSpeechFrame(f);
      });
    }
    emit('audio-ready', { sampleRate: ctx.sampleRate, cleanMic: state.cleanMic });
    initWakeWord().catch((e) => emit('wake-status', { ok: false, message: e.message }));
  }

  // ---------- "Hey Jarvis" ----------
  const wordThreshold = () => 0.85 - 0.5 * Math.max(0, Math.min(1, Number(state.config.wordSensitivity) || 0.5));

  async function initWakeWord() {
    if (!window.WakeWord) throw new Error('wake word engine missing');
    if (!window.ort) await new Promise((r) => window.addEventListener('ort-ready', r, { once: true }));
    const assets = await api.invoke('listener:wake-assets');
    if (!assets) throw new Error('wake word files are missing from this build');
    const ort = window.ort;
    ort.env.wasm.numThreads = 1; // no cross-origin isolation in a file:// page
    ort.env.wasm.wasmBinary = assets.wasm;
    ort.env.logLevel = 'error';
    const ww = new window.WakeWord({
      ort,
      sampleRate: state.ctx.sampleRate,
      threshold: wordThreshold(),
      models: { mel: assets.mel, emb: assets.emb, kw: assets.kw },
      onWake: (score) => onWakeWord(score)
    });
    await ww.init();
    state.wake = ww;
    emit('wake-status', { ok: true });
  }

  function onWakeWord(score) {
    if (!state.config.word || state.mode !== 'idle' || state.speaking) return;
    emit('wake-heard', { score: Math.round(score * 100) / 100 });
    // Keep everything from just before the name, then see whether a command follows straight away.
    state.mode = 'wakecheck';
    state.wakeCheck = { frames: state.recent.slice(), started: performance.now(), voiced: 0 };
  }

  function onWakeCheckFrame(frame, rms, now) {
    const w = state.wakeCheck;
    w.frames.push(frame);
    const elapsed = now - w.started;
    if (elapsed > 160) {
      // The tail of "Jarvis" is over; real speech after it means a command in the same breath.
      const voiced = rms > Math.max(0.015, state.idleNoise * 4);
      w.voiced = voiced ? w.voiced + 1 : Math.max(0, w.voiced - 1);
    }
    if (w.voiced >= 4) {
      state.wakeCheck = null;
      state.mode = 'idle';
      if (state.config.live) {
        // Realtime: stream everything from just before "Hey Jarvis" and let the model hear the command.
        liveStart({ preroll: w.frames });
        emit('wake-command', { live: true });
        return;
      }
      startRecording({ preroll: w.frames, speaking: true, now });
      emit('wake-command');
    } else if (elapsed > 850) {
      state.wakeCheck = null;
      state.mode = 'idle';
      emit('wake-word');
    }
  }

  function rmsOf(frame) {
    let s = 0;
    for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
    return Math.sqrt(s / frame.length);
  }

  function onRawFrame(frame) {
    if (state.mode === 'idle' && !state.speaking && !state.live) state.detector.process(frame);
  }

  // ---------- Realtime conversation ----------
  function liveStart({ preroll = [], chime: withChime = false } = {}) {
    if (!state.ctx) return;
    if (state.live) return; // already streaming
    state.live = { rs: new window.WakeWord.To16k(state.ctx.sampleRate), buf: [], voiced: 0, lastVoiceEmit: 0, noise: Math.max(0.004, state.idleNoise) };
    if (state.wake) state.wake.hold(600000);
    if (withChime) chime();
    for (const f of preroll) liveFrame(f, 0, performance.now(), true);
  }

  function liveStop() {
    if (!state.live) return;
    liveFlush();
    state.live = null;
    if (state.wake) {
      state.wake.blockedUntil = 0;
      state.wake.hold(1200);
    }
  }

  function liveFlush() {
    const l = state.live;
    if (!l || !l.buf.length) return;
    const pcm = new Int16Array(l.buf.length);
    for (let i = 0; i < l.buf.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(l.buf[i] * 32767)));
    l.buf = [];
    emit('live-audio', { pcm: pcm.buffer });
  }

  function liveFrame(frame, rms, now, preroll = false) {
    const l = state.live;
    // A confirmation is being recorded the classic way; without talk-over, stay quiet while Jarvis speaks.
    if (state.mode === 'recording') return;
    if (!preroll && state.speaking && !state.config.bargeIn) return;
    l.rs.push(frame, l.buf);
    if (l.buf.length >= 1600) liveFlush(); // every 100 ms
    if (preroll) return;
    // Local voice activity: only to keep the conversation open and animate the notch.
    const voiced = rms > Math.max(0.015, l.noise * 3.5);
    if (!voiced) l.noise = l.noise * 0.98 + rms * 0.02;
    l.voiced = voiced ? l.voiced + 1 : 0;
    if (l.voiced >= 3 && now - l.lastVoiceEmit > 250) {
      l.lastVoiceEmit = now;
      emit('live-voice');
    }
    if (voiced && (!l.lastLevelAt || now - l.lastLevelAt > 60)) {
      l.lastLevelAt = now;
      emit('speech-level', { rms: Math.min(1, rms * 8) });
    }
  }

  function onSpeechFrame(frame) {
    const rms = rmsOf(frame);
    const now = performance.now();
    if (state.meter && now - state.lastMeterAt > 50) {
      state.lastMeterAt = now;
      emit('level', { rms });
    }
    if (state.live) liveFrame(frame, rms, now);
    if (state.mode === 'recording') return onRecordFrame(frame, rms, now);
    if (state.mode === 'wakecheck') return onWakeCheckFrame(frame, rms, now);
    if (state.mode === 'idle') {
      state.recent.push(frame);
      if (state.recent.length > 140) state.recent.shift(); // ~1.5 s at 48 kHz
      if (rms < state.idleNoise * 2.5) state.idleNoise = Math.max(0.0015, state.idleNoise * 0.98 + rms * 0.02);
      if (state.wake && state.config.word && !state.speaking && !state.live) state.wake.push(frame);
    }
    // Only over the natural voice (which echo cancelling can remove), and not in the first moments
    // of playback while the canceller settles.
    if (state.mode === 'idle' && !state.live && state.speaking && state.bargeOn && state.config.bargeIn && state.cleanMic && pcm.started && now - pcm.startedAt > 450) {
      watchBargeIn(frame, rms, now);
    }
  }

  // ---------- Talking over Jarvis ----------
  function watchBargeIn(frame, rms, now) {
    const b = state.barge;
    b.pre.push(frame);
    if (b.pre.length > 28) b.pre.shift();
    // Needs ~150 ms of clear speech well above what's left of our own voice after echo cancelling.
    const threshold = Math.max(0.035, b.noise * 5);
    if (rms > threshold) b.score += 1;
    else {
      b.score = Math.max(0, b.score - 1);
      b.noise = b.noise * 0.97 + rms * 0.03;
    }
    if (b.score < 14) return;
    b.score = 0;
    const pre = b.pre;
    b.pre = [];
    // Silence ourselves, then keep recording what they're saying (including the start we buffered).
    pcmReset(pcm.gen + 1);
    stopSpeaking(true);
    state.speaking = false;
    startRecording({ waitSeconds: 8, preroll: pre, speaking: true, now });
    emit('barge-in');
  }

  // ---------- Recording a command ----------
  function startRecording(opts = {}) {
    if (!state.ctx) return emit('error', { message: 'Microphone is not ready.' });
    if (!opts.speaking) stopSpeaking();
    state.mode = 'recording';
    state.recent = [];
    state.wakeCheck = null;
    const now = opts.now || performance.now();
    state.rec = {
      chunks: opts.speaking ? [...(opts.preroll || [])] : [],
      pre: [],
      started: now,
      speechAt: opts.speaking ? now : 0,
      lastVoiceAt: opts.speaking ? now : 0,
      voicedFrames: 0,
      noise: 0.006,
      // The wake chime must not count as speech: skip ~270 ms of audio (counted in frames, not wall
      // time, so a busy moment can't shorten it).
      skipFrames: Math.ceil(((opts.chime ? 0.27 : opts.afterSpeech ? 0.15 : 0) * state.ctx.sampleRate) / 512),
      waitMs: (opts.waitSeconds || state.config.followUpSeconds || 8) * 1000,
      maxMs: 20000
    };
    if (opts.chime) chime();
    emit('recording-start');
  }

  // Soft two-note "I'm listening" cue, so you can start talking the moment you hear it.
  function chime() {
    const ctx = state.ctx;
    if (!ctx) return;
    const t0 = ctx.currentTime + 0.01;
    [[880, 0], [1318.5, 0.085]].forEach(([f, d]) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t0 + d);
      g.gain.linearRampToValueAtTime(0.07, t0 + d + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.22);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + d);
      o.stop(t0 + d + 0.25);
    });
  }

  function onRecordFrame(frame, rms, now) {
    const r = state.rec;
    const elapsed = now - r.started;
    const threshold = Math.max(0.012, r.noise * 3.2);
    const voiced = rms > threshold;

    if (!r.speechAt) {
      // Keep ~300 ms of pre-roll so the first syllable isn't cut.
      r.pre.push(frame);
      if (r.pre.length > 28) r.pre.shift();
      if (r.skipFrames > 0) {
        // Frames still go into the pre-roll above, so a word started right away isn't lost.
        r.skipFrames--;
        return;
      }
      if (!voiced) r.noise = r.noise * 0.95 + rms * 0.05;
      r.voicedFrames = voiced ? r.voicedFrames + 1 : 0;
      if (r.voicedFrames >= 3) {
        r.speechAt = now;
        r.lastVoiceAt = now;
        r.chunks.push(...r.pre);
        r.pre = [];
        emit('speech-start');
      } else if (elapsed > r.waitMs) {
        state.mode = 'idle';
        state.rec = null;
        emit('no-speech');
      }
      return;
    }

    r.chunks.push(frame);
    if (voiced) r.lastVoiceAt = now;
    if (!r.lastLevelAt || now - r.lastLevelAt > 60) {
      r.lastLevelAt = now;
      emit('speech-level', { rms: Math.min(1, rms * 8) });
    }
    // ~0.8 s of silence ends the command: quick, but still allows a breath mid-sentence.
    if (now - r.lastVoiceAt > 800 || now - r.speechAt > r.maxMs) finishRecording();
  }

  function finishRecording() {
    const r = state.rec;
    state.rec = null;
    state.mode = 'idle';
    if (state.wake) state.wake.hold(1500); // don't wake on the end of the command itself
    const wav = window.Wav.toWav16k(r.chunks, state.ctx.sampleRate);
    emit('recording-done', { wav, durationMs: Math.round(performance.now() - r.speechAt) });
  }

  function cancelRecording() {
    if (state.mode === 'wakecheck') {
      state.wakeCheck = null;
      state.mode = 'idle';
    }
    if (state.mode === 'recording') {
      if (state.wake) state.wake.hold(1000);
      state.rec = null;
      state.mode = 'idle';
      emit('recording-cancelled');
    }
  }

  // ---------- Voice ----------
  let voicesCache = [];
  function loadVoices() {
    voicesCache = speechSynthesis.getVoices();
    emit('voices', { voices: voicesCache.map((v) => ({ name: v.name, lang: v.lang, local: v.localService })) });
  }
  speechSynthesis.onvoiceschanged = loadVoices;
  setTimeout(loadVoices, 300);

  function pickVoice() {
    const want = state.config.voice.name;
    if (want) {
      const v = voicesCache.find((x) => x.name === want);
      if (v) return v;
    }
    const prefs = [/george/i, /daniel/i, /ryan/i, /arthur/i, /uk english male/i, /oliver/i, /thomas/i];
    const gb = voicesCache.filter((v) => /^en[-_]GB/i.test(v.lang));
    for (const p of prefs) {
      const v = gb.find((x) => p.test(x.name)) || voicesCache.find((x) => p.test(x.name) && /^en/i.test(x.lang));
      if (v) return v;
    }
    return gb[0] || voicesCache.find((v) => /^en[-_]US/i.test(v.lang)) || voicesCache[0] || null;
  }

  function splitSentences(text) {
    const parts = String(text).match(/[^.!?\n]+[.!?]*\s*/g) || [String(text)];
    const out = [];
    let cur = '';
    for (const p of parts) {
      if ((cur + p).length > 220 && cur) {
        out.push(cur.trim());
        cur = p;
      } else cur += p;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function speak(text) {
    if (!state.config.voice.enabled || !text) {
      emit('speak-end');
      return;
    }
    stopSpeaking(true);
    const voice = pickVoice();
    const chunks = splitSentences(text);
    state.speaking = true;
    state.speakQueue = chunks.length;
    state.utterances = [];
    emit('speak-start');
    const myRun = (state.speakRun = (state.speakRun || 0) + 1);
    let ended = false;
    const finish = () => {
      if (ended || myRun !== state.speakRun) return;
      ended = true;
      clearInterval(poll);
      state.utterances = [];
      if (!state.speaking) return;
      state.speaking = false;
      setTimeout(() => emit('speak-end'), 80);
    };
    // onend is unreliable for some Windows voices; the engine's own flag is the backup.
    const poll = setInterval(() => {
      if (myRun !== state.speakRun) return clearInterval(poll);
      if (!speechSynthesis.speaking && !speechSynthesis.pending) finish();
    }, 150);
    for (const c of chunks) {
      const u = new SpeechSynthesisUtterance(c);
      if (voice) u.voice = voice;
      u.rate = state.config.voice.rate || 1;
      u.pitch = state.config.voice.pitch || 1;
      const done = () => {
        state.speakQueue--;
        if (state.speakQueue <= 0) finish();
      };
      u.onend = done;
      u.onerror = done;
      state.utterances.push(u); // a collected utterance never fires onend
      speechSynthesis.speak(u);
    }
  }

  function stopSpeaking(silent) {
    if (state.speaking || speechSynthesis.speaking) {
      state.speakRun = (state.speakRun || 0) + 1;
      speechSynthesis.cancel();
      state.speaking = false;
      state.speakQueue = 0;
      if (!silent) emit('speak-end');
    }
  }

  // ---------- Natural voice: PCM chunks streamed from main ----------
  let pcmChain = Promise.resolve();
  const pcm = { gen: 0, sources: [], nextAt: 0, pending: 0, lastQueued: false, started: false, voicedEndAt: 0, ended: false, endTimer: 0 };
  const QUIET = 0.008; // below this a sample counts as silence (the TTS pads clips with it)

  function pcmReset(gen) {
    for (const s of pcm.sources) {
      try {
        s.src.onended = null;
        s.src.stop();
      } catch {}
    }
    clearTimeout(pcm.endTimer);
    Object.assign(pcm, { gen, sources: [], nextAt: 0, pending: 0, lastQueued: false, started: false, voicedEndAt: 0, ended: false, endTimer: 0 });
  }

  function pcmFinish(gen) {
    if (gen !== pcm.gen || pcm.ended) return;
    pcm.ended = true;
    clearTimeout(pcm.endTimer);
    state.speaking = false;
    emit('speak-end', { gen });
  }

  // All audio is queued: report the end as soon as the last audible sample has played, not after
  // the silence the voice model pads its clips with.
  function pcmScheduleEnd() {
    const ctx = state.ctx;
    if (!pcm.started) return pcmFinish(pcm.gen);
    const end = Math.min(pcm.nextAt, (pcm.voicedEndAt || pcm.nextAt) + 0.06);
    const gen = pcm.gen;
    clearTimeout(pcm.endTimer);
    pcm.endTimer = setTimeout(() => {
      // The silent remainder isn't worth playing (and would hide the start of the next request).
      for (const s of pcm.sources) if (s.startAt >= state.ctx.currentTime) try { s.src.stop(); } catch {}
      pcmFinish(gen);
    }, Math.max(0, (end - ctx.currentTime) * 1000));
  }

  // A new sentence is starting: drop the silence at the end of the previous one.
  function pcmTrimTail(ctx) {
    if (!pcm.voicedEndAt) return;
    const cut = Math.max(ctx.currentTime + 0.02, pcm.voicedEndAt + 0.04);
    if (cut >= pcm.nextAt) return;
    for (const s of pcm.sources) {
      if (s.endAt <= cut) continue;
      try {
        s.src.stop(Math.max(cut, s.startAt));
      } catch {}
      s.endAt = Math.max(cut, s.startAt);
    }
    pcm.nextAt = cut;
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function pcmChunk(msg) {
    if (msg.gen !== pcm.gen || !state.ctx) return;
    const ctx = state.ctx;
    if (ctx.state === 'suspended') await ctx.resume();
    let buffer;
    const bytes = b64ToBytes(msg.data);
    if (msg.wav) {
      buffer = await ctx.decodeAudioData(bytes.buffer);
    } else {
      let samples = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
      if (!pcm.started) {
        // Skip the silence the clip opens with, keeping ~30 ms before the first sound.
        let i = 0;
        while (i < samples.length && Math.abs(samples[i]) < QUIET * 32768) i++;
        if (i >= samples.length) return; // nothing audible yet: wait for the piece that has sound
        samples = samples.subarray(Math.max(0, i - Math.floor((msg.rate || 24000) * 0.03)));
      }
      if (!samples.length) return;
      buffer = ctx.createBuffer(1, samples.length, msg.rate || 24000);
      const ch = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) ch[i] = samples[i] / 32768;
      // Streamed pieces of one sentence are sample-continuous; only a sentence start gets a fade-in.
      if (msg.first !== false) {
        const f = Math.min(Math.floor(buffer.sampleRate * 0.006), Math.floor(ch.length / 2));
        for (let i = 0; i < f; i++) ch[i] *= i / f;
      }
    }
    if (msg.gen !== pcm.gen) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = state.config.voice.rate || 1;
    src.connect(ctx.destination);
    // A short head start absorbs network jitter between streamed pieces; sentences get a small breath.
    if (msg.first && pcm.started) pcmTrimTail(ctx);
    const gap = msg.first && pcm.started ? 0.16 : 0;
    const at = Math.max(ctx.currentTime + (pcm.started ? 0.02 : 0.06), pcm.nextAt + gap);
    src.start(at);
    const rate = src.playbackRate.value;
    pcm.nextAt = at + buffer.duration / rate;
    // Remember where the sound actually stops in this piece.
    const ch0 = buffer.getChannelData(0);
    let last = ch0.length - 1;
    while (last >= 0 && Math.abs(ch0[last]) < QUIET) last--;
    if (last >= 0) pcm.voicedEndAt = at + (last + 1) / buffer.sampleRate / rate;
    pcm.sources.push({ src, startAt: at, endAt: pcm.nextAt });
    pcm.pending++;
    if (msg.last) pcm.lastQueued = true;
    if (!pcm.started) {
      pcm.started = true;
      pcm.startedAt = performance.now();
      state.speaking = true;
      emit('speak-start');
    }
    src.onended = () => {
      pcm.pending--;
      if (pcm.lastQueued && pcm.pending <= 0) pcmFinish(msg.gen);
    };
  }

  // ---------- Commands from main ----------
  api.on('listener:command', (msg) => {
    switch (msg.type) {
      case 'config':
        state.config = { ...state.config, ...msg.config, voice: { ...state.config.voice, ...(msg.config.voice || {}) } };
        if (state.detector) state.detector.setSensitivity(state.config.sensitivity);
        if (state.wake) state.wake.setThreshold(wordThreshold());
        break;
      case 'record':
        startRecording(msg);
        break;
      case 'live-start':
        liveStart({ chime: !!msg.chime });
        break;
      case 'live-stop':
        liveStop();
        break;
      case 'barge':
        state.bargeOn = !!msg.on;
        state.barge.score = 0;
        break;
      case 'cancel-record':
        cancelRecording();
        break;
      case 'speak':
        speak(msg.text);
        break;
      case 'stop-speaking': {
        const wasPlaying = pcm.started && !pcm.ended && (pcm.pending > 0 || !pcm.lastQueued);
        const oldGen = pcm.gen;
        pcmReset(pcm.gen + 1);
        if (wasPlaying) {
          state.speaking = false;
          emit('speak-end', { gen: oldGen });
        }
        stopSpeaking();
        break;
      }
      case 'pcm-begin':
        stopSpeaking(true);
        pcmReset(msg.gen);
        break;
      case 'pcm':
        // Serialized so streamed pieces are scheduled strictly in arrival order.
        pcmChain = pcmChain.then(() => pcmChunk(msg)).catch((e) => emit('error', { message: `Voice playback failed: ${e.message}` }));
        break;
      case 'pcm-end':
        // Nothing more is coming for this generation.
        pcmChain = pcmChain.then(() => {
          if (msg.gen !== pcm.gen) return;
          pcm.lastQueued = true;
          if (pcm.pending <= 0) pcmFinish(pcm.gen);
          else pcmScheduleEnd();
        });
        break;
      case 'meter':
        state.meter = !!msg.on;
        break;
      case 'test-voice':
        speak(msg.text || 'Hello. This is how I sound.');
        break;
    }
  });

  initAudio().catch((e) => emit('error', { message: `Microphone unavailable: ${e.message}` }));
})();
