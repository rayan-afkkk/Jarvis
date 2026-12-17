'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { JsonStore, DEFAULT_SETTINGS, deepMerge } = require('../src/main/store');
const { parseResponse, functionResponsePart } = require('../src/main/gemini');
const { Assistant } = require('../src/main/assistant');
const { createTools, normalizeUrl, DECLARATIONS } = require('../src/main/tools');
const { Scheduler } = require('../src/main/scheduler');
const { GhostAgent, GHOST_TOOLS, pickLessons } = require('../src/main/ghost');
const { bestMatch } = require('../src/main/util/fuzzy');
const { classifyYesNo, greetingFor } = require('../src/main/util/phrases');
const { parseCombo, winVks } = require('../src/main/platform');
const Wav = require('../src/renderer/shared/wav');

function tmpStore(defaults) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
  return new JsonStore(path.join(dir, 's.json'), defaults);
}

test('store merges defaults, persists and reloads', () => {
  const s = tmpStore(DEFAULT_SETTINGS);
  assert.strictEqual(s.get('wake.word'), true);
  assert.strictEqual(s.get('wake.clap'), false);
  s.set('wake.clapSensitivity', 0.9);
  s.patch({ voice: { rate: 1.2 } });
  const again = new JsonStore(s.file, DEFAULT_SETTINGS);
  assert.strictEqual(again.get('wake.clapSensitivity'), 0.9);
  assert.strictEqual(again.get('voice.rate'), 1.2);
  assert.strictEqual(again.get('voice.enabled'), true, 'untouched nested defaults survive');
  assert.deepStrictEqual(deepMerge({ a: [1, 2] }, { a: [3] }), { a: [3] }, 'arrays are replaced, not merged');
});

test('parseResponse extracts text and function calls, skipping thoughts', () => {
  const r = parseResponse({
    candidates: [{ content: { role: 'model', parts: [{ text: 'thinking...', thought: true }, { text: 'Opening it.' }, { functionCall: { name: 'open_app', args: { name: 'Spotify' } }, thoughtSignature: 'sig' }] } }]
  });
  assert.strictEqual(r.text, 'Opening it.');
  assert.deepStrictEqual(r.calls, [{ name: 'open_app', args: { name: 'Spotify' }, id: undefined }]);
  assert.strictEqual(r.content.parts[2].thoughtSignature, 'sig', 'history keeps thought signatures verbatim');
  assert.deepStrictEqual(parseResponse({}).calls, []);
  assert.deepStrictEqual(functionResponsePart('x', 'plain'), { functionResponse: { name: 'x', response: { result: 'plain' } } });
});

function fakeGemini(script) {
  const calls = [];
  return {
    calls,
    async generate(req) {
      calls.push(JSON.parse(JSON.stringify(req)));
      const next = script.shift();
      if (!next) throw new Error('script exhausted');
      return parseResponse({ candidates: [{ content: { role: 'model', parts: next } }] });
    }
  };
}

function makeTools(overrides = {}) {
  const settings = tmpStore(DEFAULT_SETTINGS);
  const data = tmpStore({ memories: [], reminders: [], activity: [] });
  const opened = [];
  const scheduler = new Scheduler(data, () => {});
  const tools = createTools({
    settings,
    data,
    platform: { openApp: async (n) => { opened.push(n); return n; }, closeApp: async (n) => n, system: { media: async () => {}, getVolume: async () => 40, setVolume: async () => {}, mute: async () => {}, lock: async () => {} } },
    confirm: async () => true,
    getPath: () => os.tmpdir(),
    openExternal: async (u) => opened.push(u),
    openPath: async () => '',
    clipboard: { readText: () => 'copied', writeText: () => {} },
    battery: async () => ({ percent: 80, charging: true }),
    screenshot: async () => '/tmp/x.jpg',
    scheduler,
    runRoutine: async (n) => ({ ran: n }),
    startGhost: (t) => ({ started: true, task: t }),
    ...overrides
  });
  return { settings, data, tools, opened, scheduler };
}

