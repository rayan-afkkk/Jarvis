'use strict';
// Minimal Gemini REST client (generateContent + models.list). Uses the global fetch in Node/Electron.
// History is passed back verbatim so thought signatures survive multi-turn function calling.

// JARVIS_GEMINI_BASE lets tests point the app at a local fake server.
const BASE = process.env.JARVIS_GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta';

class GeminiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function friendlyError(status, body) {
  const msg = body && body.error && body.error.message ? body.error.message : '';
  if (status === 400 && /API key/i.test(msg)) return 'Your Gemini API key looks invalid. Check it in Settings.';
  if (status === 401 || status === 403) return 'Gemini refused the API key. Check it in Settings.';
  if (status === 404) return `That Gemini model was not found. Pick another model in Settings. (${msg})`;
  if (status === 429) return 'Gemini rate limit hit. Give it a few seconds.';
  if (status >= 500) return 'Gemini is having trouble right now. Try again in a moment.';
  return msg || `Gemini request failed (${status}).`;
}

function parseResponse(json) {
  const cand = json && json.candidates && json.candidates[0];
  const content = (cand && cand.content) || { role: 'model', parts: [] };
  if (!content.role) content.role = 'model';
  const parts = content.parts || [];
  const text = parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
  const calls = parts
    .filter((p) => p.functionCall)
    .map((p) => ({ name: p.functionCall.name, args: p.functionCall.args || {}, id: p.functionCall.id }));
  return { content, text, calls, finishReason: cand && cand.finishReason, blocked: !cand };
}

function audioParts(json) {
  const parts = (json && json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts) || [];
  return parts
    .filter((p) => p.inlineData && p.inlineData.data)
    .map((p) => {
      const mime = p.inlineData.mimeType || '';
      return { data: p.inlineData.data, sampleRate: Number((mime.match(/rate=(\d+)/) || [])[1]) || 24000, wav: /wav/i.test(mime) };
    });
}

function functionResponsePart(name, response, id) {
  const fr = { name, response: response && typeof response === 'object' ? response : { result: response } };
  if (id) fr.id = id;
  return { functionResponse: fr };
}

class Gemini {
  constructor(getApiKey) {
    this.getApiKey = getApiKey;
  }

