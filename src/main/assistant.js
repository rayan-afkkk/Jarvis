'use strict';
// The conversational brain: Gemini + function calling over the tools in tools.js.
const os = require('os');
const { functionResponsePart } = require('./gemini');

const MAX_ROUNDS = 8;
const AUDIO_NOTE =
  '(Voice message above. Listen carefully: it may mix English, Urdu and Hindi, and may have background noise. ' +
  'If you genuinely could not make out what they want, ask a short clarifying question instead of guessing.)';

function shortTime(ms) {
  const d = new Date(ms);
  const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return t;
  const tmr = new Date(today.getTime() + 86400000);
  if (d.toDateString() === tmr.toDateString()) return `${t} tomorrow`;
  return `${t} on ${d.toLocaleDateString([], { weekday: 'long' })}`;
}

function spokenDuration(sec) {
  sec = Math.round(Number(sec) || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const part = (n, w) => (n ? `${n} ${w}${n === 1 ? '' : 's'}` : '');
  return [part(h, 'hour'), part(m, 'minute'), h ? '' : part(s, 'second')].filter(Boolean).join(' ') || '0 seconds';
}

/**
 * A spoken confirmation for simple actions, so we can skip a second model round trip.
 * Returns null when the model should phrase the answer itself (info lookups, errors, nothing found).
 */
function quickReply(name, args = {}, result = {}) {
  if (!result || result.error || result.cancelled) return null;
  switch (name) {
    case 'open_app':
      return `Opened ${result.opened || args.name}.`;
    case 'close_app':
      return `Closed ${result.closed || args.name}.`;
    case 'open_path':
      return `Opened ${String(result.opened || '').split(/[\\/]/).pop() || 'it'}.`;
    case 'open_url':
      return 'Opened it.';
    case 'web_search':
      return args.site === 'youtube' ? "Here's YouTube." : 'Here you go.';
    case 'play_youtube':
      return result.playing ? 'Playing it.' : "Here's what YouTube found.";
    case 'media_control':
      return { play: 'Playing.', pause: 'Paused.', next: 'Skipped.', previous: 'Going back.', shuffle: 'Shuffle toggled.', repeat: 'Repeat changed.' }[args.action] || 'Done.';
    case 'switch_window':
      if (result.shown) return "Here are your windows.";
      return { focus: `Switched to ${result.app || result.window || args.name}.`, minimize: 'Minimized.', close: 'Closed it.' }[result.done] || null;
    case 'volume':
      if (args.action === 'mute') return 'Muted.';
      if (args.action === 'unmute') return 'Unmuted.';
      return result.volume != null ? `Volume ${result.volume}.` : 'Done.';
    case 'set_timer':
      return `Timer set for ${spokenDuration(args.seconds)}.`;
    case 'set_reminder':
      if (args.minutes_from_now != null) return `I'll remind you in ${spokenDuration(Number(args.minutes_from_now) * 60)}.`;
      return args.at ? `I'll remind you at ${shortTime(new Date(args.at).getTime())}.` : 'Reminder set.';
    case 'cancel_reminder':
      return result.cancelled ? 'Cancelled.' : null;
    case 'remember':
      return 'Got it.';
    case 'forget':
      return result.removed ? 'Forgotten.' : null;
    case 'lock_screen':
      return 'Locking.';
    case 'take_screenshot':
      return 'Screenshot saved.';
    case 'clipboard':
      return args.action === 'write' ? 'Copied.' : null;
    case 'start_ghost_task':
      return 'On it.';
    case 'write_text':
      return result.written ? 'Done.' : null;
    case 'teach_ghost':
      return "Got it. The ghost will remember that.";
    case 'do_not_disturb':
      return result.doNotDisturb ? 'Do not disturb is on.' : 'Do not disturb is off.';
    case 'run_routine':
      return result.sayToUser || (result.ran ? `${result.ran} is on.` : null);
    default:
      return null;
  }
}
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
      '- You can see the screen: when the user refers to something they are looking at ("this", "here", "what does it say", "reply to this"), call look_at_screen first instead of asking them to describe it.',
      '- "Switch to X", "go to my X window", "minimize X": call switch_window. "Show my windows": switch_window with no name. "What song is this": now_playing.',
      '- When they ask where something is on screen, what a button or icon does, or how to do something in the app they are in, call point_out: it highlights it on screen. Then say where to look and how it works in a sentence or two.',
      '- For a selection ("rewrite this", "translate what I highlighted") use get_selected_text, then write_text to put the result back if they want it in the app; otherwise just say it.',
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
   * Handle one user message: text, or a recorded voice clip (audio = base64 WAV) that the model hears
   * directly. Returns { reply, actions, userTurn }.
   * quickOk() says whether a simple action may be confirmed locally, skipping the second round trip.
   */
  async handle(text, { source = 'voice', audio = null, quickOk = () => false, context = '' } = {}) {
    if (Date.now() - this.lastAt > HISTORY_IDLE_RESET_MS) this.reset();
    this.lastAt = Date.now();
    this.cancel();
    const controller = new AbortController();
    this.controller = controller;

    const tools = this.tools.enabledDeclarations();
    const ctxNote = context ? `(${context})\n` : '';
    const userTurn = audio
      ? { role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: audio } }, { text: ctxNote + AUDIO_NOTE }] }
      : { role: 'user', parts: [{ text: ctxNote + (source === 'typed' ? text : `(spoken) ${text}`) }] };
    this.history.push(userTurn);
    this.currentTurn = userTurn;
    const actions = [];
    let reply = '';
    // Short commands ("open spotify", "what's the time") need no deliberation: minimal thinking answers seconds sooner.
    // Long or multi-step typed requests get a little more.
    const deep = !audio && (String(text).length > 160 || !(await quickOk()));

    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const res = await this.gemini.generate({
          model: this.settings.get('chatModel'),
          system: this.systemPrompt(),
          contents: this.history,
          tools,
          thinkingLevel: deep ? 'low' : 'minimal',
          signal: controller.signal
        });
        if (controller.signal.aborted) throw Object.assign(new Error('Cancelled.'), { status: -1 });
        if (res.content.parts && res.content.parts.length) this.history.push(res.content);

        if (!res.calls.length) {
          reply = res.text || (actions.length ? 'Done.' : "Sorry, I didn't catch that. Say it again?");
          break;
        }

        const responseParts = [];
        const quick = [];
        for (const call of res.calls) {
          this.onStatus({ type: 'tool', name: call.name, args: call.args });
          const result = await this.tools.run(call.name, call.args);
          actions.push({ name: call.name, args: call.args, result });
          responseParts.push(functionResponsePart(call.name, result, call.id));
          quick.push(quickReply(call.name, call.args, result));
        }
        this.history.push({ role: 'user', parts: responseParts });
        // Simple, successful actions: confirm right away instead of asking the model to phrase it.
        if (quick.every(Boolean) && (await quickOk())) {
          reply = res.text || [...new Set(quick)].slice(0, 2).join(' ');
          this.history.push({ role: 'model', parts: [{ text: reply }] });
          break;
        }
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

  /** Swap a voice clip in the history for its transcript once we have it (keeps later requests small). */
  setHeard(turn, transcript) {
    if (!turn || !transcript) return;
    const ctx = turn.parts.find((p) => typeof p.text === 'string' && /^\(/.test(p.text) && p.text.includes('\n'));
    const note = ctx ? ctx.text.slice(0, ctx.text.indexOf('\n') + 1) : '';
    turn.parts = [{ text: `${note}(spoken) ${transcript}` }];
  }
}

module.exports = { Assistant, quickReply, spokenDuration };
