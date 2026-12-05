# Jarvis

An always-on desktop assistant for your laptop. **Clap twice** and Jarvis greets you from a small notch at the top of your screen. Talk to it, and when there's real work to do, say **"spawn ghost cursor and…"**: a glowing ghost cursor takes over the mouse and keyboard and does the task for you.

Powered by the **Gemini API**. Runs on **Windows, macOS and Linux**.

## What it does

| | |
|---|---|
| **Double-clap wake** | Listens for two claps (on-device, nothing is sent anywhere). Jarvis greets you with the weather and your next reminder, then listens. |
| **The notch** | A small floating island at the top of the screen (on a Mac it hangs from the edge like a real notch). It stretches for quick status and springs open into a card when you tap it, clap, or Jarvis needs you. You can type commands into it too. |
| **Ghost cursor** | Looks at your screen, plans, and clicks/types/scrolls to finish multi-step tasks in any app or site. It glides to each target and can chain several actions per step. On Windows it also reads the app's buttons and fields (UI Automation) so it clicks exactly. Press **Esc**, hit stop, or grab your mouse to take over. It always asks before sending, buying, deleting or posting. |
| **Ghost training** | After each run the ghost writes itself a short tip (e.g. "In Spotify, ctrl+L focuses search") and uses it next time. You can teach it too: say "teach the ghost that my WhatsApp is the desktop app", or add tips under **Memory → Ghost training**. |
| **Voice + chat** | Speak or type. Understands English, Urdu and Hindi mixed together. Replies out loud in a natural Gemini voice (30 voices to choose from, or the offline system voice). Short, plain answers, no movie-butler lines. After answering, it keeps listening for a few seconds for follow-ups. |
| **Real actions** | Open/close apps, open sites, Google/YouTube search, play a song on YouTube, play/pause/next, volume, weather, timers, reminders, find & open files, clipboard, screenshots, lock screen, system status. |
| **Routines** | One phrase, many actions: "run study mode" opens your stuff and plays lofi. Edit them in the Command Center. |
| **Memory** | "Remember my study block is 8 to 10 PM." Jarvis uses it later. View or delete memories anytime. |
| **Always alive** | Lives in the tray, starts with your laptop, and keeps running until you choose **Shut down Jarvis**. |
| **Command Center** | Settings, wake triggers with a live mic meter, activity log, upcoming reminders, skills on/off, routines and memory. |

## Install

1. Go to the repo's **Releases** page (or the **Actions** tab → latest run → *Artifacts*) and download:
   - Windows: `Jarvis-Setup-x.y.z.exe`
   - Mac: `Jarvis-x.y.z-arm64.dmg` (Apple silicon) or `-x64.dmg` (Intel)
   - Linux: `Jarvis-x.y.z.AppImage`