test('assistant runs a tool call loop and returns the final reply', async () => {
  const { settings, data, tools, opened, scheduler } = makeTools();
  const gemini = fakeGemini([
    [{ functionCall: { name: 'open_app', args: { name: 'Spotify' } } }],
    [{ text: 'Spotify is open, sir.' }]
  ]);
  const a = new Assistant({ gemini, settings, data, tools, scheduler });
  const res = await a.handle('open spotify', { source: 'typed' });
  assert.strictEqual(res.reply, 'Spotify is open, sir.');
  assert.deepStrictEqual(opened, ['Spotify']);
  const second = gemini.calls[1].contents;
  assert.strictEqual(second.length, 3);
  assert.ok(second[2].parts[0].functionResponse, 'tool result is sent back');
  assert.match(gemini.calls[0].system, /Jarvis/);
});

test('assistant only offers tools for enabled skills', () => {
  const { settings, tools } = makeTools();
  const all = tools.enabledDeclarations().map((d) => d.name);
  assert.ok(all.includes('start_ghost_task'));
  settings.patch({ skills: { ghost: false, weather: false } });
  const some = tools.enabledDeclarations().map((d) => d.name);
  assert.ok(!some.includes('start_ghost_task'));
  assert.ok(!some.includes('get_weather'));
});

test('risky tools ask for confirmation and respect "no"', async () => {
  const { tools } = makeTools({ confirm: async () => false });
  const r = await tools.run('close_app', { name: 'Word' });
  assert.strictEqual(r.cancelled, true);
});

test('tools: urls, memory, timers, volume', async () => {
  const { tools, data, scheduler } = makeTools();
  assert.strictEqual(normalizeUrl('github.com'), 'https://github.com/');
  assert.throws(() => normalizeUrl('file:///etc/passwd'));
  assert.match((await tools.run('open_url', { url: 'javascript:alert(1)' })).error, /Only web links/);
  await tools.run('remember', { fact: 'Likes lofi' });
  await tools.run('remember', { fact: 'likes lofi' });
  assert.strictEqual(data.get('memories').length, 1, 'no duplicate memories');
  assert.strictEqual((await tools.run('forget', { query: 'lofi' })).removed, 1);
  const t = await tools.run('set_timer', { seconds: 60, label: 'tea' });
  assert.ok(t.id);
  assert.strictEqual(scheduler.list().length, 1);
  assert.deepStrictEqual(await tools.run('volume', { action: 'up' }), { volume: 50 });
  assert.match((await tools.run('nope', {})).error, /Unknown tool/);
});

test('every declaration is valid for Gemini function calling', () => {
  const all = [...Object.values(DECLARATIONS).flat(), ...GHOST_TOOLS];
  const names = new Set();
  for (const d of all) {
    assert.match(d.name, /^[a-z_]+$/);
    assert.ok(!names.has(d.name) || GHOST_TOOLS.includes(d), `duplicate ${d.name}`);
    names.add(d.name);
    assert.ok(d.description.length > 10);
    assert.strictEqual(d.parameters.type, 'object');
    for (const r of d.parameters.required || []) assert.ok(d.parameters.properties[r], `${d.name} requires unknown ${r}`);
  }
});

test('scheduler fires due reminders once and supports cancel', () => {
  const data = tmpStore({ reminders: [] });
  const fired = [];
  const s = new Scheduler(data, (r) => fired.push(r.text));
  s.add({ at: 1000, text: 'stretch' });
  const r2 = s.add({ at: 5000, text: 'water' });
  s.add({ at: 9000, text: 'gym' });
  s.tick(2000);
  s.tick(2500);
  assert.deepStrictEqual(fired, ['stretch']);
  assert.strictEqual(s.cancel({ id: r2.id }), 1);
  assert.strictEqual(s.cancel({ text: 'GYM' }), 1);
  assert.strictEqual(s.list().length, 0);
});

test('ghost agent maps 0-1000 coordinates, executes, and finishes on done', async () => {
  const settings = tmpStore(DEFAULT_SETTINGS);
  const clicks = [];
  const gemini = fakeGemini([
    [{ functionCall: { name: 'click', args: { x: 500, y: 250, note: 'Click search' } } }],
    [{ functionCall: { name: 'type_text', args: { text: 'hello', note: 'Typing' } } }],
    [{ functionCall: { name: 'done', args: { success: true, summary: 'Searched for hello.' } } }]
  ]);
  let cursor = { x: 0, y: 0 };
  const statuses = [];
  const agent = new GhostAgent({
    gemini,
    settings,
    platform: {
      input: {
        click: async (x, y) => { clicks.push([x, y]); cursor = { x, y }; },
        type: async (t) => clicks.push(['type', t]),
        keys: async () => {},
        move: async () => {},
        scroll: async () => {}
      },
      openApp: async (n) => n
    },
    capture: async () => ({ jpegBase64: 'AAAA', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }),
    overlay: { show() {}, hide() {}, moveTo: async () => {}, pulse() {}, setLabel() {} },
    confirm: async () => true,
    openExternal: async () => {},
    getCursor: () => cursor,
    onStatus: (s) => statuses.push(s.phase)
  });
  const r = await agent.run('search hello');
  assert.deepStrictEqual(r, { success: true, summary: 'Searched for hello.', actions: 2 });
  assert.deepStrictEqual(clicks, [[960, 270], ['type', 'hello']]);
  assert.strictEqual(gemini.calls[0].toolMode, 'ANY');
  assert.ok(gemini.calls[1].contents.at(-1).parts[0].functionResponse, 'action result returned with next screenshot');
  assert.strictEqual(statuses.at(-1), 'end');
});

