'use strict';
// Everything Jarvis can do, as Gemini function declarations plus their implementations.
const fs = require('fs');
const os = require('os');
const path = require('path');
const weather = require('./weather');

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const N = (description, extra = {}) => ({ type: 'number', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, required });

// skill -> declarations
const DECLARATIONS = {
  apps: [
    { name: 'open_app', description: 'Open an installed desktop app by name, e.g. "Chrome", "VS Code", "Spotify", "Word", "Calculator".', parameters: obj({ name: S('App name as the user said it') }, ['name']) },
    { name: 'close_app', description: 'Close a running app gracefully. The user may lose unsaved work, so the system will ask them first.', parameters: obj({ name: S('App name') }, ['name']) },
    { name: 'find_files', description: 'Search Desktop, Documents and Downloads for files or folders whose name matches.', parameters: obj({ query: S('Part of the file name') }, ['query']) },
    {
      name: 'switch_window',
      description:
        'Switch to, minimize or close one open window (e.g. "switch to Chrome", "go to my Word doc", "minimize Spotify"). ' +
        'Without a name it shows the window switcher in the notch ("show my windows").',
      parameters: obj({ name: S('App or window title as the user said it'), action: S('What to do with it (default focus)', { enum: ['focus', 'minimize', 'close'] }) })
    },
    { name: 'open_path', description: 'Open a file or folder with its default app. Use a path returned by find_files, or a well-known folder name like "Downloads".', parameters: obj({ path: S('Absolute path, or Desktop/Documents/Downloads/Pictures/Music/Videos') }, ['path']) }
  ],
  web: [
    { name: 'open_url', description: 'Open a website in the default browser.', parameters: obj({ url: S('Full URL or domain, e.g. github.com') }, ['url']) },
    { name: 'web_search', description: 'Search the web in the browser. Use site "youtube" to search YouTube instead of Google.', parameters: obj({ query: S('Search text'), site: S('Where to search', { enum: ['google', 'youtube', 'images', 'maps', 'news'] }) }, ['query']) },
    { name: 'play_youtube', description: 'Find a video or song on YouTube and start playing the top result in the browser.', parameters: obj({ query: S('What to play') }, ['query']) }
  ],
  media: [
    { name: 'media_control', description: 'Control whatever music or video is playing (Spotify first).', parameters: obj({ action: S('Action', { enum: ['play', 'pause', 'next', 'previous', 'shuffle', 'repeat'] }) }, ['action']) },
    { name: 'now_playing', description: 'What song is playing right now (title, artist, app) and whether it is paused.', parameters: obj({}) },
    { name: 'volume', description: 'Change the system volume.', parameters: obj({ action: S('What to do', { enum: ['set', 'up', 'down', 'mute', 'unmute', 'get'] }), level: N('0-100, only for "set"') }, ['action']) }
  ],
  system: [
    { name: 'system_status', description: 'Battery, memory, CPU load, uptime and current time of this laptop.', parameters: obj({}) },
    { name: 'lock_screen', description: 'Lock the laptop screen.', parameters: obj({}) },
    { name: 'take_screenshot', description: 'Save a screenshot of the whole screen to the Pictures folder.', parameters: obj({}) },
    {
      name: 'update_jarvis',
      description: 'Check for a new version of Jarvis and install it (Jarvis restarts). Use when the user says "update yourself", "check for updates" or asks which version is running.',
      parameters: obj({})
    },
    { name: 'clipboard', description: 'Read the clipboard text, or put text on the clipboard.', parameters: obj({ action: S('read or write', { enum: ['read', 'write'] }), text: S('Text to copy, for write') }, ['action']) }
  ],
  weather: [
    { name: 'get_weather', description: 'Current weather and today/tomorrow forecast. Omit city to use the user\'s home city.', parameters: obj({ city: S('City name') }) }
  ],
  timers: [
    { name: 'set_timer', description: 'Start a countdown timer.', parameters: obj({ seconds: N('Duration in seconds'), label: S('What it is for') }, ['seconds']) },
    { name: 'set_reminder', description: 'Remind the user at a time. Give either minutes_from_now or at (local time, ISO 8601 like 2026-12-05T20:30).', parameters: obj({ text: S('What to remind about'), minutes_from_now: N('Minutes from now'), at: S('Local date-time, ISO 8601') }, ['text']) },
    { name: 'list_reminders', description: 'List upcoming timers and reminders.', parameters: obj({}) },
    { name: 'cancel_reminder', description: 'Cancel a timer or reminder by id or by matching its text.', parameters: obj({ id: S('Reminder id'), text: S('Words from the reminder') }) }
  ],
  memory: [
    { name: 'remember', description: 'Save a lasting fact or preference about the user so you know it next time.', parameters: obj({ fact: S('The fact, written as a short sentence') }, ['fact']) },
    { name: 'forget', description: 'Delete saved memories that match.', parameters: obj({ query: S('Words that identify the memory') }, ['query']) }
  ],
  notifications: [
    {
      name: 'recent_notifications',
      description:
        'The notifications that recently arrived on this computer (WhatsApp, Mail, Teams, Slack, sites in the browser...). ' +
        'Use it when the user asks what they missed, to read their notifications, or what someone said.',
      parameters: obj({ app: S('Only from this app, e.g. "WhatsApp"'), from: S('Only from this person or sender'), limit: N('How many, newest first (default 8)') })
    },
    { name: 'do_not_disturb', description: 'Turn do-not-disturb on or off: while on, notifications are collected quietly instead of popping up in the notch.', parameters: obj({ on: { type: 'boolean', description: 'true to turn it on' } }, ['on']) }
  ],
  screen: [
    {
      name: 'look_at_screen',
      description:
        "See what is on the user's screen right now and answer a question about it. Use it whenever they say this/that/here/on my screen, " +
        'ask what something is, or want what they are looking at explained, summarized, translated, answered or replied to ' +
        '(an email, a chat, an error, a web page, code, a quiz question). Ask a specific question; the answer quotes the text that matters.',
      parameters: obj({ question: S('What to find out, e.g. "What does the email from James say?"') }, ['question'])
    },
    {
      name: 'point_out',
      description:
        'Find something on the user\'s screen and highlight it for them with glowing numbered boxes, then explain it. Use it when they ask ' +
        'where something is ("where is the export button", "show me the settings"), what a control does ("what does this icon do"), or how ' +
        'to do something in the app in front of them ("how do I add a filter here") — the steps get highlighted in order. ' +
        'Say where to look and how it works in a sentence or two.',
      parameters: obj({ question: S('What to find, in the user\'s words, e.g. "Where is the share button?"') }, ['question'])
    },
    {
      name: 'get_selected_text',
      description:
        'The text the user has selected (highlighted) in the app they are using. Use it when they talk about "this text", "the selected part" ' +
        'or "what I highlighted", or ask to rewrite, fix, translate, summarize or explain a selection.',
      parameters: obj({})
    },
    {
      name: 'write_text',
      description:
        'Write text into the app the user is using, at the cursor; selected text is replaced. Use it when they want the result in their document, ' +
        'email or chat box: "rewrite this", "fix the grammar", "reply saying...", "write a paragraph about...". It only writes, it never sends. ' +
        'Write exactly the final text, with no quotes or commentary around it.',
      parameters: obj({ text: S('The exact text to put in') }, ['text'])
    }
  ],
  routines: [
    { name: 'run_routine', description: 'Run one of the user\'s saved routines by name.', parameters: obj({ name: S('Routine name') }, ['name']) }
  ],
  ghost: [
    {
      name: 'start_ghost_task',
      description:
        'Spawn the ghost cursor: an agent that looks at the screen and uses the mouse and keyboard to do a multi-step task in any app or website ' +
        '(fill forms, write documents, navigate sites, click through settings). Use it when no other tool can do the job, or when the user says "ghost" or "spawn ghost cursor".',
      parameters: obj({ task: S('Complete description of the goal, including any details the user gave') }, ['task'])
    },
    {
      name: 'teach_ghost',
      description: 'Teach the ghost cursor a tip it should use on future tasks, e.g. "my WhatsApp is the desktop app, not the website" or "in Canva, the share button is top right".',
      parameters: obj({ tip: S('The tip, as one short sentence') }, ['tip'])
    }
  ]
};

