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

  // ---------- Highlights ----------
  const marks = document.getElementById('marks');
  const holes = document.getElementById('holeRects');
  const SVGNS = 'http://www.w3.org/2000/svg';
  let hlGen = 0;

  /** Put a callout beside its box where it covers no highlighted box and no other callout (least overlap if nothing is free). */
  function placeCallout(r, size, avoid) {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const gap = 14;
    const clamp = (p) => ({ x: Math.max(8, Math.min(W - size.w - 8, p.x)), y: Math.max(8, Math.min(H - size.h - 8, p.y)) });
    const below = r.y + r.height + gap;
    const above = r.y - size.h - gap;
    const cands = [
      { x: r.x + r.width + gap, y: r.y + r.height / 2 - size.h / 2 },
      { x: r.x, y: below },
      { x: r.x + r.width - size.w, y: below },
      { x: r.x - size.w - gap, y: r.y + r.height / 2 - size.h / 2 },
      { x: r.x, y: above },
      { x: r.x + r.width - size.w, y: above }
    ];
    const overlap = (p) =>
      avoid.reduce((sum, q) => {
        const ox = Math.min(p.x + size.w, q.x + q.w) - Math.max(p.x, q.x);
        const oy = Math.min(p.y + size.h, q.y + q.h) - Math.max(p.y, q.y);
        return sum + (ox > 0 && oy > 0 ? ox * oy : 0);
      }, 0);
    let best = null;
    for (const c of cands) {
      const p = clamp(c);
      const off = Math.abs(p.x - c.x) + Math.abs(p.y - c.y); // pushed by the screen edge: less tidy
      const score = overlap(p) * 10 + off;
      if (!best || score < best.score) best = { ...p, score };
      if (score === 0) break;
    }
    // Still colliding: slide down past whatever is in the way.
    for (let i = 0; i < 10 && overlap(best) > 0; i++) {
      const hit = avoid.find((q) => best.x < q.x + q.w && best.x + size.w > q.x && best.y < q.y + q.h && best.y + size.h > q.y);
      if (!hit || hit.y + hit.h + 8 + size.h > H - 8) break;
      best.y = hit.y + hit.h + 8;
    }
    return { x: Math.round(best.x), y: Math.round(best.y) };
  }

  function clearHighlights(now) {
    const gen = ++hlGen;
    document.body.classList.remove('hl');
    for (const el of marks.children) el.classList.add('out');
    const wipe = () => {
      if (gen !== hlGen) return;
      marks.textContent = '';
      holes.textContent = '';
    };
    if (now) wipe();
    else setTimeout(wipe, 380);
  }

  function highlight(targets, ms) {
    clearHighlights(true);
    const gen = hlGen;
    // Callouts must not cover any highlighted box (with a little margin) or each other.
    const taken = targets.map((t) => ({ x: t.x - 6, y: t.y - 6, w: t.width + 12, h: t.height + 12 }));
    const links = document.createElementNS(SVGNS, 'svg');
    links.setAttribute('class', 'links');
    marks.appendChild(links);
    targets.forEach((t, i) => {
      const hole = document.createElementNS(SVGNS, 'rect');
      for (const [k, v] of Object.entries({ x: t.x, y: t.y, width: t.width, height: t.height, rx: 12, fill: '#000' })) hole.setAttribute(k, v);
      holes.appendChild(hole);

      const mark = document.createElement('div');
      mark.className = 'mark';
      Object.assign(mark.style, { left: `${t.x}px`, top: `${t.y}px`, width: `${t.width}px`, height: `${t.height}px` });
      if (targets.length > 1) {
        const b = document.createElement('div');
        b.className = 'badge';
        b.textContent = String(t.n || i + 1);
        // Keep the number badge on screen when the box hugs an edge.
        b.style.left = `${Math.max(-13, 3 - t.x)}px`;
        b.style.top = `${Math.max(-13, 3 - t.y)}px`;
        mark.appendChild(b);
      }
      marks.appendChild(mark);

      if (t.label || t.explain) {
        const c = document.createElement('div');
        c.className = 'callout';
        const head = document.createElement('div');
        head.className = 't';
        if (targets.length > 1) {
          const n = document.createElement('span');
          n.className = 'n';
          n.textContent = String(t.n || i + 1);
          head.appendChild(n);
        }
        head.appendChild(document.createTextNode(t.label || 'Here'));
        c.appendChild(head);
        if (t.explain) {
          const d = document.createElement('div');
          d.className = 'd';
          d.textContent = t.explain;
          c.appendChild(d);
        }
        const bar = document.createElement('div');
        bar.className = 'bar';
        const fill = document.createElement('i');
        bar.appendChild(fill);
        c.appendChild(bar);
        c.style.left = '-9999px';
        marks.appendChild(c);
        const size = { w: c.offsetWidth, h: c.offsetHeight };
        const p = placeCallout(t, size, taken);
        taken.push({ ...p, ...size });
        c.style.left = `${p.x}px`;
        c.style.top = `${p.y}px`;
        // A thin line from the card to its box when they aren't touching.
        const near = (px, py, x, y, w, h) => ({ x: Math.max(x, Math.min(x + w, px)), y: Math.max(y, Math.min(y + h, py)) });
        const from = near(t.x + t.width / 2, t.y + t.height / 2, p.x, p.y, size.w, size.h);
        const to = near(from.x, from.y, t.x, t.y, t.width, t.height);
        if (Math.hypot(from.x - to.x, from.y - to.y) > 22) {
          const g = document.createElementNS(SVGNS, 'g');
          g.setAttribute('class', 'link');
          g.style.animationDelay = `${300 + i * 160}ms`;
          const line = document.createElementNS(SVGNS, 'line');
          for (const [k, v] of Object.entries({ x1: from.x, y1: from.y, x2: to.x, y2: to.y })) line.setAttribute(k, v);
          const dot = document.createElementNS(SVGNS, 'circle');
          for (const [k, v] of Object.entries({ cx: to.x, cy: to.y, r: 3.5 })) dot.setAttribute(k, v);
          g.append(line, dot);
          links.appendChild(g);
        }
        fill.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: ms, easing: 'linear', fill: 'forwards' });
        setTimeout(() => gen === hlGen && c.classList.add('in'), 220 + i * 160);
      }
      setTimeout(() => gen === hlGen && mark.classList.add('in'), 60 + i * 160);
    });
    requestAnimationFrame(() => document.body.classList.add('hl'));
    setTimeout(() => gen === hlGen && clearHighlights(false), ms);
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
        ghost.classList.remove('thinking', 'looking');
        break;
      case 'move':
        moveTo(m.x, m.y, m.ms);
        break;
      case 'look':
        ghost.classList.toggle('looking', !!m.on);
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
        ghost.classList.remove('looking');
        break;
      case 'highlight':
        accent = m.accent || accent;
        document.documentElement.style.setProperty('--accent', accent);
        highlight(Array.isArray(m.targets) ? m.targets : [], m.ms || 16000);
        break;
      case 'unhighlight':
        clearHighlights(false);
        break;
    }
  });
})();
