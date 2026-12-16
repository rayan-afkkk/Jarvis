'use strict';
// Realtime voice: one WebSocket session with a Gemini Live (native audio) model.
// Mic audio streams in, the model's voice streams back, it can be interrupted mid-sentence,
// and it calls the same tools as the text assistant. Protocol: BidiGenerateContent.
const { EventEmitter } = require('events');

// JARVIS_GEMINI_WS lets tests point the app at a local fake server.
const WS_BASE = process.env.JARVIS_GEMINI_WS || 'wss://generativelanguage.googleapis.com';
const PATH = '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

/** Pick the best realtime model from a models.list result (native audio first, newest first). */
function pickLiveModel(models) {
  const score = (name) => {
    let s = 0;
    if (/native-audio/.test(name)) s += 1000;
    const v = name.match(/gemini-(\d+(?:\.\d+)?)/);
    if (v) s += Number(v[1]) * 100;
    if (/preview|exp/.test(name)) s -= 5;
    const d = name.match(/(\d{2})-(\d{4})$/); // -12-2025
    if (d) s += (Number(d[2]) - 2000) * 0.12 + Number(d[1]) * 0.01;
    if (/thinking|dialog/.test(name)) s -= 1;
    return s;
  };
  const live = (models || [])
    .filter((m) => (m.supportedGenerationMethods || m.methods || []).includes('bidiGenerateContent'))
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .filter((n) => n && !/image|tts/.test(n));
  live.sort((a, b) => score(b) - score(a));
  return live[0] || null;
}

class LiveSession extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.apiKey
   * @param {string} o.model e.g. "gemini-2.5-flash-native-audio-preview-12-2025"
   * @param {string} o.system system instruction
   * @param {object[]} [o.tools] function declarations
   * @param {string} [o.voice] prebuilt voice name
   * @param {number} [o.silenceMs] pause that ends the user's turn
   */
  constructor(o) {
    super();
    this.o = o;
    this.ws = null;
    this.ready = false;
    this.closed = false;
    this.WS = o.WebSocket || globalThis.WebSocket;
  }

  setupMessage() {
    const o = this.o;
    const setup = {
      model: o.model.startsWith('models/') ? o.model : `models/${o.model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: o.voice ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: o.voice } } } : undefined
      },
      systemInstruction: { parts: [{ text: o.system || '' }] },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      realtimeInputConfig: {
        automaticActivityDetection: { prefixPaddingMs: 120, silenceDurationMs: o.silenceMs || 650 },
        activityHandling: 'START_OF_ACTIVITY_INTERRUPTS'
      },
      contextWindowCompression: { slidingWindow: {} }
    };
    if (o.tools && o.tools.length) setup.tools = [{ functionDeclarations: o.tools }];
    return { setup };
  }

  /** Opens the socket and waits for setupComplete. */
  connect(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      if (!this.WS) return reject(new Error('WebSocket is not available.'));
      let settled = false;
      const fail = (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.close();
        reject(e);
      };
      const timer = setTimeout(() => fail(new Error('The realtime voice took too long to connect.')), timeoutMs);
      let ws;
      try {
        ws = new this.WS(`${WS_BASE}${PATH}?key=${encodeURIComponent(this.o.apiKey)}`);
      } catch (e) {
        return fail(e);
      }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => this._send(this.setupMessage());
      ws.onerror = (ev) => {
        const e = new Error(`Realtime voice connection failed${ev && ev.message ? `: ${ev.message}` : ''}.`);
        if (!settled) fail(e);
        else this.emit('error', e);
      };
      ws.onclose = (ev) => {
        const wasReady = this.ready;
        this.ready = false;
        this.closed = true;
        const reason = (ev && ev.reason) || '';
        if (!settled) return fail(new Error(reason ? `Realtime voice refused: ${reason}` : `Realtime voice closed (${ev ? ev.code : '?'}).`));
        if (wasReady) this.emit('close', { code: ev ? ev.code : 0, reason });
      };
      ws.onmessage = (ev) => {
        let msg;
        try {
          const d = ev.data;
          msg = JSON.parse(typeof d === 'string' ? d : Buffer.from(d instanceof ArrayBuffer ? new Uint8Array(d) : d).toString('utf8'));
        } catch {
          return;
        }
        if (msg.setupComplete) {
          this.ready = true;
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(this);
          }
          return;
        }
        this._handle(msg);
      };
    });
  }

  _handle(msg) {
    const sc = msg.serverContent;
    if (sc) {
      if (sc.interrupted) this.emit('interrupted');
      if (sc.inputTranscription && sc.inputTranscription.text) this.emit('input', sc.inputTranscription.text);
      const parts = (sc.modelTurn && sc.modelTurn.parts) || [];
      for (const p of parts) {
        if (p.inlineData && p.inlineData.data && /audio/.test(p.inlineData.mimeType || 'audio')) {
          const rate = Number(((p.inlineData.mimeType || '').match(/rate=(\d+)/) || [])[1]) || 24000;
          this.emit('audio', { data: p.inlineData.data, rate });
        } else if (typeof p.text === 'string' && !p.thought && p.text) {
          this.emit('text', p.text);
        }
      }
      if (sc.outputTranscription && sc.outputTranscription.text) this.emit('output', sc.outputTranscription.text);
      if (sc.generationComplete) this.emit('generation-complete');
      if (sc.turnComplete) this.emit('turn-complete');
    }
    if (msg.toolCall && msg.toolCall.functionCalls) this.emit('tool-call', msg.toolCall.functionCalls.map((c) => ({ id: c.id, name: c.name, args: c.args || {} })));
    if (msg.toolCallCancellation) this.emit('tool-cancel', msg.toolCallCancellation.ids || []);
    if (msg.goAway) this.emit('go-away', msg.goAway.timeLeft);
    if (msg.usageMetadata) this.emit('usage', msg.usageMetadata);
  }

  _send(obj) {
    if (!this.ws || this.closed) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  /** 16 kHz mono 16-bit PCM. */
  sendAudio(pcm) {
    const b = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm instanceof ArrayBuffer ? new Uint8Array(pcm) : pcm);
    return this._send({ realtimeInput: { audio: { data: b.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
  }

  /** The mic paused (e.g. while asking for a confirmation): lets the server flush what it has. */
  endAudio() {
    return this._send({ realtimeInput: { audioStreamEnd: true } });
  }

  sendText(text, turnComplete = true) {
    return this._send({ clientContent: { turns: [{ role: 'user', parts: [{ text: String(text) }] }], turnComplete } });
  }

  sendImage(jpegBase64) {
    return this._send({ realtimeInput: { video: { data: jpegBase64, mimeType: 'image/jpeg' } } });
  }

  /** [{ id, name, response }] */
  sendToolResponse(responses) {
    return this._send({
      toolResponse: {
        functionResponses: responses.map((r) => ({ id: r.id, name: r.name, response: r.response && typeof r.response === 'object' ? r.response : { result: r.response } }))
      }
    });
  }

  close() {
    this.closed = true;
    this.ready = false;
    if (this.ws) {
      try {
        this.ws.close(1000);
      } catch {}
    }
  }
}

module.exports = { LiveSession, pickLiveModel };
