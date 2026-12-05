'use strict';
// Ghost cursor: a see-think-act loop. Screenshot (+ the app's clickable elements when the OS exposes them)
// -> Gemini picks the next action(s) -> we glide the ghost there and perform them.
// It gets better over time: after a run it can save a short lesson that is fed into later runs.
const { functionResponsePart } = require('./gemini');

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const N = (description) => ({ type: 'number', description });
const B = (description) => ({ type: 'boolean', description });
const NOTE = S('Very short status for the user, 2-5 words, e.g. "Opening search bar"');

const MAX_BATCH = 4;
const MAX_LESSONS = 40;

const GHOST_TOOLS = [
  { name: 'click_element', description: 'Click an element from the numbered element list by its id. Most accurate way to click when the target is listed.', parameters: { type: 'object', properties: { id: N('Element id from the list'), button: S('Mouse button', { enum: ['left', 'right'] }), double: B('Double-click'), note: NOTE }, required: ['id', 'note'] } },
  { name: 'click', description: 'Click at a point on the screenshot. x and y are 0-1000, relative to the screenshot width and height.', parameters: { type: 'object', properties: { x: N('0-1000 from left'), y: N('0-1000 from top'), button: S('Mouse button', { enum: ['left', 'right'] }), double: B('Double-click'), note: NOTE }, required: ['x', 'y', 'note'] } },
  { name: 'type_text', description: 'Type text at the current keyboard focus. Click the field first if needed.', parameters: { type: 'object', properties: { text: S('Text to type'), press_enter: B('Press Enter afterwards'), note: NOTE }, required: ['text', 'note'] } },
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
    `You are the Ghost Cursor of Jarvis. You control a ${osName} computer's mouse and keyboard to finish a task for the user, quickly and precisely.`,
    '',
    'What you get each turn: a screenshot of the main screen, and when available the active window title and a numbered list of clickable elements with their center points.',
    'Coordinates are 0-1000 on both axes relative to the screenshot (0,0 top-left, 1000,1000 bottom-right). Aim for the exact center of the target.',
    '',
    'How to work fast:',
    '- Take the shortest reliable path. Prefer open_app, open_url and keyboard shortcuts over clicking through menus.',
    '- When the target is in the element list, use click_element instead of click: it is exact.',
    `- You may call up to ${MAX_BATCH} tools in one turn when you are sure of the result without looking, e.g. click a search box, type_text with press_enter. They run in order. Put ask_user or done in a turn on their own.`,
    '- Only wait when a page or app is visibly still loading.',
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
   * deps: gemini, settings, platform, capture(), overlay {show, hide, moveTo(x,y), pulse(x,y), setLabel(text), think(on)},
   *       confirm(question) -> Promise<bool>, onStatus(s), getCursor() -> {x,y}, openExternal(url),
   *       elements?(shot) -> Promise<{title, items:[{id,type,name,x,y,sx,sy}]}|null>,
   *       lessons?() -> [{text}], learn?(text)
   */
  constructor(deps) {
    this.d = { ...deps, overlay: { think() {}, ...deps.overlay } };
    this.running = false;
    this.stopRequested = false;
    this.controller = null;
  }

  stop(reason = 'Stopped.') {
    if (!this.running) return;
    this.stopRequested = reason;
    if (this.controller) this.controller.abort();
  }

  _userMovedMouse() {
    if (!this.lastPos) return false;
    const p = this.d.getCursor();
    return Math.hypot(p.x - this.lastPos.x, p.y - this.lastPos.y) > 60;
  }

  _toScreen(shot, nx, ny) {
    const x = shot.bounds.x + (Math.max(0, Math.min(1000, Number(nx))) / 1000) * shot.bounds.width;
    const y = shot.bounds.y + (Math.max(0, Math.min(1000, Number(ny))) / 1000) * shot.bounds.height;
    return { x: Math.round(x), y: Math.round(y) };
  }

  async _clickAt(p, a, shot) {
    const { platform, overlay } = this.d;
    await overlay.moveTo(p.x, p.y);
    if (this.stopRequested) return { stopped: true };
    overlay.pulse(p.x, p.y);
    await platform.input.click(p.x, p.y, { button: a.button === 'right' ? 'right' : 'left', count: a.double ? 2 : 1, scale: shot.scaleFactor });
    this.lastPos = p;
    await sleep(220);
    return { clicked: true };
  }

  async _act(call, shot, elements) {
    const { platform, overlay } = this.d;
    const a = call.args || {};
    switch (call.name) {
      case 'click_element': {
        const el = elements && elements.items && elements.items.find((e) => e.id === Number(a.id));
        if (!el) return { error: `No element with id ${a.id} on this screen. Use click with coordinates instead.` };
        const p = el.sx != null ? { x: el.sx, y: el.sy } : this._toScreen(shot, el.x, el.y);
        const out = await this._clickAt(p, a, shot);
        return out.stopped ? out : { clicked: el.name || el.type };
      }
      case 'click':
        return this._clickAt(this._toScreen(shot, a.x, a.y), a, shot);
      case 'type_text': {
        await platform.input.type(String(a.text || ''));
        if (a.press_enter) await platform.input.keys('enter');
        await sleep(a.press_enter ? 350 : 120);
        return { typed: true };
      }
      case 'press_keys': {
        await platform.input.keys(String(a.keys || ''));
        await sleep(/^(win|super|meta|cmd\+space)$/i.test(String(a.keys).trim()) ? 450 : 250);
        return { pressed: a.keys };
      }
      case 'scroll': {
        if (a.x != null && a.y != null) {
          const p = this._toScreen(shot, a.x, a.y);
          await overlay.moveTo(p.x, p.y);
          await platform.input.move(p.x, p.y, shot.scaleFactor);
          this.lastPos = p;
        }
        await platform.input.scroll(a.direction === 'up' ? 'up' : 'down', Math.max(1, Math.min(10, Math.round(a.amount || 5))));
        await sleep(250);
        return { scrolled: a.direction };
      }
      case 'open_app': {
        const name = await platform.openApp(a.name);
        await sleep(1600);
        return { opened: name };
      }
      case 'open_url': {
        let url = String(a.url || '');
        if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
        await this.d.openExternal(url);
        await sleep(1600);
        return { opened: url };
      }
      case 'wait': {
        await sleep(Math.max(0.5, Math.min(8, Number(a.seconds) || 1.5)) * 1000);
        return { waited: true };
      }
      case 'ask_user': {
        overlay.think(false);
        const yes = await this.d.confirm(String(a.question || 'Continue?'));
        // The user may have moved the mouse to answer; don't treat that as a takeover.
        this.lastPos = this.d.getCursor();
        return { answer: yes ? 'yes' : 'no' };
      }
      default:
        return { error: `unknown action ${call.name}` };
    }
  }

  _pruneScreenshots(history, keep = 2) {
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
      thinkingLevel: smart ? undefined : 'low'
    };
  }

  async _elements(shot) {
    if (!this.d.elements) return null;
    try {
      return await Promise.race([this.d.elements(shot), sleep(1200).then(() => null)]);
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
    const { model, thinkingLevel } = this._model();
    const history = [];
    const log = [];
    let result = { success: false, summary: 'I stopped before finishing.' };
    this.lastPos = this.d.getCursor();

    try {
      overlay.show();
      overlay.think(true);
      onStatus({ phase: 'start', step: 0, max: maxSteps, note: 'Looking at the screen', task });
      let pending = [];
      let actions = 0;

      for (let step = 1; step <= maxSteps; step++) {
        if (this.stopRequested) break;
        if (this._userMovedMouse()) {
          this.stopRequested = 'You moved the mouse, so I handed control back to you.';
          break;
        }
        const shot = await capture();
        const elements = await this._elements(shot);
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
          thinkingLevel,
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
          else if (this.stopRequested || (i > 0 && this._userMovedMouse())) {
            if (!this.stopRequested) this.stopRequested = 'You moved the mouse, so I handed control back to you.';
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
          }
          responses.push(functionResponsePart(call.name, out, call.id));
        }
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
    if (!/moved the mouse|Escape|^Stopped/.test(result.summary)) this._reflect(task, log, result);
    return result;
  }
}

function stripNote(args) {
  const { note, ...rest } = args || {};
  return rest;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { GhostAgent, GHOST_TOOLS, ghostSystemPrompt, pickLessons, describeElements, MAX_BATCH, MAX_LESSONS };
