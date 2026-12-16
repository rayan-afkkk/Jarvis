'use strict';
// Cross-platform OS control: mouse/keyboard input, volume, media keys, launching apps, locking.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { bestMatch } = require('../util/fuzzy');

const PLATFORM = process.platform;

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: opts.timeout || 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        reject(err);
      } else resolve(String(stdout));
    });
  });
}

// ---------- Windows: persistent PowerShell helper ----------
class WinHelper {
  constructor() {
    this.proc = null;
    this.pending = new Map();
    this.seq = 0;
    this.buffer = '';
    this.readyPromise = null;
  }

  start() {
    if (this.readyPromise) return this.readyPromise;
    const script = require('./win-helper-script');
    const file = path.join(os.tmpdir(), 'jarvis-helper-v2.ps1');
    fs.writeFileSync(file, script, 'utf8');
    this.readyPromise = new Promise((resolve, reject) => {
      const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      this.proc = proc;
      const failTimer = setTimeout(() => reject(new Error('Windows helper did not start')), 20000);
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        this.buffer += chunk;
        let idx;
        while ((idx = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (!line) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.ready) {
            clearTimeout(failTimer);
            resolve();
            continue;
          }
          const p = this.pending.get(msg.id);
          if (p) {
            this.pending.delete(msg.id);
            msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error));
          }
        }
      });
      proc.stderr.on('data', () => {});
      proc.on('exit', () => {
        this.proc = null;
        this.readyPromise = null;
        for (const p of this.pending.values()) p.reject(new Error('Windows helper exited'));
        this.pending.clear();
      });
    });
    return this.readyPromise;
  }

  async call(op, args = {}, timeout = 15000) {
    await this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`helper timeout: ${op}`));
      }, timeout);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(t);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(t);
          reject(e);
        }
      });
      this.proc.stdin.write(JSON.stringify({ id, op, ...args }) + '\n');
    });
  }

  stop() {
    if (this.proc) this.proc.kill();
  }
}

const winHelper = PLATFORM === 'win32' ? new WinHelper() : null;

// ---------- Key names ----------
const WIN_VK = {
  ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, meta: 0x5b, cmd: 0x11, command: 0x11, super: 0x5b,
  enter: 0x0d, return: 0x0d, tab: 0x09, space: 0x20, backspace: 0x08, delete: 0x2e, del: 0x2e, escape: 0x1b, esc: 0x1b,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, insert: 0x2d,
  playpause: 0xb3, next: 0xb0, previous: 0xb1, prev: 0xb1, stop: 0xb2, volumeup: 0xaf, volumedown: 0xae, volumemute: 0xad,
  printscreen: 0x2c
};
for (let i = 1; i <= 12; i++) WIN_VK[`f${i}`] = 0x6f + i;

const MAC_KEYCODE = {
  enter: 36, return: 36, tab: 48, space: 49, backspace: 51, delete: 117, del: 117, escape: 53, esc: 53,
  left: 123, right: 124, down: 125, up: 126, home: 115, end: 119, pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111
};
const MAC_MODS = { cmd: 'command down', command: 'command down', meta: 'command down', win: 'command down', ctrl: 'control down', control: 'control down', alt: 'option down', option: 'option down', shift: 'shift down' };

function parseCombo(combo) {
  return String(combo)
    .toLowerCase()
    .split(/\s*\+\s*/)
    .map((k) => k.trim())
    .filter(Boolean);
}

function winVks(keys) {
  return keys.map((k) => {
    if (WIN_VK[k] !== undefined) return WIN_VK[k];
    if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
    throw new Error(`Unknown key "${k}"`);
  });
}

// ---------- macOS helpers (JXA / AppleScript) ----------
function jxa(src) {
  return run('osascript', ['-l', 'JavaScript', '-e', src]);
}
function applescript(src) {
  return run('osascript', ['-e', src]);
}
const MAC_MOUSE = `ObjC.import('CoreGraphics');
function post(t, x, y, b, clicks) { var e = $.CGEventCreateMouseEvent(null, t, $.CGPointMake(x, y), b); if (clicks) $.CGEventSetIntegerValueField(e, 1, clicks); $.CGEventPost(0, e); }`;

