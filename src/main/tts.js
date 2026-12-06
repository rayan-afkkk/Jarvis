'use strict';
// Natural voice: Gemini TTS with model auto-discovery, sentence pipelining and a small cache.

const FALLBACK_TTS_MODELS = ['gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts'];

const GEMINI_VOICES = [
  ['Charon', 'Informative'],
  ['Orus', 'Firm'],
  ['Iapetus', 'Clear'],
  ['Algieba', 'Smooth'],
  ['Alnilam', 'Firm'],
  ['Rasalgethi', 'Informative'],
  ['Sadaltager', 'Knowledgeable'],
  ['Schedar', 'Even'],
  ['Umbriel', 'Easy-going'],
  ['Enceladus', 'Breathy'],
  ['Fenrir', 'Excitable'],
  ['Puck', 'Upbeat'],
  ['Achird', 'Friendly'],
  ['Zubenelgenubi', 'Casual'],
  ['Algenib', 'Gravelly'],
  ['Gacrux', 'Mature'],
  ['Kore', 'Firm'],
  ['Zephyr', 'Bright'],
  ['Aoede', 'Breezy'],
  ['Leda', 'Youthful'],
  ['Sulafat', 'Warm'],
  ['Despina', 'Smooth'],
  ['Erinome', 'Clear'],
  ['Vindemiatrix', 'Gentle'],
  ['Achernar', 'Soft'],
  ['Autonoe', 'Bright'],
  ['Callirrhoe', 'Easy-going'],
  ['Laomedeia', 'Upbeat'],
  ['Pulcherrima', 'Forward'],
  ['Sadachbia', 'Lively']
];

// The chosen voice already sounds calm. A delivery note is optional and goes in the system
// instruction, never in the spoken text: TTS models sometimes read prompt text out loud.
const DEFAULT_STYLE = '';
const STYLE_HINT = 'e.g. relaxed and warm, a little slower';

/** Split text into speakable chunks; the first is short so playback starts fast. */
function chunkText(text, firstMax = 120, max = 260) {
  const sentences = String(text)
    .replace(/\s+/g, ' ')
    .trim()
    .match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g);
  if (!sentences) return [];
  const out = [];
  let cur = '';
  for (const s of sentences) {
    const limit = out.length === 0 ? firstMax : max;
    if (cur && (cur + s).length > limit) {
      out.push(cur.trim());
      cur = s;
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function versionScore(id) {
  const m = id.match(/gemini-(\d+(?:\.\d+)?)/);
  let score = m ? parseFloat(m[1]) * 10 : 0;
  if (/lite/.test(id)) score -= 3;
  if (/pro/.test(id)) score -= 1; // flash is faster, which matters more for a voice
  if (/preview|exp/.test(id)) score -= 0.5;
  return score;
}

class Tts {
  constructor(gemini, settings) {
    this.gemini = gemini;
    this.settings = settings;
    this.model = null;
    this.cache = new Map();
    this.styleUnsupported = false;
  }

  async resolveModel(force = false) {
    const configured = this.settings.get('voice.ttsModel');
    if (configured && configured !== 'auto') return configured;
    if (this.model && !force) return this.model;
    try {
      const models = await this.gemini.listModels();
      const tts = models.filter((m) => /tts/i.test(m.id)).map((m) => m.id);
      tts.sort((a, b) => versionScore(b) - versionScore(a));
      this.model = tts[0] || FALLBACK_TTS_MODELS[0];
    } catch {
      this.model = FALLBACK_TTS_MODELS[0];
    }
    return this.model;
  }

  _style() {
    if (this.styleUnsupported) return '';
    return String(this.settings.get('voice.style') || DEFAULT_STYLE).trim();
  }

  /**
   * Speak `text`, handing each audio piece to onPiece as soon as it arrives.
   * Resolves with all pieces ([{ data, sampleRate, wav }]); repeated lines come from the cache.
   */
  async stream(text, onPiece = () => {}, signal) {
    const voice = this.settings.get('voice.geminiVoice') || 'Charon';
    const style = this._style();
    const key = `${voice}|${style}|${text}`;
    const hit = this.cache.get(key);
    if (hit) {
      hit.forEach((p) => onPiece(p));
      return hit;
    }
    const pieces = [];
    const push = (p) => {
      pieces.push(p);
      onPiece(p);
    };
    const attempt = async (model) => {
      const args = { model, text, voice, style: style || undefined, signal };
      if (this.gemini.ttsStream) await this.gemini.ttsStream({ ...args, onAudio: push });
      else push(await this.gemini.tts(args));
    };
    const model = await this.resolveModel();
    try {
      await attempt(model);
    } catch (e) {
      if (pieces.length) throw e; // already playing; don't restart mid-sentence
      if (e.status === 400 && style && !this.styleUnsupported) {
        // This voice model doesn't take a delivery note; speak without it.
        this.styleUnsupported = true;
        return this.stream(text, onPiece, signal);
      }
      // The chosen model may have been retired: rediscover once, then retry.
      if (e.status === 404 && this.settings.get('voice.ttsModel') !== model) {
        this.model = null;
        const next = await this.resolveModel(true);
        if (next === model) throw e;
        await attempt(next);
      } else throw e;
    }
    if (!pieces.length) throw Object.assign(new Error('The voice model returned no audio.'), { status: 0 });
    this.cache.set(key, pieces);
    if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value);
    return pieces;
  }

  /** Whole-clip synthesis (kept for callers that want one buffer). */
  async synth(text, signal) {
    const pieces = await this.stream(text, () => {}, signal);
    return pieces[0];
  }
}

module.exports = { Tts, chunkText, GEMINI_VOICES, DEFAULT_STYLE, STYLE_HINT, FALLBACK_TTS_MODELS, versionScore };