test('ghost has its own pointer: the user moving theirs does not stop it, stop() does', async () => {
  const settings = tmpStore(DEFAULT_SETTINGS);
  const gemini = fakeGemini([
    [{ functionCall: { name: 'wait', args: { seconds: 0, note: 'Waiting' } } }],
    [{ functionCall: { name: 'done', args: { success: true, summary: 'Finished.' } } }]
  ]);
  const deps = {
    gemini,
    settings,
    platform: { input: {} },
    capture: async () => ({ jpegBase64: 'AAAA', bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1 }),
    overlay: { show() {}, hide() {}, moveTo: async () => {}, pulse() {}, setLabel() {} },
    confirm: async () => true,
    openExternal: async () => {},
    getCursor: () => ({ x: Math.random() * 1000, y: Math.random() * 1000 }), // the user is busy with their own mouse
    onStatus: () => {}
  };
  const agent = new GhostAgent(deps);
  agent._act = async () => ({ waited: true });
  const r = await agent.run('anything');
  assert.deepStrictEqual([r.success, r.summary], [true, 'Finished.']);

  const g2 = fakeGemini([[{ functionCall: { name: 'wait', args: { seconds: 0, note: 'Waiting' } } }], [{ functionCall: { name: 'done', args: { success: true, summary: 'x' } } }]]);
  const stopper = new GhostAgent({ ...deps, gemini: g2 });
  stopper._act = async () => {
    stopper.stop('Stopped. You pressed Escape.');
    return { waited: true };
  };
  const r2 = await stopper.run('anything');
  assert.deepStrictEqual([r2.success, r2.summary], [false, 'Stopped. You pressed Escape.']);
});

test('ghost presses listed elements without the mouse, falls back to a quick tap, and types into fields by id', async () => {
  const settings = tmpStore(DEFAULT_SETTINGS);
  const did = [];
  const gemini = fakeGemini([
    [
      { functionCall: { name: 'click_element', args: { id: 1, note: 'Save' } } },
      { functionCall: { name: 'click_element', args: { id: 2, note: 'Picture' } } },
      { functionCall: { name: 'type_text', args: { id: 3, text: 'hello', press_enter: true, note: 'Typing' } } }
    ],
    [{ functionCall: { name: 'done', args: { success: true, summary: 'Done.' } } }]
  ]);
  let frame = 0;
  const looks = [];
  const agent = new GhostAgent({
    gemini,
    settings,
    platform: {
      uiAct: async (i, action) => (did.push(['ui', i, action]), i === 0 || i === 2 ? (action === 'focus' ? 'focused' : 'invoked') : ''),
      input: {
        tap: async (x, y, o) => did.push(['tap', x, y, o.button, o.count]),
        click: async () => did.push(['real click: must not happen']),
        type: async (t) => did.push(['type', t]),
        keys: async (k) => did.push(['keys', k])
      }
    },
    capture: async () => ({ jpegBase64: 'AAAA', bounds: { x: 0, y: 0, width: 1000, height: 1000 }, scaleFactor: 1 }),
    elements: async () => ({
      title: 'Editor',
      items: [
        { id: 1, idx: 0, type: 'Button', name: 'Save', x: 100, y: 50, sx: 100, sy: 50 },
        { id: 2, idx: 1, type: 'ListItem', name: 'Picture', x: 300, y: 400, sx: 300, sy: 400 },
        { id: 3, idx: 2, type: 'Edit', name: 'Search', x: 500, y: 60, sx: 500, sy: 60 }
      ]
    }),
    peek: async () => Buffer.alloc(16, frame++ < 3 ? frame * 40 : 200), // changes for a bit, then holds still
    overlay: { show() {}, hide() {}, moveTo: async () => {}, pulse() {}, setLabel() {}, look: (on) => looks.push(on) },
    confirm: async () => true,
    openExternal: async () => {},
    onStatus: () => {}
  });
  const r = await agent.run('save and search');
  assert.strictEqual(r.summary, 'Done.');
  assert.deepStrictEqual(did, [
    ['ui', 0, 'click'],
    ['ui', 1, 'click'],
    ['tap', 300, 400, 'left', 1],
    ['ui', 2, 'focus'],
    ['type', 'hello'],
    ['keys', 'enter']
  ]);
  assert.ok(looks.includes(true), 'the label steps aside before the next screenshot');
  assert.strictEqual(gemini.calls[0].thinkingLevel, 'low');
  assert.strictEqual(gemini.calls[1].thinkingLevel, 'minimal', 'later steps think less');
  assert.match(gemini.calls[0].system, /your own pointer/);
  const { frameDiff } = require('../src/main/ghost');
  assert.strictEqual(frameDiff(Buffer.from([1, 2, 3, 0]), Buffer.from([1, 2, 3, 9])), 0);
  assert.strictEqual(frameDiff(Buffer.from([0, 0, 0, 0]), Buffer.from([30, 30, 30, 0])), 30);
});

