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
const { GhostAgent, GHOST_TOOLS } = require('../src/main/ghost');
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
  assert.strictEqual(s.get('wake.clap'), true);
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
  assert.deepStrictEqual(r, { success: true, summary: 'Searched for hello.' });
  assert.deepStrictEqual(clicks, [[960, 270], ['type', 'hello']]);
  assert.strictEqual(gemini.calls[0].toolMode, 'ANY');
  assert.ok(gemini.calls[1].contents.at(-1).parts[0].functionResponse, 'action result returned with next screenshot');
  assert.strictEqual(statuses.at(-1), 'end');
});

test('ghost agent stops when the user grabs the mouse', async () => {
  const settings = tmpStore(DEFAULT_SETTINGS);
  let cursor = { x: 10, y: 10 };
  const gemini = fakeGemini([
    [{ functionCall: { name: 'wait', args: { seconds: 0, note: 'Waiting' } } }],
    [{ functionCall: { name: 'done', args: { success: true, summary: 'x' } } }]
  ]);
  const agent = new GhostAgent({
    gemini,
    settings,
    platform: { input: {} },
    capture: async () => ({ jpegBase64: 'AAAA', bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1 }),
    overlay: { show() {}, hide() {}, moveTo: async () => {}, pulse() {}, setLabel() {} },
    confirm: async () => true,
    openExternal: async () => {},
    getCursor: () => {
      const c = cursor;
      cursor = { x: 900, y: 900 }; // user moves after the first check
      return c;
    },
    onStatus: () => {}
  });
  agent._act = async () => ({ waited: true });
  const r = await agent.run('anything');
  assert.strictEqual(r.success, false);
  assert.match(r.summary, /moved the mouse/);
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
  assert.strictEqual(greetingFor(new Date(2026, 0, 1, 19), 'sir'), 'Good evening, sir.');
  assert.strictEqual(greetingFor(new Date(2026, 0, 1, 2), 'boss'), 'Up late, boss?');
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
