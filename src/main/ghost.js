'use strict';
// Ghost cursor: a see-think-act loop. Screenshot (+ the app's clickable elements when the OS exposes them)
// -> Gemini picks the next action(s) -> we glide the ghost there and perform them.
// It gets better over time: after a run it can save a short lesson that is fed into later runs.
const { functionResponsePart } = require('./gemini');

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const N = (description) => ({ type: 'number', description });
const B = (description) => ({ type: 'boolean', description });
const NOTE = S('Very short status for the user, 2-5 words, e.g. "Opening search bar"');

const MAX_BATCH = 5;
const MAX_LESSONS = 40;

const GHOST_TOOLS = [
  { name: 'click_element', description: 'Click an element from the numbered element list by its id. Most accurate way to click when the target is listed.', parameters: { type: 'object', properties: { id: N('Element id from the list'), button: S('Mouse button', { enum: ['left', 'right'] }), double: B('Double-click'), note: NOTE }, required: ['id', 'note'] } },
  { name: 'click', description: 'Click at a point on the screenshot. x and y are 0-1000, relative to the screenshot width and height.', parameters: { type: 'object', properties: { x: N('0-1000 from left'), y: N('0-1000 from top'), button: S('Mouse button', { enum: ['left', 'right'] }), double: B('Double-click'), note: NOTE }, required: ['x', 'y', 'note'] } },
  { name: 'type_text', description: 'Type text. Give id to type into a listed field (it is focused for you, no click needed); otherwise it types where the keyboard focus is.', parameters: { type: 'object', properties: { text: S('Text to type'), id: N('Optional element id of the field to type into'), press_enter: B('Press Enter afterwards'), note: NOTE }, required: ['text', 'note'] } },
  { name: 'press_keys', description: 'Press a key or shortcut, e.g. "enter", "tab", "ctrl+l", "ctrl+s", "alt+tab", "win", "cmd+space".', parameters: { type: 'object', properties: { keys: S('Keys joined with +'), note: NOTE }, required: ['keys', 'note'] } },
  { name: 'scroll', description: 'Scroll. Optionally point at x,y (0-1000) first so the right area scrolls.', parameters: { type: 'object', properties: { direction: S('up or down', { enum: ['up', 'down'] }), amount: N('1-10 notches'), x: N('0-1000'), y: N('0-1000'), note: NOTE }, required: ['direction', 'note'] } },
  { name: 'open_app', description: 'Open an installed app by name. Much faster than clicking through menus.', parameters: { type: 'object', properties: { name: S('App name'), note: NOTE }, required: ['name', 'note'] } },
  { name: 'open_url', description: 'Open a URL in the default browser. Faster than typing it. Use search URLs (e.g. https://www.google.com/search?q=...) to search.', parameters: { type: 'object', properties: { url: S('URL'), note: NOTE }, required: ['url', 'note'] } },
  { name: 'wait', description: 'Wait for something to load.', parameters: { type: 'object', properties: { seconds: N('0.5-8'), note: NOTE }, required: ['seconds', 'note'] } },
  { name: 'ask_user', description: 'Ask the user a yes/no question. REQUIRED before sending, posting, submitting, buying, deleting, or anything hard to undo. Also use it when the user must log in or solve a captcha themselves (ask them to do it, then say yes).', parameters: { type: 'object', properties: { question: S('Short yes/no question'), note: NOTE }, required: ['question', 'note'] } },
  { name: 'done', description: 'Finish. Call when the task is complete (verified on screen), or when it cannot be completed.', parameters: { type: 'object', properties: { success: B('Whether the task was completed'), summary: S('One short sentence for the user, plain and natural, about what you did or why you stopped') }, required: ['success', 'summary'] } }
];

const OS_TIPS = {
  Windows: [
    'Windows tips: press "win" and type an app or setting name, then "enter", to open almost anything. "ctrl+l" focuses a browser address bar, "ctrl+t" opens a tab, "win+up" maximizes, "alt+f4" closes, "win+d" shows the desktop, "win+e" opens File Explorer.'
  ],
  macOS: [
    'macOS tips: "cmd+space" opens Spotlight to launch apps. "cmd+l" focuses a browser address bar, "cmd+t" opens a tab, "cmd+w" closes a tab, "cmd+q" quits an app, "cmd+tab" switches apps.'
  ],
  Linux: ['Linux tips: "ctrl+l" focuses a browser address bar, "ctrl+t" opens a tab, "super" opens the app launcher on most desktops.']
};