test('ghost runs a batch of actions in one turn, clicks listed elements, and learns', async () => {
  const settings = tmpStore(DEFAULT_SETTINGS);
  const done = [];
  const gemini = fakeGemini([
    [
      { functionCall: { name: 'click_element', args: { id: 3, note: 'Search box' } } },
      { functionCall: { name: 'type_text', args: { text: 'lofi', press_enter: true, note: 'Typing' } } },
      { functionCall: { name: 'done', args: { success: true, summary: 'too early' } } }
    ],
    [{ functionCall: { name: 'press_keys', args: { keys: 'ctrl+l', note: 'Address bar' } } }],
    [{ functionCall: { name: 'done', args: { success: true, summary: 'Playing lofi.' } } }],
    [{ text: 'In YouTube, the search box is at the top center.' }]
  ]);
  const learned = [];
  const agent = new GhostAgent({
    gemini,
    settings,
    platform: {
      input: {
        click: async (x, y) => done.push(['click', x, y]),
        type: async (t) => done.push(['type', t]),
        keys: async (k) => done.push(['keys', k]),
        move: async () => {},
        scroll: async () => {}
      }
    },
    capture: async () => ({ jpegBase64: 'AAAA', bounds: { x: 0, y: 0, width: 1000, height: 1000 }, scaleFactor: 1 }),
    elements: async () => ({ title: 'YouTube', items: [{ id: 3, type: 'Edit', name: 'Search', x: 500, y: 60, sx: 500, sy: 60 }] }),
    lessons: () => [{ text: 'Spotify search is ctrl+l' }, { text: 'YouTube search box is at the top' }],
    learn: (t) => learned.push(t),
    overlay: { show() {}, hide() {}, moveTo: async () => {}, pulse() {}, setLabel() {} },
    confirm: async () => true,
    openExternal: async () => {},
    getCursor: () => ({ x: 500, y: 60 }),
    onStatus: () => {}
  });
  const r = await agent.run('play lofi on youtube');
  assert.strictEqual(r.summary, 'Playing lofi.');
  assert.deepStrictEqual(done, [['click', 500, 60], ['type', 'lofi'], ['keys', 'enter'], ['keys', 'ctrl+l']]);
  const answers = gemini.calls[1].contents.at(-1).parts.filter((p) => p.functionResponse);
  assert.strictEqual(answers.length, 3, 'every call in the batch gets an answer');
  assert.ok(answers[2].functionResponse.response.skipped, 'done inside a batch is not trusted');
  assert.match(gemini.calls[0].contents[0].parts[0].text, /\[3\] Edit "Search" @ 500,60/);
  assert.match(gemini.calls[0].system, /YouTube search box/);
  assert.strictEqual(gemini.calls[0].thinkingLevel, 'low', 'fast mode by default');
  await new Promise((res) => setTimeout(res, 20));
  assert.deepStrictEqual(learned, ['In YouTube, the search box is at the top center.']);
});

