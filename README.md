# Jarvis

<p align="center">
  <a href="https://github.com/rayan-afkkk/Jarvis/releases/download/latest/Jarvis-Setup.exe"><img src="https://img.shields.io/badge/Download%20for%20Windows-Jarvis--Setup.exe-0078D6?style=for-the-badge&logo=windows&logoColor=white" alt="Download Jarvis for Windows" height="56"></a>
</p>
<p align="center">
  <a href="https://github.com/rayan-afkkk/Jarvis/releases/download/latest/Jarvis-Mac-arm64.dmg"><img src="https://img.shields.io/badge/Mac-Apple%20silicon-111111?style=for-the-badge&logo=apple&logoColor=white" alt="Download for Mac (Apple silicon)"></a>
  <a href="https://github.com/rayan-afkkk/Jarvis/releases/download/latest/Jarvis-Mac-x64.dmg"><img src="https://img.shields.io/badge/Mac-Intel-444444?style=for-the-badge&logo=apple&logoColor=white" alt="Download for Mac (Intel)"></a>
  <a href="https://github.com/rayan-afkkk/Jarvis/releases/download/latest/Jarvis-Linux.AppImage"><img src="https://img.shields.io/badge/Linux-AppImage-E95420?style=for-the-badge&logo=linux&logoColor=white" alt="Download for Linux"></a>
</p>
<p align="center"><sub>Always the newest build · <a href="https://github.com/rayan-afkkk/Jarvis/releases/tag/latest">all downloads</a></sub></p>

An always-on desktop assistant for your laptop. Say **"Hey Jarvis"** and it greets you from a small notch at the top of your screen. Talk to it, and when there's real work to do, say **"spawn ghost cursor and…"**: a glowing ghost cursor takes over the mouse and keyboard and does the task for you.

Powered by the **Gemini API**. Runs on **Windows, macOS and Linux**.

## What it does

| | |
|---|---|
| **"Hey Jarvis"** | The wake word is detected on your laptop (nothing is sent anywhere until it hears it). Say it alone and Jarvis greets you and listens, or say it with the command in one breath: "Hey Jarvis, open Spotify". Double clap is still there as an option (typing on the keyboard is ignored). |
| **Realtime conversation** | Talks with you live, like a phone call: your voice streams to Gemini's native-audio model and the answer starts in a fraction of a second. Cut in any time and it stops and listens. It still uses all its tools mid-conversation, and hangs up by itself when you go quiet. Falls back to the standard voice if your key has no realtime model. |
| **Sees your screen** | "What's this error?", "summarize this page", "what did James say in this email?": Jarvis looks at your screen and knows which app you're in. Highlight text and say "rewrite this more politely" or "translate this to Urdu", and it writes the result straight back into your app. It never sends anything itself. |
| **Shows you where things are** | "Where's the export button?", "how do I add a filter here?", "what does this icon do?": Jarvis dims the screen, puts a glowing numbered box around the right buttons (in order, for how-to questions) with a short note next to each, and explains it out loud. The boxes fade after a few seconds. On Windows it snaps the boxes onto the real controls. |
| **Updates itself** | Every new build reaches you over the air. On Windows and Linux Jarvis downloads it quietly and installs it while you're away from the laptop (or say "update yourself", or press *Restart to update* in the Command Center). On Mac it tells you a new version is out and opens the download. Turn it off in *Settings → Updates*. |
| **Music and windows in the notch** | When Spotify (or any player) is playing, the notch turns into a little player with the cover, the song and a beat. Hover it for previous / pause / next. Click it to open the hub: **Home** (player plus your open windows), **Now Playing** (big cover, seek bar, shuffle, repeat, volume) and **Windows** (live thumbnails of every open window: search, switch, minimize or close, all from the keyboard). `Ctrl + Alt + Space` opens the window switcher from anywhere, or just say "switch to Chrome", "minimize Spotify", "what song is this?". |
| **Notifications in the notch** | WhatsApp, Mail, Teams, Slack and browser notifications drop into the notch with the app icon and a countdown. **Reply** by voice, have Jarvis **read** them out, or ask "what did I miss?". Do-not-disturb collects them quietly. |
| **The notch** | A small floating island at the top of the screen (on a Mac it hangs from the edge like a real notch). It stretches for quick status and springs open into a card when you tap it, wake it, or Jarvis needs you. While idle it shows a running timer and a dot for unread notifications. You can type commands into it too. |
| **Ghost cursor** | Looks at your screen, plans, and clicks/types/scrolls to finish multi-step tasks in any app or site. It has **its own pointer**: your mouse stays where you left it. On Windows it presses buttons, tabs, checkboxes and menus and fills text fields straight through the app's controls (UI Automation), without touching your mouse at all; for anything else it borrows the pointer for a few milliseconds and puts it right back. It waits only as long as the screen is still changing, chains several actions per step, and shows up in screen recordings. Press **Esc** or hit stop to take over. It always asks before sending, buying, deleting or posting. |
| **Ghost training** | After each run the ghost writes itself a short tip (e.g. "In Spotify, ctrl+L focuses search") and uses it next time. You can teach it too: say "teach the ghost that my WhatsApp is the desktop app", or add tips under **Memory → Ghost training**. |
| **Voice + chat** | Speak or type. Understands English, Urdu and Hindi mixed together. Replies out loud in a natural Gemini voice (30 voices to choose from, or the offline system voice). Short, plain answers, no movie-butler lines. After answering, it keeps listening for a few seconds for follow-ups. |
| **Real actions** | Open/close apps, open sites, Google/YouTube search, play a song on YouTube, play/pause/next, volume, weather, timers, reminders, find & open files, clipboard, screenshots, lock screen, system status. |
| **Routines** | One phrase, many actions: "run study mode" opens your stuff and plays lofi. Edit them in the Command Center. |
| **Memory** | "Remember my study block is 8 to 10 PM." Jarvis uses it later. View or delete memories anytime. |
| **Always alive** | Lives in the tray, starts with your laptop, and keeps running until you choose **Shut down Jarvis**. |
| **Command Center** | Settings, wake triggers with a live mic meter, activity log, upcoming reminders, skills on/off, routines and memory. |

