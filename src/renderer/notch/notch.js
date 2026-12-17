(() => {
  'use strict';
  const api = window.jarvis;
  const $ = (id) => document.getElementById(id);
  const notch = $('notch');
  const layers = {};
  document.querySelectorAll('[data-layer]').forEach((el) => (layers[el.dataset.layer] = el));

  // Compact sizes [width, height]; cards measure their own height.
  const COMPACT = {
    idle: [150, 30],
    'idle-hover': [162, 34],
    'idle-live': [196, 30],
    'idle-live-hover': [206, 34],
    listening: [248, 36],
    thinking: [248, 36],
    ghost: [340, 38],
    toast: [280, 36],
    music: [300, 34],
    'music-hover': [400, 46]
  };
  const CARD_W = { greet: 420, reply: 420, confirm: 420, reminder: 380, menu: 440, notify: 400, notifylist: 420, hub: 620 };
  const CARD_MAX_H = { hub: 490 };
  const CARD_R = 26;

  let mode = 'idle';
  let hovering = false;
  let interactive = null;
  let style = 'island'; // 'island' floats below the top edge; 'notch' hangs from it
  let lastRect = { w: 164, h: 30 };

  // ---------- Clock ----------
  function tickClock() {
    const d = new Date();
    const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    $('clock').textContent = t;
    $('hubClock').textContent = t;
    if ($('liveTimer').hidden) $('mClock').textContent = t; // a running timer shows there instead
  }
  tickClock();
  setInterval(tickClock, 10000);

  // ---------- Bars ----------
  const bars = $('bars');
  const barVals = new Array(9).fill(0.1);
  for (let i = 0; i < 9; i++) bars.appendChild(document.createElement('i'));
  const listenOrb = $('listenOrb');
  function pushLevel(v) {
    barVals.shift();
    barVals.push(Math.max(0.12, Math.min(1, v)));
    [...bars.children].forEach((b, i) => {
      // Center-weighted so it looks like a voice, not a meter.
      const w = 1 - Math.abs(i - 4) / 6;
      b.style.height = `${Math.round(3 + barVals[i] * 15 * w)}px`;
    });
    listenOrb.style.transform = `scale(${(1 + Math.min(1, v) * 0.45).toFixed(3)})`;
  }
  let idleWave = null;
  function startIdleWave() {
    stopIdleWave();
    let t = 0;
    idleWave = setInterval(() => pushLevel(0.15 + 0.12 * Math.abs(Math.sin((t += 0.5)))), 90);
  }
  function stopIdleWave() {
    if (idleWave) clearInterval(idleWave);
    idleWave = null;
  }

  // ---------- Sizing ----------
  function applySize(w, h, r, expanded) {
    const shrinking = w * h < lastRect.w * lastRect.h;
    notch.classList.toggle('collapsing', shrinking);
    notch.style.width = `${w}px`;
    notch.style.height = `${h}px`;
    notch.style.borderRadius = style === 'notch' ? `0 0 ${r}px ${r}px` : `${r}px`;
    notch.classList.toggle('expanded', !!expanded);
    // Tell main where the notch is so clicks outside it pass through (needed on Linux).
    const top = style === 'notch' ? 0 : 8;
    const grow = { w: Math.max(w, lastRect.w), h: top + Math.max(h, lastRect.h) };
    api.send('notch:rect', grow);
    setTimeout(() => api.send('notch:rect', { w, h: top + h }), 600);
    lastRect = { w, h };
  }

  function show(newMode) {
    mode = newMode;
    const layerName = newMode === 'idle' && musicVisible() ? 'music' : newMode;
    notch.dataset.mode = layerName;
    for (const [name, el] of Object.entries(layers)) el.classList.toggle('active', name === layerName);
    if (CARD_W[newMode]) {
      const el = layers[newMode];
      const w = CARD_W[newMode];
      el.style.setProperty('--card-w', `${w}px`);
      const h = Math.min(CARD_MAX_H[newMode] || 330, Math.ceil(el.offsetHeight));
      applySize(w, h, CARD_R, true);
    } else {
      const liveOn = newMode === 'idle' && (live.timer || live.dnd);
      const key =
        layerName === 'music' ? (hovering ? 'music-hover' : 'music') : newMode === 'idle' ? `idle${liveOn ? '-live' : ''}${hovering ? '-hover' : ''}` : newMode;
      const [w, h] = COMPACT[key] || COMPACT.idle;
      applySize(w, h, style === 'notch' ? Math.round(h * 0.42) : h / 2, false);
    }
    if (newMode === 'listening') startIdleWave();
    else stopIdleWave();
    if (newMode === 'menu') setTimeout(() => $('askInput').focus(), 250);
  }

  /** Re-measure the open card (tab switch, list change) without replaying its entrance. */
  function resize() {
    if (!CARD_W[mode]) return;
    const el = layers[mode];
    applySize(CARD_W[mode], Math.min(CARD_MAX_H[mode] || 330, Math.ceil(el.offsetHeight)), CARD_R, true);
  }

  // ---------- Live extras in the idle pill ----------
  const live = { timer: null, unread: 0, dnd: false };
  function fmtLeft(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
  }
  function renderLive() {
    const t = live.timer && live.timer.at > Date.now() ? live.timer : null;
    $('liveTimer').hidden = !t;
    if (t) $('liveTimerText').textContent = fmtLeft(t.at - Date.now());
    $('dndIcon').hidden = !live.dnd || !!t;
    $('unreadDot').hidden = !live.unread;
    $('mUnread').hidden = !live.unread;
    $('mClock').textContent = t ? fmtLeft(t.at - Date.now()) : $('clock').textContent;
  }
  setInterval(() => {
    if (live.timer) {
      const was = !$('liveTimer').hidden;
      renderLive();
      if (was && $('liveTimer').hidden && mode === 'idle') show('idle');
    }
  }, 1000);
  api.on('notch:live', (l) => {
    const before = !!(live.timer || live.dnd);
    Object.assign(live, l || {});
    renderLive();
    if (mode === 'idle' && before !== !!(live.timer || live.dnd)) show('idle');
  });

  // ---------- Notification helpers ----------
  const TILE_COLORS = ['#25D366', '#5865F2', '#E4405F', '#0A84FF', '#FF9F0A', '#BF5AF2', '#30B0C7', '#FF453A', '#64D2FF', '#FFD60A'];
  function tile(el, app, icon) {
    el.textContent = '';
    el.style.backgroundImage = '';
    if (icon && /^data:image\//.test(icon)) {
      el.style.backgroundImage = `url("${icon}")`;
      el.style.backgroundColor = 'transparent';
      return;
    }
    let h = 0;
    for (const ch of String(app || '?')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    el.style.backgroundColor = /whatsapp/i.test(app) ? '#25D366' : /teams/i.test(app) ? '#5B5FC7' : /outlook|mail/i.test(app) ? '#0A84FF' : /slack/i.test(app) ? '#4A154B' : /discord/i.test(app) ? '#5865F2' : TILE_COLORS[h % TILE_COLORS.length];
    el.textContent = String(app || '?').trim().charAt(0).toUpperCase();
  }
  function ago(at) {
    const m = Math.round((Date.now() - (at || Date.now())) / 60000);
    return m < 1 ? 'now' : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
  }

  // ---------- States from main ----------
  const CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"></path></svg>';
  const CROSS = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"></path></svg>';

  api.on('notch:state', (s) => {
    switch (s.mode) {
      case 'idle':
        show('idle');
        break;
      case 'listening':
        $('listenText').textContent = (s.text || 'Listening').replace(/…$/, '');
        show('listening');
        break;
      case 'thinking':
        $('thinkText').textContent = (s.text || 'Thinking').replace(/…$/, '');
        show('thinking');
        break;
      case 'ghost': {
        $('ghostStep').textContent = s.step ? `Step ${s.step}` : '';
        $('ghostNote').textContent = s.note || 'Ghost';
        $('ghostBar').style.width = `${s.step && s.max ? Math.min(100, Math.round((s.step / Math.min(s.max, s.step + 4)) * 100)) : 8}%`;
        if (mode !== 'ghost') show('ghost');
        break;
      }
      case 'toast': {
        const icon = $('toastIcon');
        icon.className = `toast-icon ${s.kind === 'error' ? 'err' : 'ok'}`;
        icon.innerHTML = s.kind === 'error' ? CROSS : CHECK;
        $('toastText').textContent = s.text || '';
        $('toastMeta').textContent = s.meta || '';
        show('toast');
        break;
      }
      case 'greet':
        $('greetTitle').textContent = s.title || 'Hello.';
        $('greetSub').textContent = s.sub || '';
        $('greetTemp').textContent = s.temp || '';
        $('greetLine').textContent = s.line || '';
        show('greet');
        break;
      case 'reply':
        $('replyHeard').textContent = s.heard ? `“${s.heard}”` : '';
        $('replyText').textContent = s.text || '';
        show('reply');
        break;
      case 'confirm':
        $('confirmText').textContent = s.question || 'Continue?';
        $('confirmNote').textContent = s.note || 'Or just say yes or no';
        show('confirm');
        break;
      case 'notify': {
        tile($('nIcon'), s.app, s.icon);
        $('nApp').textContent = s.app || 'Notification';
        $('nTime').textContent = ago(s.at);
        $('nTitle').textContent = s.title || s.app || '';
        $('nBody').textContent = s.body || '';
        $('nBody').hidden = !s.body;
        $('nMore').hidden = !s.more;
        $('nMore').textContent = `+${s.more}`;
        const bar = $('nTtl');
        bar.classList.remove('run');
        void bar.offsetWidth; // restart the countdown line
        bar.classList.add('run');
        show('notify');
        break;
      }
      case 'notifylist': {
        const list = $('nList');
        list.textContent = '';
        for (const n of s.items || []) {
          const row = document.createElement('div');
          row.className = 'nrow';
          const t = document.createElement('span');
          t.className = 'app-tile sm';
          tile(t, n.app, n.icon);
          const col = document.createElement('div');
          col.className = 'col';
          const head = document.createElement('span');
          head.className = 'meta';
          head.textContent = `${n.app} · ${ago(n.at)}`;
          const title = document.createElement('span');
          title.className = 't ellipsis';
          title.textContent = n.title || n.app;
          const body = document.createElement('span');
          body.className = 'b ellipsis';
          body.textContent = n.body || '';
          col.append(head, title, body);
          row.append(t, col);
          list.appendChild(row);
        }
        if (!list.children.length) {
          const e = document.createElement('div');
          e.className = 'nempty';
          e.textContent = 'Nothing yet.';
          list.appendChild(e);
        }
        show('notifylist');
        break;
      }
      case 'reminder':
        $('remKind').textContent = s.kind === 'timer' ? 'Timer done' : 'Reminder';
        $('remText').textContent = s.text || '';
        show('reminder');
        break;
      case 'menu':
        show('menu');
        break;
      case 'hub':
        musicEnabled = s.music !== false;
        openHub(s.tab || 'home');
        break;
    }
  });

  api.on('notch:level', (v) => {
    if (mode === 'listening') {
      stopIdleWave();
      pushLevel(v);
    }
  });

  api.on('notch:config', (c) => {
    if (c.accent) document.documentElement.style.setProperty('--accent', c.accent);
    if (c.style && c.style !== style) {
      style = c.style;
      document.body.classList.toggle('island', style !== 'notch');
      document.body.classList.toggle('notch-style', style === 'notch');
      show(mode);
    }
    notch.classList.toggle('mic-off', c.micOn === false);
  });

  // ---------- Mouse pass-through ----------
  function setInteractive(on) {
    if (interactive === on) return;
    interactive = on;
    api.send('notch:interactive', on);
  }
  document.addEventListener('mousemove', (e) => {
    const r = notch.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    setInteractive(inside);
    if (inside !== hovering) {
      hovering = inside;
      notch.classList.toggle('hover', inside);
      if (mode === 'idle') show('idle');
      if (mode === 'notify' || mode === 'notifylist') api.send('notch:action', { type: 'hover', on: inside });
    }
  });
  document.addEventListener('mouseleave', () => {
    setInteractive(false);
    if (hovering) {
      hovering = false;
      notch.classList.remove('hover');
      if (mode === 'idle') show('idle');
      if (mode === 'notify' || mode === 'notifylist') api.send('notch:action', { type: 'hover', on: false });
    }
  });

  // ---------- Actions ----------
  const act = (type, extra = {}) => api.send('notch:action', { type, ...extra });

  $('hit').addEventListener('click', () => act(mode === 'idle' ? 'open-hub' : 'open-menu'));
  $('hit').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    act('open-menu');
  });
  layers.music.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    act('open-hub');
  });
  layers.music.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    act('open-menu');
  });
  $('ghostStop').addEventListener('click', () => act('stop-ghost'));
  document.querySelectorAll('[data-action]').forEach((b) =>
    b.addEventListener('click', () => {
      const a = b.dataset.action;
      if (a === 'ghost-prompt') {
        const input = $('askInput');
        input.value = 'Spawn ghost cursor and ';
        input.focus();
        return;
      }
      act(a);
    })
  );
  $('askForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('askInput').value.trim();
    if (!text) return;
    $('askInput').value = '';
    act('submit-text', { text });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (mode === 'hub' && hubTab === 'windows' && $('winSearch').value) {
        $('winSearch').value = '';
        renderWindows();
        return;
      }
      act('dismiss');
      return;
    }
    if (mode === 'hub') hubKey(e);
  });

  // ---------- Music ----------
  let media = null; // { app, title, artist, album, playing, position, duration, shuffle, repeat, canSeek, art }
  let mediaAt = 0;
  let pausedAt = 0;
  let musicEnabled = true;
  const PAUSED_KEEP_MS = 3 * 60 * 1000;

  function musicVisible() {
    if (!musicEnabled || !media || !(media.title || media.artist)) return false;
    return media.playing || Date.now() - pausedAt < PAUSED_KEEP_MS;
  }
  const isImg = (u) => typeof u === 'string' && /^data:image\/(png|jpe?g|webp|gif|bmp);base64,/i.test(u);
  function setArt(el, art) {
    el.style.backgroundImage = isImg(art) ? `url("${art}")` : '';
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
  }
  function position() {
    if (!media) return 0;
    const p = media.position + (media.playing ? (Date.now() - mediaAt) / 1000 : 0);
    return media.duration ? Math.min(media.duration, p) : p;
  }
  function renderProgress() {
    if (!media) return;
    const p = position();
    const pct = media.duration ? `${Math.min(100, (p / media.duration) * 100).toFixed(2)}%` : '0%';
    $('hProg').firstElementChild.style.width = pct;
    $('bProg').firstElementChild.style.width = pct;
    $('hPos').textContent = $('bPos').textContent = fmtTime(p);
    $('hDur').textContent = $('bDur').textContent = media.duration ? fmtTime(media.duration) : '–:––';
    $('bProg').setAttribute('aria-valuenow', String(Math.round(p)));
    $('bProg').setAttribute('aria-valuemax', String(Math.round(media.duration || 0)));
  }
  function renderMedia() {
    const has = !!(media && (media.title || media.artist));
    const playing = has && media.playing;
    notch.classList.toggle('playing', playing);
    layers.music.classList.toggle('paused', has && !playing);
    if (has) {
      setArt($('mArt'), media.art);
      $('mTitle').textContent = media.title || media.artist;
      $('mArtist').textContent = media.title ? media.artist : '';
      setArt($('hArt'), media.art);
      setArt($('bArt'), media.art);
      $('hTitle').textContent = $('bTitle').textContent = media.title || 'Unknown';
      $('hArtist').textContent = media.artist || '';
      $('bArtist').textContent = [media.artist, media.album].filter(Boolean).join(' · ');
      const src = `${playing ? 'Playing' : 'Paused'} on ${media.app || 'this computer'}`;
      $('hSrc').textContent = $('bSrc').textContent = src;
      const sh = $('bShuffle');
      sh.hidden = media.shuffle === null || media.shuffle === undefined;
      sh.classList.toggle('on', !!media.shuffle);
      const rp = $('bRepeat');
      rp.hidden = media.repeat === null || media.repeat === undefined;
      rp.classList.toggle('on', media.repeat === 'all' || media.repeat === 'track');
      rp.classList.toggle('track', media.repeat === 'track');
      $('bProg').classList.toggle('seek', media.canSeek !== false);
      renderProgress();
    }
    const app = has && media.app && media.app !== 'Media' ? media.app : 'Spotify';
    $('openPlayer').textContent = `Open ${app}`;
    $('homePlayer').hidden = !has;
    $('homeEmpty').hidden = has;
    $('bigPlayer').hidden = !has;
    $('bigEmpty').hidden = has;
  }
  setInterval(() => {
    if (media && media.playing && (mode === 'hub' || mode === 'idle')) renderProgress();
    if (mode === 'idle' && media && !media.playing && notch.dataset.mode === 'music' && !musicVisible()) show('idle');
  }, 500);

  api.on('notch:media', (m) => {
    const wasVisible = musicVisible();
    const before = media;
    media = m && (m.title || m.artist) ? m : null;
    mediaAt = Date.now();
    if (media && !media.playing && (!before || before.playing || before.title !== media.title)) pausedAt = Date.now();
    if (media && media.playing) pausedAt = 0;
    renderMedia();
    if (mode === 'idle' && wasVisible !== musicVisible()) show('idle');
    else if (mode === 'hub' && !!before !== !!media) resize();
  });

  function mediaCmd(action, value) {
    if (!media && action !== 'toggle') return;
    if (media) {
      // Feel instant; the next poll corrects anything that didn't take.
      if (action === 'toggle' || action === 'play' || action === 'pause') {
        media.position = position();
        mediaAt = Date.now();
        media.playing = action === 'toggle' ? !media.playing : action === 'play';
        if (media.playing) pausedAt = 0;
        else pausedAt = Date.now();
      } else if (action === 'seek') {
        media.position = value;
        mediaAt = Date.now();
      } else if (action === 'shuffle' && media.shuffle !== null) media.shuffle = !media.shuffle;
      else if (action === 'repeat' && media.repeat !== null) media.repeat = { off: 'all', all: 'track', track: 'off' }[media.repeat] || 'off';
      else if (action === 'next' || action === 'previous') {
        media.position = 0;
        mediaAt = Date.now();
      }
      renderMedia();
    }
    act('media-cmd', { action, value });
  }
  document.querySelectorAll('[data-mcmd]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      mediaCmd(b.dataset.mcmd);
    })
  );
  document.querySelectorAll('[data-hub]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      act('open-hub', { tab: b.dataset.hub });
    })
  );
  function seekTo(frac) {
    if (!media || !media.duration || media.canSeek === false) return;
    mediaCmd('seek', Math.max(0, Math.min(1, frac)) * media.duration);
  }
  $('bProg').addEventListener('click', (e) => {
    const r = $('bProg').getBoundingClientRect();
    seekTo((e.clientX - r.left) / r.width);
  });
  $('bProg').addEventListener('keydown', (e) => {
    if (!media || !media.duration) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      seekTo((position() + (e.key === 'ArrowLeft' ? -10 : 10)) / media.duration);
    }
  });

  // Volume
  const vol = $('vol');
  let volTimer = null;
  function paintVol() {
    vol.style.setProperty('--v', `${vol.value}%`);
  }
  vol.addEventListener('input', () => {
    paintVol();
    clearTimeout(volTimer);
    volTimer = setTimeout(() => act('set-volume', { value: Number(vol.value) }), 90);
  });
  api.on('notch:volume', (v) => {
    if (document.activeElement === vol) return;
    vol.value = String(Math.max(0, Math.min(100, Math.round(v))));
    paintVol();
  });
  paintVol();

  // ---------- Hub ----------
  const hub = layers.hub;
  let hubTab = 'home';
  let windows = [];
  let sel = 0;

  function setTab(tab, tell) {
    hubTab = ['home', 'music', 'windows'].includes(tab) ? tab : 'home';
    hub.dataset.tab = hubTab;
    hub.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === hubTab)));
    sel = 0;
    renderWindows();
    if (tell) act('hub-tab', { tab: hubTab });
    if (hubTab === 'windows') setTimeout(() => $('winSearch').focus(), mode === 'hub' ? 0 : 260);
    else if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }
  function openHub(tab) {
    $('winSearch').value = '';
    setTab(tab, false);
    renderMedia();
    show('hub');
  }
  hub.querySelectorAll('[data-tab]').forEach((b) =>
    b.addEventListener('click', () => {
      setTab(b.dataset.tab, true);
      resize();
    })
  );

  const TILE = ['#3B78E7', '#2C6CB3', '#1E9E5A', '#C9A227', '#2B5DAE', '#BF5AF2', '#E4405F', '#30B0C7'];
  function tileColor(name) {
    let h = 0;
    for (const ch of String(name || '?')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return TILE[h % TILE.length];
  }
  function visibleWindows() {
    if (hubTab !== 'windows') return windows.slice(0, 5);
    const q = $('winSearch').value.trim().toLowerCase();
    return q ? windows.filter((w) => `${w.app} ${w.title}`.toLowerCase().includes(q)) : windows;
  }
  function windowCard(w, i, big) {
    const b = document.createElement('button');
    b.className = `wcard${i === sel ? ' sel' : ''}`;
    b.setAttribute('aria-label', `Switch to ${w.app || ''} ${w.title}`.trim());
    b.title = w.title;
    const th = document.createElement('span');
    th.className = 'wthumb';
    if (isImg(w.thumb)) th.style.backgroundImage = `url("${w.thumb}")`;
    else {
      const ph = document.createElement('span');
      ph.className = 'ph';
      if (isImg(w.icon)) ph.style.backgroundImage = `url("${w.icon}")`;
      else {
        ph.style.background = tileColor(w.app || w.title);
        ph.textContent = String(w.app || w.title || '?').trim().charAt(0).toUpperCase();
      }
      th.appendChild(ph);
    }
    if (w.min) {
      const m = document.createElement('span');
      m.className = 'minb';
      m.textContent = 'Minimized';
      th.appendChild(m);
    }
    const name = document.createElement('span');
    name.className = 'wname';
    const ico = document.createElement('span');
    ico.className = 'ico';
    if (isImg(w.icon)) ico.style.backgroundImage = `url("${w.icon}")`;
    else {
      ico.style.backgroundColor = tileColor(w.app || w.title);
      ico.textContent = String(w.app || w.title || '?').trim().charAt(0).toUpperCase();
    }
    const tt = document.createElement('span');
    tt.className = 'wt';
    const a = document.createElement('span');
    a.className = 'a';
    a.textContent = w.app || w.title;
    tt.appendChild(a);
    if (big && w.app) {
      const sub = document.createElement('span');
      sub.className = 's';
      sub.textContent = w.title;
      tt.appendChild(sub);
    }
    name.append(ico, tt);
    b.append(th, name);
    b.addEventListener('click', () => windowAct('focus', w));
    b.addEventListener('mouseenter', () => {
      if (sel !== i) {
        sel = i;
        markSel();
      }
    });
    return b;
  }
  function markSel() {
    const box = hubTab === 'windows' ? $('winGrid') : $('homeWins');
    [...box.querySelectorAll('.wcard')].forEach((c, i) => c.classList.toggle('sel', i === sel));
    const cur = box.querySelectorAll('.wcard')[sel];
    if (cur && hubTab === 'windows') cur.scrollIntoView({ block: 'nearest' });
  }
  function renderWindows() {
    const list = visibleWindows();
    if (sel >= list.length) sel = Math.max(0, list.length - 1);
    const big = hubTab === 'windows';
    const box = big ? $('winGrid') : $('homeWins');
    box.textContent = '';
    list.forEach((w, i) => box.appendChild(windowCard(w, i, big)));
    if (!list.length) {
      const e = document.createElement('div');
      e.className = 'wempty';
      e.textContent = windows.length ? 'No window matches that.' : 'Looking for your windows…';
      box.appendChild(e);
    }
    $('winCount').textContent = windows.length ? String(windows.length) : '';
    hub.querySelectorAll('[data-wact]').forEach((b) => (b.disabled = !list.length));
  }
  function windowAct(action, w) {
    w = w || visibleWindows()[sel];
    if (!w) return;
    if (action !== 'focus') {
      // Drop it from the list right away; the refresh confirms.
      if (action === 'close') windows = windows.filter((x) => x.id !== w.id);
      else w.min = true;
      renderWindows();
      resize();
    }
    act('window-act', { id: w.id, action });
  }
  hub.querySelectorAll('[data-wact]').forEach((b) => b.addEventListener('click', () => windowAct(b.dataset.wact)));
  $('winSearch').addEventListener('input', () => {
    sel = 0;
    renderWindows();
    resize();
  });
  api.on('notch:windows', (list) => {
    const cur = visibleWindows()[sel];
    windows = Array.isArray(list) ? list : [];
    if (cur) {
      const i = visibleWindows().findIndex((w) => w.id === cur.id);
      if (i >= 0) sel = i;
    }
    renderWindows();
    if (mode === 'hub') resize();
  });

  function hubKey(e) {
    const inSearch = document.activeElement === $('winSearch');
    const inRange = document.activeElement === vol || document.activeElement === $('bProg');
    if (inRange) return;
    const list = visibleWindows();
    const cols = hubTab === 'windows' ? 3 : 5;
    const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: hubTab === 'windows' ? cols : 0, ArrowUp: hubTab === 'windows' ? -cols : 0 }[e.key];
    if (move !== undefined && hubTab !== 'music') {
      if (inSearch && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && $('winSearch').value) return;
      e.preventDefault();
      if (!list.length || !move) return;
      sel = Math.max(0, Math.min(list.length - 1, sel + move));
      markSel();
      return;
    }
    if (e.key === 'Enter' && hubTab !== 'music') {
      if (document.activeElement && document.activeElement.tagName === 'BUTTON') return; // the button handles it
      e.preventDefault();
      windowAct('focus');
      return;
    }
    if (inSearch) return;
    if (e.key === ' ' && document.activeElement === document.body) {
      e.preventDefault();
      mediaCmd('toggle');
    }
  }

  show('idle');
  api.send('notch:ready');
})();
