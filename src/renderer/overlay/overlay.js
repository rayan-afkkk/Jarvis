(() => {
  'use strict';
  // The ghost glides with a critically-damped spring (no lag, no overshoot wobble) and leaves a short fading trail.
  const ghost = document.getElementById('ghost');
  const labelText = document.getElementById('labelText');
  const ring = document.getElementById('ring');
  const canvas = document.getElementById('trail');
  const ctx = canvas.getContext('2d');
  let accent = '#FF8A3D';

  const pos = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const vel = { x: 0, y: 0 };
  const target = { x: pos.x, y: pos.y };
  let omega = 22; // spring stiffness, set per move from the requested duration
  let trail = [];
  let raf = 0;
  let last = 0;

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);
  resize();

  function render() {
    ghost.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    const now = performance.now();
    trail = trail.filter((p) => now - p.t < 260);
    if (trail.length > 1) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < trail.length; i++) {
        const a = 1 - (now - trail[i].t) / 260;
        ctx.strokeStyle = accent;
        ctx.globalAlpha = Math.max(0, a * 0.55);
        ctx.lineWidth = 1 + a * 3;
        ctx.beginPath();
        ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
        ctx.lineTo(trail[i].x, trail[i].y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }

  function step(t) {
    const dt = Math.min(0.032, (t - (last || t)) / 1000);
    last = t;
    // Critically damped spring: x'' = -w^2 (x - target) - 2w x'
    // Small fixed substeps keep the integration stable for stiff (fast) springs.
    const n = Math.max(1, Math.ceil(dt / 0.004));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      for (const k of ['x', 'y']) {
        const a = -omega * omega * (pos[k] - target[k]) - 2 * omega * vel[k];
        vel[k] += a * h;
        pos[k] += vel[k] * h;
      }
    }
    trail.push({ x: pos.x, y: pos.y, t: performance.now() });
    render();
    const settled = Math.hypot(target.x - pos.x, target.y - pos.y) < 0.4 && Math.hypot(vel.x, vel.y) < 5;
    if (settled && trail.length < 2) {
      pos.x = target.x;
      pos.y = target.y;
      render();
      raf = 0;
      last = 0;
      return;
    }
    if (settled) {
      pos.x = target.x;
      pos.y = target.y;
      vel.x = vel.y = 0;
    }
    raf = requestAnimationFrame(step);
  }

  function moveTo(x, y, ms) {
    target.x = x;
    target.y = y;
    // A critically damped spring is ~98% there after about 6/w seconds.
    omega = 6 / Math.max(0.12, (ms || 300) / 1000);
    if (!raf) raf = requestAnimationFrame(step);
  }

  function jump(x, y) {
    pos.x = target.x = x;
    pos.y = target.y = y;
    vel.x = vel.y = 0;
    trail = [];
    render();
  }

  window.jarvis.on('overlay:cmd', (m) => {
    switch (m.type) {
      case 'show':
        accent = m.accent || accent;
        document.documentElement.style.setProperty('--accent', accent);
        if (m.x != null) jump(m.x, m.y);
        labelText.textContent = 'Looking…';
        document.body.classList.add('on');
        break;
      case 'hide':
        document.body.classList.remove('on');
        ghost.classList.remove('thinking');
        break;
      case 'move':
        moveTo(m.x, m.y, m.ms);
        break;
      case 'think':
        ghost.classList.toggle('thinking', !!m.on);
        if (m.on) labelText.textContent = 'Thinking…';
        break;
      case 'pulse':
        ring.style.transform = '';
        ring.style.left = `${m.x}px`;
        ring.style.top = `${m.y}px`;
        ring.classList.remove('go');
        void ring.offsetWidth;
        ring.classList.add('go');
        ghost.classList.add('press');
        setTimeout(() => ghost.classList.remove('press'), 140);
        break;
      case 'label':
        labelText.textContent = m.text || 'Ghost';
        break;
    }
  });
})();
