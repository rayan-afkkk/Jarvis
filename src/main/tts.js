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

const DEFAULT_STYLE = 'Calm, low and confident, like a sharp modern assistant. Natural conversational pace, relaxed, not theatrical.';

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
    this.failures = 0;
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

  async synth(text, signal) {
    const voice = this.settings.get('voice.geminiVoice') || 'Charon';
    const style = (this.settings.get('voice.style') || DEFAULT_STYLE).trim();
    const key = `${voice}|${style}|${text}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const model = await this.resolveModel();
    const prompt = `Speak this in the following style: ${style}\n\n${text}`;
    let res;
    try {
      res = await this.gemini.tts({ model, text: prompt, voice, signal });
    } catch (e) {
      // The chosen model may have been retired: rediscover once, then retry.
      if (e.status === 404 && this.settings.get('voice.ttsModel') !== model) {
        this.model = null;
        const next = await this.resolveModel(true);
        if (next !== model) res = await this.gemini.tts({ model: next, text: prompt, voice, signal });
        else throw e;
      } else throw e;
    }
    this.cache.set(key, res);
    if (this.cache.size > 40) this.cache.delete(this.cache.keys().next().value);
    return res;
  }
}

module.exports = { Tts, chunkText, GEMINI_VOICES, DEFAULT_STYLE, FALLBACK_TTS_MODELS, versionScore };