  async _post(url, body, { signal, timeoutMs = 60000, retries = 2 } = {}) {
    const key = this.getApiKey();
    if (!key) throw new GeminiError('No Gemini API key yet. Add it in Settings.', 0);
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body),
          signal: sig
        });
      } catch (e) {
        if (signal && signal.aborted) throw new GeminiError('Cancelled.', -1);
        lastErr = new GeminiError(e.name === 'TimeoutError' ? 'Gemini took too long to answer.' : `Network error: ${e.message}`, 0);
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (res.ok) return json;
      lastErr = new GeminiError(friendlyError(res.status, json), res.status);
      if (![429, 500, 502, 503, 504].includes(res.status)) break;
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
    }
    throw lastErr;
  }

  async generate({ model, system, contents, tools, toolMode, thinkingLevel, responseMimeType, signal, timeoutMs }) {
    const body = { contents };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (tools && tools.length) {
      body.tools = [{ functionDeclarations: tools }];
      if (toolMode) body.toolConfig = { functionCallingConfig: { mode: toolMode } };
    }
    const gen = {};
    if (thinkingLevel) gen.thinkingConfig = { thinkingLevel };
    if (responseMimeType) gen.responseMimeType = responseMimeType;
    if (Object.keys(gen).length) body.generationConfig = gen;
    const url = `${BASE}/models/${encodeURIComponent(model)}:generateContent`;
    try {
      return parseResponse(await this._post(url, body, { signal, timeoutMs }));
    } catch (e) {
      // Older models reject thinkingLevel; retry once without it.
      if (e.status === 400 && gen.thinkingConfig && /thinking/i.test(e.message)) {
        delete body.generationConfig.thinkingConfig;
        return parseResponse(await this._post(url, body, { signal, timeoutMs }));
      }
      throw e;
    }
  }

  _ttsBody(text, voice, style) {
    const body = {
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
      }
    };
    // Delivery notes go in the system instruction so they are never read out loud.
    if (style) body.systemInstruction = { parts: [{ text: `Voice direction (do not read this aloud): ${style}` }] };
    return body;
  }

  /** Text-to-speech. Returns { data: base64 PCM16 mono, sampleRate } (or WAV bytes with wav: true). */
  async tts({ model, text, voice, style, signal }) {
    const url = `${BASE}/models/${encodeURIComponent(model)}:generateContent`;
    const json = await this._post(url, this._ttsBody(text, voice, style), { signal, timeoutMs: 30000, retries: 1 });
    const audio = audioParts(json)[0];
    if (!audio) throw new GeminiError('The voice model returned no audio.', 0);
    return audio;
  }

  /**
   * Streaming text-to-speech: calls onAudio({ data, sampleRate, wav }) for each piece as it arrives,
   * so playback can start before the whole sentence is synthesized.
   */
  async ttsStream({ model, text, voice, style, signal, onAudio }) {
    const key = this.getApiKey();
    if (!key) throw new GeminiError('No Gemini API key yet. Add it in Settings.', 0);
    const url = `${BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const timeout = AbortSignal.timeout(30000);
    const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(this._ttsBody(text, voice, style)),
        signal: sig
      });
    } catch (e) {
      if (signal && signal.aborted) throw new GeminiError('Cancelled.', -1);
      throw new GeminiError(`Network error: ${e.message}`, 0);
    }
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      throw new GeminiError(friendlyError(res.status, json), res.status);
    }
    let count = 0;
    const handle = (line) => {
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        return;
      }
      for (const a of audioParts(json)) {
        count++;
        onAudio(a);
      }
    };
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          handle(buf.slice(0, nl).replace(/\r$/, ''));
          buf = buf.slice(nl + 1);
        }
      }
      handle(buf);
    } catch (e) {
      if (signal && signal.aborted) throw new GeminiError('Cancelled.', -1);
      throw new GeminiError(`Voice stream broke: ${e.message}`, 0);
    }
    if (!count) throw new GeminiError('The voice model returned no audio.', 0);
    return count;
  }

  async transcribe(model, wavBase64, signal) {
    const res = await this.generate({
      model,
      signal,
      timeoutMs: 30000,
      thinkingLevel: 'minimal', // transcription needs no reasoning; this saves seconds
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'audio/wav', data: wavBase64 } },
            {
              text:
                'Transcribe exactly what the speaker says. They may mix English with Urdu or Hindi; write Urdu/Hindi words in Roman script. ' +
                'Return only the transcript with no quotes or notes. If there is no clear speech, return an empty string.'
            }
          ]
        }
      ]
    });
    return res.text.replace(/^["']|["']$/g, '').trim();
  }

  /**
   * Decide a spoken yes/no answer straight from the audio (handles English, Urdu, Hindi and mixes).
   * Returns { answer: true | false | null, heard }.
   */
  async answerYesNo(model, wavBase64, question, signal) {
    const res = await this.generate({
      model,
      signal,
      timeoutMs: 20000,
      thinkingLevel: 'minimal',
      responseMimeType: 'application/json',
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'audio/wav', data: wavBase64 } },
            {
              text:
                `The speaker was just asked: "${String(question).slice(0, 200)}". They may answer in English, Urdu or Hindi ` +
                '(e.g. "haan", "theek hai", "bhej do" mean yes; "nahi", "mat karo", "ruko" mean no). ' +
                'Reply as JSON: {"answer": "yes" | "no" | "unclear", "heard": "<what they said, Roman script>"}. ' +
                'Use "unclear" for silence, noise, or an answer that is neither.'
            }
          ]
        }
      ]
    });
    let j = null;
    try {
      j = JSON.parse(res.text.replace(/^```(?:json)?|```$/g, '').trim());
    } catch {
      j = null;
    }
    const a = j && String(j.answer || '').toLowerCase();
    return { answer: a === 'yes' ? true : a === 'no' ? false : null, heard: (j && j.heard) || (j ? '' : res.text) };
  }

  /** Every model the key can use: [{ name, displayName, supportedGenerationMethods }]. */
  async listRawModels() {
    const key = this.getApiKey();
    if (!key) throw new GeminiError('No Gemini API key yet.', 0);
    const out = [];
    let pageToken = '';
    for (let i = 0; i < 5; i++) {
      const url = `${BASE}/models?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const res = await fetch(url, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(15000) });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new GeminiError(friendlyError(res.status, json), res.status);
      out.push(...((json && json.models) || []));
      pageToken = json && json.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  }

  async listModels() {
    return (await this.listRawModels())
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent') && /gemini/i.test(m.name))
      .map((m) => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name, tts: /tts/i.test(m.name) }));
  }
}

module.exports = { Gemini, GeminiError, parseResponse, functionResponsePart };