test('lesson picking prefers lessons that share words with the task', () => {
  const all = [{ text: 'Spotify search is ctrl+l' }, { text: 'WhatsApp needs the phone linked' }, { text: 'Chrome downloads are in ctrl+j' }];
  const picked = pickLessons(all, 'open whatsapp and message ali', 2);
  assert.strictEqual(picked[0], 'WhatsApp needs the phone linked');
  assert.strictEqual(picked.length, 2);
});

test('fuzzy app matching', () => {
  const apps = [{ name: 'Google Chrome' }, { name: 'Visual Studio Code' }, { name: 'Calculator' }, { name: 'Spotify' }];
  assert.strictEqual(bestMatch('chrome', apps, (a) => a.name).item.name, 'Google Chrome');
  assert.strictEqual(bestMatch('visual studio code', apps, (a) => a.name).item.name, 'Visual Studio Code');
  assert.strictEqual(bestMatch('spotfy', apps, (a) => a.name), null);
});

test('yes/no understanding in English and Roman Urdu', () => {
  assert.strictEqual(classifyYesNo('yes send it'), true);
  assert.strictEqual(classifyYesNo('haan kar do'), true);
  assert.strictEqual(classifyYesNo("no don't"), false);
  assert.strictEqual(classifyYesNo('nahi'), false);
  assert.strictEqual(classifyYesNo('banana'), null);
  assert.strictEqual(greetingFor(new Date(2026, 0, 1, 19), 'Sam'), 'Evening, Sam.');
  assert.strictEqual(greetingFor(new Date(2026, 0, 1, 9), ''), 'Morning.');
  assert.strictEqual(greetingFor(new Date(2026, 0, 1, 2), 'boss'), 'Still up, boss?');
});

test('key combos map to Windows virtual keys', () => {
  assert.deepStrictEqual(parseCombo('Ctrl + L'), ['ctrl', 'l']);
  assert.deepStrictEqual(winVks(['ctrl', 'shift', 'esc']), [0x11, 0x10, 0x1b]);
  assert.deepStrictEqual(winVks(['alt', 'f4']), [0x12, 0x73]);
  assert.throws(() => winVks(['hyper']));
});

test('wav encoder writes a valid 16 kHz mono header', () => {
  const chunk = new Float32Array(48000).fill(0.5);
  const buf = Wav.toWav16k([chunk], 48000);
  const v = new DataView(buf);
  assert.strictEqual(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)), 'RIFF');
  assert.strictEqual(v.getUint32(24, true), 16000);
  assert.strictEqual(v.getUint32(40, true), 16000 * 2);
  assert.ok(Math.abs(v.getInt16(44, true) - 16383) <= 1);
});

test('voice text is chunked so the first piece is short and starts playing fast', () => {
  const { chunkText } = require('../src/main/tts');
  const text = 'Done. I opened Spotify and started your lofi playlist. It should be playing now. Your next reminder is the study block at eight, and the weather looks clear for the rest of the evening.';
  const chunks = chunkText(text);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks[0].length <= 120);
  assert.strictEqual(chunks.join(' '), text);
  assert.deepStrictEqual(chunkText('No punctuation at all'), ['No punctuation at all']);
  assert.deepStrictEqual(chunkText('   '), []);
});

test('tts picks the newest flash voice model and retries after a retired model', async () => {
  const { Tts, versionScore } = require('../src/main/tts');
  assert.ok(versionScore('gemini-3.1-flash-tts-preview') > versionScore('gemini-2.5-pro-preview-tts'));
  const settings = tmpStore(DEFAULT_SETTINGS);
  const asked = [];
  let listCalls = 0;
  const gemini = {
    async listModels() {
      listCalls++;
      return listCalls === 1
        ? [{ id: 'gemini-flash-latest' }, { id: 'gemini-2.5-flash-preview-tts' }, { id: 'gemini-9.9-flash-tts' }]
        : [{ id: 'gemini-2.5-flash-preview-tts' }];
    },
    async tts({ model, text, voice }) {
      asked.push({ model, voice, text });
      if (model === 'gemini-9.9-flash-tts') throw Object.assign(new Error('gone'), { status: 404 });
      return { data: 'AAAA', sampleRate: 24000, wav: false };
    }
  };
  const tts = new Tts(gemini, settings);
  const out = await tts.synth('Hello there.');
  assert.strictEqual(out.sampleRate, 24000);
  assert.deepStrictEqual(asked.map((a) => a.model), ['gemini-9.9-flash-tts', 'gemini-2.5-flash-preview-tts']);
  assert.strictEqual(asked[0].voice, 'Charon');
  assert.match(asked[0].text, /Hello there\.$/);
  await tts.synth('Hello there.');
  assert.strictEqual(asked.length, 2, 'repeated lines come from the cache');
});

