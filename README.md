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

Version 1 (build prompts 1–5): playback engine, follow-my-voice listening,
saved script library, presets, phone support (installable, offline), help page.
**Not published online yet** — see *Going online* below.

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

Extra pages (not linked from the main UI):

- `/debug` — the playback/engine test page (also reachable via `?page=debug`).
- `/recognisers.html` — standalone browser-capability test page.

## Test it on your phone (before going online)

The microphone, the screen wake lock, and the installable/offline features all
require a **secure context** (HTTPS, or `localhost` over HTTP). Over a plain
`http://<ip>` address the app still works for editing scripts, the library,
presets, the prompter and speech — but not the mic, wake lock or PWA install.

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

## Features (version 1)

- **Script library** — create, open, rename, duplicate, delete (with undo),
  autosave while typing, save when the page is hidden or closed. Per-script
  settings and last position, with *Continue* / *Start over* when reopening.
- **Export / import** — all scripts and settings to one JSON file; import
  analyses conflicts first and never overwrites silently.
- **Presets** — four built-ins (*Repeat after me*, *Follow my voice*,
  *Two takes*, *Speak along*) plus your own saved presets.
- **Phone support** — installable PWA, works offline after the first visit,
  screen wake lock (with a fallback hint when unsupported), clean pause when
  the app is backgrounded or a call interrupts (waits for you to press
  *Resume*), notch/home-bar safe areas, no double-tap zoom on controls.
- **Updates** — when a new version is available the app offers to update; it
  never reloads by itself during a session.
- **Help page** — Echo vs Shadow, mic setup for *Follow my voice*, using the
  prompter on a second device, earbud volume guidance.

## Does "Follow my voice" work offline?

- **Echo mode (speech)** works offline when your device has on-device voices
  (most Android devices and recent iOS/macOS do). Some system voices are
  cloud-based and need a connection.
- **Follow my voice** downloads the Whisper model from Hugging Face on first
  use — that first use needs internet. Afterwards the model is cached by the
  browser, so it should work offline; this was not verified end-to-end offline
  in testing, so check it on your device before relying on it.

## Known limitations / not yet tested

- Sub-path hosting (e.g. `user.github.io/repo/`) is designed for but was only
  verified at a server root on localhost.
- iPhone Safari and Android Chrome checklists are written for you to run —
  the developer testing here used a desktop Chromium build.
- Bluetooth earbud first-word clipping could not be tested here.
- The production build warns about chunks >500 kB (the on-demand Whisper
  runtime); it loads only when you first enable *Follow my voice*.

## Roadmap

- Prompt 6 — better audio and earbud controls.
- Prompt 7 — optional take log, exported as CSV for your video editor.
