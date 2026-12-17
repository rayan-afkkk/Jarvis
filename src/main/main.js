'use strict';
const {
  app, BrowserWindow, Tray, Menu, ipcMain, globalShortcut, screen, session, shell, clipboard,
  desktopCapturer, safeStorage, systemPreferences, Notification, nativeImage, powerMonitor
} = require('electron');
const path = require('path');
const fs = require('fs');

const { JsonStore, DEFAULT_SETTINGS, migrateSettings } = require('./store');
const { Gemini } = require('./gemini');
const { Assistant } = require('./assistant');
const { createTools, addLesson } = require('./tools');
const { Scheduler } = require('./scheduler');
const { NotificationWatcher } = require('./notifications');
const { GhostAgent } = require('./ghost');
const { LiveSession, pickLiveModel } = require('./live');
const pointer = require('./pointer');
const { Updater } = require('./updater');
const { MediaWatcher, mergeWindows, findWindow, sourceKey } = require('./hub');
const { Tts, chunkText, GEMINI_VOICES, STYLE_HINT } = require('./tts');
const weather = require('./weather');
const platform = require('./platform');
const { bestMatch } = require('./util/fuzzy');
const { classifyYesNo, greetingFor } = require('./util/phrases');

const ASSETS = path.join(__dirname, '..', 'assets');
const R = (...p) => path.join(__dirname, '..', 'renderer', ...p);
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';
const NOTCH_W = 660;
const NOTCH_H = 540;

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.platform === 'win32') app.setAppUserModelId('com.rayanafkkk.jarvis');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showCenter());
}

// ---------- State ----------
let settings;
let data;
let gemini;
let assistant;
let tools;
let scheduler;
let ghost;
let tts;
let tray = null;
let listenerWin = null;
let notchWin = null;
let overlayWin = null;
let centerWin = null;
let quitting = false;
let micReady = false;
let voices = [];
let updater = null;
let media = null;
const startedAt = Date.now();

const flow = {
  phase: 'idle', // idle | greet | listening | thinking | speaking | reply | menu | confirm | ghost
  collapseTimer: null,
  notchState: { mode: 'idle' },
  turn: 0,
  listenSeq: 0, // bumps whenever a listen starts or is cancelled, so stale voice turns bow out
  confirmPending: null
};

// ---------- Helpers ----------
function getApiKey() {
  const enc = settings.get('apiKeyEnc');
  if (enc && safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      return '';
    }
  }
  return settings.get('apiKeyPlain') || process.env.GEMINI_API_KEY || '';
}

function setApiKey(key) {
  if (safeStorage.isEncryptionAvailable()) {
    settings.patch({ apiKeyEnc: safeStorage.encryptString(key).toString('base64'), apiKeyPlain: '' });
  } else {
    settings.patch({ apiKeyPlain: key, apiKeyEnc: '' });
  }
}

