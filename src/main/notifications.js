'use strict';
// Mirrors the computer's own notifications (WhatsApp, Mail, Teams, browser sites...) into the notch.
// Everything stays on this computer: notifications are read from the OS's local store and only shown
// in the notch, unless the user asks Jarvis about them.
//   Windows: the Action Center database (wpndatabase.db), read-only.
//   macOS:   the Notification Center database (needs Full Disk Access for Jarvis).
//   Linux:   notifications sent over D-Bus (dbus-monitor).
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { parseBplist } = require('./util/bplist');

const KNOWN_APPS = {
  whatsapp: 'WhatsApp', msteams: 'Teams', teams: 'Teams', outlook: 'Outlook', olk: 'Outlook', slack: 'Slack', discord: 'Discord',
  telegram: 'Telegram', telegramdesktop: 'Telegram', signal: 'Signal', spotify: 'Spotify', chrome: 'Chrome', msedge: 'Edge', edge: 'Edge',
  firefox: 'Firefox', mail: 'Mail', ichat: 'Messages', mobilesms: 'Messages', messages: 'Messages', calendar: 'Calendar', ical: 'Calendar',
  reminders: 'Reminders', facetime: 'FaceTime', zoom: 'Zoom', 'us.zoom.xos': 'Zoom', skype: 'Skype', instagram: 'Instagram',
  messenger: 'Messenger', notion: 'Notion', linkedin: 'LinkedIn', gmail: 'Gmail', youtube: 'YouTube', windowsstore: 'Microsoft Store',
  xboxapp: 'Xbox', photos: 'Photos', securityhealth: 'Windows Security', windowsdefender: 'Windows Security', explorer: 'File Explorer'
};

const decodeXml = (s) =>
  String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&')
    .trim();

/** A readable app name from a Windows AUMID, a macOS bundle id or an exe path. */
function friendlyAppName(id) {
  const raw = String(id || '').trim();
  if (!raw) return 'Notification';
  let s = raw.split('!')[0]; // AUMID: Package_publisher!App
  s = s.split(/[\\/]/).pop(); // exe path
  s = s.replace(/\.exe$/i, '').replace(/_[a-z0-9]{13}$/i, ''); // package family suffix
  const lower = raw.toLowerCase();
  for (const [k, v] of Object.entries(KNOWN_APPS)) if (lower.includes(k)) return v;
  const parts = s.split('.').filter(Boolean);
  let name = parts.length > 1 ? parts[parts.length - 1] : s;
  if (/^(app|desktop|client)$/i.test(name) && parts.length > 2) name = parts[parts.length - 2];
  name = name.replace(/(Desktop|App|Client)$/i, '') || name;
  name = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').trim();
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : 'Notification';
}

/** Title, body, attribution and logo from a Windows toast XML payload. */
function parseToastXml(xml) {
  const s = String(xml || '');
  const texts = [];
  let attribution = '';
  const re = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let m;
  while ((m = re.exec(s))) {
    const v = decodeXml(m[2]);
    if (!v) continue;
    if (/placement\s*=\s*["']attribution["']/i.test(m[1])) attribution = v;
    else texts.push(v);
  }
  const img = s.match(/<image\b[^>]*placement\s*=\s*["']appLogoOverride["'][^>]*>/i) || s.match(/<image\b[^>]*>/i);
  const src = img ? decodeXml((img[0].match(/src\s*=\s*["']([^"']+)["']/i) || [])[1] || '') : '';
  return { title: texts[0] || '', body: texts.slice(1).join(' · '), attribution, image: src };
}

/** Windows FILETIME (100 ns since 1601) to ms since 1970. */
function fileTimeToMs(ft) {
  const n = typeof ft === 'bigint' ? ft : BigInt(Math.round(Number(ft) || 0));
  return Number(n / 10000n) - 11644473600000;
}

/** Turn a macOS Notification Center record blob into { app, title, body, at }. */
function parseMacRecord(blob, bundleId) {
  const p = parseBplist(blob);
  const req = (p && p.req) || {};
  const d = p && p.date;
  const at = d instanceof Date ? d.getTime() : typeof d === 'number' ? (d + 978307200) * 1000 : Date.now();
  return {
    app: friendlyAppName(bundleId || (p && p.app)),
    title: String(req.titl || ''),
    subtitle: String(req.subt || ''),
    body: String(req.body || ''),
    at
  };
}

/**
 * Pull Notify calls out of `dbus-monitor` output. The last message may still be arriving, so it is
 * returned as `rest` unless `final` is set. Returns { items: [{ app, title, body }], rest }.
 */
function parseDbusMonitor(text, final = false) {
  const parts = String(text).split(/\n(?=(?:method call|method return|signal|error) )/);
  const rest = final ? '' : parts.pop();
  const items = [];
  for (const b of parts) {
    if (!/member=Notify\b/.test(b)) continue;
    const strings = [...b.matchAll(/^\s*string "((?:[^"\\]|\\.)*)"/gm)].map((x) => x[1].replace(/\\"/g, '"'));
    if (strings.length >= 4) items.push({ app: strings[0] || 'Notification', title: strings[2], body: strings[3] });
  }
  return { items, rest };
}

function imageDataUrl(src) {
  try {
    let p = String(src || '');
    if (/^file:\/\//i.test(p)) p = decodeURIComponent(p.replace(/^file:\/\/\/?/i, process.platform === 'win32' ? '' : '/'));
    if (!p || /^(https?|ms-|data):/i.test(p)) return '';
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > 400 * 1024) return '';
    const ext = path.extname(p).toLowerCase();
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }[ext];
    if (!mime) return '';
    return `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`;
  } catch {
    return '';
  }
}