test('settings from older versions are migrated to the plainer defaults', () => {
  const { migrateSettings } = require('../src/main/store');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jv-')), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ userTitle: 'sir', ghostModel: 'gemini-pro-latest', voice: { pitch: 0.95, rate: 1.1 } }));
  const s = new JsonStore(file, DEFAULT_SETTINGS);
  assert.strictEqual(migrateSettings(s), true);
  assert.strictEqual(s.get('userTitle'), '');
  assert.strictEqual(s.get('ghostModel'), 'gemini-flash-latest');
  assert.strictEqual(s.get('voice.rate'), 1.1, 'user choices are kept');
  assert.strictEqual(s.get('voice.provider'), 'gemini');
  assert.strictEqual(migrateSettings(new JsonStore(file, DEFAULT_SETTINGS)), false, 'runs once');
  const fresh = new JsonStore(path.join(path.dirname(file), 'new.json'), DEFAULT_SETTINGS);
  assert.strictEqual(migrateSettings(fresh), false);
});

test('v2 settings move to instant listening and lose the old spoken delivery prompt', () => {
  const { migrateSettings } = require('../src/main/store');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jv-')), 'settings.json');
  const old = 'Calm, low and confident, like a sharp modern assistant. Natural conversational pace, relaxed, not theatrical.';
  fs.writeFileSync(file, JSON.stringify({ settingsVersion: 2, wake: { followUpSeconds: 6 }, voice: { style: old } }));
  const s = new JsonStore(file, DEFAULT_SETTINGS);
  assert.strictEqual(migrateSettings(s), true);
  assert.strictEqual(s.get('voice.style'), '');
  assert.strictEqual(s.get('wake.followUpSeconds'), 8);
  assert.strictEqual(s.get('wake.spokenGreeting'), true);
  assert.strictEqual(s.get('wake.bargeIn'), true);
  assert.strictEqual(s.get('settingsVersion'), 5);
  assert.strictEqual(s.get('wake.word'), true);
  assert.strictEqual(s.get('wake.clap'), false);
});

test('the voice never gets the delivery note in the text it reads out', async () => {
  const { Tts } = require('../src/main/tts');
  const settings = tmpStore(DEFAULT_SETTINGS);
  settings.set('voice.ttsModel', 'tts-model');
  const asked = [];
  const gemini = {
    async ttsStream({ text, style, onAudio }) {
      asked.push({ text, style });
      if (style && asked.length === 2) throw Object.assign(new Error('bad field'), { status: 400 });
      onAudio({ data: 'AA', sampleRate: 24000 });
      onAudio({ data: 'BB', sampleRate: 24000 });
    }
  };
  const tts = new Tts(gemini, settings);
  const got = [];
  await tts.stream('Opened Notepad.', (p) => got.push(p.data));
  assert.deepStrictEqual(asked[0], { text: 'Opened Notepad.', style: undefined }, 'no style by default, text only');
  assert.deepStrictEqual(got, ['AA', 'BB'], 'pieces are handed over as they arrive');
  settings.set('voice.style', 'warm and slow');
  await tts.stream('Done.', () => {});
  assert.deepStrictEqual(asked[1], { text: 'Done.', style: 'warm and slow' }, 'a custom note travels separately');
  assert.deepStrictEqual(asked[2], { text: 'Done.', style: undefined }, 'models that refuse it just speak plainly');
  const again = [];
  await tts.stream('Opened Notepad.', (p) => again.push(p.data));
  assert.strictEqual(asked.length, 3, 'cached');
  assert.deepStrictEqual(again, ['AA', 'BB']);
});

