# Audio Teleprompter

Reads your script aloud piece by piece into your earbuds, then stays silent
while you repeat each piece to the camera. Built for filming yourself talking:
you hear the line, you say the line, the camera sees you say it.

Local-first by design:

- Your scripts live in your browser's storage on this device. Only if you
  log in are they also stored online, for your other devices. There is no analytics.
- The voice is Kokoro, a natural text-to-speech model that runs **on this device**.
- "Follow my voice" (optional) listens through the microphone and runs a
  Whisper speech-recognition model **on this device**. Audio never leaves it.

## Status

Working app. Published at https://emtechbytes-cpu.github.io/Audio-Teleprompter/ from the
`main` branch: every push to `main` updates it.

## Requirements

- Node.js 20 or newer (developed on Node 24).
- A current browser. Chrome or Edge can use the graphics card for the voice.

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

## Use it on your iPhone

The phone gets its own copy of the app and of your recorded lines, so it plays
them with the screen locked and without the computer.

On the computer, once:

1. `npm run build` (the phone gets the built app; run it again after changing
   the code).
2. `tailscale serve --bg --https=10443 http://127.0.0.1:5210`

Then, with `npm run dev` running:

1. Prepare a script with a VoiceStudio voice and press **Send to phone**.
2. First time only: switch on Tailscale on the iPhone, scan the code, and in
   Safari choose *Share* → *Add to Home Screen*. Always open it from there;
   scripts do not arrive in Safari itself.
3. Open the app from the Home Screen while Tailscale is still on, and wait until
   the script appears. After that the phone needs neither the computer nor
   Tailscale.
4. Choose **Pocket mode**, press Start, lock the phone.

| Earbuds | Lock screen | What it does |
|---|---|---|
| One press | Play / pause | Pause, or say the line again and carry on. After the last line: another take |
| Two presses | Next | Next line |
| Three presses | Previous | Say the line again; straight after it starts, go one line back |

How it works, and what to know:

- **Who can reach it.** Only devices signed in to your own Tailscale. The part
  shared with the phone can only be read, never written to. To stop sharing:
  `tailscale serve --https=10443 off`.
- **Where scripts wait.** The last 20 sent scripts and their recordings are in
  `.phone-link/` in this folder. Git ignores it. Delete it whenever you like.
- **One track.** A locked iPhone stops a page's timers, so the whole session,
  gaps and cues included, is made into one sound file before you start.
- **Pause keeps playing silence** for up to 20 minutes. A Home Screen app that
  really stops can no longer be resumed from the lock screen or the earbuds.
- **Changes on the phone.** Speed, gaps and pauses can be changed there. A
  change to the words, the mode or the split needs new recordings: make it on the computer
  and send the script again. A version you edited on the phone is kept as a copy.
- **Length.** Up to about 40 minutes at normal speed.

## Use it inside ViralScript Pro

ViralScript Pro's *Hear it* opens the built app (`dist/`) inside its own page and
hands over the script (`src/handoff.ts`). Run `npm run build` here after a change.

- A script keeps its entry: sending it again updates the text and keeps its
  settings. A version edited here is kept as a copy before it is replaced.
- Only a page at the same address can hand over a script.
- *Send to phone* is not available there; it needs `npm run dev` here.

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

2. **Tailscale Serve (full HTTPS, any phone).** See *Use it on your iPhone*
   above. It serves the built app with a valid certificate, so the mic, wake
   lock, install and offline use all work, with no third-party hosting.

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

- **Kokoro voices**, British and American, made in the browser. See *The voices* below.
- **VoiceStudio voices**, including your own cloned voice, recorded before you
  film. See *Use a VoiceStudio voice* below.

While you film:

- One large line, sized to fill the space, with each word lit as it is spoken.
- The whole screen is framed in orange when it is your turn, so you can tell
  without reading.