class NotificationWatcher extends EventEmitter {
  constructor({ log = () => {}, intervalMs = 1500, sqlite = null, dbPath = null } = {}) {
    super();
    this.log = log;
    this.intervalMs = intervalMs;
    this.status = 'off';
    this.recent = [];
    this.lastId = null;
    this.timer = null;
    this.proc = null;
    this.dbPathOverride = dbPath;
    this._sqlite = sqlite;
  }

  sqlite() {
    if (!this._sqlite) this._sqlite = require('node:sqlite');
    return this._sqlite;
  }

  start() {
    if (this.status === 'watching' || this.timer || this.proc) return;
    try {
      if (process.platform === 'win32' || this.dbPathOverride) this._startDb(this._windowsSource());
      else if (process.platform === 'darwin') this._startDb(this._macSource());
      else this._startDbus();
    } catch (e) {
      this._setStatus(`unavailable: ${e.message}`);
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.proc) this.proc.kill();
    this.proc = null;
    this._setStatus('off');
  }

  _setStatus(s) {
    if (s === this.status) return;
    this.status = s;
    this.emit('status', s);
  }

  _push(n) {
    const item = {
      id: n.id || `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      app: n.app || 'Notification',
      title: String(n.title || '').slice(0, 200),
      body: String(n.body || '').slice(0, 600),
      at: n.at || Date.now(),
      icon: n.icon || ''
    };
    if (!item.title && !item.body) return;
    if (/^(jarvis|electron)$/i.test(item.app)) return; // our own
    // Apps often re-post the same toast (updates, groups): skip exact repeats within a minute.
    if (this.recent.some((r) => r.app === item.app && r.title === item.title && r.body === item.body && item.at - r.at < 60000)) return;
    this.recent.unshift(item);
    this.recent.length = Math.min(this.recent.length, 40);
    this.emit('notification', item);
  }

  // ---------- SQLite stores (Windows, macOS) ----------
  _windowsSource() {
    const db = this.dbPathOverride || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db');
    return {
      db,
      maxSql: 'SELECT MAX(Id) AS m FROM Notification',
      newSql:
        "SELECT n.Id AS id, n.ArrivalTime AS at, n.Payload AS payload, h.PrimaryId AS app FROM Notification n " +
        "LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId WHERE n.Id > ? AND n.Type = 'toast' ORDER BY n.Id LIMIT 20",
      toItem: (r) => {
        const xml = Buffer.isBuffer(r.payload) || r.payload instanceof Uint8Array ? Buffer.from(r.payload).toString('utf8') : String(r.payload || '');
        const t = parseToastXml(xml);
        const app = friendlyAppName(r.app);
        // Browser notifications name the site in the attribution line (e.g. web.whatsapp.com).
        const viaBrowser = /^(Chrome|Edge|Firefox)$/.test(app) && t.attribution;
        return {
          id: `w${r.id}`,
          app: viaBrowser ? friendlyAppName(t.attribution.replace(/^www\.|^web\./, '').split('.')[0]) : app,
          title: t.title,
          body: t.body,
          at: r.at ? fileTimeToMs(r.at) : Date.now(),
          icon: imageDataUrl(t.image)
        };
      }
    };
  }

  _macSource() {
    const candidates = [path.join(os.homedir(), 'Library', 'Group Containers', 'group.com.apple.usernoted', 'db2', 'db')];
    try {
      const dir = execFileSync('getconf', ['DARWIN_USER_DIR']).toString().trim();
      candidates.push(path.join(dir, 'com.apple.notificationcenter', 'db2', 'db'));
    } catch {}
    const db = candidates.find((p) => fs.existsSync(p)) || candidates[0];
    return {
      db,
      needsPermission: 'Jarvis needs Full Disk Access to show notifications (System Settings › Privacy & Security › Full Disk Access).',
      maxSql: 'SELECT MAX(rec_id) AS m FROM record',
      newSql:
        'SELECT r.rec_id AS id, r.data AS data, r.delivered_date AS at, a.identifier AS app FROM record r ' +
        'LEFT JOIN app a ON r.app_id = a.app_id WHERE r.rec_id > ? ORDER BY r.rec_id LIMIT 20',
      toItem: (r) => {
        const p = parseMacRecord(Buffer.from(r.data), r.app);
        return { id: `m${r.id}`, ...p, body: [p.subtitle, p.body].filter(Boolean).join(' · '), at: r.at ? (Number(r.at) + 978307200) * 1000 : p.at };
      }
    };
  }

  _open(src) {
    const { DatabaseSync } = this.sqlite();
    return new DatabaseSync(src.db, { readOnly: true, readBigInts: true });
  }

  _startDb(src) {
    if (!fs.existsSync(src.db)) throw new Error(src.needsPermission || 'no notification database found');
    let db;
    try {
      db = this._open(src);
      const row = db.prepare(src.maxSql).get();
      this.lastId = row && row.m != null ? BigInt(row.m) : 0n;
    } catch (e) {
      if (db) db.close();
      throw new Error(/authoriz|permission|not permitted|unable to open/i.test(e.message) && src.needsPermission ? src.needsPermission : e.message);
    }
    db.close();
    this._setStatus('watching');
    let failures = 0;
    this.timer = setInterval(() => {
      let d;
      try {
        d = this._open(src);
        const rows = d.prepare(src.newSql).all(this.lastId);
        for (const r of rows) {
          this.lastId = BigInt(r.id);
          try {
            this._push(src.toItem(r));
          } catch (e) {
            this.log(`Skipped a notification: ${e.message}`);
          }
        }
        failures = 0;
        if (this.status !== 'watching') this._setStatus('watching');
      } catch (e) {
        // The OS briefly locks the store while writing; only give up after a run of failures.
        if (++failures === 20) this._setStatus(`unavailable: ${e.message}`);
      } finally {
        if (d) d.close();
      }
    }, this.intervalMs);
  }

  // ---------- D-Bus (Linux) ----------
  _startDbus() {
    const proc = spawn('dbus-monitor', ['--session', "interface='org.freedesktop.Notifications',member='Notify'"], { stdio: ['ignore', 'pipe', 'ignore'] });
    this.proc = proc;
    let buf = '';
    proc.on('error', (e) => this._setStatus(`unavailable: ${e.code === 'ENOENT' ? 'dbus-monitor is not installed' : e.message}`));
    proc.on('exit', () => {
      if (this.proc === proc) {
        this.proc = null;
        if (this.status === 'watching') this._setStatus('unavailable: dbus-monitor stopped');
      }
    });
    let flush = null;
    const take = (final) => {
      const { items, rest } = parseDbusMonitor(buf, final);
      buf = rest.slice(-20000);
      for (const it of items) this._push(it);
    };
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      take(false);
      // The newest message is complete once output goes quiet for a moment.
      clearTimeout(flush);
      flush = setTimeout(() => take(true), 150);
    });
    this._setStatus('watching');
  }
}

module.exports = { NotificationWatcher, friendlyAppName, parseToastXml, parseMacRecord, parseDbusMonitor, fileTimeToMs };