const MAX_LESSONS = 40;

/** Store a ghost lesson (deduplicated, newest last, capped). */
function addLesson(data, text, source = 'auto') {
  const t = String(text || '').trim().replace(/\s+/g, ' ');
  if (!t) return null;
  const all = data.get('ghostLessons') || [];
  const same = all.find((l) => l.text.toLowerCase() === t.toLowerCase());
  const list = all.filter((l) => l !== same);
  // A tip the user taught stays "taught" even if the ghost later learns the same thing.
  const src = same && same.source === 'user' ? 'user' : source;
  list.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text: t, source: src, at: Date.now() });
  // Tips the user taught are kept over automatic ones when trimming.
  while (list.length > MAX_LESSONS) {
    const i = list.findIndex((l) => l.source !== 'user');
    list.splice(i >= 0 ? i : 0, 1);
  }
  data.set('ghostLessons', list);
  return t;
}

const RISKY = new Set(['close_app', 'lock_screen']);

const KNOWN_DIRS = ['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos'];

function normalizeUrl(u) {
  u = String(u || '').trim();
  if (!u) throw new Error('No URL');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = `https://${u}`;
  const parsed = new URL(u);
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) throw new Error('Only web links can be opened.');
  return parsed.toString();
}

function walkFind(roots, query, limit = 15, maxDepth = 4) {
  const q = query.toLowerCase();
  const out = [];
  const stack = roots.filter((r) => fs.existsSync(r)).map((r) => ({ dir: r, depth: 0 }));
  let visited = 0;
  while (stack.length && out.length < limit && visited < 20000) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      visited++;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = path.join(dir, e.name);
      if (e.name.toLowerCase().includes(q)) out.push({ name: e.name, path: full, folder: e.isDirectory() });
      if (e.isDirectory() && depth < maxDepth) stack.push({ dir: full, depth: depth + 1 });
      if (out.length >= limit) break;
    }
  }
  return out;
}