- Repeat, back, next, redo and jump by button, key or presentation clicker.
- Optional sound cues, and spoken commands ("repeat that", "go back", "skip
  this line", "pause") when *Follow my voice* is checking your words.
- Every line is recorded before you start, so nothing is generated while you film.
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
- **Pocket mode** — on the phone, with the screen locked and your earbuds as the
  remote. See *Use it on your iPhone* above.
- **Phone support** — installable, opens offline after the first visit, keeps
  the screen awake, and pauses cleanly if a call interrupts.
- **Updates** — offered, never forced, and never during a session.

## Accounts and sync

Logging in is optional. Logged in, scripts, their settings and the place where you
stopped are the same on every device. Recordings, saved setups and preferences stay
on each device.

- **Firebase project:** `audio-teleprompter-c994` (login by email or Google, and a
  Firestore database in London). The keys in `src/cloud.ts` name the project and are
  public by design; `firestore.rules` is what keeps each person's scripts private.
- **Change the rules:** edit `firestore.rules`, then `firebase deploy --only firestore:rules`.
- **Google login** works only on addresses listed in the Firebase console under
  Authentication, Settings, Authorized domains.
- **Practice server** (needs Java): `firebase emulators:start --only auth,firestore`,
  and start or build the app with `VITE_FIREBASE_EMULATOR=1`.
- **How it decides** what to send, fetch or keep twice: `src/scriptSync.ts`.

## The voices

1. Choose a voice under *Voice and all settings*.
2. Press **Prepare voice**. Every line is recorded once and kept in this
   browser. After an edit, only the changed lines are recorded.
3. Press **Start**. It stays off until every line is recorded.

- **First use downloads the voice, once.** About 330 MB on a computer with a
  usable graphics card, about 100 MB otherwise (phones always use the small one).
  After that it works offline.
- **Speed.** Measured on the developer's PC: under 1 second a line on the graphics
  card. On the processor, about 1.5 times as long as the line takes to say.
- The browser's own stock voices were removed. A script that still names one uses
  Emma until you choose another voice.
- **Licences.** Kokoro and `kokoro-js` are Apache-2.0. Pronunciation comes from
  `phonemizer`, which contains eSpeak NG. The package says Apache-2.0, but eSpeak
  NG itself is GPL-3.0. Get this checked before selling a closed-source app.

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
  exported script. *Send to phone* takes them along.
- After changing the voice or engine inside VoiceStudio, use *Record this script
  again* in Settings.
- VoiceStudio does not report when each word is spoken, so the word highlight is
  spread evenly over the recording.
- Its default voice model is listed as non-commercial. Check the licence of the
  model you use before relying on it for paid work.

## Does "Follow my voice" work offline?

- **Everything except word checking** works offline once the voice is downloaded.
- **Follow my voice** with *I say the right words* downloads the Whisper model from Hugging Face on first
  use — that first use needs internet. Afterwards the model is cached by the
  browser, so it should work offline; this was not verified end-to-end offline
  in testing, so check it on your device before relying on it.

## Known limitations / not yet tested

- Preparing a Kokoro voice on a real iPhone or Android phone has not been tried. It
  may be slow or run out of memory. *Send to phone* avoids it.
- Sub-path hosting (e.g. `user.github.io/repo/`) is designed for but was only
  verified at a server root on localhost.
- Pocket mode on a real, locked iPhone with real earbuds has not been tried by
  the developer. The timing, the buttons and the offline copy were tested in
  desktop Chrome.
- iPhone Safari and Android Chrome checklists are written for you to run —
  the developer testing here used a desktop Chromium build.
- Spoken commands and word checking are unit-tested, but have not been tried
  with a real voice in this version.
- Phones use the smallest recogniser (`whisper-tiny.en`), because the one used on
  computers adds about 2.7 GB of memory and closed the page on an iPhone. It is less
  accurate, and the fix was measured in desktop Chrome, not on a phone.
- Bluetooth earbud first-word clipping could not be tested here.
- The production build warns about chunks >500 kB (the on-demand Whisper
  runtime); it loads only when word checking is used.