function send(win, channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function log(text) {
  const list = data.get('activity') || [];
  list.push({ t: Date.now(), text: String(text).slice(0, 300) });
  data.set('activity', list.slice(-200));
  pushCenterState();
}

let centerPushTimer = null;
function pushCenterState() {
  if (!centerWin || centerWin.isDestroyed()) return;
  clearTimeout(centerPushTimer);
  centerPushTimer = setTimeout(() => send(centerWin, 'center:update', centerState()), 150);
}

function notch(state) {
  flow.notchState = state;
  send(notchWin, 'notch:state', state);
}

function clearCollapse() {
  if (flow.collapseTimer) clearTimeout(flow.collapseTimer);
  flow.collapseTimer = null;
}

function collapseLater(ms) {
  clearCollapse();
  flow.collapseTimer = setTimeout(() => goIdle(), ms);
}

function goIdle() {
  clearCollapse();
  if (ghost && ghost.running) return; // ghost owns the notch while running
  flow.phase = 'idle';
  flow.ghostAwaitingTask = false;
  flow.replyTo = null;
  stopHubRefresh();
  setNotchFocusable(false);
  notch({ mode: 'idle' });
  pushLive();
  // Notifications that came in while Jarvis was busy.
  if (notifs.queue.length) setTimeout(() => flow.phase === 'idle' && showNextNotification(), 450);
}

// ---------- Notifications in the notch ----------
const notifs = { queue: [], unread: 0, current: null, hover: false };
let notifier = null;

function startNotifications() {
  if (notifier) notifier.stop();
  notifier = null;
  if (settings.get('notifications.mirror') === false || settings.get('skills.notifications') === false) {
    pushCenterState();
    return;
  }
  // JARVIS_NOTIF_DB points tests at a stand-in notification database.
  notifier = new NotificationWatcher({ log, dbPath: process.env.JARVIS_NOTIF_DB || null });
  notifier.on('notification', onOsNotification);
  notifier.on('status', (st) => {
    if (st.startsWith('unavailable')) log(`Notifications in the notch are off: ${st.replace(/^unavailable: /, '')}`);
    pushCenterState();
  });
  notifier.start();
}

function onOsNotification(n) {
  const muted = (settings.get('notifications.mutedApps') || []).map((x) => String(x).toLowerCase());
  if (muted.includes(n.app.toLowerCase())) return;
  pushCenterState();
  if (settings.get('notifications.dnd')) {
    notifs.unread++;
    pushLive();
    return;
  }
  notifs.queue.push(n);
  showNextNotification();
}

function showNextNotification() {
  if (!notifs.queue.length) return;
  if (ghost.running || !['idle', 'notify'].includes(flow.phase) || notifs.hover) {
    // Busy: hold them and show a dot in the notch; they appear once Jarvis is free.
    notifs.unread = notifs.queue.length;
    pushLive();
    return;
  }
  // A backlog collapses into the newest one plus "+N more".
  const n = notifs.queue.pop();
  const more = notifs.queue.length;
  notifs.queue = [];
  notifs.current = n;
  notifs.unread = 0;
  flow.phase = 'notify';
  clearCollapse();
  notch({ mode: 'notify', app: n.app, title: n.title, body: n.body, icon: n.icon, at: n.at, more });
  pushLive();
  const say = settings.get('notifications.speak') && settings.get('voice.enabled');
  if (say) speak(`${n.app}, from ${n.title}: ${String(n.body).slice(0, 140)}`).then(() => flow.phase === 'notify' && !notifs.hover && collapseLater(2500));
  else collapseLater(7000);
}

function notificationList() {
  return notifier ? notifier.recent : [];
}

/** Small always-on extras in the idle notch: a running timer and unread notifications. */
function pushLive() {
  const soon = scheduler ? scheduler.list().find((r) => r.kind === 'timer' && r.at - Date.now() < 3 * 3600000) : null;
  send(notchWin, 'notch:live', {
    timer: soon ? { at: soon.at, label: soon.text } : null,
    unread: notifs.unread,
    dnd: !!settings.get('notifications.dnd')
  });
}

function toast(text, kind = 'ok', meta = '', ms = 3200) {
  if (ghost && ghost.running && kind !== 'error') return;
  notch({ mode: 'toast', text, kind, meta });
  collapseLater(ms);
}

function setNotchFocusable(on) {
  if (!notchWin || notchWin.isDestroyed()) return;
  if (on && !notchWin.isFocused()) noteActiveWindow(); // the app the user was in before typing to Jarvis
  if (!IS_LINUX) notchWin.setFocusable(on);
  if (on) notchWin.focus();
  else if (notchWin.isFocused()) notchWin.blur();
}

// ---------- Voice I/O via the listener window ----------
let speakResolve = null;
let listenResolve = null;

function listenerCmd(msg) {
  send(listenerWin, 'listener:command', msg);
}

let speakGen = 0;
let ttsWarned = false;

function speak(text, { interruptible = false } = {}) {
  return new Promise((resolve) => {
    text = String(text || '').trim();
    if (!text || !settings.get('voice.enabled') || !listenerWin) return resolve();
    if (speakResolve) speakResolve();
    let safety = 0;
    const done = () => {
      clearTimeout(safety);
      if (speakResolve === done) speakResolve = null;
      if (speakSafety && speakSafety.done === done) speakSafety = null;
      listenerCmd({ type: 'barge', on: false });
      resolve();
    };
    speakResolve = done;
    const gen = ++speakGen;
    // While a reply plays, talking over it interrupts (see the 'barge-in' event).
    listenerCmd({ type: 'barge', on: !!interruptible });
    // Safety net in case the voice engine never reports back: generous until the voice starts,
    // then sized to the reply (re-armed on 'speak-start').
    const arm = (ms) => {
      clearTimeout(safety);
      safety = setTimeout(() => {
        if (speakResolve === done) done();
      }, ms);
    };
    speakSafety = { done, arm, len: text.length };
    arm(12000);
    if (settings.get('voice.provider') === 'gemini' && getApiKey()) speakNatural(text, gen);
    else listenerCmd({ type: 'speak', text });
  });
}
let speakSafety = null;

async function speakNatural(text, gen) {
  const chunks = chunkText(text);
  listenerCmd({ type: 'pcm-begin', gen });
  // Every sentence streams at once; audio is forwarded strictly in sentence order, live for the
  // sentence that is playing and buffered for the ones after it.
  const slots = chunks.map(() => ({ pieces: [], done: false, failed: null }));
  let cur = 0;
  let sentAny = false;
  const flush = () => {
    while (cur < slots.length) {
      const s = slots[cur];
      while (s.pieces.length) {
        const p = s.pieces.shift();
        if (gen !== speakGen) return;
        listenerCmd({ type: 'pcm', gen, data: p.data, rate: p.sampleRate, wav: p.wav, first: !!p.first });
        sentAny = true;
      }
      if (!s.done) return;
      cur++;
    }
  };
  const jobs = chunks.map((c, i) => {
    let first = true;
    return tts
      .stream(c, (p) => {
        slots[i].pieces.push({ ...p, first });
        first = false;
        if (i === cur) flush();
      })
      .then(
        () => {
          slots[i].done = true;
          if (i === cur) flush();
        },
        (e) => {
          slots[i].done = true;
          slots[i].failed = e;
          if (i === cur) flush();
        }
      );
  });
  await Promise.all(jobs);
  if (gen !== speakGen) return;
  flush();
  const failed = slots.find((s) => s.failed);
  if (failed) {
    if (!ttsWarned) {
      ttsWarned = true;
      log(`Natural voice failed (${failed.failed.message}). Using the system voice for now.`);
    }
    if (!sentAny) return listenerCmd({ type: 'speak', text });
  } else ttsWarned = false;
  listenerCmd({ type: 'pcm-end', gen });
}

function stopSpeaking() {
  speakGen++;
  listenerCmd({ type: 'stop-speaking' });
  if (speakResolve) speakResolve();
}

/** Record one spoken command. already: the listener started recording by itself (barge-in). */
function listen(waitSeconds, { chime = false, already = false, afterSpeech = false } = {}) {
  return new Promise((resolve) => {
    if (!micReady) return resolve(null);
    if (listenResolve) listenResolve(null);
    listenResolve = resolve;
    if (!already) listenerCmd({ type: 'record', waitSeconds, chime, afterSpeech });
  });
}

function cancelListen() {
  flow.listenSeq++;
  listenerCmd({ type: 'cancel-record' });
  if (listenResolve) {
    const r = listenResolve;
    listenResolve = null;
    r(null);
  }
}

async function transcribe(wav) {
  const buf = Buffer.from(wav instanceof ArrayBuffer ? new Uint8Array(wav) : wav);
  return gemini.transcribe(settings.get('transcribeModel') || settings.get('chatModel'), buf.toString('base64'));
}

// ---------- Realtime voice (Gemini Live) ----------
// One open session per conversation: the mic streams in, the voice streams back, the user can cut in,
// and tools run in between. Falls back to the record -> think -> speak pipeline when unavailable.
const liveInfo = { model: null, error: '', checking: false, failedAt: 0 };
const live = {
  id: 0, active: false, session: null, buffer: [], bufferBytes: 0,
  heard: '', reply: '', playing: false, playGen: 0, first: false,
  toolsRunning: 0, endAfterTurn: false, lastActivity: 0, lastVoiceAt: 0, awaiting: 0, thinkingShown: false,
  timer: null, notchAt: 0
};
const END_CONVERSATION = {
  name: 'end_conversation',
  description: 'The user is done talking for now (they said bye, that is all, thanks that is it, stop, bas...). Call it after a very short goodbye.',
  parameters: { type: 'object', properties: {} }
};

async function refreshLiveModel() {
  if (!getApiKey() || liveInfo.checking) return;
  const pinned = settings.get('liveModel');
  if (pinned && pinned !== 'auto') {
    liveInfo.model = pinned;
    liveInfo.error = '';
    sendListenerConfig();
    return pushCenterState();
  }
  liveInfo.checking = true;
  try {
    liveInfo.model = pickLiveModel(await gemini.listRawModels());
    liveInfo.error = liveInfo.model ? '' : 'Your API key has no realtime voice model.';
  } catch (e) {
    liveInfo.error = e.message;
  } finally {
    liveInfo.checking = false;
  }
  if (liveInfo.model) log(`Realtime voice ready (${liveInfo.model}).`);
  sendListenerConfig();
  pushCenterState();
}

function liveReady() {
  return (
    settings.get('voice.live') !== false &&
    settings.get('voice.enabled') !== false &&
    !!liveInfo.model &&
    Date.now() - liveInfo.failedAt > 10 * 60 * 1000 &&
    !!getApiKey() &&
    micReady
  );
}

function liveSystemPrompt(extra) {
  const recent = [];
  for (const c of assistant.history.slice(-12)) {
    const t = (c.parts || []).filter((p) => typeof p.text === 'string').map((p) => p.text).join(' ').replace(/^\(spoken\) /, '').trim();
    if (t && !/^\(/.test(t)) recent.push(`${c.role === 'model' ? 'Jarvis' : 'User'}: ${t.slice(0, 300)}`);
  }
  const style = settings.get('voice.style');
  return [
    assistant.systemPrompt(),
    '',
    'This is a live voice conversation: you hear the user directly and answer out loud straight away.',
    '- Sound natural and quick, like talking to a friend. One or two short sentences unless they ask for more.',
    '- If you need a tool, call it right away; you may say a couple of words first ("One sec.").',
    '- If what you heard was not meant for you (background talk, a half word), say nothing.',
    '- When they are done (bye, that is all, thanks that is it, stop, bas), give a two-word goodbye and call end_conversation.',
    style ? `- Voice style: ${style}` : '',
    extra ? `\nRight now: ${extra}` : '',
    recent.length ? `\nEarlier in this conversation:\n${recent.join('\n')}` : ''
  ]
    .filter((l) => l !== '')
    .join('\n');
}

function liveTouch() {
  live.lastActivity = Date.now();
}

function liveNotch(state, throttle = false) {
  if (ghost.running) return;
  const now = Date.now();
  if (throttle && now - live.notchAt < 140) return;
  live.notchAt = now;
  notch(state);
}

function stopLivePlayback() {
  if (!live.playing) return;
  live.playing = false;
  live.playGen = 0;
  speakGen++;
  listenerCmd({ type: 'stop-speaking' });
}

/**
 * Start (or keep) a realtime conversation.
 * preStreaming: the listener is already streaming (it heard "Hey Jarvis" plus a command).
 * greet: a line for the model to open with.
 */
function startLive({ chime = false, prompt = 'Listening…', preStreaming = false, greet = '', context = '' } = {}) {
  if (live.active) {
    if (!live.playing && !ghost.running) {
      flow.phase = 'listening';
      liveNotch({ mode: 'listening', text: prompt });
    }
    return true;
  }
  clearCollapse();
  stopSpeaking();
  const myId = ++live.id;
  Object.assign(live, {
    active: true, session: null, buffer: [], bufferBytes: 0, heard: '', reply: '', playing: false, playGen: 0,
    toolsRunning: 0, endAfterTurn: false, lastActivity: Date.now(), lastVoiceAt: 0, awaiting: 0, thinkingShown: false
  });
  flow.phase = 'listening';
  flow.lastSource = 'voice';
  liveNotch({ mode: 'listening', text: prompt });
  if (!preStreaming) listenerCmd({ type: 'live-start', chime });

  const session = new LiveSession({
    apiKey: getApiKey(),
    model: liveInfo.model,
    system: liveSystemPrompt(context || appContext()),
    tools: [...tools.enabledDeclarations(), END_CONVERSATION],
    voice: settings.get('voice.geminiVoice') || 'Charon'
  });
  const mine = () => myId === live.id;

  session.on('audio', (a) => {
    if (!mine()) return;
    liveTouch();
    if (!live.playing) {
      live.playing = true;
      live.playGen = ++speakGen;
      live.first = true;
      listenerCmd({ type: 'pcm-begin', gen: live.playGen });
      if (!ghost.running) flow.phase = 'reply';
      liveNotch({ mode: 'reply', heard: live.heard.trim(), text: live.reply.trim() || '…' });
    }
    listenerCmd({ type: 'pcm', gen: live.playGen, data: a.data, rate: a.rate, first: live.first });
    live.first = false;
  });
  session.on('output', (t) => {
    if (!mine()) return;
    live.reply += t;
    if (live.playing) liveNotch({ mode: 'reply', heard: live.heard.trim(), text: live.reply.trim() }, true);
  });
  session.on('input', (t) => {
    if (!mine()) return;
    liveTouch();
    live.heard += t;
    live.awaiting = live.awaiting || Date.now();
    if (!live.playing && flow.phase !== 'confirm') liveNotch({ mode: 'listening', text: `“${live.heard.trim()}”` }, true);
  });
  session.on('interrupted', () => {
    if (!mine()) return;
    stopLivePlayback();
    if (live.reply.trim()) log(`Jarvis: ${live.reply.trim()} (cut off)`);
    live.reply = '';
    live.heard = '';
    live.thinkingShown = false;
    if (!ghost.running && flow.phase !== 'confirm') {
      flow.phase = 'listening';
      liveNotch({ mode: 'listening', text: 'Go on…' });
    }
  });
  session.on('tool-call', async (calls) => {
    if (!mine()) return;
    live.toolsRunning++;
    const responses = [];
    for (const c of calls) {
      if (c.name === 'end_conversation') {
        live.endAfterTurn = true;
        responses.push({ id: c.id, name: c.name, response: { ok: true } });
        continue;
      }
      if (!ghost.running) {
        flow.phase = 'thinking';
        liveNotch({ mode: 'thinking', text: toolLabel(c.name, c.args) });
      }
      const result = await tools.run(c.name, c.args);
      responses.push({ id: c.id, name: c.name, response: result });
      // The ghost takes over the screen: finish this turn, then let it work.
      if (c.name === 'start_ghost_task' && result && !result.error) live.endAfterTurn = true;
    }
    live.toolsRunning--;
    if (!mine()) return;
    liveTouch();
    session.sendToolResponse(responses);
  });
  session.on('turn-complete', () => {
    if (!mine()) return;
    liveTouch();
    const heard = live.heard.trim();
    const reply = live.reply.trim();
    if (heard) log(`You: ${heard}`);
    if (reply) log(`Jarvis: ${reply}`);
    if (heard || reply) {
      // Keep the text assistant in the loop, so a typed follow-up knows what was said.
      if (heard) assistant.history.push({ role: 'user', parts: [{ text: `(spoken) ${heard}` }] });
      if (reply) assistant.history.push({ role: 'model', parts: [{ text: reply }] });
      assistant.lastAt = Date.now();
    }
    if (STOP_WORDS.test(heard)) live.endAfterTurn = true;
    live.heard = '';
    live.reply = '';
    live.awaiting = 0;
    live.thinkingShown = false;
    if (live.playing) listenerCmd({ type: 'pcm-end', gen: live.playGen }); // its end arrives as speak-end
    else onLiveTurnDone();
  });
  session.on('go-away', () => {
    if (mine()) live.endAfterTurn = true;
  });
  session.on('close', ({ code, reason }) => {
    if (!mine()) return;
    log(`Realtime voice disconnected${reason ? `: ${reason}` : ` (${code})`}.`);
    endLive();
  });
  session.on('error', (e) => mine() && log(e.message));

  session
    .connect()
    .then(() => {
      if (!mine()) return session.close();
      live.session = session;
      for (const b of live.buffer) session.sendAudio(b);
      live.buffer = [];
      live.bufferBytes = 0;
      if (greet) session.sendText(`(The user just woke you. Open with this greeting, said naturally, then listen: "${greet}")`);
      liveTouch();
    })
    .catch((e) => {
      if (!mine()) return;
      liveInfo.failedAt = Date.now();
      liveInfo.error = e.message;
      log(`${e.message} Using the standard voice for now.`);
      sendListenerConfig();
      setTimeout(() => sendListenerConfig(), 10 * 60 * 1000 + 1000);
      pushCenterState();
      endLive({ idle: false });
      voiceTurn({ prompt, followUp: true });
    });

  clearInterval(live.timer);
  live.timer = setInterval(() => liveTick(myId), 400);
  return true;
}

function onLiveAudio(pcm) {
  if (!live.active) return;
  const b = Buffer.from(pcm instanceof ArrayBuffer ? new Uint8Array(pcm) : pcm);
  if (live.session) return live.session.sendAudio(b);
  // Still connecting: keep up to ~10 s so nothing said in the meantime is lost.
  live.buffer.push(b);
  live.bufferBytes += b.length;
  while (live.bufferBytes > 320000) live.bufferBytes -= live.buffer.shift().length;
}

function onLiveVoice() {
  if (!live.active) return;
  live.lastVoiceAt = Date.now();
  liveTouch();
}

function onLivePlaybackEnd() {
  live.playing = false;
  live.playGen = 0;
  liveTouch();
  onLiveTurnDone();
}

function onLiveTurnDone() {
  if (flow.pendingHub && !ghost.running) {
    endLive({ idle: false });
    return openHub(flow.pendingHub);
  }
  if (live.endAfterTurn) return endLive();
  if (ghost.running || flow.phase === 'confirm') return;
  flow.phase = 'listening';
  liveNotch({ mode: 'listening', text: 'Anything else?' });
}

function liveTick(myId) {
  if (myId !== live.id || !live.active) return;
  if (live.playing || live.toolsRunning || flow.phase === 'confirm') return liveTouch();
  const now = Date.now();
  // They stopped talking and the answer is on its way.
  if (live.awaiting && !live.thinkingShown && now - live.lastVoiceAt > 700 && !ghost.running) {
    live.thinkingShown = true;
    flow.phase = 'thinking';
    liveNotch({ mode: 'thinking', text: live.heard.trim() ? `“${live.heard.trim()}”` : 'Thinking…' });
  }
  if (live.awaiting && now - live.awaiting < 15000) return;
  if (now - live.lastActivity > (settings.get('wake.followUpSeconds') || 8) * 1000) endLive();
}

function endLive({ idle = true } = {}) {
  if (!live.active) return;
  live.active = false;
  live.id++;
  clearInterval(live.timer);
  listenerCmd({ type: 'live-stop' });
  if (live.session) live.session.close();
  live.session = null;
  live.buffer = [];
  stopLivePlayback();
  if (idle && !ghost.running) goIdle();
}

// ---------- Conversation flow ----------
const MULTI_STEP = /\b(and|then|after that|afterwards|also|plus|aur|phir|uske baad|aur phir)\b|[.;]\s+\S/i;

async function voiceTurn({ prompt = 'Listening…', followUp = false, chime, bargedIn = false, afterSpeech = false, already = false } = {}) {
  if (chime === undefined) chime = !followUp && !bargedIn && !already; // hotkey / Talk button: same cue as waking
  if (!getApiKey()) {
    toast('Add your Gemini API key first', 'error');
    showCenter('settings');
    return;
  }
  if (!followUp) noteActiveWindow();
  if (!already && !bargedIn && liveReady()) {
    const replyTo = flow.replyTo;
    flow.replyTo = null;
    startLive({ chime, prompt, context: replyTo ? notificationReplyContext(replyTo) : '' });
    return;
  }
  clearCollapse();
  flow.phase = 'listening';
  if (!bargedIn) stopSpeaking();
  notch({ mode: 'listening', text: bargedIn ? 'Go on…' : prompt });
  const seq = ++flow.listenSeq;
  const rec = await listen(followUp ? settings.get('wake.followUpSeconds') : 8, { chime, already: bargedIn || already, afterSpeech });
  if (seq !== flow.listenSeq || flow.phase !== 'listening') return; // something else took over
  if (!rec) {
    goIdle();
    return;
  }
  const turn = ++flow.turn;
  flow.lastSource = 'voice';
  flow.phase = 'thinking';
  notch({ mode: 'thinking', text: 'Understanding…' });
  const wav64 = Buffer.from(rec.wav instanceof ArrayBuffer ? new Uint8Array(rec.wav) : rec.wav).toString('base64');

  // The transcript runs alongside the main request: it shows what was heard, catches quick commands
  // (stop, ghost) and keeps the history small, but the assistant itself hears the actual audio.
  let heard = null;
  const transcriptP = gemini
    .transcribe(settings.get('transcribeModel') || settings.get('chatModel'), wav64)
    .then((t) => (heard = String(t || '').trim()))
    .catch((e) => {
      log(`Transcription failed: ${e.message}`);
      return (heard = '');
    });

  // Answers to "what should the ghost do?" go straight to the ghost.
  if (flow.ghostAwaitingTask) {
    const t = await transcriptP;
    if (flow.turn !== turn) return;
    if (!t) return toast("Didn't catch that", 'error');
    return runCommand(t, 'voice');
  }

  let routed = false;
  transcriptP.then((t) => {
    if (flow.turn !== turn || !t) return;
    log(`You: ${t}`);
    const quickRoute = STOP_WORDS.test(t) || (settings.get('skills.ghost') !== false && parseGhostCommand(t));
    if (quickRoute && flow.phase === 'thinking') {
      routed = true;
      assistant.cancel();
      runCommand(t, 'voice', { logged: true });
      return;
    }
    assistant.setHeard(assistant.currentTurn, t);
    if (flow.phase === 'thinking') notch({ mode: 'thinking', text: `“${t}”` });
  });

  let res;
  try {
    const replyTo = flow.replyTo;
    flow.replyTo = null;
    res = await assistant.handle('', {
      source: 'voice',
      audio: wav64,
      context: replyTo ? notificationReplyContext(replyTo) : appContext(),
      // Needs the transcript to rule out multi-step requests; it usually lands first, but give it a moment.
      quickOk: async () => {
        if (heard === null) await Promise.race([transcriptP, new Promise((r) => setTimeout(r, 700))]);
        return !!heard && !MULTI_STEP.test(heard);
      }
    });
  } catch (e) {
    if (routed || flow.turn !== turn) return;
    // Couldn't use the audio directly (old model, odd clip): fall back to the transcript.
    const t = await transcriptP;
    if (flow.turn !== turn) return;
    if (!t) {
      log(`Error: ${e.message}`);
      return toast(e.status ? e.message : "Didn't catch that", 'error', '', 5000);
    }
    return runCommand(t, 'voice', { logged: true });
  }
  if (routed || res.cancelled || flow.turn !== turn) return;
  if (heard === null) await Promise.race([transcriptP, new Promise((r) => setTimeout(r, 400))]);
  await deliverReply(res, { heard: heard || '', source: 'voice', turn });
}

function notificationReplyContext(n) {
  return (
    `The user is answering this ${n.app} notification from "${n.title}": "${String(n.body).slice(0, 300)}". ` +
    `If they dictate a reply, use start_ghost_task to open ${n.app}, find the chat with ${n.title} and type their reply ` +
    '(it will ask before sending). If they ask something else, just help.'
  );
}

const STOP_WORDS = /^(stop|cancel|never ?mind|nothing|that'?s all|that'?s it|no thanks|bye|goodbye|bas|kuch nahi|rehne do|shukriya bas)[.!]?$/i;
// "spawn ghost cursor and open notepad" -> straight to the ghost, no chat round trip.
const GHOST_RE = /^(?:(?:hey|ok|okay|yo)[,\s]+)?(?:jarvis[,\s]+)?(?:please\s+)?(?:spawn|summon|launch|start|bring(?:\s+out)?|send(?:\s+out)?|call|use|get)\s+(?:the\s+|a\s+|my\s+)?ghost(?:\s*cursor)?\b[\s,.:;!-]*(?:(?:and|to|then|for|so)\s+)?(.*)$/i;

function parseGhostCommand(text) {
  const m = String(text || '').trim().match(GHOST_RE);
  if (!m) return null;
  return { task: m[1].trim().replace(/^(?:please\s+)/i, '').replace(/[.!?]+$/, '').trim() };
}

function launchGhost(task) {
  const r = startGhost(task);
  if (r.error) {
    toast(r.error, 'error', '', 6000);
    speak(r.error);
    return { error: r.error };
  }
  speak('On it.');
  return { reply: 'On it.' };
}

async function runCommand(text, source, { logged = false } = {}) {
  const turn = ++flow.turn;
  flow.lastSource = source;
  clearCollapse();
  if (source === 'typed' && live.active && live.session) {
    log(`You: ${text}`);
    live.heard = text;
    live.awaiting = Date.now();
    liveTouch();
    live.session.sendText(text);
    return { reply: '' };
  }
  if (source !== 'voice' && flow.phase === 'listening') cancelListen(); // typed while it was listening
  if (!logged) log(`You: ${text}`);
  if (STOP_WORDS.test(text.trim())) {
    flow.ghostAwaitingTask = false;
    stopSpeaking();
    goIdle();
    return { reply: '' };
  }
  if (flow.ghostAwaitingTask) {
    flow.ghostAwaitingTask = false;
    return launchGhost(text.trim());
  }
  const g = settings.get('skills.ghost') !== false ? parseGhostCommand(text) : null;
  if (g) {
    if (g.task) return launchGhost(g.task);
    flow.ghostAwaitingTask = true;
    flow.phase = 'reply';
    notch({ mode: 'reply', heard: source === 'voice' ? text : '', text: 'Ghost is ready. What should it do?' });
    await speak('What should it do?');
    if (!flow.ghostAwaitingTask) return { reply: '' };
    if (source === 'voice') voiceTurn({ prompt: 'Tell the ghost…', followUp: true });
    else collapseLater(30000);
    return { reply: 'What should it do?' };
  }
  flow.phase = 'thinking';
  notch({ mode: 'thinking', text: source === 'voice' ? `“${text}”` : 'Thinking…' });
  let res;
  try {
    res = await assistant.handle(text, { source, context: appContext(), quickOk: () => !MULTI_STEP.test(text) });
  } catch (e) {
    log(`Error: ${e.message}`);
    toast(e.message, 'error', '', 6000);
    return { error: e.message };
  }
  if (res.cancelled || flow.turn !== turn) return { reply: '' };
  return deliverReply(res, { heard: source === 'voice' ? text : '', source, turn });
}

/** Show and say the reply, then (for voice) keep listening for a follow-up. */
async function deliverReply(res, { heard, source, turn }) {
  const reply = res.reply || '';
  if (reply) log(`Jarvis: ${reply}`);

  if (ghost.running) {
    // The ghost owns the notch now; just say the short acknowledgement.
    await speak(reply);
    return { reply };
  }

  flow.phase = 'reply';
  notch({ mode: 'reply', heard, text: reply || 'Done.' });
  await speak(reply, { interruptible: source === 'voice' });
  if (flow.phase !== 'reply' || flow.turn !== turn) return { reply };
  if (flow.pendingHub) {
    openHub(flow.pendingHub);
    return { reply };
  }
  if (source === 'voice' && !ghost.running) {
    // Conversation mode: keep listening for a follow-up straight away, no need to clap again.
    voiceTurn({ prompt: 'Anything else?', followUp: true, afterSpeech: true });
  } else {
    collapseLater(Math.min(14000, 5000 + reply.length * 40));
  }
  return { reply };
}

/** The user started talking while Jarvis was speaking: stop and listen. */
function onBargeIn() {
  if (flow.phase === 'confirm' && flow.confirmPending) {
    // Answering the question before it was fully asked: that recording is the answer.
    speakGen++;
    flow.confirmBargedIn = true;
    if (speakResolve) speakResolve();
    return;
  }
  if (ghost.running || !['reply', 'greet'].includes(flow.phase)) {
    // Not a moment where interrupting makes sense: drop the recording.
    listenerCmd({ type: 'cancel-record' });
    return;
  }
  speakGen++; // stop forwarding audio for the reply that was cut off
  flow.phase = 'listening';
  if (speakResolve) speakResolve();
  voiceTurn({ bargedIn: true, followUp: true });
}

let weatherCache = { at: 0, value: null };
async function quickWeather() {
  if (Date.now() - weatherCache.at < 15 * 60 * 1000) return weatherCache.value;
  try {
    let loc = settings.get('location');
    if (!loc && settings.get('city')) {
      loc = await weather.geocode(settings.get('city'));
      settings.set('location', loc);
    }
    if (!loc) return null;
    const w = await Promise.race([weather.forecast(loc), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 2500))]);
    weatherCache = { at: Date.now(), value: w };
    return w;
  } catch {
    return null;
  }
}

