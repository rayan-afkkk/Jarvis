'use strict';
// "Where is X?" — finds things on the screen and turns them into highlight boxes for the overlay.
// Pure helpers (prompt, parsing, coordinate mapping) so they can be tested without Electron.

const MAX_TARGETS = 4;

/** UI Automation elements (physical px) -> numbered boxes on the screenshot's 0-1000 grid, plus their real screen rects. */
function elementsOnGrid(raw, shot) {
  if (!raw || !Array.isArray(raw.items)) return [];
  const b = shot.bounds;
  const sf = shot.scaleFactor || 1;
  const out = [];
  for (const e of raw.items) {
    const l = e.l / sf;
    const t = e.t / sf;
    const w = e.w / sf;
    const h = e.h / sf;
    if (!(w > 2 && h > 2)) continue;
    const cx = l + w / 2;
    const cy = t + h / 2;
    if (cx < b.x || cy < b.y || cx > b.x + b.width || cy > b.y + b.height) continue;
    const g = (v, o, s) => Math.max(0, Math.min(1000, Math.round(((v - o) / s) * 1000)));
    out.push({
      id: out.length + 1,
      type: e.type,
      name: e.name,
      box: [g(t, b.y, b.height), g(l, b.x, b.width), g(t + h, b.y, b.height), g(l + w, b.x, b.width)],
      rect: { x: l, y: t, width: w, height: h }
    });
  }
  return out;
}

function buildPrompt(question, { where = '', elements = [] } = {}) {
  const el = elements.length
    ? '\nKnown controls of the active window (id, type, name, box as [ymin, xmin, ymax, xmax] on the 0-1000 grid). ' +
      'If a target is one of these, give its element_id:\n' +
      elements
        .slice(0, 80)
        .map((e) => `${e.id}. ${e.type || 'control'} "${String(e.name || '').slice(0, 60)}" [${e.box.join(', ')}]`)
        .join('\n')
    : '';
  return (
    `${where}This is a screenshot of the user's screen. The user asks: "${question}"\n` +
    'Find the thing(s) on screen they are asking about so they can be highlighted for them. ' +
    'If they ask how to do something, highlight the controls to use, in the order to use them (at most 4). ' +
    'Ignore the small Jarvis pill at the top centre.' +
    el +
    '\n\nReply with JSON only:\n' +
    '{"found": true|false, "answer": "one or two short spoken sentences: where it is and what it does / how to use it", ' +
    '"targets": [{"label": "2-4 word name", "explain": "what it does or what to do with it, max 18 words", ' +
    '"box_2d": [ymin, xmin, ymax, xmax], "element_id": number or null}]}\n' +
    'box_2d is on a 0-1000 grid of the screenshot and must tightly cover the thing. ' +
    'If it is not visible, set found to false, give no targets, and say in answer where it usually is or how to get to it.'
  );
}

/** Parse the model's JSON (tolerates code fences and stray text). */
function parseReply(text) {
  let s = String(text || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1];
  const a = s.indexOf('{');
  const z = s.lastIndexOf('}');
  if (a < 0 || z <= a) return { found: false, answer: s.replace(/[{}"]/g, '').trim(), targets: [] };
  let j;
  try {
    j = JSON.parse(s.slice(a, z + 1));
  } catch {
    return { found: false, answer: '', targets: [] };
  }
  const targets = [];
  for (const t of Array.isArray(j.targets) ? j.targets : []) {
    if (targets.length >= MAX_TARGETS) break;
    let box = Array.isArray(t.box_2d) ? t.box_2d.map(Number) : null;
    const id = Number(t.element_id) || null;
    if (box && (box.length !== 4 || box.some((v) => !Number.isFinite(v)))) box = null;
    if (box) {
      box = box.map((v) => Math.max(0, Math.min(1000, v)));
      if (box[0] > box[2]) [box[0], box[2]] = [box[2], box[0]];
      if (box[1] > box[3]) [box[1], box[3]] = [box[3], box[1]];
    }
    if (!box && !id) continue;
    targets.push({
      label: String(t.label || '').slice(0, 40),
      explain: String(t.explain || '').slice(0, 160),
      box,
      elementId: id
    });
  }
  return { found: j.found !== false && targets.length > 0, answer: String(j.answer || '').slice(0, 500), targets };
}

function iou(a, b) {
  const y0 = Math.max(a[0], b[0]);
  const x0 = Math.max(a[1], b[1]);
  const y1 = Math.min(a[2], b[2]);
  const x1 = Math.min(a[3], b[3]);
  const inter = Math.max(0, y1 - y0) * Math.max(0, x1 - x0);
  const area = (r) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
  const u = area(a) + area(b) - inter;
  return u > 0 ? inter / u : 0;
}

/**
 * Targets -> rects in overlay coordinates (DIPs relative to the display's top-left).
 * Uses the real control rect when the model named an element or its box overlaps one well.
 */
function toOverlayRects(targets, shot, elements = []) {
  const b = shot.bounds;
  const byId = new Map(elements.map((e) => [e.id, e]));
  const pad = 6;
  const out = [];
  for (const t of targets) {
    let el = t.elementId ? byId.get(t.elementId) : null;
    if (el && t.box && iou(el.box, t.box) === 0) {
      // The id and the box disagree; trust whichever element the box really sits on.
      el = null;
    }
    if (!el && t.box) {
      let best = null;
      let score = 0.45;
      for (const e of elements) {
        const s = iou(e.box, t.box);
        if (s > score) {
          score = s;
          best = e;
        }
      }
      el = best;
    }
    let r;
    if (el) r = { x: el.rect.x - b.x, y: el.rect.y - b.y, width: el.rect.width, height: el.rect.height };
    else if (t.box) {
      const [y0, x0, y1, x1] = t.box;
      r = { x: (x0 / 1000) * b.width, y: (y0 / 1000) * b.height, width: ((x1 - x0) / 1000) * b.width, height: ((y1 - y0) / 1000) * b.height };
    } else continue;
    // Pad, keep a sensible minimum size, and keep it on screen.
    let x = r.x - pad;
    let y = r.y - pad;
    let w = r.width + pad * 2;
    let h = r.height + pad * 2;
    if (w < 28) {
      x -= (28 - w) / 2;
      w = 28;
    }
    if (h < 28) {
      y -= (28 - h) / 2;
      h = 28;
    }
    x = Math.max(2, Math.min(b.width - w - 2, x));
    y = Math.max(2, Math.min(b.height - h - 2, y));
    w = Math.min(w, b.width - 4);
    h = Math.min(h, b.height - 4);
    out.push({ n: out.length + 1, label: t.label, explain: t.explain, x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) });
  }
  return out;
}

module.exports = { MAX_TARGETS, elementsOnGrid, buildPrompt, parseReply, toOverlayRects, iou };