## Install

1. Go to the repo's **Releases** page → **Jarvis (latest build)** (every push updates it) and download:
   - Windows: `Jarvis-Setup.exe`
   - Mac: `Jarvis-Mac-arm64.dmg` (Apple silicon) or `Jarvis-Mac-x64.dmg` (Intel)
   - Linux: `Jarvis-Linux.AppImage`
2. Get a Gemini API key at [aistudio.google.com](https://aistudio.google.com) → **Get API key**.
3. Open Jarvis. The Command Center opens on **Settings**: paste the key and press **Save**. Jarvis checks it and loads your available models.
4. Set your **home city** (for weather) and what Jarvis should **call you**.
5. Say **"Hey Jarvis"**.

> **Unsigned builds.** The installers aren't code-signed (that costs money), so:
> - **Windows** SmartScreen may say "Windows protected your PC" → *More info* → *Run anyway*.
> - **macOS** may say the app "is damaged" or "can't be opened". Drag it to Applications, then run `xattr -cr /Applications/Jarvis.app` in Terminal once.

### Updates

You only download Jarvis by hand once. After that it checks this repo's **latest** release every few hours, and each new build installs itself (Windows and Linux AppImage) while you're away from the computer. Macs get a "new version is out" note in the notch instead, because unsigned Mac apps can't replace themselves.

### Permissions

- **Microphone**: needed for the wake word and voice. Approve it when asked.
- **Notifications**: on Windows and Linux Jarvis reads them with no setup. On macOS give Jarvis **Full Disk Access** (*System Settings → Privacy & Security*) so it can read Notification Center.
- **macOS only**: for the ghost cursor, allow Jarvis in *System Settings → Privacy & Security* → **Accessibility** (mouse/keyboard) and **Screen Recording** (so it can see the screen). Jarvis opens these prompts the first time you spawn the ghost.
- **macOS, music and windows in the notch**: the first time, macOS asks to let Jarvis control Spotify/Music and System Events. Say OK.
- **Linux**: the ghost cursor uses `xdotool` (X11); volume uses `pactl`; music uses `playerctl`; the window switcher uses `wmctrl`. Install them with your package manager.

## Using it

| Do this | What happens |
|---|---|
| "Hey Jarvis" | Greeting, then Jarvis listens |
| "Hey Jarvis, what's the weather?" | Skips the greeting and answers |
| `Ctrl + Shift + Space` (`⌘ + Shift + Space` on Mac) | Talk without the wake word (change it in Settings) |
| Click the notch | Opens the hub: music, open windows, Talk, and a box to type a command (right-click goes straight to the type box) |
| `Ctrl + Alt + Space` (`⌘ + Option + Space` on Mac) | Window switcher in the notch: type to search, arrows to pick, Enter to switch |
| "Switch to Chrome" / "minimize Spotify" / "show my windows" | Switches, minimizes or lists your windows |
| "What song is this?" / "next song" / "shuffle" | Spotify first, otherwise whatever is playing |
| "Open Spotify and play some lofi" | Opens apps and plays music |
| "Remind me in 20 minutes to stretch" | Notch, voice and notification when it's due |
| "What's the weather tomorrow?" | Uses your home city |
| "Remember I like my coffee black" | Saved to Memory |
| "Run study mode" | Runs that routine |
| "Spawn ghost cursor and make a Word doc with 3 tips for exam prep" | The ghost does it on screen |
| "What did James say?" / "what did I miss?" | Reads your recent notifications |
| "What's this?" / "explain this error" | Looks at your screen and answers |
| (select text) "Fix the grammar in this" | Rewrites it in place |
| "Where's the share button?" / "How do I add a filter here?" | Highlights it on screen and explains it |
| "Turn on do not disturb" | Notifications are collected quietly |
| "Stop" / "never mind" | Cancels and goes quiet |

### Ghost cursor safety

- It's instructed to **ask you** (in the notch and out loud, so you can just say yes or no, even while it's still asking) before anything hard to undo. It's an AI, so keep an eye on it for important stuff.
- It's told to **never type passwords or card details**. If a login is needed it asks you to do it.
- **Esc** or the stop button in the notch **stops the ghost** and hands control back to you. Moving your own mouse doesn't stop it (it has its own pointer), but avoid typing into other windows while it types.
- It stops after a step limit (30 by default, change it in Settings).
- It only controls your **main screen**.