function nextReminderLine() {
  const next = scheduler.list()[0];
  if (!next) return '';
  const d = new Date(next.at);
  const sameDay = d.toDateString() === new Date().toDateString();
  if (!sameDay) return '';
  return `Next up: ${next.text} at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
}

async function briefingText() {
  const w = await quickWeather();
  const now = new Date();
  const parts = [`It's ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} on ${now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}.`];
  if (w) parts.push(`It's ${w.tempC} degrees and ${w.condition} in ${w.place.split(',')[0]}, with a high of ${w.todayHighC}.`);
  const today = scheduler.list().filter((r) => new Date(r.at).toDateString() === now.toDateString());
  if (today.length) parts.push(`You have ${today.length} reminder${today.length > 1 ? 's' : ''} today, starting with ${today[0].text}.`);
  else parts.push('Nothing scheduled for the rest of today.');
  return parts.join(' ');
}

/** "Hey Jarvis" followed by a command in the same breath: the listener is already recording it. */
function onWakeCommand(isLive = false) {
  if (ghost.running || live.active || ['listening', 'thinking', 'confirm'].includes(flow.phase) || !getApiKey()) {
    listenerCmd({ type: isLive ? 'live-stop' : 'cancel-record' });
    if (!getApiKey()) onWake('word');
    return;
  }
  stopSpeaking();
  clearCollapse();
  overlay.clearHighlight();
  noteActiveWindow();
  log('Woke on "Hey Jarvis"');
  if (isLive) {
    if (liveReady()) return startLive({ preStreaming: true, prompt: 'Listening…' });
    listenerCmd({ type: 'live-stop' }); // realtime became unavailable in the meantime
    return onWake('word');
  }
  voiceTurn({ already: true, prompt: 'Listening…' });
}

