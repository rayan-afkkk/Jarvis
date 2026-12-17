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
  settingsVersion: 5,
  chatModel: 'gemini-flash-latest',
  ghostModel: 'gemini-flash-latest', // fast mode
  ghostSmartModel: 'gemini-pro-latest', // used when ghostSmart is on
  ghostSmart: false,
  ghostLearn: true,
  transcribeModel: 'gemini-flash-latest',
  liveModel: 'auto', // realtime voice model; 'auto' picks the newest native-audio model the key can use
  userTitle: '',
  userName: '',
  city: '',
  location: null,
  accent: '#FF8A3D',
  startAtLogin: true,
  notchMusic: true, // show what's playing (Spotify first) in the notch, with controls
  hubHotkey: 'CommandOrControl+Alt+Space', // opens the window switcher in the notch
  autoUpdate: true, // download new versions from the repo's releases and install them while the user is away
  firstRunDone: false,
  wake: {
    word: true, // say "Hey Jarvis" (detected on-device)
    wordSensitivity: 0.5,
    clap: false, // double clap; off by default since keyboards can sound like claps
    clapSensitivity: 0.6,
    hotkeyEnabled: true,
    hotkey: 'CommandOrControl+Shift+Space',
    followUpSeconds: 8,
    spokenGreeting: true, // say the greeting out loud, then listen the moment it ends; false: chime and listen at once
    bargeIn: true // talk over Jarvis to interrupt it
  },
  voice: {
    enabled: true,
    live: true, // realtime conversation (Gemini Live): instant replies, talk over it any time
    provider: 'gemini', // 'gemini' (natural) or 'system' (offline OS voice)
    geminiVoice: 'Charon',
    ttsModel: 'auto',
    style: '',
    name: '',
    rate: 1.0,
    pitch: 1.0
  },
  notchStyle: 'auto', // 'island' (floating pill), 'notch' (attached to the top edge), 'auto'
  notifications: {
    mirror: true, // show the computer's notifications (WhatsApp, Mail, Teams…) in the notch
    speak: false, // also read them out loud
    dnd: false, // do not disturb: collect them quietly
    mutedApps: []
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
    ghost: true,
    notifications: true,
    screen: true
  },
  routines: [
    {
      id: 'study',
      name: 'Study mode',
      description: 'Open your study apps, play lofi, focus',
      steps: [
        { tool: 'open_url', args: { url: 'https://www.youtube.com/results?search_query=lofi+study+music' } },
        { tool: 'say', args: { text: "Study mode's on. I'll keep it quiet." } }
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
        { tool: 'say', args: { text: 'Night. Locking up.' } },
        { tool: 'lock_screen', args: {} }
      ]
    }
  ]
};

/** Bring settings saved by older versions up to date. Returns true when something changed. */
const OLD_DEFAULT_STYLE = 'Calm, low and confident, like a sharp modern assistant. Natural conversational pace, relaxed, not theatrical.';

function migrateSettings(store) {
  // Read the raw file: defaults are already merged into store.data.
  const raw = store._read();
  const v = raw.settingsVersion || (Object.keys(raw).length ? 1 : 5);
  if (v >= 5) return false;
  if (v < 2) {
    // v2: plainer persona (no "sir" by default) and a fast ghost by default.
    if (store.get('userTitle') === 'sir') store.data.userTitle = '';
    if (store.get('ghostModel') === 'gemini-pro-latest') store.data.ghostModel = 'gemini-flash-latest';
    if (store.get('voice.pitch') === 0.95) store.data.voice.pitch = 1.0;
  }
  if (v < 3) {
    // v3: a longer follow-up window, and no delivery prompt by default.
    if (store.get('wake.followUpSeconds') === 6) store.data.wake.followUpSeconds = 8;
    if (store.get('voice.style') === OLD_DEFAULT_STYLE) store.data.voice.style = '';
  }
  // v4: the spoken greeting is back on (v3 switched it off by default); the mic now opens as it ends.
  if (v < 4) store.data.wake.spokenGreeting = true;
  // v5: "Hey Jarvis" becomes the way to wake it; clapping is opt-in (typing could set it off).
  store.data.wake.word = true;
  store.data.wake.clap = false;
  store.data.settingsVersion = 5;
  store.save();
  return true;
}

module.exports = { JsonStore, deepMerge, DEFAULT_SETTINGS, migrateSettings };
