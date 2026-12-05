'use strict';
// Tiny JSON file store with atomic writes. No Electron imports so it can be unit tested.
const fs = require('fs');
const path = require('path');

function deepMerge(base, extra) {
  if (Array.isArray(base) || Array.isArray(extra)) return extra === undefined ? base : extra;
  if (typeof base !== 'object' || base === null) return extra === undefined ? base : extra;
  const out = { ...base };
  for (const key of Object.keys(extra || {})) {
    const b = base[key];
    const e = extra[key];
    out[key] = b && typeof b === 'object' && !Array.isArray(b) && e && typeof e === 'object' && !Array.isArray(e)
      ? deepMerge(b, e)
      : e;
  }
  return out;
}

class JsonStore {
  constructor(file, defaults) {
    this.file = file;
    this.defaults = defaults;
    this.data = deepMerge(defaults, this._read());
  }

  _read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  get(key) {
    if (!key) return this.data;
    return key.split('.').reduce((obj, k) => (obj == null ? undefined : obj[k]), this.data);
  }

  set(key, value) {
    const parts = key.split('.');
    let obj = this.data;
    for (const p of parts.slice(0, -1)) {
      if (typeof obj[p] !== 'object' || obj[p] === null) obj[p] = {};
      obj = obj[p];
    }
    obj[parts[parts.length - 1]] = value;
    this.save();
  }

  patch(partial) {
    this.data = deepMerge(this.data, partial);
    this.save();
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

const DEFAULT_SETTINGS = {
  apiKeyEnc: '',
  apiKeyPlain: '',
  chatModel: 'gemini-flash-latest',
  ghostModel: 'gemini-pro-latest',
  transcribeModel: 'gemini-flash-latest',
  userTitle: 'sir',
  userName: '',
  city: '',
  location: null,
  accent: '#FF8A3D',
  startAtLogin: true,
  firstRunDone: false,
  wake: {
    clap: true,
    clapSensitivity: 0.6,
    hotkeyEnabled: true,
    hotkey: 'CommandOrControl+Shift+Space',
    followUpSeconds: 6
  },
  voice: {
    enabled: true,
    name: '',
    rate: 1.0,
    pitch: 0.95
  },
  safety: {
    confirmRisky: true,
    ghostMaxSteps: 30
  },
  skills: {
    apps: true,
    web: true,
    media: true,
    system: true,
    weather: true,
    timers: true,
    memory: true,
    routines: true,
    ghost: true
  },
  routines: [
    {
      id: 'study',
      name: 'Study mode',
      description: 'Open your study apps, play lofi, focus',
      steps: [
        { tool: 'open_url', args: { url: 'https://www.youtube.com/results?search_query=lofi+study+music' } },
        { tool: 'say', args: { text: 'Study mode is on. I will keep things quiet.' } }
      ]
    },
    {
      id: 'morning',
      name: 'Good morning',
      description: 'Weather, time and your reminders',
      steps: [
        { tool: 'briefing', args: {} }
      ]
    },
    {
      id: 'goodnight',
      name: 'Goodnight',
      description: 'Pause music and lock the laptop',
      steps: [
        { tool: 'media_control', args: { action: 'pause' } },
        { tool: 'say', args: { text: 'Goodnight. Locking up.' } },
        { tool: 'lock_screen', args: {} }
      ]
    }
  ]
};

module.exports = { JsonStore, deepMerge, DEFAULT_SETTINGS };