async function onWake(kind = 'clap') {
  if (kind === 'clap') send(centerWin, 'center:clap', 'double');
  if (ghost.running || live.active || ['listening', 'thinking', 'confirm'].includes(flow.phase)) return;
  if (!getApiKey()) {
    toast(`${kind === 'word' ? 'Heard you' : 'Clap heard'}. Add your Gemini key to start`, 'error', '', 5000);
    showCenter('settings');
    return;
  }
  stopSpeaking();
  clearCollapse();
  overlay.clearHighlight();
  noteActiveWindow();
  log(kind === 'word' ? 'Woke on "Hey Jarvis"' : 'Woke on double clap');
  const now = new Date();
  const title = greetingFor(now, settings.get('userName') || settings.get('userTitle') || '');

  if (liveReady()) {
    const greetLine = nextReminderLine() || '';
    notch({ mode: 'greet', title, sub: `${kind === 'word' ? 'Hey Jarvis' : 'Double clap'} · ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`, temp: '', line: greetLine || 'Go ahead, I\'m listening.' });
    const spoken = settings.get('wake.spokenGreeting') ? [title, greetLine || "What's up?"].join(' ') : '';
    startLive({ chime: !spoken, greet: spoken, prompt: `${title} Go ahead…` });
    quickWeather();
    return;
  }

  if (!settings.get('wake.spokenGreeting')) {
    // Listen straight away: a chime, the greeting in the notch, and you can talk immediately.
    voiceTurn({ prompt: `${title} Go ahead…`, followUp: true, chime: true });
    quickWeather(); // warm the cache for the next greeting / weather question
    return;
  }

  flow.phase = 'greet';
  // Weather is cached after the first lookup; never hold the greeting for more than a moment.
  const w = await Promise.race([quickWeather(), new Promise((r) => setTimeout(() => r(null), 600))]);
  if (flow.phase !== 'greet') return;
  const reminder = nextReminderLine();
  const cond = w ? String(w.condition).toLowerCase() : '';
  const line = [w ? `${cond.charAt(0).toUpperCase()}${cond.slice(1)} in ${w.place.split(',')[0]}.` : '', reminder || "What's up?"].filter(Boolean).join(' ');
  const spoken = [title, w ? `${w.tempC} degrees and ${cond}.` : '', reminder || "What's up?"].filter(Boolean).join(' ');
  notch({
    mode: 'greet',
    title,
    sub: `${kind === 'word' ? 'Hey Jarvis' : 'Double clap'} · ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`,
    temp: w ? `${w.tempC}°` : '',
    line
  });
  await speak(spoken, { interruptible: true });
  if (flow.phase === 'greet') voiceTurn({ prompt: 'Listening…', followUp: true, afterSpeech: true });
}

// ---------- Confirmations (buttons or voice) ----------
function confirm(question) {
  return new Promise((resolve) => {
    const prevPhase = flow.phase;
    const prevNotch = flow.notchState;
    clearCollapse();
    flow.phase = 'confirm';
    notch({ mode: 'confirm', question });
    log(`Asked: ${question}`);
    let settled = false;
    const finish = (yes, how) => {
      if (settled) return;
      settled = true;
      flow.confirmPending = null;
      clearTimeout(timer);
      cancelListen();
      log(`Answer: ${yes ? 'yes' : 'no'} (${how})`);
      flow.phase = prevPhase === 'confirm' ? 'idle' : prevPhase;
      if (ghost.running) notch(prevNotch.mode === 'ghost' ? prevNotch : { mode: 'ghost', note: 'Continuing' });
      else notch({ mode: 'thinking', text: yes ? 'On it…' : 'Cancelled' });
      resolve(yes);
    };
    flow.confirmPending = finish;
    const timer = setTimeout(() => finish(false, 'timeout'), 45000);
    // Voice answer in parallel with the buttons. You can answer while it's still asking.
    (async () => {
      flow.confirmBargedIn = false;
      await speak(question, { interruptible: true });
      let first = true;
      while (!settled) {
        const already = first && flow.confirmBargedIn;
        const rec = await listen(15, { already, afterSpeech: first && !already });
        first = false;
        if (settled) return;
        if (!rec) {
          if (flow.phase !== 'confirm') return; // something else took the mic over
          continue; // nothing said yet: keep waiting for the buttons or a spoken answer
        }
        notch({ mode: 'confirm', question, note: 'Got it…' });
        const verdict = await judgeAnswer(rec.wav, question);
        if (settled) return;
        if (verdict.answer !== null) return finish(verdict.answer, `voice: "${verdict.heard}"`);
        notch({ mode: 'confirm', question, note: 'Say yes or no' });
      }
    })();
  });
}

/** Yes or no from a spoken answer: Gemini hears it directly; the transcript + word list is the backup. */
async function judgeAnswer(wav, question) {
  const b64 = Buffer.from(wav instanceof ArrayBuffer ? new Uint8Array(wav) : wav).toString('base64');
  const model = settings.get('transcribeModel') || settings.get('chatModel');
  try {
    const r = await gemini.answerYesNo(model, b64, question);
    if (r.answer !== null) return r;
    const local = classifyYesNo(r.heard);
    if (local !== null) return { answer: local, heard: r.heard };
    return r;
  } catch (e) {
    log(`Couldn't judge the answer (${e.message}); trying the transcript.`);
    try {
      const t = await transcribe(wav);
      return { answer: classifyYesNo(t), heard: t };
    } catch {
      return { answer: null, heard: '' };
    }
  }
}

// ---------- Routines ----------
async function runRoutine(name, { fromModel = false } = {}) {
  const routines = settings.get('routines') || [];
  const match = routines.find((r) => r.id === name) || (bestMatch(name, routines, (r) => r.name) || {}).item;
  if (!match) return { error: `No routine called "${name}". Available: ${routines.map((r) => r.name).join(', ') || 'none'}` };
  log(`Routine: ${match.name}`);
  const results = [];
  const said = [];
  for (const step of match.steps || []) {
    if (step.tool === 'say') {
      if (fromModel) said.push(step.args.text);
      else await speak(step.args.text);
      continue;
    }
    if (step.tool === 'briefing') {
      const b = await briefingText();
      if (fromModel) said.push(b);
      else await speak(b);
      continue;
    }
    results.push({ step: step.tool, result: await tools.run(step.tool, step.args || {}) });
  }
  if (!fromModel) toast(`${match.name} done`, 'ok', `${(match.steps || []).length} steps`);
  return { ran: match.name, results, sayToUser: said.join(' ') || undefined };
}

// ---------- Over-the-air updates ----------
const jarvisBusy = () => flow.phase !== 'idle' || live.active || (ghost && ghost.running) || overlay.highlighting || !!speakResolve;

/** Show an update note in the notch once Jarvis isn't in the middle of something. */
function announceUpdate(text, meta, tries = 0) {
  if (jarvisBusy()) {
    if (tries < 20) setTimeout(() => announceUpdate(text, meta, tries + 1), 30000);
    return;
  }
  toast(text, 'ok', meta, 6000);
}

function startUpdater() {
  updater = new Updater({
    app,
    log,
    enabled: () => settings.get('autoUpdate') !== false,
    // Restart into a downloaded update only while Jarvis is idle and the user has been away for 10+ minutes.
    canRestart: () => settings.get('autoUpdate') !== false && !jarvisBusy() && powerMonitor.getSystemIdleTime() >= 600,
    openExternal: (u) => shell.openExternal(u),
    beforeRestart: () => {
      quitting = true;
      stopSpeaking();
    }
  });
  updater.on('state', () => pushCenterState());
  updater.on('ready', (v) => {
    announceUpdate(`Update ${v} is ready`, 'Installs when you step away, or say “update yourself”');
    if (rebuildTray) rebuildTray();
  });
  updater.on('available', (v) => announceUpdate(`Jarvis ${v} is out`, 'Say “update yourself” to download it'));
  updater.start();
}

/** Voice/typed "update yourself": install a ready update, or check for one. */
async function updateJarvis() {
  if (!updater) return { error: 'Updates are not set up yet.' };
  let st = updater.status();
  if (st.mode === 'dev') return { note: 'This is a development copy, so it updates from the source code, not over the air.' };
  if (st.mode === 'none') return { note: 'This install can\'t update itself. Download the newest version from the Releases page.' };
  if (st.status !== 'ready' && st.status !== 'downloading') st = await updater.check();
  if (st.mode === 'notify' && st.status === 'available') {
    updater.install();
    return { newVersion: st.version, current: st.current, note: 'Opened the download for the new version. The user installs it like the first time.' };
  }
  if (st.status === 'ready') {
    setTimeout(() => updater.install(false), 3500); // let the reply finish first
    return { restarting: true, newVersion: st.version, note: 'Jarvis restarts into the new version in a few seconds.' };
  }
  if (st.status === 'downloading') return { downloading: true, newVersion: st.version, percent: st.percent, note: 'It installs when the download finishes and the user is away, or when they ask again.' };
  if (st.status === 'error') return { error: `Could not check for updates: ${st.error}` };
  return { upToDate: true, version: st.current };
}

