'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { WebSocketServer } = require('ws');

// A stand-in for the Gemini Live endpoint.
function fakeLive(handler) {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ port: 0 });
    const seen = { urls: [], messages: [] };
    wss.on('connection', (ws, req) => {
      seen.urls.push(req.url);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        seen.messages.push(msg);
        handler(ws, msg, seen);
      });
    });
    wss.on('listening', () => resolve({ wss, seen, port: wss.address().port }));
  });
}

const send = (ws, obj) => ws.send(Buffer.from(JSON.stringify(obj))); // the real service sends binary frames

test('picks the newest native-audio realtime model', () => {
  const { pickLiveModel } = require('../src/main/live');
  const m = (name, methods) => ({ name: `models/${name}`, supportedGenerationMethods: methods });
  assert.strictEqual(
    pickLiveModel([
      m('gemini-flash-latest', ['generateContent']),
      m('gemini-live-2.5-flash-preview', ['bidiGenerateContent']),
      m('gemini-2.5-flash-native-audio-preview-09-2025', ['bidiGenerateContent']),
      m('gemini-2.5-flash-native-audio-preview-12-2025', ['bidiGenerateContent']),
      m('gemini-2.5-flash-preview-tts', ['generateContent', 'bidiGenerateContent'])
    ]),
    'gemini-2.5-flash-native-audio-preview-12-2025'
  );
  assert.strictEqual(pickLiveModel([m('gemini-flash-latest', ['generateContent'])]), null);
});

test('realtime session: setup, audio both ways, transcripts, tool calls, turn end', async () => {
  const server = await fakeLive((ws, msg) => {
    if (msg.setup) return send(ws, { setupComplete: {} });
    if (msg.realtimeInput && msg.realtimeInput.audio) {
      send(ws, { serverContent: { inputTranscription: { text: 'what time' } } });
      send(ws, { toolCall: { functionCalls: [{ id: 'c1', name: 'system_status', args: {} }] } });
    }
    if (msg.toolResponse) {
      send(ws, { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(960).toString('base64') } }] } } });
      send(ws, { serverContent: { outputTranscription: { text: "It's six." } } });
      send(ws, { serverContent: { generationComplete: true } });
      send(ws, { serverContent: { turnComplete: true } });
    }
  });
  process.env.JARVIS_GEMINI_WS = `ws://127.0.0.1:${server.port}`;
  delete require.cache[require.resolve('../src/main/live')];
  const { LiveSession } = require('../src/main/live');
  const s = new LiveSession({ apiKey: 'k&1', model: 'gemini-x-native-audio', system: 'Be brief.', tools: [{ name: 'system_status', parameters: { type: 'object', properties: {} } }], voice: 'Charon' });
  const ev = [];
  s.on('input', (t) => ev.push(`in:${t}`));
  s.on('output', (t) => ev.push(`out:${t}`));
  s.on('audio', (a) => ev.push(`audio:${Buffer.from(a.data, 'base64').length}@${a.rate}`));
  s.on('tool-call', (calls) => {
    ev.push(`tool:${calls[0].name}`);
    s.sendToolResponse([{ id: calls[0].id, name: calls[0].name, response: { time: '6 PM' } }]);
  });
  const done = new Promise((r) => s.on('turn-complete', r));
  await s.connect(3000);
  s.sendAudio(Buffer.alloc(3200));
  await done;
  s.close();
  server.wss.close();

  assert.match(server.seen.urls[0], /^\/ws\/google\.ai\.generativelanguage\.v1beta\.GenerativeService\.BidiGenerateContent\?key=k%261$/);
  const setup = server.seen.messages[0].setup;
  assert.strictEqual(setup.model, 'models/gemini-x-native-audio');
  assert.deepStrictEqual(setup.generationConfig.responseModalities, ['AUDIO']);
  assert.strictEqual(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon');
  assert.strictEqual(setup.systemInstruction.parts[0].text, 'Be brief.');
  assert.strictEqual(setup.tools[0].functionDeclarations[0].name, 'system_status');
  assert.ok(setup.inputAudioTranscription && setup.outputAudioTranscription);
  const audio = server.seen.messages[1].realtimeInput.audio;
  assert.strictEqual(audio.mimeType, 'audio/pcm;rate=16000');
  assert.strictEqual(Buffer.from(audio.data, 'base64').length, 3200);
  assert.deepStrictEqual(server.seen.messages[2].toolResponse.functionResponses[0], { id: 'c1', name: 'system_status', response: { time: '6 PM' } });
  assert.deepStrictEqual(ev, ['in:what time', 'tool:system_status', 'audio:960@24000', "out:It's six."]);
});

test('a refused setup rejects connect with the reason', async () => {
  const server = await fakeLive((ws, msg) => {
    if (msg.setup) ws.close(1008, 'models/nope is not found');
  });
  process.env.JARVIS_GEMINI_WS = `ws://127.0.0.1:${server.port}`;
  delete require.cache[require.resolve('../src/main/live')];
  const { LiveSession } = require('../src/main/live');
  const s = new LiveSession({ apiKey: 'k', model: 'nope', system: '' });
  await assert.rejects(s.connect(3000), /not found/);
  server.wss.close();
});