// ---------- Input API (coordinates are in screen DIPs / points) ----------
const input = {
  async move(x, y, scale = 1) {
    x = Math.round(x);
    y = Math.round(y);
    if (PLATFORM === 'win32') return winHelper.call('move', { x: Math.round(x * scale), y: Math.round(y * scale) });
    if (PLATFORM === 'darwin') return jxa(`${MAC_MOUSE} post(5, ${x}, ${y}, 0);`);
    return run('xdotool', ['mousemove', String(x), String(y)]);
  },

  async click(x, y, { button = 'left', count = 1, scale = 1 } = {}) {
    x = Math.round(x);
    y = Math.round(y);
    if (PLATFORM === 'win32') return winHelper.call('click', { x: Math.round(x * scale), y: Math.round(y * scale), button, count });
    if (PLATFORM === 'darwin') {
      const [down, up, b] = button === 'right' ? [3, 4, 1] : [1, 2, 0];
      let s = `${MAC_MOUSE} post(5, ${x}, ${y}, 0); delay(0.03);`;
      for (let i = 1; i <= count; i++) s += ` post(${down}, ${x}, ${y}, ${b}, ${i}); post(${up}, ${x}, ${y}, ${b}, ${i}); delay(0.05);`;
      return jxa(s);
    }
    const btn = { left: '1', middle: '2', right: '3' }[button] || '1';
    return run('xdotool', ['mousemove', String(x), String(y), 'click', '--repeat', String(count), btn]);
  },

  async scroll(direction, amount = 5) {
    const notches = direction === 'up' ? amount : -amount;
    if (PLATFORM === 'win32') return winHelper.call('scroll', { notches });
    if (PLATFORM === 'darwin') {
      const code = direction === 'up' ? 126 : 125;
      return applescript(`tell application "System Events" to repeat ${Math.max(1, amount)} times\nkey code ${code}\nend repeat`);
    }
    return run('xdotool', ['click', '--repeat', String(Math.abs(amount)), direction === 'up' ? '4' : '5']);
  },

  async type(text) {
    text = String(text);
    if (PLATFORM === 'win32') return winHelper.call('type', { text }, 60000);
    if (PLATFORM === 'darwin') {
      return jxa(`var se = Application('System Events'); se.keystroke(${JSON.stringify(text)});`);
    }
    return run('xdotool', ['type', '--delay', '12', '--', text], { timeout: 60000 });
  },

  async keys(combo) {
    const keys = parseCombo(combo);
    if (!keys.length) return;
    if (PLATFORM === 'win32') return winHelper.call('keys', { vks: winVks(keys) });
    if (PLATFORM === 'darwin') {
      const mods = keys.filter((k) => MAC_MODS[k]).map((k) => MAC_MODS[k]);
      const main = keys.filter((k) => !MAC_MODS[k]).pop();
      if (!main) return;
      const using = mods.length ? ` using {${[...new Set(mods)].join(', ')}}` : '';
      const action = MAC_KEYCODE[main] !== undefined ? `key code ${MAC_KEYCODE[main]}` : `keystroke ${JSON.stringify(main)}`;
      return applescript(`tell application "System Events" to ${action}${using}`);
    }
    const map = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', win: 'super', cmd: 'ctrl', meta: 'super', enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', space: 'space', backspace: 'BackSpace', delete: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right', pageup: 'Prior', pagedown: 'Next', home: 'Home', end: 'End' };
    return run('xdotool', ['key', keys.map((k) => map[k] || k).join('+')]);
  },

  async cursor(scale = 1) {
    if (PLATFORM === 'win32') {
      const p = await winHelper.call('cursor');
      return { x: p[0] / scale, y: p[1] / scale };
    }
    return null; // Electron's screen.getCursorScreenPoint() is used instead
  }
};

// ---------- UI elements of the foreground window (Windows UI Automation) ----------
/** Returns { title, items: [{ type, name, l, t, w, h }] } in physical pixels, or null where unsupported. */
async function uiElements({ max = 80, budget = 900 } = {}) {
  if (PLATFORM !== 'win32') return null;
  const raw = await winHelper.call('elements', { max, budget }, budget + 1500);
  if (!raw) return null;
  return typeof raw === 'string' ? JSON.parse(raw) : raw;
}