// ---------- Ghost ----------
function ensureOverlay() {
  const d = screen.getPrimaryDisplay();
  if (!overlayWin || overlayWin.isDestroyed()) {
    overlayWin = new BrowserWindow({
      ...d.bounds,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      alwaysOnTop: true,
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true }
    });
    overlayWin.setAlwaysOnTop(true, 'screen-saver');
    overlayWin.setIgnoreMouseEvents(true);
    // Not content-protected: the ghost shows up in screen recordings and shares. Its own screenshots see it too,
    // and its prompt says to ignore its pointer.
    if (IS_MAC) overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    overlayWin.loadFile(R('overlay', 'index.html'));
  } else {
    overlayWin.setBounds(d.bounds);
  }
  return { win: overlayWin, bounds: d.bounds };
}

const overlay = {
  show() {
    const { win, bounds } = ensureOverlay();
    const c = screen.getCursorScreenPoint();
    const go = () => {
      win.showInactive();
      send(win, 'overlay:cmd', { type: 'show', accent: settings.get('accent'), x: c.x - bounds.x, y: c.y - bounds.y });
    };
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go);
    else go();
    this.pos = c;
  },
  hide() {
    if (overlayWin && !overlayWin.isDestroyed()) {
      send(overlayWin, 'overlay:cmd', { type: 'hide' });
      setTimeout(() => overlayWin && !overlayWin.isDestroyed() && overlayWin.hide(), 450);
    }
  },
  async moveTo(x, y) {
    const b = overlayWin.getBounds();
    const from = this.pos || { x, y };
    // Quick glide: ~110 ms for short hops, at most ~300 ms across the screen. Act as it lands, not after.
    const ms = Math.round(Math.max(110, Math.min(300, 90 + Math.hypot(x - from.x, y - from.y) * 0.16)));
    send(overlayWin, 'overlay:cmd', { type: 'move', x: x - b.x, y: y - b.y, ms });
    this.pos = { x, y };
    await new Promise((r) => setTimeout(r, Math.round(ms * 0.75)));
  },
  think(on) {
    if (overlayWin && !overlayWin.isDestroyed()) send(overlayWin, 'overlay:cmd', { type: 'think', on: !!on });
  },
  /** While the ghost takes a screenshot its label steps aside so it doesn't hide anything. */
  look(on) {
    if (overlayWin && !overlayWin.isDestroyed()) send(overlayWin, 'overlay:cmd', { type: 'look', on: !!on });
  },
  pulse(x, y) {
    const b = overlayWin.getBounds();
    send(overlayWin, 'overlay:cmd', { type: 'pulse', x: x - b.x, y: y - b.y });
  },
  setLabel(text) {
    send(overlayWin, 'overlay:cmd', { type: 'label', text });
  },
  /** Draw numbered highlight boxes with short explanations; they fade out on their own after `ms`. */
  highlight(targets, ms = 16000) {
    const { win } = ensureOverlay();
    clearTimeout(this.hlTimer);
    const go = () => {
      win.showInactive();
      send(win, 'overlay:cmd', { type: 'highlight', accent: settings.get('accent'), targets, ms });
    };
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go);
    else go();
    this.highlighting = true;
    this.hlTimer = setTimeout(() => this.clearHighlight(), ms + 100);
  },
  clearHighlight() {
    clearTimeout(this.hlTimer);
    if (!this.highlighting) return;
    this.highlighting = false;
    if (!overlayWin || overlayWin.isDestroyed()) return;
    send(overlayWin, 'overlay:cmd', { type: 'unhighlight' });
    setTimeout(() => {
      if (overlayWin && !overlayWin.isDestroyed() && !this.highlighting && !(ghost && ghost.running)) overlayWin.hide();
    }, 450);
  }
};

async function captureScreen(maxWidth = 1280) {
  const d = screen.getPrimaryDisplay();
  const physW = Math.round(d.size.width * d.scaleFactor);
  const physH = Math.round(d.size.height * d.scaleFactor);
  const targetW = Math.min(maxWidth, physW);
  const targetH = Math.round((physH / physW) * targetW);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: targetW, height: targetH } });
  const src = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
  if (!src) throw new Error('Could not capture the screen.');
  return { jpegBase64: src.thumbnail.toJPEG(70).toString('base64'), bounds: d.bounds, scaleFactor: d.scaleFactor };
}

// ---------- What the user is looking at ----------
let lastWin = null; // the last window of another app the user was in: { app, title, at }
const isOwnWindow = (w) => !w || w.pid === process.pid || /^(jarvis|electron)$/i.test(w.app);
const TERMINAL_RE = /\b(terminal|powershell|pwsh|cmd|command prompt|conhost|windowsterminal|wt|iterm2?|konsole|alacritty|kitty|wezterm|xterm|tilix|warp|hyper)\b/i;

/** Remember the window the user is in (ignores Jarvis's own windows). */
async function noteActiveWindow() {
  const w = await platform.activeWindow();
  if (w && !isOwnWindow(w)) lastWin = { ...w, at: Date.now() };
  return lastWin;
}

/** A short note for the model about the app in front of the user. */
function appContext() {
  if (!lastWin || Date.now() - lastWin.at > 10 * 60 * 1000 || !(lastWin.app || lastWin.title)) return '';
  const t = String(lastWin.title || '').slice(0, 120);
  return `The user is in ${lastWin.app || 'an app'}${t ? ` ("${t}")` : ''}.`;
}

/** Give focus back to the user's app if the notch has it (copy/paste must reach their window). */
async function unfocusJarvis() {
  if (notchWin && !notchWin.isDestroyed() && notchWin.isFocused()) {
    setNotchFocusable(false);
    if (IS_MAC) app.hide();
    await new Promise((r) => setTimeout(r, 220));
  }
}

function saveClipboard() {
  const img = clipboard.readImage();
  return { text: clipboard.readText(), html: clipboard.readHTML(), image: img && !img.isEmpty() ? img : null };
}

function restoreClipboard(c) {
  const out = {};
  if (c.text) out.text = c.text;
  if (c.html) out.html = c.html;
  if (c.image) out.image = c.image;
  if (Object.keys(out).length) clipboard.write(out);
  else clipboard.clear();
}

async function readSelection() {
  await unfocusJarvis();
  const w = (await noteActiveWindow()) || {};
  if (TERMINAL_RE.test(`${w.app} ${w.title}`)) {
    return { error: 'Can\'t grab a selection from a terminal (Ctrl+C would stop what is running). Copy it yourself and ask me to read the clipboard.' };
  }
  const saved = saveClipboard();
  const marker = `jarvis-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  clipboard.writeText(marker);
  let text = null;
  try {
    await platform.input.keys('cmd+c');
    for (let i = 0; i < 16 && text === null; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const t = clipboard.readText();
      if (t !== marker) text = t;
    }
  } finally {
    restoreClipboard(saved);
  }
  if (!text || !text.trim()) return { selected: '', note: 'Nothing is selected. Ask the user to highlight the text, or use look_at_screen.', app: w.app };
  return { selected: text.length > 8000 ? `${text.slice(0, 8000)}…` : text, app: w.app, window: w.title };
}

async function writeIntoApp(text) {
  await unfocusJarvis();
  const w = (await noteActiveWindow()) || {};
  if (TERMINAL_RE.test(`${w.app} ${w.title}`)) {
    clipboard.writeText(text);
    return { written: false, copied: true, note: "That's a terminal, so I didn't paste into it. It's on the clipboard." };
  }
  const saved = saveClipboard();
  clipboard.writeText(text);
  await platform.input.keys('cmd+v');
  // Let the app read the clipboard before putting the user's own content back.
  await new Promise((r) => setTimeout(r, 450));
  restoreClipboard(saved);
  log(`Wrote into ${w.app || 'the app'}: ${text.slice(0, 60)}${text.length > 60 ? '…' : ''}`);
  return { written: true, app: w.app };
}

async function lookAtScreen(question) {
  const [shot, w] = await Promise.all([captureScreen(1920), noteActiveWindow()]);
  const where = w && (w.app || w.title) ? `The user is in ${w.app || 'an app'}${w.title ? ` ("${w.title}")` : ''}.\n` : '';
  const res = await gemini.generate({
    model: settings.get('chatModel'),
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: 'image/jpeg', data: shot.jpegBase64 } },
          {
            text:
              `${where}This is a screenshot of the user's screen. ${question}\n\n` +
              'Answer in plain text for another assistant that cannot see the screen. Quote exactly any text that matters ' +
              '(a message, email, error, question, code), up to about 300 words. Ignore the small Jarvis pill at the top centre.'
          }
        ]
      }
    ],
    thinkingLevel: 'low'
  });
  return { app: w ? w.app : undefined, window: w ? w.title : undefined, answer: res.text || 'Could not make it out.' };
}

/** "Where is X?" — find it on screen, highlight it with the overlay and explain it. */
async function pointOut(question) {
  if (ghost && ghost.running) return { error: 'The ghost cursor is using the screen right now. Ask again when it is done.' };
  overlay.clearHighlight();
  await new Promise((r) => setTimeout(r, overlayWin && overlayWin.isVisible() ? 160 : 0));
  const [shot, w] = await Promise.all([captureScreen(1920), noteActiveWindow()]);
  let elements = [];
  try {
    const raw = await Promise.race([platform.uiElements({ max: 120 }), new Promise((r) => setTimeout(() => r(null), 1400))]);
    elements = pointer.elementsOnGrid(raw, shot);
  } catch {}
  const where = w && (w.app || w.title) ? `The user is in ${w.app || 'an app'}${w.title ? ` ("${w.title}")` : ''}.\n` : '';
  const res = await gemini.generate({
    model: settings.get('chatModel'),
    contents: [
      {
        role: 'user',
        parts: [{ inlineData: { mimeType: 'image/jpeg', data: shot.jpegBase64 } }, { text: pointer.buildPrompt(question, { where, elements }) }]
      }
    ],
    responseMimeType: 'application/json',
    thinkingLevel: 'low',
    timeoutMs: 30000
  });
  const r = pointer.parseReply(res.text);
  const rects = pointer.toOverlayRects(r.targets, shot, elements);
  if (rects.length) {
    overlay.highlight(rects);
    log(`Pointed out: ${rects.map((t) => t.label || `#${t.n}`).join(', ')}`);
  }
  return {
    found: rects.length > 0,
    highlighted: rects.map((t) => ({ number: t.n, label: t.label, explain: t.explain })),
    answer: r.answer || (rects.length ? '' : 'I could not find it on the screen.'),
    note: rects.length
      ? 'These are now highlighted on the screen with numbered glowing boxes. Tell the user where to look and how it works, briefly.'
      : 'Nothing was highlighted. Tell the user where it usually is or how to get there.',
    app: w ? w.app : undefined
  };
}

/** Clickable elements of the active window, mapped onto the screenshot's 0-1000 grid (Windows only). */
/** A tiny raw frame of the main screen; the ghost compares two of these to tell when the screen has settled. */
async function peekScreen() {
  const d = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 192, height: Math.round((192 * d.size.height) / d.size.width) } });
  const src = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
  return src ? src.thumbnail.toBitmap() : null;
}

