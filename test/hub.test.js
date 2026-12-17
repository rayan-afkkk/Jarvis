'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { MediaWatcher, mergeWindows, findWindow, fetchArt, sourceKey } = require('../src/main/hub');
const { bestMatch } = require('../src/main/util/fuzzy');

const WINDOWS = [
  { id: '101', app: 'Google Chrome', title: 'Inbox - Mail', pid: 10, min: false, active: false },
  { id: '202', app: 'Visual Studio Code', title: 'main.js - Jarvis', pid: 20, min: false, active: true },
  { id: '303', app: 'Spotify', title: 'Spotify Premium', pid: 30, min: true, active: false },
  { id: '404', app: 'Jarvis', title: 'Jarvis notch', pid: 40, min: false, active: false },
  { id: '505', app: 'Microsoft Word', title: 'Essay draft.docx - Word', pid: 50, min: false, active: false }
];

test('window list joins thumbnails, drops Jarvis itself, active first and minimized last', () => {
  const sources = [
    { id: 'window:101:0', name: 'Inbox - Mail', thumbnail: 'data:image/jpeg;base64,AAA', appIcon: 'data:image/png;base64,BBB' },
    { id: 'window:999:0', name: 'Essay draft.docx - Word', thumbnail: 'data:image/jpeg;base64,CCC', appIcon: null }
  ];
  const out = mergeWindows(WINDOWS, sources, { ownIds: ['404'], ownTitles: ['Jarvis notch'] });
  assert.deepStrictEqual(out.map((w) => w.id), ['202', '101', '505', '303']);
  assert.strictEqual(out.find((w) => w.id === '101').thumb, 'data:image/jpeg;base64,AAA');
  assert.strictEqual(out.find((w) => w.id === '101').icon, 'data:image/png;base64,BBB');
  // Matched by title when the ids differ (macOS).
  assert.strictEqual(out.find((w) => w.id === '505').thumb, 'data:image/jpeg;base64,CCC');
  assert.strictEqual(out.find((w) => w.id === '303').thumb, null);
  assert.strictEqual(sourceKey('window:123456:0'), '123456');
  assert.strictEqual(sourceKey('screen:0:0'), '');
});

test('finds the window the user names', () => {
  assert.strictEqual(findWindow(WINDOWS, 'chrome', bestMatch).id, '101');
  assert.strictEqual(findWindow(WINDOWS, 'vs code', bestMatch).id, '202');
  assert.strictEqual(findWindow(WINDOWS, 'my essay', bestMatch).id, '505');
  assert.strictEqual(findWindow(WINDOWS, 'word', bestMatch).id, '505');
  assert.strictEqual(findWindow(WINDOWS, 'photoshop', bestMatch), null);
  assert.strictEqual(findWindow([{ id: '9', app: 'code', title: 'main.js - Jarvis' }], 'vs code', bestMatch).id, '9'); // Linux shows the process name
  assert.strictEqual(findWindow(WINDOWS, '', bestMatch), null);
});

test('media watcher emits track changes, keeps cover art and fetches it once', async () => {
  const reads = [
    { app: 'Spotify', title: 'Golden Hour', artist: 'Nova Lane', playing: true, position: 10, duration: 200, artUrl: 'https://i.example/cover.jpg' },
    { app: 'Spotify', title: 'Golden Hour', artist: 'Nova Lane', playing: true, position: 12, duration: 200, artUrl: 'https://i.example/cover.jpg' },
    { app: 'Spotify', title: 'Golden Hour', artist: 'Nova Lane', playing: false, position: 12, duration: 200, artUrl: 'https://i.example/cover.jpg' },
    null
  ];
  let clock = 0;
  let artCalls = 0;
  const w = new MediaWatcher({
    read: async () => reads.shift(),
    getArt: async () => {
      artCalls++;
      return 'data:image/jpeg;base64,COVER';
    },
    now: () => clock
  });
  const seen = [];
  w.on('change', (m) => seen.push(m));
  await w.tick();
  clock = 2000; // 2 s later, position moved 2 s: nothing new to tell
  await w.tick();
  await w.tick(); // paused
  await w.tick(); // stopped
  assert.strictEqual(seen.length, 3);
  assert.strictEqual(seen[0].title, 'Golden Hour');
  assert.strictEqual(seen[0].art, 'data:image/jpeg;base64,COVER');
  assert.strictEqual(seen[0].artUrl, undefined);
  assert.strictEqual(seen[1].playing, false);
  assert.strictEqual(seen[1].art, 'data:image/jpeg;base64,COVER');
  assert.strictEqual(seen[2], null);
  assert.strictEqual(artCalls, 1);
  w.stop();
});

test('media watcher survives a failing reader and slows down when nothing plays', async () => {
  const w = new MediaWatcher({
    read: async () => {
      throw new Error('helper died');
    }
  });
  await w.tick();
  await w.tick();
  assert.strictEqual(w.current, null);
  assert.ok(w._delay() > 5000);
  w.isFast = () => true;
  assert.strictEqual(w._delay(), 2000);
});

test('cover art: only https or file URLs, only images', async () => {
  const ok = await fetchArt('https://i.example/a.jpg', {
    fetchImpl: async () => ({ ok: true, headers: { get: () => 'image/png' }, arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer })
  });
  assert.strictEqual(ok, 'data:image/png;base64,AQID');
  const html = await fetchArt('https://i.example/a.jpg', {
    fetchImpl: async () => ({ ok: true, headers: { get: () => 'text/html' }, arrayBuffer: async () => new ArrayBuffer(3) })
  });
  assert.strictEqual(html, null);
  assert.strictEqual(await fetchArt('http://i.example/a.jpg', { fetchImpl: async () => assert.fail('no plain http') }), null);
  const file = await fetchArt('file:///tmp/cover.png', { readFile: async (p) => (assert.strictEqual(p, '/tmp/cover.png'), Buffer.from([9])) });
  assert.strictEqual(file, 'data:image/png;base64,CQ==');
});