function ghostSystemPrompt(osName, lessons = []) {
  return [
    `You are the Ghost Cursor of Jarvis. You operate a ${osName} computer with your own pointer and the keyboard to finish a task for the user, quickly and precisely.`,
    '',
    'What you get each turn: a screenshot of the main screen, and when available the active window title and a numbered list of clickable elements with their center points.',
    'The orange-outlined arrow on the screenshot is your own pointer, drawn on top of the screen; it shows where you last acted. The dark pill at the top centre is Jarvis. Ignore both: they are not part of any app.',
    'Coordinates are 0-1000 on both axes relative to the screenshot (0,0 top-left, 1000,1000 bottom-right). Aim for the exact center of the target.',
    '',
    'How to work fast:',
    '- Take the shortest reliable path. Prefer open_app, open_url and keyboard shortcuts over clicking through menus.',
    '- When the target is in the element list, use click_element instead of click: it is exact.',
    `- Batch: call up to ${MAX_BATCH} tools in one turn whenever you can predict the result without looking, e.g. type_text with id and press_enter, or several keyboard shortcuts. They run in order. Put ask_user or done in a turn on their own.`,
    '- To fill a listed field use type_text with its id; you do not need to click it first.',
    '- Every action already waits until the screen stops changing. Only call wait when something is visibly still loading.',
    '',
    'How to be accurate:',
    '- Before each action, look at the screenshot and check the previous action worked. If it did not, try a different approach. Never repeat the same failing action more than twice.',
    '- If a popup, cookie banner or dialog is in the way, deal with it first.',
    '- Only call done with success=true when the screen shows the task is actually complete.',
    '',
    ...(OS_TIPS[osName] || []),
    '',
    'Rules you must never break:',
    '- Never type passwords, card numbers or other secrets. If a login or payment is needed, use ask_user to have the user do it.',
    '- Before anything hard to undo (send, post, submit, buy, delete, overwrite, close without saving), call ask_user first and only continue if they say yes.',
    '- Stay strictly within the task. Do not browse or change anything unrelated.',
    '- If the task looks harmful or not allowed, call done with success=false and explain.',
    ...(lessons.length ? ['', 'Lessons from earlier runs on this computer (trust these):', ...lessons.map((l) => `- ${l}`)] : [])
  ].join('\n');
}