async function ghostElements() {
  const r = await platform.uiElements();
  if (!r) return null;
  const d = screen.getPrimaryDisplay();
  const b = d.bounds;
  const sf = d.scaleFactor || 1;
  const items = [];
  for (const e of r.items || []) {
    const cx = (e.l + e.w / 2) / sf;
    const cy = (e.t + e.h / 2) / sf;
    if (cx < b.x || cy < b.y || cx > b.x + b.width || cy > b.y + b.height) continue;
    items.push({
      id: items.length + 1,
      idx: Number.isInteger(e.i) ? e.i : undefined, // lets the ghost press it through UI Automation
      type: e.type,
      name: e.name,
      x: Math.round(((cx - b.x) / b.width) * 1000),
      y: Math.round(((cy - b.y) / b.height) * 1000),
      sx: Math.round(cx),
      sy: Math.round(cy)
    });
  }
  return { title: r.title, items };
}

function startGhost(task) {
  if (ghost.running) return { error: 'The ghost cursor is already busy with another task.' };
  flow.turn++; // cancels any pending follow-up listening
  overlay.clearHighlight();
  if (IS_MAC) {
    if (!systemPreferences.isTrustedAccessibilityClient(true)) {
      return { error: 'macOS needs Accessibility permission for Jarvis (System Settings › Privacy & Security › Accessibility). I opened the prompt.' };
    }
    if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
      shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    }
  }
  // Asked by voice: when the ghost is done, report back and keep the conversation going.
  const fromVoice = flow.lastSource === 'voice';
  flow.phase = 'ghost';
  log(`Ghost started: ${task}`);
  globalShortcut.register('Escape', () => ghost.stop('Stopped. You pressed Escape.'));
  clearCollapse();
  ghost
    .run(task)
    .then(async (r) => {
      globalShortcut.unregister('Escape');
      log(`Ghost ${r.success ? 'finished' : 'stopped'}: ${r.summary}`);
      if (['listening', 'confirm'].includes(flow.phase)) return; // the user already moved on
      const turn = ++flow.turn;
      flow.phase = 'reply';
      clearCollapse();
      notch({ mode: 'reply', heard: '', text: r.summary });
      await speak(r.summary, { interruptible: fromVoice });
      if (flow.turn !== turn || flow.phase !== 'reply' || ghost.running) return;
      if (fromVoice) voiceTurn({ prompt: 'Anything else?', followUp: true, afterSpeech: true });
      else collapseLater(8000);
    })
    .catch((e) => {
      globalShortcut.unregister('Escape');
      log(`Ghost error: ${e.message}`);
      toast(e.message, 'error', '', 5000);
      if (fromVoice && !['listening', 'confirm'].includes(flow.phase)) voiceTurn({ prompt: 'Anything else?', followUp: true });
    });
  return { started: true, note: 'The ghost cursor is now doing the task on screen. Tell the user in a few words that you are on it.' };
}

// ---------- Notch hub: music and window switching ----------
const hub = { tab: 'home', windows: [], winTimer: null, refreshing: null };

const hubOpen = () => flow.phase === 'hub';
const musicOn = () => settings.get('notchMusic') !== false;

function startMedia() {
  media = new MediaWatcher({ read: () => platform.nowPlaying(), isFast: hubOpen });
  media.on('change', (m) => send(notchWin, 'notch:media', musicOn() ? m : null));
  applyMusicSetting();
}

function applyMusicSetting() {
  if (!media) return;
  if (musicOn()) media.start();
  else {
    media.stop();
    send(notchWin, 'notch:media', null);
  }
}

/** Jarvis's own windows never show up in the switcher. */
function ownWindows() {
  const wins = [notchWin, overlayWin, listenerWin].filter((w) => w && !w.isDestroyed());
  return {
    ownIds: wins.map((w) => {
      try {
        return sourceKey(w.getMediaSourceId());
      } catch {
        return '';
      }
    }).filter(Boolean),
    ownTitles: wins.map((w) => w.getTitle()).filter(Boolean)
  };
}

async function refreshWindows({ thumbs = true } = {}) {
  if (hub.refreshing) return hub.refreshing;
  hub.refreshing = (async () => {
    try {
      const [list, sources] = await Promise.all([
        platform.listWindows(),
        thumbs
          ? desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 360, height: 225 }, fetchWindowIcons: true }).catch(() => [])
          : []
      ]);
      const src = sources.map((s) => ({
        id: s.id,
        name: s.name,
        thumbnail: s.thumbnail && !s.thumbnail.isEmpty() ? `data:image/jpeg;base64,${s.thumbnail.toJPEG(68).toString('base64')}` : null,
        appIcon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.resize({ width: 32, height: 32 }).toDataURL() : null
      }));
      // No window tool on this Linux box: fall back to what the capturer can see.
      const base = list.length ? list : src.map((s) => ({ id: sourceKey(s.id), title: s.name, app: '', pid: 0 })).filter((w) => w.id);
      hub.windows = mergeWindows(base, src, ownWindows()).slice(0, 30);
    } catch (e) {
      log(`Couldn't list windows: ${e.message}`);
    }
    send(notchWin, 'notch:windows', hub.windows);
    return hub.windows;
  })();
  try {
    return await hub.refreshing;
  } finally {
    hub.refreshing = null;
  }
}

function stopHubRefresh() {
  clearInterval(hub.winTimer);
  hub.winTimer = null;
}

/** Open the big notch: player, windows, and the ask box one tap away. */
function openHub(tab = 'home') {
  if (ghost && ghost.running) return false;
  clearCollapse();
  stopSpeaking();
  if (live.active) endLive({ idle: false });
  if (flow.phase === 'listening') cancelListen();
  overlay.clearHighlight();
  flow.pendingHub = null;
  flow.phase = 'hub';
  hub.tab = ['home', 'music', 'windows'].includes(tab) ? tab : 'home';
  setNotchFocusable(true);
  notch({ mode: 'hub', tab: hub.tab, music: musicOn() });
  send(notchWin, 'notch:media', musicOn() && media ? media.current : null);
  if (media && musicOn()) media.poke(60);
  send(notchWin, 'notch:windows', hub.windows);
  refreshWindows();
  stopHubRefresh();
  hub.winTimer = setInterval(() => (hubOpen() ? hub.tab !== 'music' && refreshWindows() : stopHubRefresh()), 5000);
  Promise.resolve(platform.system.getVolume())
    .then((v) => Number.isFinite(Number(v)) && v !== null && send(notchWin, 'notch:volume', Number(v)))
    .catch(() => {});
  return true;
}

async function mediaCmd(action, value) {
  try {
    await platform.mediaCommand(action, value, media && media.current);
  } catch (e) {
    toast(`Couldn't ${action} the music`, 'error');
    log(`Media ${action} failed: ${e.message}`);
  }
  if (media) media.poke(350);
}

async function windowAct(id, action) {
  const w = hub.windows.find((x) => x.id === String(id));
  if (!w) return { error: 'That window is gone.' };
  if (action === 'focus' && hubOpen()) goIdle(); // let go of focus first so the window can take it
  try {
    await platform.windowAction(w, action);
  } catch (e) {
    toast(`Couldn't ${action} ${w.app || 'that window'}`, 'error');
    return { error: e.message };
  }
  if (action !== 'focus' && hubOpen()) setTimeout(() => refreshWindows(), 450);
  return { ok: true };
}

/** Voice: "switch to chrome", "minimize spotify", "show my windows". */
async function switchWindow(name, action = 'focus') {
  action = ['focus', 'minimize', 'close'].includes(action) ? action : 'focus';
  const list = await refreshWindows({ thumbs: false });
  if (!String(name || '').trim()) {
    flow.pendingHub = 'windows'; // opens once the reply is said
    return { shown: true, windows: list.slice(0, 12).map((w) => `${w.app ? `${w.app}: ` : ''}${w.title}`), note: 'The window switcher opens in the notch after you reply. Keep the reply very short.' };
  }
  const w = findWindow(list, name, bestMatch);
  if (!w) return { error: `No open window matches "${name}".`, windows: list.slice(0, 12).map((x) => `${x.app ? `${x.app}: ` : ''}${x.title}`) };
  const r = await windowAct(w.id, action);
  return r.error ? r : { done: action, window: w.title, app: w.app };
}

async function nowPlayingInfo() {
  const fresh = media && media.current && Date.now() - media.current.at < 6000 ? media.current : await platform.nowPlaying();
  if (!fresh) return { playing: false, note: 'Nothing is playing right now.' };
  const t = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  return {
    app: fresh.app,
    title: fresh.title,
    artist: fresh.artist,
    album: fresh.album,
    playing: fresh.playing,
    position: fresh.duration ? `${t(fresh.position)} of ${t(fresh.duration)}` : undefined
  };
}

// ---------- Windows ----------
function placeNotch() {
  if (!notchWin) return;
  const d = screen.getPrimaryDisplay();
  notchWin.setBounds({ x: Math.round(d.bounds.x + (d.bounds.width - NOTCH_W) / 2), y: d.bounds.y, width: NOTCH_W, height: NOTCH_H });
}

function createNotch() {
  notchWin = new BrowserWindow({
    width: NOTCH_W,
    height: NOTCH_H,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: IS_LINUX,
    show: false,
    alwaysOnTop: true,
    enableLargerThanScreen: true,
    type: IS_MAC ? 'panel' : undefined,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true }
  });
  notchWin.setAlwaysOnTop(true, 'screen-saver');
  if (IS_MAC) notchWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (!IS_LINUX) notchWin.setIgnoreMouseEvents(true, { forward: true });
  placeNotch();
  notchWin.loadFile(R('notch', 'index.html'));
  notchWin.once('ready-to-show', () => notchWin.showInactive());
  notchWin.on('blur', () => {
    if (flow.phase === 'menu' || flow.phase === 'hub') goIdle();
  });
}

