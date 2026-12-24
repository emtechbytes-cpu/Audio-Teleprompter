# Audio Teleprompter

Reads your script aloud piece by piece into your earbuds, then stays silent
while you repeat each piece to the camera. Built for filming yourself talking:
you hear the line, you say the line, the camera sees you say it.

Local-first by design:

- Your scripts live in your browser's storage on this device. Nothing is
  uploaded, there is no account, and there is no analytics.
- Speech uses the voices already installed on your device.
- "Follow my voice" (optional) listens through the microphone and runs a
  Whisper speech-recognition model **on this device**. Audio never leaves it.

## Status

Working app, used locally. **Not published online yet** — see *Going online* below.

## Requirements

- Node.js 20 or newer (developed on Node 24).
- A browser with the Web Speech API: Chrome, Edge or Safari. Firefox has
  partial support (no on-device voice list, speech may be cloud-based).

## Run it locally

```sh
npm install
npm run dev        # development server, usually http://localhost:5173
```

Other scripts:

```sh
npm test           # unit tests (vitest)
npm run build      # typecheck + production build into dist/
npm run preview    # serve the production build locally
```

## Test it on your phone (before going online)

The microphone, the screen wake lock, and the installable/offline features all
require a **secure context** (HTTPS, or `localhost` over HTTP). Over a plain
`http://<ip>` address the app still works for editing scripts, the library,
setups, the prompter and speech — but not the mic, wake lock or PWA install.

Three ways to test on a phone, quickest first:

