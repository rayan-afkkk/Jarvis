'use strict';
// The notch hub: what's playing (Spotify first) and the open windows to switch between.
const { EventEmitter } = require('events');
const fs = require('fs');

const FAST_MS = 2000; // hub open or music playing
const SLOW_MS = 5000; // nothing playing
const MAX_BACKOFF_MS = 20000;
const ART_MAX_BYTES = 2.5 * 1024 * 1024;

function sameTrack(a, b) {
  return !!a && !!b && a.title === b.title && a.artist === b.artist && a.app === b.app;
}

/** Turn an http(s) or file:// cover URL into a data URL. Returns null on any failure. */
async function fetchArt(url, { fetchImpl = globalThis.fetch, readFile = fs.promises.readFile } = {}) {
  try {
    if (/^file:\/\//i.test(url)) {
      const p = decodeURIComponent(new URL(url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
      const buf = await readFile(p);
      if (!buf.length || buf.length > ART_MAX_BYTES) return null;
      const type = /\.png$/i.test(p) ? 'image/png' : /\.webp$/i.test(p) ? 'image/webp' : 'image/jpeg';
      return `data:${type};base64,${buf.toString('base64')}`;
    }
    if (!/^https:\/\//i.test(url) || !fetchImpl) return null;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const type = String(res.headers.get('content-type') || 'image/jpeg').split(';')[0];
    if (!/^image\//.test(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > ART_MAX_BYTES) return null;
    return `data:${type};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * Polls now-playing and emits 'change' with { ...track, art, at } (or null when nothing is playing).
 * read(): platform.nowPlaying. isFast(): true when the hub is open.
 */
class MediaWatcher extends EventEmitter {
  constructor({ read, isFast = () => false, getArt = fetchArt, now = () => Date.now() } = {}) {
    super();
    this.read = read;
    this.isFast = isFast;
    this.getArt = getArt;
    this.now = now;
    this.current = null;
    this.timer = null;
    this.running = false;
    this.busy = false;
    this.misses = 0;
    this.artCache = new Map();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._schedule(800);
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /** Read again soon (after a button press or when the hub opens). */
  poke(ms = 250) {
    if (this.running) this._schedule(ms);
  }

  _delay() {
    if (this.isFast() || (this.current && this.current.playing)) return FAST_MS;
    return Math.min(MAX_BACKOFF_MS, SLOW_MS * Math.pow(1.5, Math.min(this.misses, 4)));
  }

  _schedule(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), ms);
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      let t = null;
      try {
        t = await this.read();
      } catch {
        t = null;
      }
      this.misses = t ? 0 : this.misses + 1;
      await this._apply(t);
    } finally {
      this.busy = false;
      if (this.running) this._schedule(this._delay());
    }
  }

  async _apply(t) {
    if (!t) {
      if (this.current) {
        this.current = null;
        this.emit('change', null);
      }
      return;
    }
    let art = t.art || null;
    const key = t.art ? null : t.artUrl;
    if (!art && key) {
      if (this.artCache.has(key)) art = this.artCache.get(key);
      else {
        art = await this.getArt(key);
        this.artCache.set(key, art);
        if (this.artCache.size > 12) this.artCache.delete(this.artCache.keys().next().value);
      }
    }
    if (!art && sameTrack(this.current, t)) art = this.current.art; // Windows sends the cover only when it changes
    const prev = this.current;
    const next = { ...t, art, at: this.now() };
    delete next.artUrl;
    this.current = next;
    const changed =
      !prev ||
      !sameTrack(prev, next) ||
      prev.playing !== next.playing ||
      prev.art !== next.art ||
      prev.shuffle !== next.shuffle ||
      prev.repeat !== next.repeat ||
      Math.abs(prev.position + (prev.playing ? (next.at - prev.at) / 1000 : 0) - next.position) > 2.5;
    if (changed || this.isFast()) this.emit('change', next);
  }
}

/** Source id of a desktopCapturer window ("window:1234:0") -> "1234". */
function sourceKey(id) {
  const m = String(id || '').match(/^window:(\d+):/);
  return m ? m[1] : '';
}

/**
 * Join the OS window list with desktopCapturer thumbnails and drop Jarvis's own windows.
 * list: [{id, app, title, pid, min, active}]; sources: [{id, name, thumbnail, appIcon}] where thumbnail/appIcon are data URLs or null.
 */
function mergeWindows(list, sources = [], { ownIds = [], ownTitles = [] } = {}) {
  const byId = new Map();
  const byTitle = new Map();
  for (const s of sources) {
    const k = sourceKey(s.id);
    if (k) byId.set(k, s);
    if (s.name && !byTitle.has(s.name)) byTitle.set(s.name, s);
  }
  const own = new Set(ownIds.map(String));
  const ownT = new Set(ownTitles);
  const out = [];
  const seen = new Set();
  for (const w of list || []) {
    if (!w || !w.title || own.has(String(w.id)) || ownT.has(w.title)) continue;
    if (seen.has(String(w.id))) continue;
    seen.add(String(w.id));
    const s = byId.get(String(w.id)) || byTitle.get(w.title) || null;
    out.push({
      id: String(w.id),
      app: w.app || '',
      title: w.title,
      pid: w.pid || 0,
      min: !!w.min,
      active: !!w.active,
      thumb: s && s.thumbnail ? s.thumbnail : null,
      icon: s && s.appIcon ? s.appIcon : null
    });
  }
  // Active window first, then the rest in OS (z) order; minimized ones last.
  return out.sort((a, b) => (b.active - a.active) || (a.min - b.min));
}

const FILLER = new Set(['my', 'the', 'a', 'an', 'window', 'windows', 'app', 'tab', 'to', 'on', 'open', 'that', 'this']);
const words = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

/** Every word the user said appears in the window (as a word start, or as initials like "vs" for Visual Studio). */
function wordsHit(qWords, text) {
  const ws = words(text);
  const initials = ws.map((w) => w[0]).join('');
  return qWords.every((q) => ws.some((w) => w.startsWith(q)) || (q.length > 1 && initials.includes(q)));
}

// What people say -> how the app shows up in the window list on some systems.
const ALIASES = { 'vs code': 'code', vscode: 'code', word: 'winword', powerpoint: 'powerpnt', edge: 'msedge', 'file explorer': 'explorer', files: 'explorer', teams: 'ms teams' };

/** Pick the window the user means ("chrome", "the word doc", "my essay", "vs code"). */
function findWindow(windows, name, bestMatch) {
  const raw = String(name || '').trim();
  if (!raw) return null;
  const first = pickWindow(windows, raw, bestMatch);
  if (first) return first;
  const alias = ALIASES[words(raw).filter((w) => !FILLER.has(w)).join(' ')];
  return alias ? pickWindow(windows, alias, bestMatch) : null;
}

function pickWindow(windows, raw, bestMatch) {
  const q = words(raw).filter((w) => !FILLER.has(w));
  const query = q.length ? q.join(' ') : raw;
  const hit =
    bestMatch(query, windows, (w) => w.app, 60) ||
    bestMatch(query, windows, (w) => w.title, 60) ||
    (q.length ? { item: windows.find((w) => wordsHit(q, w.app)) || windows.find((w) => wordsHit(q, `${w.app} ${w.title}`)) } : null) ||
    bestMatch(query, windows, (w) => `${w.app} ${w.title}`, 35);
  return hit && hit.item ? hit.item : null;
}

module.exports = { MediaWatcher, mergeWindows, findWindow, fetchArt, sameTrack, sourceKey, FAST_MS, SLOW_MS };