function createListener() {
  listenerWin = new BrowserWindow({
    show: false,
    width: 300,
    height: 200,
    skipTaskbar: true,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  listenerWin.loadFile(R('listener', 'index.html'));
  listenerWin.webContents.on('did-finish-load', () => sendListenerConfig());
  listenerWin.webContents.on('render-process-gone', () => {
    micReady = false;
    setTimeout(() => !quitting && listenerWin.reload(), 1500);
  });
}

let wakeStatus = 'loading';
ipcMain.handle('listener:wake-assets', () => {
  const dir = path.join(__dirname, '..', 'renderer');
  try {
    const read = (...p) => fs.readFileSync(path.join(dir, ...p));
    return {
      mel: read('wakeword', 'melspectrogram.onnx'),
      emb: read('wakeword', 'embedding_model.onnx'),
      kw: read('wakeword', 'hey_jarvis_v0.1.onnx'),
      wasm: read('vendor', 'ort', 'ort-wasm-simd-threaded.wasm')
    };
  } catch {
    return null;
  }
});

function sendListenerConfig() {
  listenerCmd({
    type: 'config',
    config: {
      clap: !!settings.get('wake.clap'),
      sensitivity: settings.get('wake.clapSensitivity'),
      word: settings.get('wake.word') !== false,
      wordSensitivity: settings.get('wake.wordSensitivity'),
      followUpSeconds: settings.get('wake.followUpSeconds'),
      bargeIn: settings.get('wake.bargeIn') !== false,
      live: liveReady(),
      voice: settings.get('voice')
    }
  });
}

function showCenter(tab) {
  if (!centerWin || centerWin.isDestroyed()) {
    centerWin = new BrowserWindow({
      width: 1180,
      height: 820,
      minWidth: 760,
      minHeight: 560,
      show: false,
      title: 'Jarvis',
      backgroundColor: '#0B0B0C',
      autoHideMenuBar: true,
      icon: path.join(ASSETS, 'icon.png'),
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true }
    });
    centerWin.loadFile(R('center', 'index.html'));
    centerWin.once('ready-to-show', () => {
      centerWin.show();
      if (tab) send(centerWin, 'center:goto', tab);
    });
    centerWin.on('close', (e) => {
      if (!quitting) {
        e.preventDefault();
        centerWin.hide();
        listenerCmd({ type: 'meter', on: false });
      }
    });
    centerWin.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    if (IS_MAC) Promise.resolve(app.dock.show()).catch(() => {});
  } else {
    centerWin.show();
    centerWin.focus();
    if (tab) send(centerWin, 'center:goto', tab);
  }
}

function createTray() {
  const file = IS_MAC ? 'trayTemplate.png' : 'tray.png';
  let img = nativeImage.createFromPath(path.join(ASSETS, file));
  if (img.isEmpty()) img = nativeImage.createFromPath(path.join(ASSETS, 'icon.png')).resize({ width: 18, height: 18 });
  if (IS_MAC) img.setTemplateImage(true);
  tray = new Tray(img);
  tray.setToolTip('Jarvis');
  const rebuild = () =>
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Talk to Jarvis', click: () => voiceTurn() },
        { label: 'Open Command Center', click: () => showCenter() },
        { type: 'separator' },
        {
          label: 'Wake on “Hey Jarvis”',
          type: 'checkbox',
          checked: settings.get('wake.word') !== false,
          click: (item) => {
            settings.set('wake.word', item.checked);
            sendListenerConfig();
            pushCenterState();
            send(notchWin, 'notch:config', notchConfig());
          }
        },
        {
          label: 'Wake on double clap',
          type: 'checkbox',
          checked: !!settings.get('wake.clap'),
          click: (item) => {
            settings.set('wake.clap', item.checked);
            sendListenerConfig();
            pushCenterState();
            send(notchWin, 'notch:config', notchConfig());
          }
        },
        { type: 'separator' },
        ...(updater && updater.state.status === 'ready' ? [{ label: `Restart to update (${updater.state.version})`, click: () => updater.install(false) }] : []),
        { label: 'Shut down Jarvis', click: () => app.quit() }
      ])
    );
  rebuild();
  tray.on('click', () => (IS_MAC ? tray.popUpContextMenu() : showCenter()));
  return rebuild;
}
let rebuildTray = () => {};

// ---------- Settings side effects ----------
function registerHotkey() {
  globalShortcut.unregisterAll();
  if (ghost && ghost.running) globalShortcut.register('Escape', () => ghost.stop('Stopped. You pressed Escape.'));
  const hubKey = settings.get('hubHotkey');
  if (hubKey) {
    try {
      const ok = globalShortcut.register(hubKey, () => (hubOpen() ? goIdle() : openHub('windows')));
      if (!ok) log(`Hotkey ${hubKey} is taken by another app`);
    } catch (e) {
      log(`Invalid hotkey "${hubKey}": ${e.message}`);
    }
  }
  if (!settings.get('wake.hotkeyEnabled')) return;
  const accel = settings.get('wake.hotkey') || DEFAULT_SETTINGS.wake.hotkey;
  try {
    const ok = globalShortcut.register(accel, () => {
      if (live.active) endLive();
      else if (flow.phase === 'listening') cancelListen();
      else voiceTurn();
    });
    if (!ok) log(`Hotkey ${accel} is taken by another app`);
  } catch (e) {
    log(`Invalid hotkey "${accel}": ${e.message}`);
  }
}

function applyLoginItem() {
  if (IS_LINUX || !app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: !!settings.get('startAtLogin'), openAsHidden: true });
}

function notchConfig() {
  const pref = settings.get('notchStyle');
  return {
    accent: settings.get('accent'),
    micOn: micReady && (settings.get('wake.word') !== false || !!settings.get('wake.clap')),
    style: pref === 'notch' || pref === 'island' ? pref : IS_MAC ? 'notch' : 'island'
  };
}

function applySettings() {
  registerHotkey();
  applyLoginItem();
  sendListenerConfig();
  send(notchWin, 'notch:config', notchConfig());
  applyMusicSetting();
  rebuildTray();
  const wantNotifs = settings.get('notifications.mirror') !== false && settings.get('skills.notifications') !== false;
  if (wantNotifs !== !!notifier) startNotifications();
  if (settings.get('voice.live') === false && live.active) endLive();
  const lm = settings.get('liveModel') || 'auto';
  if (lm !== applySettings.liveModel) {
    applySettings.liveModel = lm;
    liveInfo.failedAt = 0;
    refreshLiveModel();
  }
  pushLive();
  pushCenterState();
}

function centerState() {
  const s = JSON.parse(JSON.stringify(settings.get()));
  delete s.apiKeyEnc;
  delete s.apiKeyPlain;
  const key = getApiKey();
  return {
    settings: s,
    hasKey: !!key,
    keyHint: key ? `…${key.slice(-4)}` : '',
    memories: data.get('memories') || [],
    reminders: scheduler.list(),
    activity: data.get('activity') || [],
    voices,
    geminiVoices: GEMINI_VOICES,
    defaultStyle: STYLE_HINT,
    ttsModel: tts.model || '',
    wakeStatus,
    liveStatus: !getApiKey()
      ? ''
      : liveInfo.model
        ? Date.now() - liveInfo.failedAt < 10 * 60 * 1000
          ? `Not working right now (${liveInfo.error}). Using the standard voice for a bit.`
          : `On · ${liveInfo.model}`
        : liveInfo.checking
          ? 'Checking…'
          : liveInfo.error || 'Checking…',
    notificationStatus: notifier ? notifier.status : 'off',
    notifications: notificationList().slice(0, 12).map(({ app, title, body, at }) => ({ app, title, body, at })),
    lessons: data.get('ghostLessons') || [],
    uptimeMs: Date.now() - startedAt,
    version: app.getVersion(),
    update: updater ? updater.status() : null,
    platform: process.platform,
    platformName: { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform]
  };
}

