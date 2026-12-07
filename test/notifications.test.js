'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { NotificationWatcher, friendlyAppName, parseToastXml, parseMacRecord, parseDbusMonitor, fileTimeToMs } = require('../src/main/notifications');
const { parseBplist } = require('../src/main/util/bplist');

test('app names from Windows ids, exe paths and bundle ids', () => {
  assert.strictEqual(friendlyAppName('5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App'), 'WhatsApp');
  assert.strictEqual(friendlyAppName('MSTeams_8wekyb3d8bbwe!MSTeams'), 'Teams');
  assert.strictEqual(friendlyAppName('com.apple.MobileSMS'), 'Messages');
  assert.strictEqual(friendlyAppName(''), 'Notification');
});

test('toast XML gives title, body and the site for browser notifications', () => {
  const t = parseToastXml('<toast><visual><binding template="ToastGeneric"><text>Emily Clarke</text><text>See you at 6 &amp; bring the notes</text><text placement="attribution">web.whatsapp.com</text></binding></visual></toast>');
  assert.strictEqual(t.title, 'Emily Clarke');
  assert.strictEqual(t.body, 'See you at 6 & bring the notes');
  assert.strictEqual(t.attribution, 'web.whatsapp.com');
});

test('FILETIME converts to unix ms', () => {
  const now = 1767225600000;
  assert.strictEqual(fileTimeToMs(BigInt(now + 11644473600000) * 10000n), now);
});

test('binary plist and macOS notification records', () => {
  // plistlib.dumps({'app': 'com.apple.MobileSMS', 'req': {'titl': 'James Walker', 'subt': '', 'body': 'Running 5 min late'}, 'date': datetime(2026,1,1)}, fmt=FMT_BINARY)
  const hex =
    '62706c6973743030d3010203040506536170705464617465537265715f1013636f6d2e6170706c652e4d6f62696c65534d533341c782f840000000d30708090a0b0c54626f64795473756274547469746c5f101252756e6e696e672035206d696e206c617465505c4a616d65732057616c6b6572080f13181c323b42474c5166670000000000000101000000000000000d00000000000000000000000000000074';
  const buf = Buffer.from(hex, 'hex');
  const p = parseBplist(buf);
  assert.strictEqual(p.app, 'com.apple.MobileSMS');
  assert.strictEqual(p.req.body, 'Running 5 min late');
  const r = parseMacRecord(buf);
  assert.deepStrictEqual([r.app, r.title, r.body], ['Messages', 'James Walker', 'Running 5 min late']);
  assert.strictEqual(new Date(r.at).getUTCFullYear(), 2026);
  assert.throws(() => parseBplist(Buffer.from('not a plist at all, definitely not one')));
});

test('dbus-monitor Notify calls are parsed, partial ones are kept for later', () => {
  const msg = (app, title, body) =>
    `method call time=1 sender=:1.9 -> destination=:1.3 serial=7 path=/org/freedesktop/Notifications; interface=org.freedesktop.Notifications; member=Notify\n   string "${app}"\n   uint32 0\n   string ""\n   string "${title}"\n   string "${body}"\n`;
  const { items, rest } = parseDbusMonitor(msg('Slack', 'Sam', 'deploy is done') + msg('Thunderbird', 'New mail', 'Hi'));
  assert.deepStrictEqual(items, [{ app: 'Slack', title: 'Sam', body: 'deploy is done' }]);
  assert.match(rest, /Thunderbird/);
  assert.strictEqual(parseDbusMonitor(rest, true).items[0].title, 'New mail');
});

test('watcher reads new toasts from the Windows notification database', async (t) => {
  let sqlite;
  try {
    sqlite = require('node:sqlite');
  } catch {
    return t.skip('node:sqlite not available');
  }
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jv-notif-')), 'wpn.db');
  const db = new sqlite.DatabaseSync(file);
  db.exec(`CREATE TABLE NotificationHandler (RecordId INTEGER PRIMARY KEY, PrimaryId TEXT);
    CREATE TABLE Notification (Id INTEGER PRIMARY KEY, HandlerId INTEGER, Type TEXT, Payload BLOB, ArrivalTime INTEGER);
    INSERT INTO NotificationHandler VALUES (1, '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App'), (2, 'Chrome');
    INSERT INTO Notification VALUES (1, 1, 'toast', CAST('<toast><visual><binding><text>Old</text><text>seen before start</text></binding></visual></toast>' AS BLOB), 0);`);
  const w = new NotificationWatcher({ dbPath: file, intervalMs: 30 });
  const got = [];
  w.on('notification', (n) => got.push(n));
  w.start();
  assert.strictEqual(w.status, 'watching');
  const add = (id, h, xml, type = 'toast') => db.prepare('INSERT INTO Notification VALUES (?, ?, ?, ?, ?)').run(id, h, type, Buffer.from(xml), BigInt(Date.now() + 11644473600000) * 10000n);
  add(2, 1, '<toast><visual><binding><text>James Walker</text><text>On my way</text></binding></visual></toast>');
  add(3, 1, '<tile/>', 'tile');
  add(4, 2, '<toast><visual><binding><text>New email</text><text>Order shipped</text><text placement="attribution">mail.google.com</text></binding></visual></toast>');
  add(5, 1, '<toast><visual><binding><text>James Walker</text><text>On my way</text></binding></visual></toast>'); // repeat
  await new Promise((r) => setTimeout(r, 200));
  w.stop();
  db.close();
  assert.deepStrictEqual(got.map((n) => [n.app, n.title, n.body]), [
    ['WhatsApp', 'James Walker', 'On my way'],
    ['Mail', 'New email', 'Order shipped']
  ]);
  assert.ok(Math.abs(got[0].at - Date.now()) < 5000);
  assert.strictEqual(w.status, 'off');
});

test('a missing database reports why instead of throwing', () => {
  const w = new NotificationWatcher({ dbPath: path.join(os.tmpdir(), 'jv-does-not-exist.db') });
  w.start();
  assert.match(w.status, /^unavailable/);
});
