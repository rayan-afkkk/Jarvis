(() => {
  'use strict';
  const api = window.jarvis;
  const $ = (id) => document.getElementById(id);
  const notch = $('notch');
  const layers = {};
  document.querySelectorAll('[data-layer]').forEach((el) => (layers[el.dataset.layer] = el));

  // Compact sizes [width, height, radius]; cards measure their own height.
  const COMPACT = {
    idle: [200, 34, 16],
    'idle-hover': [214, 38, 19],
    listening: [300, 40, 20],
    thinking: [280, 40, 20],
    ghost: [380, 42, 21],
    toast: [320, 40, 20]
  };
  const CARD_W = { greet: 460, reply: 460, confirm: 440, reminder: 420, menu: 460 };

  let mode = 'idle';
  let hovering = false;
  let interactive = null;
  let lastRect = { w: 200, h: 34 };

  // ---------- Clock ----------
  function tickClock() {
    const d = new Date();
    $('clock').textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  tickClock();
  setInterval(tickClock, 10000);

  // ---------- Bars ----------
  const bars = $('bars');
  const barVals = new Array(9).fill(0.1);
  for (let i = 0; i < 9; i++) bars.appendChild(document.createElement('i'));
  function pushLevel(v) {
    barVals.shift();
    barVals.push(Math.max(0.12, Math.min(1, v)));
    [...bars.children].forEach((b, i) => {
      // Center-weighted so it looks like a voice, not a meter.
      const w = 1 - Math.abs(i - 4) / 6;
      b.style.height = `${Math.round(4 + barVals[i] * 18 * w)}px`;
    });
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
    notch.style.width = `${w}px`;
    notch.style.height = `${h}px`;
    notch.style.borderRadius = `0 0 ${r}px ${r}px`;
    notch.classList.toggle('expanded', !!expanded);
    // Tell main where the notch is so clicks outside it pass through (needed on Linux).
    const grow = { w: Math.max(w, lastRect.w), h: Math.max(h, lastRect.h) };
    api.send('notch:rect', grow);
    setTimeout(() => api.send('notch:rect', { w, h }), 560);
    lastRect = { w, h };
  }

  function show(newMode) {
    mode = newMode;
    notch.dataset.mode = newMode;
    for (const [name, el] of Object.entries(layers)) el.classList.toggle('active', name === newMode);
    if (CARD_W[newMode]) {
      const el = layers[newMode];
      const w = CARD_W[newMode];
      el.style.setProperty('--card-w', `${w}px`);
      const h = Math.min(320, Math.ceil(el.offsetHeight));
      applySize(w, h, 30, true);
    } else {
      const key = newMode === 'idle' && hovering ? 'idle-hover' : newMode;
      const [w, h, r] = COMPACT[key] || COMPACT.idle;
      applySize(w, h, r, false);
    }
    if (newMode === 'listening') startIdleWave();
    else stopIdleWave();
    if (newMode === 'menu') setTimeout(() => $('askInput').focus(), 250);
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
        $('listenText').textContent = s.text || 'Listening…';
        show('listening');
        break;
      case 'thinking':
        $('thinkText').textContent = s.text || 'Thinking…';
        show('thinking');
        break;
      case 'ghost': {
        $('ghostStep').textContent = s.step ? `Ghost ${s.step}/${s.max}` : 'Ghost';
        $('ghostNote').textContent = s.note || '';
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
        show('confirm');
        break;
      case 'reminder':
        $('remKind').textContent = s.kind === 'timer' ? 'Timer done' : 'Reminder';
        $('remText').textContent = s.text || '';
        show('reminder');
        break;
      case 'menu':
        show('menu');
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
    }
  });
  document.addEventListener('mouseleave', () => {
    setInteractive(false);
    if (hovering) {
      hovering = false;
      notch.classList.remove('hover');
      if (mode === 'idle') show('idle');
    }
  });

  // ---------- Actions ----------
  const act = (type, extra = {}) => api.send('notch:action', { type, ...extra });

  $('hit').addEventListener('click', () => act('open-menu'));
  $('ghostStop').addEventListener('click', () => act('stop-ghost'));
  document.querySelectorAll('[data-action]').forEach((b) =>
    b.addEventListener('click', () => {
      const a = b.dataset.action;
      if (a === 'ghost-prompt') {
        const input = $('askInput');
        input.value = 'spawn ghost cursor and ';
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
    if (e.key === 'Escape') act('dismiss');
  });

  show('idle');
  api.send('notch:ready');
})();