// ---------- IPC ----------
function wireIpc() {
  ipcMain.on('listener:event', (_e, ev) => {
    switch (ev.type) {
      case 'audio-ready':
        micReady = true;
        sendListenerConfig();
        send(notchWin, 'notch:config', notchConfig());
        break;
      case 'error':
        micReady = micReady && !/Microphone/.test(ev.message);
        log(ev.message);
        toast(ev.message, 'error', '', 6000);
        break;
      case 'clap':
        send(centerWin, 'center:clap', 'single');
        break;
      case 'double-clap':
        onWake('clap');
        break;
      case 'wake-word':
        onWake('word');
        break;
      case 'wake-command':
        onWakeCommand(!!ev.live);
        break;
      case 'live-audio':
        onLiveAudio(ev.pcm);
        break;
      case 'live-voice':
        onLiveVoice();
        break;
      case 'wake-heard':
        send(centerWin, 'center:clap', 'word');
        break;
      case 'wake-status':
        wakeStatus = ev.ok ? 'ready' : `unavailable: ${ev.message}`;
        if (!ev.ok) log(`“Hey Jarvis” is unavailable (${ev.message}). Double clap or the hotkey still work.`);
        pushCenterState();
        break;
      case 'barge-in':
        onBargeIn();
        break;
      case 'level':
        send(centerWin, 'center:level', ev.rms);
        break;
      case 'speech-start':
        if (flow.phase === 'listening') notch({ mode: 'listening', text: 'Go on…' });
        break;
      case 'speech-level':
        send(notchWin, 'notch:level', ev.rms);
        break;
      case 'recording-done':
        if (listenResolve) {
          const r = listenResolve;
          listenResolve = null;
          r({ wav: ev.wav });
        }
        break;
      case 'no-speech':
      case 'recording-cancelled':
        if (listenResolve) {
          const r = listenResolve;
          listenResolve = null;
          r(null);
        }
        break;
      case 'speak-start':
        // ~14 characters a second, plus slack; slower speaking rates get more.
        if (speakSafety) speakSafety.arm(3000 + (speakSafety.len * 85) / Math.max(0.5, settings.get('voice.rate') || 1));
        break;
      case 'speak-end':
        if (live.playing && ev.gen === live.playGen) {
          onLivePlaybackEnd();
          break;
        }
        if (ev.gen !== undefined && ev.gen !== speakGen) break; // the end of a voice we already moved past
        if (speakResolve) {
          const r = speakResolve;
          speakResolve = null;
          r();
        }
        break;
      case 'voices':
        voices = ev.voices || [];
        pushCenterState();
        break;
    }
  });

  ipcMain.on('notch:ready', () => {
    send(notchWin, 'notch:config', notchConfig());
    pushLive();
  });
  ipcMain.on('notch:interactive', (_e, on) => {
    if (!IS_LINUX && notchWin) notchWin.setIgnoreMouseEvents(!on, { forward: true });
  });
  ipcMain.on('notch:rect', (_e, r) => {
    if (IS_LINUX && notchWin) {
      const w = Math.min(NOTCH_W, Math.ceil(r.w));
      notchWin.setShape([{ x: Math.round((NOTCH_W - w) / 2), y: 0, width: w, height: Math.min(NOTCH_H, Math.ceil(r.h)) }]);
    }
  });
  ipcMain.on('notch:action', (_e, a) => {
    switch (a.type) {
      case 'open-menu':
        if (ghost.running) return;
        clearCollapse();
        stopSpeaking();
        if (flow.phase === 'listening') cancelListen();
        flow.phase = 'menu';
        setNotchFocusable(true);
        notch({ mode: 'menu' });
        break;
      case 'open-hub':
        openHub(a.tab);
        break;
      case 'hub-tab':
        hub.tab = ['home', 'music', 'windows'].includes(a.tab) ? a.tab : 'home';
        if (hub.tab !== 'music') refreshWindows();
        break;
      case 'media-cmd':
        mediaCmd(String(a.action || 'toggle'), a.value);
        break;
      case 'set-volume':
        platform.system.setVolume(Number(a.value) || 0).catch(() => {});
        break;
      case 'window-act':
        windowAct(a.id, String(a.action || 'focus'));
        break;
      case 'open-player': {
        const name = (media && media.current && media.current.app) || 'Spotify';
        goIdle();
        platform.openApp(name).catch(() => toast(`Couldn't open ${name}`, 'error'));
        break;
      }
      case 'dismiss':
        if (flow.phase === 'confirm' && flow.confirmPending) return flow.confirmPending(false, 'dismissed');
        overlay.clearHighlight();
        if (live.active) return endLive();
        stopSpeaking();
        cancelListen();
        if (ghost.running) return;
        goIdle();
        break;
      case 'talk':
        setNotchFocusable(false);
        voiceTurn();
        break;
      case 'open-center':
        goIdle();
        showCenter();
        break;
      case 'submit-text':
        setNotchFocusable(false);
        runCommand(String(a.text || ''), 'typed');
        break;
      case 'confirm-yes':
        if (flow.confirmPending) flow.confirmPending(true, 'button');
        break;
      case 'confirm-no':
        if (flow.confirmPending) flow.confirmPending(false, 'button');
        break;
      case 'stop-ghost':
        ghost.stop('Stopped. You pressed stop.');
        break;
      case 'hover':
        notifs.hover = !!a.on;
        if (['notify', 'notifylist'].includes(flow.phase)) {
          if (a.on) clearCollapse();
          else collapseLater(3500);
        }
        break;
      case 'notify-read': {
        const n = notifs.current;
        if (!n) break;
        clearCollapse();
        speak(`${n.app}, from ${n.title}. ${n.body}`).then(() => ['notify', 'notifylist'].includes(flow.phase) && !notifs.hover && collapseLater(3000));
        break;
      }
      case 'notify-reply': {
        const n = notifs.current;
        if (!n) break;
        flow.replyTo = n;
        voiceTurn({ prompt: `Reply to ${n.title}…`, chime: true });
        flow.replyTo = n; // voiceTurn may reset state while starting; keep the context for this turn
        break;
      }
      case 'notify-open': {
        const n = notifs.current;
        goIdle();
        if (n) platform.openApp(n.app).catch(() => toast(`Couldn't open ${n.app}`, 'error'));
        break;
      }
      case 'notify-more':
        clearCollapse();
        flow.phase = 'notifylist';
        notifs.unread = 0;
        notch({ mode: 'notifylist', items: notificationList().slice(0, 6).map(({ app, title, body, at, icon }) => ({ app, title, body, at, icon })) });
        pushLive();
        break;
      case 'snooze': {
        const r = flow.notchState;
        if (r && r.mode === 'reminder') {
          scheduler.add({ at: Date.now() + 5 * 60000, text: r.text, kind: 'reminder' });
          log(`Snoozed: ${r.text}`);
        }
        goIdle();
        break;
      }
    }
  });

  ipcMain.handle('center:get-state', () => centerState());
  ipcMain.handle('center:save-settings', (_e, partial) => {
    const clean = { ...partial };
    delete clean.apiKeyEnc;
    delete clean.apiKeyPlain;
    settings.patch(clean);
    applySettings();
    return centerState();
  });
  ipcMain.handle('center:set-api-key', async (_e, key) => {
    const k = String(key || '').trim();
    const test = new Gemini(() => k);
    try {
      const models = await test.listModels();
      setApiKey(k);
      applySettings();
      liveInfo.failedAt = 0;
      refreshLiveModel();
      log('Gemini API key saved');
      return { ok: true, models, state: centerState() };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('center:list-models', async () => {
    try {
      return { models: await gemini.listModels() };
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('center:ask', async (_e, text) => runCommand(String(text || ''), 'typed'));
  ipcMain.on('center:talk', () => voiceTurn());
  ipcMain.handle('center:run-routine', (_e, id) => runRoutine(id));
  ipcMain.handle('center:memory-add', (_e, text) => {
    tools.impl.remember({ fact: text });
    return centerState();
  });
  ipcMain.handle('center:memory-delete', (_e, id) => {
    data.set('memories', (data.get('memories') || []).filter((m) => m.id !== id));
    return centerState();
  });
  ipcMain.handle('center:lesson-add', (_e, text) => {
    addLesson(data, text, 'user');
    return centerState();
  });
  ipcMain.handle('center:lesson-delete', (_e, id) => {
    data.set('ghostLessons', (data.get('ghostLessons') || []).filter((l) => l.id !== id));
    return centerState();
  });
  ipcMain.handle('center:reminder-cancel', (_e, id) => {
    scheduler.cancel({ id });
    return centerState();
  });
  ipcMain.on('center:test-voice', () => {
    stopSpeaking();
    speak("Hey. This is how I'll sound. Say the word and I'll get things done.");
  });
  ipcMain.on('center:meter', (_e, on) => listenerCmd({ type: 'meter', on: !!on }));
  ipcMain.on('center:quit', () => app.quit());
  ipcMain.handle('center:update-check', async () => {
    if (updater) await updater.check();
    return centerState();
  });
  ipcMain.handle('center:update-install', () => {
    if (updater) updater.install(false);
    return centerState();
  });
}

// ---------- Startup ----------
app.whenReady().then(async () => {
  if (IS_MAC && app.dock) app.dock.hide();
  const userData = app.getPath('userData');
  settings = new JsonStore(path.join(userData, 'settings.json'), DEFAULT_SETTINGS);
  migrateSettings(settings);
  data = new JsonStore(path.join(userData, 'data.json'), { memories: [], reminders: [], activity: [] });

  gemini = new Gemini(getApiKey);
  tts = new Tts(gemini, settings);
  scheduler = new Scheduler(data, async (r, lateMs) => {
    log(`${r.kind === 'timer' ? 'Timer' : 'Reminder'}: ${r.text}`);
    if (Notification.isSupported()) new Notification({ title: r.kind === 'timer' ? 'Timer done' : 'Reminder', body: r.text, silent: true }).show();
    if (ghost.running) return speak(`Reminder: ${r.text}`);
    clearCollapse();
    flow.phase = 'reply';
    notch({ mode: 'reminder', kind: r.kind, text: r.text });
    await speak(`${r.kind === 'timer' ? "Time's up" : 'Reminder'}${lateMs > 120000 ? ', a bit late' : ''}: ${r.text}`);
    collapseLater(20000);
  });

  tools = createTools({
    settings,
    data,
    platform,
    confirm,
    getPath: (name) => app.getPath(name),
    openExternal: (u) => shell.openExternal(u),
    openPath: (p) => shell.openPath(p),
    clipboard,
    battery: () =>
      listenerWin.webContents.executeJavaScript('navigator.getBattery ? navigator.getBattery().then(b => ({ percent: Math.round(b.level * 100), charging: b.charging })) : null'),
    screenshot: async () => {
      const shot = await captureScreen();
      const dir = app.getPath('pictures');
      const file = path.join(dir, `Jarvis screenshot ${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`);
      fs.writeFileSync(file, Buffer.from(shot.jpegBase64, 'base64'));
      return file;
    },
    scheduler,
    runRoutine: (name) => runRoutine(name, { fromModel: true }),
    startGhost: (task) => startGhost(task),
    lookAtScreen: (q) => lookAtScreen(q),
    pointOut: (q) => pointOut(q),
    readSelection: () => readSelection(),
    writeText: (t) => writeIntoApp(t),
    recentNotifications: () => notificationList(),
    updateJarvis: () => updateJarvis(),
    switchWindow: (name, action) => switchWindow(name, action),
    nowPlaying: () => nowPlayingInfo(),
    mediaCommand: async (action, value) => {
      await platform.mediaCommand(action, value, media && media.current);
      if (media) media.poke(350);
    },
    notificationStatus: () => (notifier ? (notifier.status === 'watching' ? 'Nothing new yet.' : notifier.status) : 'Notifications in the notch are turned off.'),
    onSettingsChanged: () => {
      pushLive();
      pushCenterState();
    }
  });

  assistant = new Assistant({
    gemini,
    settings,
    data,
    tools,
    scheduler,
    onStatus: (s) => {
      if (s.type === 'tool' && !ghost.running) notch({ mode: 'thinking', text: toolLabel(s.name, s.args) });
    }
  });

  ghost = new GhostAgent({
    gemini,
    settings,
    platform,
    capture: captureScreen,
    overlay,
    confirm,
    openExternal: (u) => shell.openExternal(u),
    peek: peekScreen,
    elements: ghostElements,
    lessons: () => data.get('ghostLessons') || [],
    learn: (tip) => {
      const t = addLesson(data, tip, 'auto');
      if (t) {
        log(`Ghost learned: ${t}`);
        pushCenterState();
      }
    },
    onStatus: (s) => {
      if (s.phase === 'start' || s.phase === 'thinking' || s.phase === 'acting') {
        if (flow.phase !== 'confirm') notch({ mode: 'ghost', step: s.step, max: s.max, note: s.note });
      }
      if (s.phase === 'acting') log(`Ghost: ${s.note}`);
    }
  });

  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');
  if (IS_MAC) await systemPreferences.askForMediaAccess('microphone').catch(() => false);

  wireIpc();
  createListener();
  createNotch();
  // Build the ghost overlay now (hidden) so spawning the ghost is instant.
  setTimeout(() => ensureOverlay(), 1500);
  setTimeout(() => !notifier && startNotifications(), 2000);
  applySettings.liveModel = settings.get('liveModel') || 'auto';
  setTimeout(() => refreshLiveModel(), 1200);
  setInterval(() => pushLive(), 4000);
  // Warm the slow first-time lookups so the first command is as quick as the rest.
  setTimeout(() => {
    platform.listApps().catch(() => {});
    if (getApiKey()) tts.resolveModel().catch(() => {});
  }, 2500);
  rebuildTray = createTray();
  applySettings();
  scheduler.start();
  startUpdater();
  startMedia();
  screen.on('display-metrics-changed', placeNotch);
  screen.on('display-added', placeNotch);
  screen.on('display-removed', placeNotch);

  if (!settings.get('firstRunDone') || !getApiKey()) {
    showCenter(getApiKey() ? 'home' : 'settings');
    settings.set('firstRunDone', true);
  }
  log('Jarvis started');
  setTimeout(() => toast(settings.get('wake.word') !== false ? 'Jarvis is alive · say “Hey Jarvis”' : 'Jarvis is alive · clap twice', 'ok', '', 3500), 1200);
});

function toolLabel(name, args = {}) {
  const map = {
    open_app: `Opening ${args.name || 'app'}`,
    close_app: `Closing ${args.name || 'app'}`,
    open_url: 'Opening website',
    web_search: `Searching “${args.query || ''}”`,
    play_youtube: `Finding ${args.query || 'video'}`,
    media_control: `Music: ${args.action || ''}`,
    volume: 'Adjusting volume',
    get_weather: 'Checking weather',
    set_timer: 'Setting timer',
    set_reminder: 'Setting reminder',
    remember: 'Remembering',
    forget: 'Forgetting',
    run_routine: `Running ${args.name || 'routine'}`,
    start_ghost_task: 'Spawning ghost cursor',
    find_files: 'Searching files',
    system_status: 'Checking system',
    take_screenshot: 'Taking screenshot',
    look_at_screen: 'Looking at your screen',
    point_out: 'Finding it on your screen',
    get_selected_text: 'Reading your selection',
    write_text: 'Writing it in',
    recent_notifications: 'Checking notifications',
    update_jarvis: 'Checking for updates',
    switch_window: args.name ? `Switching to ${args.name}` : 'Showing your windows',
    now_playing: 'Checking the music'
  };
  return map[name] || 'Working…';
}

app.on('before-quit', () => {
  quitting = true;
});
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (scheduler) scheduler.stop();
  platform.stopAll();
});
// Always alive: closing windows never quits the app.
app.on('window-all-closed', (e) => e.preventDefault());