test('streaming TTS parses server-sent audio pieces', async () => {
  const { Gemini } = require('../src/main/gemini');
  const realFetch = global.fetch;
  let sent;
  global.fetch = async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body) };
    const ev = (d) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: d } }] } }] })}\r\n\r\n`;
    const text = ev('AAAA') + ev('BBBB');
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 50)); c.enqueue(bytes.slice(50)); c.close(); } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const g = new Gemini(() => 'k');
    const pieces = [];
    const n = await g.ttsStream({ model: 'm', text: 'Hi.', voice: 'Charon', style: 'calm', onAudio: (p) => pieces.push(p) });
    assert.strictEqual(n, 2);
    assert.deepStrictEqual(pieces.map((p) => [p.data, p.sampleRate]), [['AAAA', 24000], ['BBBB', 24000]]);
    assert.match(sent.url, /streamGenerateContent\?alt=sse$/);
    assert.strictEqual(sent.body.contents[0].parts[0].text, 'Hi.', 'only the words are spoken');
    assert.match(sent.body.systemInstruction.parts[0].text, /calm/);
  } finally {
    global.fetch = realFetch;
  }
});

test('simple actions are confirmed locally without a second model round trip', async () => {
  const { quickReply } = require('../src/main/assistant');
  assert.strictEqual(quickReply('set_timer', { seconds: 600 }, {}), 'Timer set for 10 minutes.');
  assert.strictEqual(quickReply('volume', { action: 'mute' }, { muted: true }), 'Muted.');
  assert.strictEqual(quickReply('open_app', { name: 'spotify' }, { error: 'nope' }), null, 'errors go back to the model');
  assert.strictEqual(quickReply('get_weather', {}, { tempC: 20 }), null, 'lookups need the model to answer');

  const one = makeTools();
  const g1 = fakeGemini([[{ functionCall: { name: 'open_app', args: { name: 'Spotify' } } }], [{ text: 'never asked' }]]);
  const a1 = new Assistant({ gemini: g1, settings: one.settings, data: one.data, tools: one.tools, scheduler: one.scheduler });
  const r1 = await a1.handle('open spotify', { source: 'typed', quickOk: () => true });
  assert.strictEqual(r1.reply, 'Opened Spotify.');
  assert.strictEqual(g1.calls.length, 1, 'one round trip');
  assert.strictEqual(a1.history.at(-1).role, 'model', 'history stays well formed for the next turn');

  const two = makeTools();
  const g2 = fakeGemini([[{ functionCall: { name: 'open_app', args: { name: 'Notepad' } } }], [{ text: 'Opened Notepad and wrote it.' }]]);
  const a2 = new Assistant({ gemini: g2, settings: two.settings, data: two.data, tools: two.tools, scheduler: two.scheduler });
  const r2 = await a2.handle('open notepad and write hello', { source: 'typed', quickOk: () => false });
  assert.strictEqual(g2.calls.length, 2, 'multi-step requests still let the model continue');
  assert.strictEqual(r2.reply, 'Opened Notepad and wrote it.');
});

test('voice clips go to the assistant as audio and are swapped for the transcript later', async () => {
  const { settings, data, tools, scheduler } = makeTools();
  const gemini = fakeGemini([[{ text: 'Sure.' }], [{ text: 'Again.' }]]);
  const a = new Assistant({ gemini, settings, data, tools, scheduler });
  await a.handle('', { source: 'voice', audio: 'UklGRg==' });
  const sent = gemini.calls[0].contents[0].parts;
  assert.strictEqual(sent[0].inlineData.mimeType, 'audio/wav');
  assert.match(sent[1].text, /Urdu/);
  a.setHeard(a.currentTurn, 'kya haal hai');
  await a.handle('next one', { source: 'typed' });
  assert.deepStrictEqual(gemini.calls[1].contents[0].parts, [{ text: '(spoken) kya haal hai' }]);
});

test('teach_ghost stores tips, deduplicated and capped', async () => {
  const { addLesson } = require('../src/main/tools');
  const data = tmpStore({ ghostLessons: [] });
  addLesson(data, 'My WhatsApp is the desktop app', 'user');
  addLesson(data, 'my whatsapp is the DESKTOP app', 'auto');
  assert.strictEqual(data.get('ghostLessons').length, 1);
  for (let i = 0; i < 60; i++) addLesson(data, `tip ${i}`);
  const list = data.get('ghostLessons');
  assert.strictEqual(list.length, 40);
  assert.ok(list.some((l) => l.source === 'user'), 'taught tips survive trimming');
});

test('notification tools filter by app and sender, and toggle do-not-disturb', async () => {
  const now = Date.now();
  let changed = 0;
  const { tools, settings } = makeTools({
    recentNotifications: () => [
      { app: 'WhatsApp', title: 'James Walker', body: 'On my way', at: now - 120000 },
      { app: 'Teams', title: 'Emily Clarke', body: 'Slides are up', at: now }
    ],
    onSettingsChanged: () => changed++
  });
  const r = await tools.run('recent_notifications', { from: 'james' });
  assert.strictEqual(r.count, 1);
  assert.deepStrictEqual(r.notifications[0], { app: 'WhatsApp', from: 'James Walker', text: 'On my way', minutesAgo: 2 });
  assert.strictEqual((await tools.run('recent_notifications', { app: 'teams' })).notifications[0].from, 'Emily Clarke');
  await tools.run('do_not_disturb', { on: true });
  assert.strictEqual(settings.get('notifications.dnd'), true);
  assert.strictEqual(changed, 1);
});

test('screen tools go through the app: look, read the selection, write into the app', async () => {
  const calls = [];
  const { tools } = makeTools({
    lookAtScreen: async (q) => (calls.push(`look:${q}`), { answer: 'An email from James' }),
    readSelection: async () => (calls.push('read'), { selected: 'teh quick fox' }),
    writeText: async (t) => (calls.push(`write:${t}`), { written: true })
  });
  assert.strictEqual((await tools.run('look_at_screen', { question: 'What is this?' })).answer, 'An email from James');
  assert.strictEqual((await tools.run('get_selected_text')).selected, 'teh quick fox');
  assert.deepStrictEqual(await tools.run('write_text', { text: 'the quick fox' }), { written: true });
  assert.match((await tools.run('write_text', { text: '  ' })).error, /Nothing/);
  assert.deepStrictEqual(calls, ['look:What is this?', 'read', 'write:the quick fox']);
  const names = tools.enabledDeclarations().map((d) => d.name);
  for (const n of ['look_at_screen', 'get_selected_text', 'write_text']) assert.ok(names.includes(n), n);
  const { quickReply } = require('../src/main/assistant');
  assert.strictEqual(quickReply('write_text', { text: 'x' }, { written: true }), 'Done.');
  assert.strictEqual(quickReply('look_at_screen', {}, { answer: 'x' }), null); // the model phrases what it saw
  const pointed = [];
  const t2 = makeTools({ pointOut: async (q) => (pointed.push(q), { found: true, highlighted: [{ number: 1, label: 'Share' }] }) }).tools;
  assert.strictEqual((await t2.run('point_out', { question: 'Where is share?' })).found, true);
  assert.deepStrictEqual(pointed, ['Where is share?']);
  assert.ok(t2.enabledDeclarations().some((d) => d.name === 'point_out'));
  assert.strictEqual(quickReply('point_out', {}, { found: true }), null);
  const t3 = makeTools({ updateJarvis: async () => ({ upToDate: true, version: '0.2.40' }) }).tools;
  assert.deepStrictEqual(await t3.run('update_jarvis'), { upToDate: true, version: '0.2.40' });
  assert.ok(t3.enabledDeclarations().some((d) => d.name === 'update_jarvis'));
  // Window switching and music from the notch.
  const asked = [];
  const t4 = makeTools({
    switchWindow: async (name, action) => (asked.push(`${action}:${name}`), name ? { done: action, window: 'Inbox - Mail', app: 'Google Chrome' } : { shown: true, windows: [] }),
    nowPlaying: async () => ({ app: 'Spotify', title: 'Golden Hour', artist: 'Nova Lane', playing: true }),
    mediaCommand: async (a) => asked.push(`media:${a}`),
    confirm: async (q) => (asked.push(`confirm:${q}`), false)
  }).tools;
  assert.strictEqual((await t4.run('switch_window', { name: 'chrome' })).done, 'focus');
  assert.strictEqual((await t4.run('switch_window', {})).shown, true);
  assert.strictEqual((await t4.run('switch_window', { name: 'chrome', action: 'close' })).cancelled, true); // asks first
  assert.strictEqual((await t4.run('now_playing')).title, 'Golden Hour');
  assert.deepStrictEqual(await t4.run('media_control', { action: 'shuffle' }), { done: 'shuffle' });
  assert.deepStrictEqual(asked, ['focus:chrome', 'focus:', 'confirm:Close chrome? Unsaved work could be lost.', 'media:shuffle']);
  const decl = t4.enabledDeclarations().map((d) => d.name);
  for (const n of ['switch_window', 'now_playing']) assert.ok(decl.includes(n), n);
  assert.strictEqual(quickReply('switch_window', { name: 'chrome' }, { done: 'focus', app: 'Google Chrome' }), 'Switched to Google Chrome.');
  assert.strictEqual(quickReply('now_playing', {}, { title: 'x' }), null);
});