/** Pick the lessons most relevant to a task (shared words), newest first, capped. */
function pickLessons(all, task, max = 10) {
  const words = new Set(String(task).toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  const scored = (all || []).map((l, i) => {
    const lw = String(l.text || l).toLowerCase().match(/[a-z0-9]{3,}/g) || [];
    const hits = lw.filter((w) => words.has(w)).length;
    return { text: String(l.text || l), score: hits * 10 + i / 1000 };
  });
  scored.sort((a, b) => b.score - a.score);
  const relevant = scored.filter((s) => s.score >= 10).slice(0, max);
  const recent = scored.filter((s) => s.score < 10).slice(0, Math.max(0, Math.min(4, max - relevant.length)));
  return [...relevant, ...recent].map((s) => s.text);
}

function describeElements(el) {
  if (!el || !el.items || !el.items.length) return el && el.title ? `Active window: ${el.title}` : '';
  const lines = el.items.map((e) => `[${e.id}] ${e.type}${e.name ? ` "${e.name}"` : ''} @ ${e.x},${e.y}`);
  return [el.title ? `Active window: ${el.title}` : '', 'Clickable elements (id, type, name, center x,y):', ...lines].filter(Boolean).join('\n');
}

class GhostAgent {
  /**
   * deps: gemini, settings, platform, capture(), overlay {show, hide, moveTo(x,y), pulse(x,y), setLabel(text), think(on), look(on)},
   *       confirm(question) -> Promise<bool>, onStatus(s), openExternal(url),
   *       peek?() -> Promise<Buffer> (a tiny raw frame, to tell when the screen has settled),
   *       elements?() -> Promise<{title, items:[{id,type,name,x,y,sx,sy}]}|null>,
   *       lessons?() -> [{text}], learn?(text)
   */
  constructor(deps) {
    this.d = { ...deps, overlay: { think() {}, look() {}, ...deps.overlay } };
    this.running = false;
    this.stopRequested = false;
    this.controller = null;
  }

  stop(reason = 'Stopped.') {
    if (!this.running) return;
    this.stopRequested = reason;
    if (this.controller) this.controller.abort();
  }

  _toScreen(shot, nx, ny) {
    const x = shot.bounds.x + (Math.max(0, Math.min(1000, Number(nx))) / 1000) * shot.bounds.width;
    const y = shot.bounds.y + (Math.max(0, Math.min(1000, Number(ny))) / 1000) * shot.bounds.height;
    return { x: Math.round(x), y: Math.round(y) };
  }

  /** Glide the ghost's own pointer there and click. Listed elements are pressed through the OS when possible (no mouse at all). */
  async _clickAt(p, a, shot, el) {
    const { platform, overlay } = this.d;
    await overlay.moveTo(p.x, p.y);
    if (this.stopRequested) return { stopped: true };
    overlay.pulse(p.x, p.y);
    const button = a.button === 'right' ? 'right' : 'left';
    const count = a.double ? 2 : 1;
    if (el && el.idx != null && button === 'left' && count === 1 && platform.uiAct) {
      const how = await platform.uiAct(el.idx, 'click').catch(() => '');
      if (how) return { clicked: true };
    }
    const tap = platform.input.tap || platform.input.click;
    await tap.call(platform.input, p.x, p.y, { button, count, scale: shot.scaleFactor });
    return { clicked: true };
  }

  _element(elements, id) {
    return (elements && elements.items && elements.items.find((e) => e.id === Number(id))) || null;
  }

  _elementPoint(shot, el) {
    return el.sx != null ? { x: el.sx, y: el.sy } : this._toScreen(shot, el.x, el.y);
  }

  /** Wait until the screen stops changing (bounded per action), instead of fixed sleeps. */
  async _settle(name, a = {}, full = true) {
    let [min, max] = SETTLE[name] || [100, 1200];
    if ((name === 'type_text' && a.press_enter) || (name === 'press_keys' && /\b(enter|return)\b/i.test(String(a.keys)))) [min, max] = [220, 3000];
    else if (name === 'press_keys' && /^(win|super|meta|cmd\+space)$/i.test(String(a.keys).trim())) [min, max] = [320, 1500];
    await sleep(min);
    const peek = this.d.peek;
    if (!full || !peek || max <= min || this.stopRequested) return;
    const end = Date.now() + (max - min);
    let prev = await peek().catch(() => null);
    let calm = 0;
    while (prev && Date.now() < end && !this.stopRequested) {
      await sleep(80);
      const cur = await peek().catch(() => null);
      if (!cur) return;
      calm = frameDiff(prev, cur) < CALM_DIFF ? calm + 1 : 0;
      if (calm >= 2) return;
      prev = cur;
    }
  }

  async _act(call, shot, elements) {
    const { platform, overlay } = this.d;
    const a = call.args || {};
    switch (call.name) {
      case 'click_element': {
        const el = this._element(elements, a.id);
        if (!el) return { error: `No element with id ${a.id} on this screen. Use click with coordinates instead.` };
        const out = await this._clickAt(this._elementPoint(shot, el), a, shot, el);
        return out.stopped ? out : { clicked: el.name || el.type };
      }
      case 'click':
        return this._clickAt(this._toScreen(shot, a.x, a.y), a, shot);
      case 'type_text': {
        if (a.id != null) {
          const el = this._element(elements, a.id);
          if (!el) return { error: `No element with id ${a.id} on this screen.` };
          const p = this._elementPoint(shot, el);
          await overlay.moveTo(p.x, p.y);
          if (this.stopRequested) return { stopped: true };
          const focused = el.idx != null && platform.uiAct ? await platform.uiAct(el.idx, 'focus').catch(() => '') : '';
          if (!focused) {
            overlay.pulse(p.x, p.y);
            const tap = platform.input.tap || platform.input.click;
            await tap.call(platform.input, p.x, p.y, { button: 'left', count: 1, scale: shot.scaleFactor });
          }
          await sleep(60);
        }
        await platform.input.type(String(a.text || ''));
        if (a.press_enter) await platform.input.keys('enter');
        return { typed: true };
      }
      case 'press_keys':
        await platform.input.keys(String(a.keys || ''));
        return { pressed: a.keys };
      case 'scroll': {
        const amount = Math.max(1, Math.min(10, Math.round(a.amount || 5)));
        const dir = a.direction === 'up' ? 'up' : 'down';
        if (a.x != null && a.y != null) {
          const p = this._toScreen(shot, a.x, a.y);
          await overlay.moveTo(p.x, p.y);
          if (platform.input.scrollAt) await platform.input.scrollAt(p.x, p.y, dir, amount, shot.scaleFactor);
          else {
            await platform.input.move(p.x, p.y, shot.scaleFactor);
            await platform.input.scroll(dir, amount);
          }
        } else await platform.input.scroll(dir, amount);
        return { scrolled: a.direction };
      }
      case 'open_app':
        return { opened: await platform.openApp(a.name) };
      case 'open_url': {
        let url = String(a.url || '');
        if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
        await this.d.openExternal(url);
        return { opened: url };
      }
      case 'wait': {
        await sleep(Math.max(0.5, Math.min(8, Number(a.seconds) || 1.5)) * 1000);
        return { waited: true };
      }
      case 'ask_user': {
        overlay.think(false);
        const yes = await this.d.confirm(String(a.question || 'Continue?'));
        return { answer: yes ? 'yes' : 'no' };
      }
      default:
        return { error: `unknown action ${call.name}` };
    }
  }

  _pruneScreenshots(history, keep = 1) {
    let seen = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      const c = history[i];
      if (c.role !== 'user' || !c.parts.some((p) => p.inlineData)) continue;
      seen++;
      if (seen <= keep) continue;
      c.parts = c.parts.map((p) => {
        if (p.inlineData) return { text: '[older screenshot removed]' };
        // Old element lists are noise once the screen has changed.
        if (p.text && p.text.includes('\nClickable elements')) return { text: p.text.split('\nClickable elements')[0] };
        return p;
      });
    }
  }

  _model() {
    const s = this.d.settings;
    const smart = !!s.get('ghostSmart');
    return {
      model: (smart ? s.get('ghostSmartModel') : s.get('ghostModel')) || s.get('chatModel'),
      smart
    };
  }

  async _elements() {
    if (!this.d.elements) return null;
    try {
      return await Promise.race([this.d.elements(), sleep(1100).then(() => null)]);
    } catch {
      return null;
    }
  }

  /** After a run, distill one reusable tip about this computer's apps/sites. */
  async _reflect(task, log, result) {
    const { gemini, settings, learn } = this.d;
    if (!learn || settings.get('ghostLearn') === false || log.length < 3) return;
    try {
      const res = await gemini.generate({
        model: settings.get('chatModel'),
        thinkingLevel: 'low',
        timeoutMs: 20000,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text:
                  `A computer-control agent just ${result.success ? 'finished' : 'failed'} this task: "${task}".\n` +
                  `Outcome: ${result.summary}\nActions taken:\n${log.map((l, i) => `${i + 1}. ${l}`).join('\n')}\n\n` +
                  'Write ONE short, concrete tip (max 25 words) that would make the same kind of task faster or avoid the mistake next time, ' +
                  'e.g. "In Spotify, ctrl+l focuses search." Only include facts shown by the actions above. If there is nothing useful to learn, reply NONE.'
              }
            ]
          }
        ]
      });
      const tip = (res.text || '').replace(/^["'\-\s]+|["'\s]+$/g, '').split('\n')[0];
      if (tip && !/^none\b/i.test(tip) && tip.length <= 220) learn(tip);
    } catch {}
  }

  async run(task) {
    if (this.running) throw new Error('The ghost cursor is already working on something.');
    const { gemini, settings, overlay, onStatus, capture } = this.d;
    this.running = true;
    this.stopRequested = false;
    this.controller = new AbortController();
    const maxSteps = settings.get('safety.ghostMaxSteps') || 30;
    const osName = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform;
    const lessons = pickLessons(this.d.lessons ? this.d.lessons() : [], task);
    const system = ghostSystemPrompt(osName, lessons);
    const { model, smart } = this._model();
    const history = [];
    const log = [];
    let result = { success: false, summary: 'I stopped before finishing.' };
    let stumbled = false; // the last turn hit an error: think a bit harder next turn

    try {
      overlay.show();
      overlay.think(true);
      onStatus({ phase: 'start', step: 0, max: maxSteps, note: 'Looking at the screen', task });
      let pending = [];
      let actions = 0;

      for (let step = 1; step <= maxSteps; step++) {
        if (this.stopRequested) break;
        // Screenshot and the app's controls at the same time.
        const [shot, elements] = await Promise.all([capture(), this._elements()]);
        overlay.look(false);
        const parts = [...pending];
        pending = [];
        const head = step === 1 ? `Task: ${task}\n\nStep 1. Current screen:` : `Step ${step} of at most ${maxSteps}. Screen after your last action:`;
        const el = describeElements(elements);
        parts.push({ text: el ? `${head}\n${el}` : head });
        parts.push({ inlineData: { mimeType: 'image/jpeg', data: shot.jpegBase64 } });
        history.push({ role: 'user', parts });
        this._pruneScreenshots(history);

        onStatus({ phase: 'thinking', step, max: maxSteps, note: step === 1 ? 'Planning' : 'Checking screen' });
        overlay.think(true);
        const res = await gemini.generate({
          model,
          // Plan with some thought; after that most steps are quick checks.
          thinkingLevel: smart ? undefined : step === 1 || stumbled ? 'low' : 'minimal',
          system,
          contents: history,
          tools: GHOST_TOOLS,
          toolMode: 'ANY',
          signal: this.controller.signal,
          timeoutMs: 60000
        });
        overlay.think(false);
        if (res.content.parts && res.content.parts.length) history.push(res.content);
        const calls = res.calls;
        if (!calls.length) {
          result = { success: false, summary: res.text || 'I got confused and stopped.' };
          break;
        }
        if (calls[0].name === 'done') {
          const a = calls[0].args || {};
          result = { success: !!a.success, summary: String(a.summary || (a.success ? 'Done.' : 'I could not finish.')) };
          log.push(`done (${result.success ? 'success' : 'failed'})`);
          break;
        }

        // Run up to MAX_BATCH actions in order; answer every call the model made.
        const responses = [];
        let halt = false;
        for (let i = 0; i < calls.length; i++) {
          const call = calls[i];
          let out;
          if (halt) out = { skipped: 'Not run because an earlier action in this turn failed or was stopped. Look at the new screen.' };
          else if (i >= MAX_BATCH) out = { skipped: `At most ${MAX_BATCH} actions per turn.` };
          else if (i > 0 && (call.name === 'done' || call.name === 'ask_user')) out = { skipped: `${call.name} must be in a turn on its own. Check the new screen first.` };
          else if (this.stopRequested) {
            out = { skipped: 'stopped' };
            halt = true;
          } else {
            const note = String((call.args && call.args.note) || call.name.replace('_', ' '));
            onStatus({ phase: 'acting', step, max: maxSteps, note, action: call.name });
            overlay.setLabel(note);
            try {
              out = await this._act(call, shot, elements);
            } catch (e) {
              out = { error: e.message };
            }
            actions++;
            log.push(`${call.name} ${JSON.stringify(stripNote(call.args))} -> ${JSON.stringify(out)}`.slice(0, 240));
            if (out.error || out.stopped) halt = true;
            else {
              const lastOne = i === Math.min(calls.length, MAX_BATCH) - 1;
              if (lastOne) overlay.look(true); // the label steps aside for the next screenshot
              // Between batched actions only a short pause; after the last one (or a launch), wait for the screen to settle.
              await this._settle(call.name, call.args || {}, lastOne || call.name === 'open_app' || call.name === 'open_url');
            }
          }
          responses.push(functionResponsePart(call.name, out, call.id));
        }
        stumbled = responses.some((r) => r.functionResponse && r.functionResponse.response && r.functionResponse.response.error);
        if (halt) overlay.look(true);
        pending = responses;
        if (step === maxSteps) result = { success: false, summary: `I hit the ${maxSteps}-step limit before finishing.` };
      }
      if (this.stopRequested) result = { success: false, summary: typeof this.stopRequested === 'string' ? this.stopRequested : 'Stopped.' };
      result.actions = actions;
    } catch (e) {
      if (this.stopRequested) result = { success: false, summary: typeof this.stopRequested === 'string' ? this.stopRequested : 'Stopped.' };
      else result = { success: false, summary: `The ghost hit a problem: ${e.message}` };
    } finally {
      overlay.think(false);
      overlay.hide();
      this.running = false;
      this.controller = null;
      onStatus({ phase: 'end', ...result });
    }
    // Learn in the background; never delay the answer.
    if (!/Escape|^Stopped/.test(result.summary)) this._reflect(task, log, result);
    return result;
  }
}

// [min, max] ms to let the screen react after each action.
const SETTLE = {
  click: [90, 1500],
  click_element: [90, 1500],
  type_text: [40, 700],
  press_keys: [90, 1500],
  scroll: [120, 700],
  open_app: [450, 5000],
  open_url: [550, 4000],
  wait: [0, 0],
  ask_user: [150, 600]
};
const CALM_DIFF = 0.6; // mean per-byte change between two small frames that still counts as "still"

/** Mean absolute difference between two equally sized raw bitmaps (0-255). */
function frameDiff(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 255;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    n += 3;
  }
  return sum / n;
}

function stripNote(args) {
  const { note, ...rest } = args || {};
  return rest;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { GhostAgent, GHOST_TOOLS, ghostSystemPrompt, pickLessons, describeElements, frameDiff, MAX_BATCH, MAX_LESSONS };
