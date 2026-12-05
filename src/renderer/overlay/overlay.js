(() => {
  'use strict';
  const ghost = document.getElementById('ghost');
  const label = document.getElementById('label');
  const ring = document.getElementById('ring');
  const trail = document.getElementById('trail');
  let pos = { x: window.innerWidth / 2, y: window.innerHeight / 2 };

  function place(x, y, ms) {
    ghost.style.transitionDuration = `${ms}ms`;
    ghost.style.transform = `translate(${x}px, ${y}px)`;
  }

  function dropTrail(from, to) {
    // A few fading dots along the path.
    for (let i = 1; i <= 4; i++) {
      const t = i / 5;
      const d = document.createElement('div');
      d.className = 'dot';
      d.style.left = `${from.x + (to.x - from.x) * t}px`;
      d.style.top = `${from.y + (to.y - from.y) * t}px`;
      trail.appendChild(d);
      setTimeout(() => {
        d.style.opacity = '0';
        d.style.transform = 'scale(0.3)';
      }, 60 + i * 60);
      setTimeout(() => d.remove(), 900);
    }
  }

  window.jarvis.on('overlay:cmd', (m) => {
    switch (m.type) {
      case 'show':
        document.documentElement.style.setProperty('--accent', m.accent || '#FF8A3D');
        if (m.x != null) {
          pos = { x: m.x, y: m.y };
          place(pos.x, pos.y, 0);
        }
        document.body.classList.add('on');
        break;
      case 'hide':
        document.body.classList.remove('on');
        break;
      case 'move': {
        const to = { x: m.x, y: m.y };
        dropTrail(pos, to);
        place(to.x, to.y, m.ms || 400);
        pos = to;
        break;
      }
      case 'pulse':
        ring.style.left = `${m.x}px`;
        ring.style.top = `${m.y}px`;
        ring.classList.remove('go');
        void ring.offsetWidth;
        ring.classList.add('go');
        break;
      case 'label':
        label.textContent = m.text || 'Ghost';
        break;
    }
  });
})();