// ---------- The window the user is working in ----------
/** { app, title, pid } of the foreground window, or null when it can't be told. Never throws. */
async function activeWindow() {
  try {
    if (PLATFORM === 'win32') {
      const r = await winHelper.call('window', {}, 3000);
      return r ? { app: String(r.app || ''), title: String(r.title || ''), pid: Number(r.pid) || 0 } : null;
    }
    if (PLATFORM === 'darwin') {
      const out = await jxa(
        "var se = Application('System Events'); var p = se.processes.whose({ frontmost: true })[0]; var t = '';" +
          ' try { t = p.windows[0].name(); } catch (e) {}' +
          ' JSON.stringify({ app: p.name(), title: t || \'\', pid: p.unixId() });'
      );
      const r = JSON.parse(String(out).trim());
      return { app: String(r.app || ''), title: String(r.title || ''), pid: Number(r.pid) || 0 };
    }
    const id = (await run('xdotool', ['getactivewindow'], { timeout: 1500 })).trim();
    const title = (await run('xdotool', ['getwindowname', id], { timeout: 1500 })).trim();
    const pid = Number((await run('xdotool', ['getwindowpid', id], { timeout: 1500 }).catch(() => '')).trim()) || 0;
    let app = '';
    try {
      app = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
    } catch {}
    return { app, title, pid };
  } catch {
    return null;
  }
}

