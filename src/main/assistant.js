'use strict';
// The conversational brain: Gemini + function calling over the tools in tools.js.
const os = require('os');
const { functionResponsePart } = require('./gemini');

const MAX_ROUNDS = 8;
const HISTORY_IDLE_RESET_MS = 10 * 60 * 1000;

function osName() {
  return { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform;
}

class Assistant {
  constructor({ gemini, settings, data, tools, scheduler, onStatus }) {
    this.gemini = gemini;
    this.settings = settings;
    this.data = data;
    this.tools = tools;
    this.scheduler = scheduler;
    this.onStatus = onStatus || (() => {});
    this.history = [];
    this.lastAt = 0;
    this.controller = null;
  }

  reset() {
    this.history = [];
  }

  cancel() {
    if (this.controller) this.controller.abort();
  }

  systemPrompt() {
    const s = this.settings;
    const title = s.get('userTitle');
    const name = s.get('userName');
    const memories = (this.data.get('memories') || []).map((m) => `- ${m.text}`).join('\n') || '- (nothing yet)';
    const routines = (s.get('routines') || []).map((r) => `- ${r.name}: ${r.description || ''}`).join('\n') || '- (none)';
    const reminders = this.scheduler
      .list()
      .slice(0, 5)
      .map((r) => `- ${r.text} at ${new Date(r.at).toLocaleString()}`)
      .join('\n') || '- (none)';
    const now = new Date();
    return [
      `You are Jarvis, an AI assistant that lives on the user's ${osName()} laptop and can control it through tools.`,
      title ? `Call the user "${title}", sparingly.` : name ? `The user's name is ${name}. Use it rarely, only when it feels natural.` : 'Don\'t use honorifics like "sir".',
      '',
      'How you talk:',
      '- Your replies are spoken aloud by a natural voice and shown in a small notch at the top of the screen.',
      '- Talk like a sharp, relaxed friend who is good with computers: plain modern language, contractions, no formality.',
      '- Be brief. Usually one short sentence; two at most. Lead with the answer or the result.',
      '- No movie-butler lines, no "at your service", no "certainly", no "right away", no filler like "Great question". Never announce what you are about to do at length.',
      '- After an action, a few words is enough: "Done.", "Opened Spotify.", "Timer set for ten minutes."',
      '- No markdown, bullet points, emojis or raw URLs.',
      '- The user may speak English, Urdu, Hindi or a mix. Reply in English unless they mostly speak Urdu or Hindi; then reply in Roman Urdu.',
      '',
      'How you act:',
      '- When a tool can do what the user wants, call it immediately instead of explaining how. Chain several tools if needed.',
      '- After tools run, confirm briefly what you did. If a tool returns an error, say what went wrong in plain words.',
      '- For multi-step work inside apps or websites (clicking, typing, filling forms, writing documents), call start_ghost_task with a complete, specific task.',
      '- Use remember when the user shares a lasting preference or fact about themselves, or asks you to remember something.',
      '- Never make up facts about the user\'s files, schedule or screen. Use tools, or say you don\'t know.',
      '- Never help with anything harmful, and never try to bypass logins, payments or security prompts.',
      '',
      `Current local time: ${now.toLocaleString()} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`,
      `Home city: ${s.get('city') || 'not set'}.`,
      `Computer: ${os.hostname()}.`,
      '',
      'What you remember about the user:',
      memories,
      '',
      'Saved routines:',
      routines,
      '',
      'Upcoming reminders:',
      reminders
    ].join('\n');
  }

  _trimHistory() {
    const MAX = 40;
    if (this.history.length <= MAX) return;
    // Cut only at a plain user text turn so function calls stay paired with their responses.
    let cut = this.history.length - MAX;
    while (cut < this.history.length) {
      const c = this.history[cut];
      if (c.role === 'user' && c.parts.some((p) => typeof p.text === 'string')) break;
      cut++;
    }
    this.history = this.history.slice(cut);
  }

  /**
   * Handle one user message. Returns { reply, actions }.
   */
  async handle(text, { source = 'voice' } = {}) {
    if (Date.now() - this.lastAt > HISTORY_IDLE_RESET_MS) this.reset();
    this.lastAt = Date.now();
    this.cancel();
    const controller = new AbortController();
    this.controller = controller;

    const tools = this.tools.enabledDeclarations();
    this.history.push({ role: 'user', parts: [{ text: source === 'typed' ? text : `(spoken) ${text}` }] });
    const actions = [];
    let reply = '';

    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const res = await this.gemini.generate({
          model: this.settings.get('chatModel'),
          system: this.systemPrompt(),
          contents: this.history,
          tools,
          thinkingLevel: 'low',
          signal: controller.signal
        });
        if (res.content.parts && res.content.parts.length) this.history.push(res.content);

        if (!res.calls.length) {
          reply = res.text || (actions.length ? 'Done.' : "Sorry, I didn't catch a useful answer there.");
          break;
        }

        const responseParts = [];
        for (const call of res.calls) {
          this.onStatus({ type: 'tool', name: call.name, args: call.args });
          const result = await this.tools.run(call.name, call.args);
          actions.push({ name: call.name, args: call.args, result });
          responseParts.push(functionResponsePart(call.name, result, call.id));
        }
        this.history.push({ role: 'user', parts: responseParts });
        if (round === MAX_ROUNDS - 1) reply = 'Done.';
      }
    } catch (e) {
      // Drop the unfinished turn so the next request starts clean.
      this.reset();
      if (e.status === -1) return { reply: '', actions, cancelled: true };
      throw e;
    } finally {
      if (this.controller === controller) this.controller = null;
    }
    this._trimHistory();
    return { reply, actions };
  }
}

module.exports = { Assistant };
