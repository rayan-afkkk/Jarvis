/* Hidden, always-running window: owns the microphone and the voice.
   - idle: watches for a double clap (audio never leaves the laptop in this mode)
   - recording: captures one spoken command, stops on silence, sends WAV to main
   - speech: plays the natural Gemini voice (PCM from main), or the OS voice as a fallback */
(() => {
  'use strict';
  const api = window.jarvis;

  const state = {
    mode: 'idle', // idle | recording | paused
    ctx: null,
    detector: null,
    config: { clap: true, sensitivity: 0.6, followUpSeconds: 6, voice: { enabled: true, name: '', rate: 1, pitch: 0.95 } },
    rec: null,
    meter: false,
    lastMeterAt: 0,
    speaking: false,
    speakQueue: 0
  };

  const emit = (type, data = {}) => api.send('listener:event', { type, ...data });

  async function initAudio() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
    });
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    state.ctx = ctx;
    const src = ctx.createMediaStreamSource(stream);
    await ctx.audioWorklet.addModule('frame-tap.worklet.js');
    const node = new AudioWorkletNode(ctx, 'frame-tap');
    src.connect(node);
    // Keep the graph pulling without making sound.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink).connect(ctx.destination);

    state.detector = new window.ClapDetector({
      sampleRate: ctx.sampleRate,
      sensitivity: state.config.sensitivity,
      onClap: () => emit('clap'),
      onDoubleClap: () => {
        if (state.mode === 'idle' && state.config.clap && !state.speaking) emit('double-clap');
      }
    });

    node.port.onmessage = (e) => onFrame(e.data);
    emit('audio-ready', { sampleRate: ctx.sampleRate });
  }

  function rmsOf(frame) {
    let s = 0;
    for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
    return Math.sqrt(s / frame.length);
  }

  function onFrame(frame) {
    const rms = rmsOf(frame);
    const now = performance.now();
    if (state.meter && now - state.lastMeterAt > 50) {
      state.lastMeterAt = now;
      emit('level', { rms });
    }
    if (state.mode === 'idle') {
      if (!state.speaking) state.detector.process(frame);
      return;
    }
    if (state.mode === 'recording') onRecordFrame(frame, rms, now);
  }

  // ---------- Recording a command ----------
  function startRecording(opts = {}) {
    if (!state.ctx) return emit('error', { message: 'Microphone is not ready.' });
    stopSpeaking();
    state.mode = 'recording';
    state.rec = {
      chunks: [],
      pre: [],
      started: performance.now(),
      speechAt: 0,
      lastVoiceAt: 0,
      voicedFrames: 0,
      noise: 0.006,
      waitMs: (opts.waitSeconds || state.config.followUpSeconds || 6) * 1000,
      maxMs: 15000
    };
    emit('recording-start');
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
    if (now - r.lastVoiceAt > 1100 || now - r.speechAt > r.maxMs) finishRecording();
  }

  function finishRecording() {
    const r = state.rec;
    state.rec = null;
    state.mode = 'idle';
    const wav = window.Wav.toWav16k(r.chunks, state.ctx.sampleRate);
    emit('recording-done', { wav, durationMs: Math.round(performance.now() - r.speechAt) });
  }

  function cancelRecording() {
    if (state.mode === 'recording') {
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
    emit('speak-start');
    for (const c of chunks) {
      const u = new SpeechSynthesisUtterance(c);
      if (voice) u.voice = voice;
      u.rate = state.config.voice.rate || 1;
      u.pitch = state.config.voice.pitch || 1;
      const done = () => {
        state.speakQueue--;
        if (state.speakQueue <= 0 && state.speaking) {
          state.speaking = false;
          // Short tail so the detector doesn't hear the end of our own voice as a clap.
          setTimeout(() => emit('speak-end'), 250);
        }
      };
      u.onend = done;
      u.onerror = done;
      speechSynthesis.speak(u);
    }
  }

  function stopSpeaking(silent) {
    if (state.speaking || speechSynthesis.speaking) {
      speechSynthesis.cancel();
      state.speaking = false;
      state.speakQueue = 0;
      if (!silent) emit('speak-end');
    }
  }

  // ---------- Natural voice: PCM chunks streamed from main ----------
  const pcm = { gen: 0, sources: [], nextAt: 0, pending: 0, lastQueued: false, started: false };

  function pcmReset(gen) {
    for (const s of pcm.sources) {
      try {
        s.onended = null;
        s.stop();
      } catch {}
    }
    Object.assign(pcm, { gen, sources: [], nextAt: 0, pending: 0, lastQueued: false, started: false });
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
      const samples = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
      buffer = ctx.createBuffer(1, samples.length, msg.rate || 24000);
      const ch = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) ch[i] = samples[i] / 32768;
      // 8 ms fade in/out removes clicks between chunks.
      const f = Math.min(Math.floor(buffer.sampleRate * 0.008), Math.floor(ch.length / 2));
      for (let i = 0; i < f; i++) {
        ch[i] *= i / f;
        ch[ch.length - 1 - i] *= i / f;
      }
    }
    if (msg.gen !== pcm.gen) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = state.config.voice.rate || 1;
    src.connect(ctx.destination);
    const at = Math.max(ctx.currentTime + 0.03, pcm.nextAt);
    src.start(at);
    pcm.nextAt = at + buffer.duration / src.playbackRate.value + 0.06;
    pcm.sources.push(src);
    pcm.pending++;
    if (msg.last) pcm.lastQueued = true;
    if (!pcm.started) {
      pcm.started = true;
      state.speaking = true;
      emit('speak-start');
    }
    src.onended = () => {
      pcm.pending--;
      if (pcm.lastQueued && pcm.pending <= 0 && msg.gen === pcm.gen) {
        state.speaking = false;
        setTimeout(() => emit('speak-end'), 200);
      }
    };
  }

  // ---------- Commands from main ----------
  api.on('listener:command', (msg) => {
    switch (msg.type) {
      case 'config':
        state.config = { ...state.config, ...msg.config, voice: { ...state.config.voice, ...(msg.config.voice || {}) } };
        if (state.detector) state.detector.setSensitivity(state.config.sensitivity);
        break;
      case 'record':
        startRecording(msg);
        break;
      case 'cancel-record':
        cancelRecording();
        break;
      case 'speak':
        speak(msg.text);
        break;
      case 'stop-speaking': {
        const wasPlaying = pcm.started && (pcm.pending > 0 || !pcm.lastQueued);
        pcmReset(pcm.gen + 1);
        if (wasPlaying) {
          state.speaking = false;
          emit('speak-end');
        }
        stopSpeaking();
        break;
      }
      case 'pcm-begin':
        stopSpeaking(true);
        pcmReset(msg.gen);
        break;
      case 'pcm':
        pcmChunk(msg).catch((e) => emit('error', { message: `Voice playback failed: ${e.message}` }));
        break;
      case 'pcm-end':
        // Nothing more is coming for this generation (e.g. synthesis failed midway).
        if (msg.gen === pcm.gen) {
          pcm.lastQueued = true;
          if (pcm.pending <= 0) {
            state.speaking = false;
            emit('speak-end');
          }
        }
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
