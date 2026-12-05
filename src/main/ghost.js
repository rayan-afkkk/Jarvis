'use strict';
// Ghost cursor: a see-think-act loop. Screenshot -> Gemini picks ONE action -> we animate the ghost and perform it.
const { functionResponsePart } = require('./gemini');

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const N = (description) => ({ type: 'number', description });
const B = (description) => ({ type: 'boolean', description });
const NOTE = S('Very short status for the user, 2-5 words, e.g. "Opening search bar"');

const GHOST_TOOLS = [
  { name: 'click', description: 'Click at a point on the screenshot. x and y are 0-1000, relative to the screenshot width and height.', parameters: { type: 'object', properties: { x: N('0-1000 from left'), y: N('0-1000 from top'), button: S('Mouse button', { enum: ['left', 'right'] }), double: B('Double-click'), note: NOTE }, required: ['x', 'y', 'note'] } },
  { name: 'type_text', description: 'Type text at the current keyboard focus. Click the field first if needed.', parameters: { type: 'object', properties: { text: S('Text to type'), press_enter: B('Press Enter afterwards'), note: NOTE }, required: ['text', 'note'] } },
  { name: 'press_keys', description: 'Press a key or shortcut, e.g. "enter", "tab", "ctrl+l", "ctrl+s", "alt+tab", "cmd+space".', parameters: { type: 'object', properties: { keys: S('Keys joined with +'), note: NOTE }, required: ['keys', 'note'] } },
  { name: 'scroll', description: 'Scroll the page. Optionally point at x,y (0-1000) first so the right area scrolls.', parameters: { type: 'object', properties: { direction: S('up or down', { enum: ['up', 'down'] }), amount: N('1-10 notches'), x: N('0-1000'), y: N('0-1000'), note: NOTE }, required: ['direction', 'note'] } },
  { name: 'open_app', description: 'Open an installed app by name (faster than clicking around).', parameters: { type: 'object', properties: { name: S('App name'), note: NOTE }, required: ['name', 'note'] } },
  { name: 'open_url', description: 'Open a URL in the default browser (faster than typing it).', parameters: { type: 'object', properties: { url: S('URL'), note: NOTE }, required: ['url', 'note'] } },
  { name: 'wait', description: 'Wait for something to load.', parameters: { type: 'object', properties: { seconds: N('1-10'), note: NOTE }, required: ['seconds', 'note'] } },
  { name: 'ask_user', description: 'Ask the user a yes/no question. REQUIRED before sending, posting, submitting, buying, deleting, or anything hard to undo. Also use it when the user must log in or solve a captcha themselves (ask them to do it, then say yes).', parameters: { type: 'object', properties: { question: S('Short yes/no question'), note: NOTE }, required: ['question', 'note'] } },
  { name: 'done', description: 'Finish. Call when the task is complete, or when it cannot be completed.', parameters: { type: 'object', properties: { success: B('Whether the task was completed'), summary: S('One or two sentences for the user about what you did or why you stopped') }, required: ['success', 'summary'] } }
];

function ghostSystemPrompt(osName) {
  return [
    `You are the Ghost Cursor of Jarvis, controlling a ${osName} computer's mouse and keyboard to finish a task for the user.`,
    'Each turn you get a screenshot of the main screen. Look carefully, then call exactly ONE tool for the next action.',
    'Coordinates are 0-1000 on both axes, relative to the screenshot (0,0 = top-left, 1000,1000 = bottom-right). Aim for the center of the target.',
    'Prefer open_app and open_url over clicking through menus. Prefer keyboard shortcuts when they are reliable.',
    'After each action, check the new screenshot to confirm it worked before moving on. If something did not work, try a different approach; do not repeat the same failing action more than twice.',
    'Rules you must never break:',
    '- Never type passwords, card numbers or other secrets. If a login or payment is needed, use ask_user to have the user do it.',
    '- Before anything hard to undo (send, post, submit, buy, delete, overwrite, close without saving), call ask_user first and only continue if they say yes.',
    '- Stay strictly within the task. Do not browse or change anything unrelated.',
    '- If the task looks harmful or not allowed, call done with success=false and explain.',
    '- When finished, call done with a short, natural summary for the user.'
  ].join('\n');
}