2. Get a Gemini API key at [aistudio.google.com](https://aistudio.google.com) → **Get API key**.
3. Open Jarvis. The Command Center opens on **Settings**: paste the key and press **Save**. Jarvis checks it and loads your available models.
4. Set your **home city** (for weather) and what Jarvis should **call you**.
5. Clap twice. 👏👏

> **Unsigned builds.** The installers aren't code-signed (that costs money), so:
> - **Windows** SmartScreen may say "Windows protected your PC" → *More info* → *Run anyway*.
> - **macOS** may say the app "is damaged" or "can't be opened". Drag it to Applications, then run `xattr -cr /Applications/Jarvis.app` in Terminal once.

### Permissions

- **Microphone**: needed for claps and voice. Approve it when asked.
- **macOS only**: for the ghost cursor, allow Jarvis in *System Settings → Privacy & Security* → **Accessibility** (mouse/keyboard) and **Screen Recording** (so it can see the screen). Jarvis opens these prompts the first time you spawn the ghost.
- **Linux**: the ghost cursor uses `xdotool` (X11); volume uses `pactl`; media keys use `playerctl`. Install them with your package manager.

## Using it

| Do this | What happens |
|---|---|
| 👏👏 Clap twice | Greeting, then Jarvis listens |
| `Ctrl + Shift + Space` (`⌘ + Shift + Space` on Mac) | Talk without clapping (change it in Settings) |
| Click the notch | Opens a quick box to type a command, Talk, or open the Command Center |
| "Open Spotify and play some lofi" | Opens apps and plays music |
| "Remind me in 20 minutes to stretch" | Notch, voice and notification when it's due |
| "What's the weather tomorrow?" | Uses your home city |
| "Remember I like my coffee black" | Saved to Memory |
| "Run study mode" | Runs that routine |
| "Spawn ghost cursor and make a Word doc with 3 tips for exam prep" | The ghost does it on screen |
| "Stop" / "never mind" | Cancels and goes quiet |

### Ghost cursor safety

- It's instructed to **ask you** (in the notch and out loud, so you can answer yes/no by voice) before anything hard to undo. It's an AI, so keep an eye on it for important stuff.
- It's told to **never type passwords or card details**. If a login is needed it asks you to do it.
- **Esc**, the stop button, or grabbing your mouse **stops the ghost** and hands control back to you.
- It stops after a step limit (30 by default, change it in Settings).
- It only controls your **main screen**.

### Privacy

- Clap detection runs fully on your laptop. Audio is only recorded **after** you wake Jarvis, and that clip is sent to Gemini to understand what you said.
- Screenshots are taken and sent to Gemini **only while the ghost cursor is working**.
- Your API key is stored encrypted using your OS keychain (`safeStorage`). Settings, memories, reminders and the activity log live in your user data folder.

## Development

```bash
npm install
npm start          # run Jarvis
npm test           # unit tests (clap detector, brain loop, ghost loop, tools, …)
npm run lint       # syntax check of all source files
npm run dist       # build an installer for your OS into dist/
npm run icons      # regenerate icons (needs Python + Pillow)
```

You can also set `GEMINI_API_KEY` in your environment instead of saving a key in Settings.

### Releasing

The **Build Jarvis** workflow runs on every push: tests, then Windows/Mac/Linux installers (downloadable from the run's *Artifacts*). To publish a release:

```bash
npm version patch          # bumps package.json and creates a tag like v0.1.1
git push --follow-tags
```

The tag push builds everything and attaches the installers to a new GitHub Release.

### How it's built

```
src/
  main/                 Electron main process
    main.js             windows, tray, hotkey, the clap → greet → listen → think → speak flow
    assistant.js        Gemini chat with function calling (keeps thought signatures intact)
    tools.js            every action Jarvis can take, as Gemini function declarations
    ghost.js            ghost cursor: screenshot (+ UI elements) → Gemini picks actions → glide + do them; learns tips
    tts.js              natural voice: Gemini TTS, model auto-discovery, sentence pipelining, cache
    gemini.js           tiny REST client (generateContent, models.list)
    platform/           OS control: mouse/keyboard, volume, media keys, apps (Windows uses a
                        persistent PowerShell + SendInput helper; macOS uses JXA/AppleScript)
    scheduler.js        timers & reminders      weather.js   Open-Meteo (no key)
  renderer/
    notch/              the notch UI and its spring animations
    center/             Command Center window
    listener/           hidden window that owns the mic and the voice
    overlay/            full-screen click-through layer that draws the ghost cursor
    shared/             clap detector, WAV encoder, base styles
```

Models are configurable: by default Jarvis uses `gemini-flash-latest` for chat and for the ghost cursor (fast mode). Turn on **Ghost smart mode** in Settings to use `gemini-pro-latest` for tricky apps. The voice picks the newest Gemini TTS model your key can use. Use **Load my models** in Settings to pick any model your key can access.

### Not done yet

- "Hey Jarvis" wake word (clap and hotkey work now)
- Ghost cursor on secondary monitors
- Signed/notarized installers