1. **Same network, plain HTTP (Android, quick check).**
   Run `npm run dev -- --host` on this PC, then open
   `http://<PC-IP>:5173` on the phone (same Wi-Fi, or the PC's Tailscale IP).
   To unlock the mic and install on Android too: in Chrome open
   `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, add that exact
   origin, relaunch Chrome. (No equivalent flag on iOS Safari.)

2. **Tailscale Serve (full HTTPS, any phone).** If Tailscale is installed on
   this PC and the phone, `tailscale serve --bg 5173` publishes the dev server
   at `https://<machine-name>.<tailnet>.ts.net` with a valid certificate —
   everything works, including mic, wake lock, install and offline. Check
   `tailscale status` first; this needs no third-party hosting.

3. **Deploy to a free HTTPS host** (see below), then just open the URL on the
   phone and use *Add to Home Screen* / *Install app*.

When testing on a phone, wear one earbud at low volume so the camera microphone
picks up your voice, not the app's.

## Going online — host comparison (pending approval)

Nothing has been published. Three free static hosts were checked against their
current published terms (October–December 2026; re-check at signup):

| Host | Free-tier limits relevant here | Notes |
|---|---|---|
| **GitHub Pages** | 1 GB published site; 100 GB/month *soft* bandwidth; 10 builds/hour *soft* (Actions builds exempt); HTTPS included | Public repo required on the free plan. No per-file problem: the ~26.9 MB on-demand Whisper wasm fits. Project sites live under `/<repo>/`, which this app supports (`base: './'`, relative service-worker paths). |
| **Cloudflare Pages** | Unlimited static bandwidth/requests; 500 builds/month; 20,000 files; **25 MiB per file** | The Whisper wasm is ~25.6 MiB and **exceeds the 25 MiB per-file limit** — "Follow my voice" would not deploy unless the wasm is shrunk or split first. |
| **Netlify** | Credit-based since Sep 2025: 300 credits/month (≈20 deploys, ≈15 GB bandwidth, ≈1.5M requests); 1 concurrent build | Netlify's own docs and blog currently publish conflicting free-tier numbers; the credit model is harder to reason about. |

**Recommendation: GitHub Pages** — no per-file obstacle for the wasm, ample
bandwidth for personal use, automatic HTTPS, and the repo already lives under a
GitHub folder. Caveat: the free plan requires a **public** repository (the code
would be visible; your scripts are not — they stay in your browser). Cloudflare
Pages is the runner-up but needs the wasm problem solved first.

To deploy after approval: build (`npm run build`) and publish `dist/` — either
pushed to a `gh-pages` branch or via a GitHub Actions workflow. The build is
fully static and uses relative paths, so it works from `/<repo>/` as well as a
custom domain root.

## Features

Four ways to work, one tap each:

- **Repeat after me** — hear a line, then say it in a timed gap.
- **Follow my voice** — it listens and only moves on once you have said the line.
- **Cue me** — hear only the first few words, then say the whole line. Repeat
  reads the full line if you go blank.
- **Speak along** — it reads without gaps and you talk with it.

Two kinds of voice:

- **The computer's own voices**, ready at once.
- **VoiceStudio voices**, including your own cloned voice, recorded before you
  film. See *Use a VoiceStudio voice* below.

While you film:

- One large line, sized to fill the space, with each word lit as it is spoken.
- The whole screen is framed in orange when it is your turn, so you can tell
  without reading.
- Repeat, back, next, redo and jump by button, key or presentation clicker.
- Optional sound cues, and spoken commands ("repeat that", "go back", "skip
  this line", "pause") when *Follow my voice* is checking your words.
- If the browser skips a line without speaking it, the app tries again, then
  stops and says so. It never runs through the script in silence.
- Optional take log with a sync beep, good/bad marks and CSV export.

Before and after:

- **Lines view** — see how the script will be split, hear any line, and start
  from it. A script you left part-way offers *Continue from line N*.
- **Wrap-up** — how long it took, which lines gave you trouble, and a button to
  practise only those lines.
- **Script library** — create, rename, duplicate, delete (with undo), autosave,
  open a text file, and export/import everything as one JSON file. Import never
  overwrites silently.
- **Setups** — save your own settings under a name and reuse them.
- **Phone support** — installable, opens offline after the first visit, keeps
  the screen awake, and pauses cleanly if a call interrupts.
- **Updates** — offered, never forced, and never during a session.

## Use a VoiceStudio voice

[VoiceStudio](https://github.com/debpalash/VoiceStudio) is a separate, free
program for this computer. Everything stays on the computer.

1. Open VoiceStudio and wait until it is ready.
2. In the teleprompter: *Voice and all settings* → *Connect VoiceStudio* →
   choose a voice.
3. Press **Prepare voice**. Every line is recorded once and kept in this
   browser. After an edit, only the changed lines are recorded.
4. Film. VoiceStudio can be closed. Changing the reading speed needs no new
   recording. In *Lines*, *Record again* asks for a different reading of a line.

A line that has not been recorded is read by the computer voice.

**If VoiceStudio does not allow the page:** it only answers addresses on its
list. Put this in `%USERPROFILE%\.config\omnivoice\env` (one line, ending with the
address you open the teleprompter at), then restart VoiceStudio:

```
OMNIVOICE_ALLOWED_ORIGINS=http://localhost:3901,http://127.0.0.1:3901,tauri://localhost,http://tauri.localhost,app://voicestudio,http://localhost:5199
```

**Good to know:**

- Give VoiceStudio a clear 3 to 10 second voice sample and its exact words. With
  a much longer sample it needs an extra speech-to-text model and may refuse.
- It needs a free graphics card (about 6 GB). On the processor alone a line can
  take minutes.
- Recordings belong to one browser on one device. They do not travel with an
  exported script, and a phone cannot reach VoiceStudio on the computer.
- After changing the voice or engine inside VoiceStudio, use *Record this script
  again* in Settings.
- VoiceStudio does not report when each word is spoken, so the word highlight is
  spread evenly over the recording.
- Its default voice model is listed as non-commercial. Check the licence of the
  model you use before relying on it for paid work.

## Does "Follow my voice" work offline?

- **Everything except word checking** works offline when your device has on-device voices
  (most Android devices and recent iOS/macOS do). Some system voices are
  cloud-based and need a connection.
- **Follow my voice** with *I say the right words* downloads the Whisper model from Hugging Face on first
  use — that first use needs internet. Afterwards the model is cached by the
  browser, so it should work offline; this was not verified end-to-end offline
  in testing, so check it on your device before relying on it.

## Known limitations / not yet tested

- Sub-path hosting (e.g. `user.github.io/repo/`) is designed for but was only
  verified at a server root on localhost.
- iPhone Safari and Android Chrome checklists are written for you to run —
  the developer testing here used a desktop Chromium build.
- Spoken commands and word checking are unit-tested, but have not been tried
  with a real voice in this version.
- Chrome's speech can get stuck and stop speaking on every page. The app
  detects this and says so. In testing it cleared by itself after a few
  minutes; closing Chrome completely and reopening it is worth trying.
- Bluetooth earbud first-word clipping could not be tested here.
- The production build warns about chunks >500 kB (the on-demand Whisper
  runtime); it loads only when you first turn on word checking.

## Roadmap

- Prompt 6 — better audio (more natural voices) and earbud controls.