// ---------- System controls ----------
const system = {
  async getVolume() {
    if (PLATFORM === 'win32') return winHelper.call('getvol');
    if (PLATFORM === 'darwin') return Number((await applescript('output volume of (get volume settings)')).trim());
    const out = await run('pactl', ['get-sink-volume', '@DEFAULT_SINK@']).catch(() => '');
    const m = out.match(/(\d+)%/);
    return m ? Number(m[1]) : null;
  },

  async setVolume(level) {
    level = Math.max(0, Math.min(100, Math.round(level)));
    if (PLATFORM === 'win32') return winHelper.call('setvol', { level });
    if (PLATFORM === 'darwin') return applescript(`set volume output volume ${level}`);
    return run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${level}%`]);
  },

  async mute(on) {
    if (PLATFORM === 'win32') return winHelper.call('mute', { on: !!on });
    if (PLATFORM === 'darwin') return applescript(`set volume output muted ${on ? 'true' : 'false'}`);
    return run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', on ? '1' : '0']);
  },

  async media(action) {
    const key = { play: 'playpause', pause: 'playpause', playpause: 'playpause', toggle: 'playpause', next: 'next', previous: 'previous', prev: 'previous' }[action] || 'playpause';
    if (PLATFORM === 'win32') return winHelper.call('keys', { vks: [WIN_VK[key]] });
    if (PLATFORM === 'darwin') {
      const verb = { playpause: action === 'pause' ? 'pause' : action === 'play' ? 'play' : 'playpause', next: 'next track', previous: 'previous track' }[key];
      return applescript(
        `if application "Spotify" is running then\ntell application "Spotify" to ${verb}\nelse if application "Music" is running then\ntell application "Music" to ${verb}\nend if`
      );
    }
    return run('playerctl', [{ playpause: action === 'pause' ? 'pause' : action === 'play' ? 'play' : 'play-pause', next: 'next', previous: 'previous' }[key]]);
  },

  async lock() {
    if (PLATFORM === 'win32') return run('rundll32.exe', ['user32.dll,LockWorkStation']);
    if (PLATFORM === 'darwin') return run('pmset', ['displaysleepnow']);
    return run('loginctl', ['lock-session']);
  }
};

// ---------- Apps ----------
let appCache = { at: 0, list: [] };

let appRefresh = null;
async function listApps() {
  if (appCache.list.length) {
    // Serve the cached list instantly; refresh it in the background when it's getting old.
    if (Date.now() - appCache.at > 10 * 60 * 1000 && !appRefresh) appRefresh = loadApps().finally(() => (appRefresh = null));
    return appCache.list;
  }
  if (!appRefresh) appRefresh = loadApps().finally(() => (appRefresh = null));
  return appRefresh;
}

async function loadApps() {
  let list = [];
  if (PLATFORM === 'win32') {
    const res = await winHelper.call('apps', {}, 30000).catch(() => []);
    list = (Array.isArray(res) ? res : [res]).filter(Boolean).map((a) => ({ name: a.Name, id: a.AppID }));
  } else if (PLATFORM === 'darwin') {
    const dirs = ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities', path.join(os.homedir(), 'Applications')];
    for (const d of dirs) {
      try {
        for (const f of fs.readdirSync(d)) if (f.endsWith('.app')) list.push({ name: f.replace(/\.app$/, ''), id: path.join(d, f) });
      } catch {}
    }
  } else {
    const dirs = ['/usr/share/applications', '/var/lib/snapd/desktop/applications', '/var/lib/flatpak/exports/share/applications', path.join(os.homedir(), '.local/share/applications')];
    for (const d of dirs) {
      try {
        for (const f of fs.readdirSync(d)) {
          if (!f.endsWith('.desktop')) continue;
          const txt = fs.readFileSync(path.join(d, f), 'utf8');
          const name = (txt.match(/^Name=(.+)$/m) || [])[1];
          if (name && !/^NoDisplay=true$/m.test(txt)) list.push({ name, id: f.replace(/\.desktop$/, '') });
        }
      } catch {}
    }
  }
  appCache = { at: Date.now(), list };
  return list;
}

const APP_ALIASES = {
  chrome: 'google chrome', 'google chrome': 'google chrome', vscode: 'visual studio code', 'vs code': 'visual studio code', code: 'visual studio code',
  word: 'word', excel: 'excel', powerpoint: 'powerpoint', calculator: 'calculator', calc: 'calculator', explorer: 'file explorer',
  files: process.platform === 'darwin' ? 'finder' : 'file explorer', notepad: 'notepad', settings: process.platform === 'darwin' ? 'system settings' : 'settings',
  terminal: process.platform === 'win32' ? 'terminal' : 'terminal', edge: 'microsoft edge', whatsapp: 'whatsapp', spotify: 'spotify', discord: 'discord'
};

async function openApp(name) {
  const wanted = String(name || '').trim();
  if (!wanted) throw new Error('No app name given');
  const query = APP_ALIASES[wanted.toLowerCase()] || wanted;
  const apps = await listApps();
  const match = bestMatch(query, apps, (a) => a.name);
  if (!match) throw new Error(`I couldn't find an app called "${wanted}".`);
  if (PLATFORM === 'win32') {
    await run('explorer.exe', [`shell:AppsFolder\\${match.item.id}`]).catch((e) => {
      // explorer.exe returns exit code 1 even on success.
      if (e.code !== 1) throw e;
    });
  } else if (PLATFORM === 'darwin') {
    await run('open', ['-a', match.item.id]);
  } else {
    const child = spawn('gtk-launch', [match.item.id], { detached: true, stdio: 'ignore' });
    child.unref();
  }
  return match.item.name;
}

async function closeApp(name) {
  const wanted = String(name || '').trim();
  if (PLATFORM === 'darwin') {
    const apps = await listApps();
    const match = bestMatch(APP_ALIASES[wanted.toLowerCase()] || wanted, apps, (a) => a.name);
    if (!match) throw new Error(`I couldn't find "${wanted}".`);
    await applescript(`quit app ${JSON.stringify(match.item.name)}`);
    return match.item.name;
  }
  if (PLATFORM === 'win32') {
    const out = await run('tasklist', ['/FO', 'CSV', '/NH']);
    const procs = [...new Set(out.split(/\r?\n/).map((l) => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean))].map((n) => ({ name: n.replace(/\.exe$/i, ''), exe: n }));
    const match = bestMatch(wanted, procs, (p) => p.name);
    if (!match) throw new Error(`"${wanted}" doesn't seem to be running.`);
    await run('taskkill', ['/IM', match.item.exe]); // graceful close, no /F
    return match.item.name;
  }
  await run('pkill', ['-f', wanted]);
  return wanted;
}

function stopAll() {
  if (winHelper) winHelper.stop();
}

module.exports = { PLATFORM, input, system, openApp, closeApp, listApps, stopAll, parseCombo, winVks, uiElements, activeWindow, winHelper };