function createTools(ctx) {
  const { settings, data, platform } = ctx;

  function enabledDeclarations() {
    const skills = settings.get('skills') || {};
    const out = [];
    for (const [skill, decls] of Object.entries(DECLARATIONS)) if (skills[skill] !== false) out.push(...decls);
    return out;
  }

  function knownDir(name) {
    const k = String(name).toLowerCase();
    return KNOWN_DIRS.includes(k) ? ctx.getPath(k) : null;
  }

  async function home() {
    let loc = settings.get('location');
    const city = settings.get('city');
    if (!loc && city) {
      loc = await weather.geocode(city);
      settings.set('location', loc);
    }
    return loc;
  }

  const impl = {
    async open_app({ name }) {
      const opened = await platform.openApp(name);
      return { opened };
    },
    async close_app({ name }) {
      const closed = await platform.closeApp(name);
      return { closed };
    },
    async find_files({ query }) {
      const roots = ['desktop', 'documents', 'downloads'].map((d) => ctx.getPath(d));
      const results = walkFind(roots, String(query || ''));
      return { results, note: results.length ? undefined : 'Nothing found.' };
    },
    async open_path({ path: p }) {
      const target = knownDir(p) || p;
      if (!fs.existsSync(target)) throw new Error(`That path doesn't exist: ${target}`);
      const err = await ctx.openPath(target);
      if (err) throw new Error(err);
      return { opened: target };
    },
    async open_url({ url }) {
      const u = normalizeUrl(url);
      await ctx.openExternal(u);
      return { opened: u };
    },
    async web_search({ query, site = 'google' }) {
      const q = encodeURIComponent(query);
      const url = {
        google: `https://www.google.com/search?q=${q}`,
        youtube: `https://www.youtube.com/results?search_query=${q}`,
        images: `https://www.google.com/search?tbm=isch&q=${q}`,
        maps: `https://www.google.com/maps/search/${q}`,
        news: `https://news.google.com/search?q=${q}`
      }[site] || `https://www.google.com/search?q=${q}`;
      await ctx.openExternal(url);
      return { opened: url };
    },
    async play_youtube({ query }) {
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
      let url = searchUrl;
      try {
        const res = await fetch(searchUrl, { headers: { 'accept-language': 'en' }, signal: AbortSignal.timeout(8000) });
        const html = await res.text();
        const m = html.match(/"videoId":"([\w-]{11})"/);
        if (m) url = `https://www.youtube.com/watch?v=${m[1]}`;
      } catch {}
      await ctx.openExternal(url);
      return { opened: url, playing: url !== searchUrl };
    },
    async media_control({ action }) {
      if (ctx.mediaCommand) {
        try {
          await ctx.mediaCommand(action);
          return { done: action };
        } catch (e) {
          if (['shuffle', 'repeat'].includes(action)) throw e;
        }
      }
      if (['shuffle', 'repeat'].includes(action)) return { error: 'Not available here.' };
      await platform.system.media(action);
      return { done: action };
    },
    async now_playing() {
      if (!ctx.nowPlaying) return { error: 'Not available here.' };
      return ctx.nowPlaying();
    },
    async switch_window({ name, action }) {
      if (!ctx.switchWindow) return { error: 'Not available here.' };
      return ctx.switchWindow(String(name || ''), action || 'focus');
    },
    async volume({ action, level }) {
      if (action === 'get') return { volume: await platform.system.getVolume() };
      if (action === 'mute' || action === 'unmute') {
        await platform.system.mute(action === 'mute');
        return { muted: action === 'mute' };
      }
      let target = Number(level);
      if (action === 'up' || action === 'down') {
        const cur = Number(await platform.system.getVolume()) || 50;
        target = cur + (action === 'up' ? 10 : -10);
      }
      if (!Number.isFinite(target)) throw new Error('Need a level from 0 to 100');
      await platform.system.setVolume(target);
      return { volume: Math.max(0, Math.min(100, Math.round(target))) };
    },
    async system_status() {
      const battery = await ctx.battery().catch(() => null);
      return {
        time: new Date().toString(),
        battery,
        memoryUsedPercent: Math.round((1 - os.freemem() / os.totalmem()) * 100),
        cpuLoad: process.platform === 'win32' ? undefined : os.loadavg()[0].toFixed(2),
        uptimeHours: +(os.uptime() / 3600).toFixed(1),
        platform: `${os.type()} ${os.release()}`
      };
    },
    async update_jarvis() {
      if (!ctx.updateJarvis) return { error: 'Updates are not available here.' };
      return ctx.updateJarvis();
    },
    async lock_screen() {
      await platform.system.lock();
      return { locked: true };
    },
    async take_screenshot() {
      const file = await ctx.screenshot();
      return { saved: file };
    },
    async clipboard({ action, text }) {
      if (action === 'write') {
        ctx.clipboard.writeText(String(text || ''));
        return { copied: true };
      }
      const t = ctx.clipboard.readText();
      return { text: t.length > 4000 ? `${t.slice(0, 4000)}…` : t };
    },
    async get_weather({ city }) {
      const loc = city ? await weather.geocode(city) : await home();
      if (!loc) return { error: 'No home city set. Ask the user for their city, or they can set it in Settings.' };
      return weather.forecast(loc);
    },
    async set_timer({ seconds, label }) {
      const s = Math.max(1, Math.round(Number(seconds)));
      const r = ctx.scheduler.add({ at: Date.now() + s * 1000, text: label || 'Timer', kind: 'timer' });
      return { id: r.id, endsAt: new Date(r.at).toLocaleTimeString() };
    },
    async set_reminder({ text, minutes_from_now, at }) {
      let when;
      if (minutes_from_now != null) when = Date.now() + Number(minutes_from_now) * 60000;
      else if (at) when = new Date(at).getTime();
      if (!Number.isFinite(when)) throw new Error('Need minutes_from_now or a valid time');
      if (when < Date.now() - 60000) throw new Error('That time is in the past');
      const r = ctx.scheduler.add({ at: when, text, kind: 'reminder' });
      return { id: r.id, at: new Date(r.at).toLocaleString() };
    },
    async list_reminders() {
      return { upcoming: ctx.scheduler.list().map((r) => ({ id: r.id, text: r.text, kind: r.kind, at: new Date(r.at).toLocaleString() })) };
    },
    async cancel_reminder({ id, text }) {
      const n = ctx.scheduler.cancel({ id, text });
      return { cancelled: n };
    },
    async remember({ fact }) {
      const mem = data.get('memories') || [];
      const f = String(fact).trim();
      if (f && !mem.some((m) => m.text.toLowerCase() === f.toLowerCase())) mem.push({ id: Date.now().toString(36), text: f, at: Date.now() });
      data.set('memories', mem.slice(-200));
      return { saved: f };
    },
    async forget({ query }) {
      const q = String(query).toLowerCase();
      const mem = data.get('memories') || [];
      const keep = mem.filter((m) => !m.text.toLowerCase().includes(q));
      data.set('memories', keep);
      return { removed: mem.length - keep.length };
    },
    async run_routine({ name }) {
      return ctx.runRoutine(name);
    },
    async start_ghost_task({ task }) {
      return ctx.startGhost(task);
    },
    recent_notifications({ app, from, limit = 8 } = {}) {
      const all = ctx.recentNotifications ? ctx.recentNotifications() : [];
      const has = (v, q) => String(v || '').toLowerCase().includes(String(q).toLowerCase());
      const list = all.filter((n) => (!app || has(n.app, app)) && (!from || has(n.title, from) || has(n.body, from))).slice(0, Math.max(1, Math.min(20, Number(limit) || 8)));
      const now = Date.now();
      return {
        count: list.length,
        notifications: list.map((n) => ({ app: n.app, from: n.title, text: n.body, minutesAgo: Math.max(0, Math.round((now - n.at) / 60000)) })),
        note: all.length ? undefined : ctx.notificationStatus ? ctx.notificationStatus() : 'No notifications seen yet.'
      };
    },
    do_not_disturb({ on }) {
      settings.set('notifications.dnd', !!on);
      if (ctx.onSettingsChanged) ctx.onSettingsChanged();
      return { doNotDisturb: !!on };
    },
    async look_at_screen({ question }) {
      if (!ctx.lookAtScreen) return { error: 'Seeing the screen is not available here.' };
      return ctx.lookAtScreen(String(question || 'What is on the screen?'));
    },
    async point_out({ question }) {
      if (!ctx.pointOut) return { error: 'Highlighting the screen is not available here.' };
      return ctx.pointOut(String(question || 'What is on the screen?'));
    },
    async get_selected_text() {
      if (!ctx.readSelection) return { error: 'Not available here.' };
      return ctx.readSelection();
    },
    async write_text({ text }) {
      if (!ctx.writeText) return { error: 'Not available here.' };
      const t = String(text || '');
      if (!t.trim()) return { error: 'Nothing to write.' };
      return ctx.writeText(t);
    },
    async teach_ghost({ tip }) {
      return { learned: addLesson(data, tip, 'user') };
    }
  };

  async function run(name, args = {}) {
    const fn = impl[name];
    if (!fn) return { error: `Unknown tool ${name}` };
    const risky = RISKY.has(name) || (name === 'switch_window' && args && args.action === 'close');
    if (risky && settings.get('safety.confirmRisky') !== false) {
      const label = name === 'close_app' ? `Close ${args.name}? Unsaved work could be lost.` : name === 'switch_window' ? `Close ${args.name}? Unsaved work could be lost.` : 'Lock the laptop now?';
      const ok = await ctx.confirm(label);
      if (!ok) return { cancelled: true, note: 'The user said no.' };
    }
    try {
      const result = await fn(args || {});
      return result === undefined ? { ok: true } : result;
    } catch (e) {
      return { error: e.message || String(e) };
    }
  }

  return { run, enabledDeclarations, impl };
}

module.exports = { createTools, DECLARATIONS, normalizeUrl, walkFind, addLesson };