### Privacy

- The wake word and clap detection run fully on your laptop. Audio is only recorded **after** you wake Jarvis, and that clip is sent to Gemini to understand what you said.
- Screenshots are sent to Gemini **only** while the ghost cursor is working, or when you ask about your screen.
- In a realtime conversation the mic streams to Gemini **only after you wake Jarvis**, and stops when the conversation ends (when you go quiet, say "bye", or press the hotkey).
- Reading a selection briefly uses the clipboard (Ctrl/⌘+C) and puts your own clipboard back right after.
- Notifications are read on your laptop and only shown in the notch. Their text goes to Gemini only when you ask about them or reply.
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

The **Build Jarvis** workflow runs on every push: tests, then Windows/Mac/Linux installers, which it puts on the **latest** release on the Releases page. To publish a numbered release:

```bash
npm version patch          # bumps package.json and creates a tag like v0.1.1
git push --follow-tags
```

The tag push builds everything and puts the installers on a new release named after the tag.

### How it's built

```
src/
  main/                 Electron main process
    main.js             windows, tray, hotkey, the clap → greet → listen → think → speak flow
    assistant.js        Gemini chat with function calling (keeps thought signatures intact)
    live.js             realtime voice: one Gemini Live WebSocket session per conversation
    updater.js          over-the-air updates from the repo's latest release
    pointer.js          "where is X?": finds things on a screenshot and turns them into highlight boxes
    hub.js              the notch hub: now playing (polled from the OS) and the open-windows list
    tools.js            every action Jarvis can take, as Gemini function declarations
    ghost.js            ghost cursor: screenshot (+ UI elements) → Gemini picks actions → glide + do them; learns tips
    tts.js              natural voice: Gemini TTS, model auto-discovery, sentence pipelining, cache
    gemini.js           tiny REST client (generateContent, models.list)
    platform/           OS control: mouse/keyboard, volume, media keys, apps (Windows uses a
                        persistent PowerShell + SendInput helper; macOS uses JXA/AppleScript)
    scheduler.js        timers & reminders      weather.js   Open-Meteo (no key)
    notifications.js    reads the OS notification store (Windows/macOS) or D-Bus (Linux)
  renderer/
    notch/              the notch UI and its spring animations
    center/             Command Center window
    listener/           hidden window that owns the mic and the voice
    overlay/            full-screen click-through layer that draws the ghost cursor
    shared/             wake word, clap detector, WAV encoder, base styles
    wakeword/           the "Hey Jarvis" models
```

The wake word uses [openWakeWord](https://github.com/dscripka/openWakeWord) models (CC BY-NC-SA 4.0, non-commercial) run with ONNX Runtime; see `src/renderer/wakeword/README.md`.

Models are configurable: by default Jarvis uses `gemini-flash-latest` for chat and for the ghost cursor (fast mode). Turn on **Ghost smart mode** in Settings to use `gemini-pro-latest` for tricky apps. The voice picks the newest Gemini TTS model your key can use. Use **Load my models** in Settings to pick any model your key can access.

### Not done yet

- Ghost cursor on secondary monitors
- Signed/notarized installers