class GhostAgent {
  /**
   * deps: gemini, settings, platform, capture(), overlay {show, hide, moveTo(x,y), pulse(x,y), setLabel(text)},
   *       confirm(question) -> Promise<bool>, onStatus(s), getCursor() -> {x,y}, openExternal(url)
   */
  constructor(deps) {
    this.d = deps;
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

  async _act(call, shot) {
    const { platform, overlay } = this.d;
    const a = call.args || {};
    const scale = shot.scaleFactor;
    switch (call.name) {
      case 'click': {
        const p = this._toScreen(shot, a.x, a.y);
        await overlay.moveTo(p.x, p.y);
        if (this.stopRequested) return { stopped: true };
        overlay.pulse(p.x, p.y);
        await platform.input.click(p.x, p.y, { button: a.button === 'right' ? 'right' : 'left', count: a.double ? 2 : 1, scale });
        this.lastPos = p;
        await sleep(450);
        return { clicked: true };
      }
      case 'type_text': {
        await platform.input.type(String(a.text || ''));
        if (a.press_enter) await platform.input.keys('enter');
        await sleep(400);
        return { typed: true };
      }
      case 'press_keys': {
        await platform.input.keys(String(a.keys || ''));
        await sleep(450);
        return { pressed: a.keys };
      }
      case 'scroll': {
        if (a.x != null && a.y != null) {
          const p = this._toScreen(shot, a.x, a.y);
          await overlay.moveTo(p.x, p.y);
          await platform.input.move(p.x, p.y, scale);
          this.lastPos = p;
        }
        await platform.input.scroll(a.direction === 'up' ? 'up' : 'down', Math.max(1, Math.min(10, Math.round(a.amount || 5))));
        await sleep(400);
        return { scrolled: a.direction };
      }
      case 'open_app': {
        const name = await platform.openApp(a.name);
        await sleep(2500);
        return { opened: name };
      }
      case 'open_url': {
        let url = String(a.url || '');
        if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
        await this.d.openExternal(url);
        await sleep(2500);
        return { opened: url };
      }
      case 'wait': {
        await sleep(Math.max(1, Math.min(10, Number(a.seconds) || 2)) * 1000);
        return { waited: true };
      }
      case 'ask_user': {
        const yes = await this.d.confirm(String(a.question || 'Continue?'));
        // The user may have moved the mouse to answer; don't treat that as a takeover.
        this.lastPos = this.d.getCursor();
        return { answer: yes ? 'yes' : 'no' };
      }
      default:
        return { error: `unknown action ${call.name}` };
    }
  }

  _pruneScreenshots(history, keep = 3) {
    let seen = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      const c = history[i];
      if (c.role !== 'user') continue;
      for (let j = 0; j < c.parts.length; j++) {
        if (c.parts[j].inlineData) {
          seen++;
          if (seen > keep) c.parts[j] = { text: '[older screenshot removed]' };
        }
      }
    }
  }

  async run(task) {
    if (this.running) throw new Error('The ghost cursor is already working on something.');
    const { gemini, settings, overlay, onStatus, capture } = this.d;
    this.running = true;
    this.stopRequested = false;
    this.controller = new AbortController();
    const maxSteps = settings.get('safety.ghostMaxSteps') || 30;
    const osName = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform;
    const history = [];
    let result = { success: false, summary: 'I stopped before finishing.' };
    this.lastPos = this.d.getCursor();

    try {
      overlay.show();
      onStatus({ phase: 'start', step: 0, max: maxSteps, note: 'Looking at the screen', task });
      let pending = [];

      for (let step = 1; step <= maxSteps; step++) {
        if (this.stopRequested) break;
        if (this._userMovedMouse()) {
          this.stopRequested = 'You moved the mouse, so I handed control back to you.';
          break;
        }
        const shot = await capture();
        const parts = [...pending];
        pending = [];
        parts.push({ text: step === 1 ? `Task: ${task}\n\nStep 1. Here is the current screen.` : `Step ${step} of at most ${maxSteps}. Screen after your last action:` });
        parts.push({ inlineData: { mimeType: 'image/jpeg', data: shot.jpegBase64 } });
        history.push({ role: 'user', parts });
        this._pruneScreenshots(history);

        onStatus({ phase: 'thinking', step, max: maxSteps, note: step === 1 ? 'Planning' : 'Checking screen' });
        const res = await gemini.generate({
          model: settings.get('ghostModel'),
          system: ghostSystemPrompt(osName),
          contents: history,
          tools: GHOST_TOOLS,
          toolMode: 'ANY',
          signal: this.controller.signal,
          timeoutMs: 90000
        });
        if (res.content.parts && res.content.parts.length) history.push(res.content);
        const call = res.calls[0];
        if (!call) {
          result = { success: false, summary: res.text || 'I got confused and stopped.' };
          break;
        }
        if (call.name === 'done') {
          result = { success: !!call.args.success, summary: String(call.args.summary || (call.args.success ? 'Done.' : 'I could not finish.')) };
          break;
        }
        const note = String(call.args.note || call.name.replace('_', ' '));
        onStatus({ phase: 'acting', step, max: maxSteps, note, action: call.name });
        overlay.setLabel(note);
        if (this.stopRequested) break;
        let out;
        try {
          out = await this._act(call, shot);
        } catch (e) {
          out = { error: e.message };
        }
        // Answer every call the model made; only the first one was executed.
        pending = [
          functionResponsePart(call.name, out, call.id),
          ...res.calls.slice(1).map((extra) => functionResponsePart(extra.name, { skipped: 'Only one action per turn. Look at the new screen first.' }, extra.id))
        ];
        if (step === maxSteps) result = { success: false, summary: `I hit the ${maxSteps}-step limit before finishing.` };
      }
      if (this.stopRequested) result = { success: false, summary: typeof this.stopRequested === 'string' ? this.stopRequested : 'Stopped.' };
    } catch (e) {
      if (this.stopRequested) result = { success: false, summary: typeof this.stopRequested === 'string' ? this.stopRequested : 'Stopped.' };
      else result = { success: false, summary: `The ghost hit a problem: ${e.message}` };
    } finally {
      overlay.hide();
      this.running = false;
      this.controller = null;
      onStatus({ phase: 'end', ...result });
    }
    return result;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { GhostAgent, GHOST_TOOLS, ghostSystemPrompt };
