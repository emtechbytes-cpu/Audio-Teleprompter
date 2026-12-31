# Audio Teleprompter: product spec

## 1. What it is
The user films themselves talking to a camera. Instead of reading a screen, they wear an earpiece. The app reads their script aloud one short piece at a time, then stays silent while they repeat it to the camera. The app can repeat pieces so they can do several takes.

The user is standing away from the device and looking at the lens. Two things follow:
- Timing must be predictable. A skipped, doubled or cut-off line ruins a take.
- Everything important must work without touching small controls.

## 2. Terms
- Chapter: starts at a line beginning with one or more # characters and a space. The rest of that line is its title. Titles are displayed, never spoken. Text before the first heading is a chapter titled "Start". With no headings, the whole script is one chapter titled "Script".
- Paragraph: text separated by one or more blank lines.
- Sentence: a normal sentence. A single line break also ends a sentence, because many scripts are written one line at a time.
- Phrase: part of a long sentence, short enough to remember.
- Speech item: one piece of text sent to the voice in one go.
- Unit: what the user hears before the silent gap in which they repeat it. A phrase, a sentence or a paragraph, depending on settings.
- Direction: text in [square brackets], such as [hold up phone]. Displayed dimmed, never spoken, not counted as words. A sentence, paragraph or chapter with nothing speakable is displayed but skipped by playback and adds no pause.
- Listening: the state, in Follow my voice, where the app listens through the microphone for the user to repeat the unit. It moves on only once the line has been heard or accepted; it never moves on by itself before that.

## 3. Modes
- Echo (default): hear a unit, then a silent gap to repeat it.
- Shadow: the voice reads continuously and the user speaks along. There are no gaps. Paragraph pauses, chapter pauses and repeats still apply.

The script screen offers four modes, each a small patch over the settings below. Choosing one never resets the voice, speed, pauses or repeats.
- Repeat after me: Echo with a timed gap.
- Follow my voice: Echo with gap type Follow my voice.
- Cue me: Echo with "Words to cue" above 0. Only the first words of each unit are spoken. A timed gap still fits the whole unit. Repeat, and a replay after a missed line, speak the whole unit.
- Speak along: Shadow.

## 4. Settings
| Setting | Default | Range |
|---|---|---|
| Mode | Echo | Echo, Shadow |
| Pause after each (unit) | Phrase | Phrase, Sentence, Paragraph (Echo only) |
| Longest phrase | 10 words | 5 to 20 |
| Words to cue | 0 (whole unit) | 0 to 8 (Echo only); choosing Cue me sets 3 |
| Gap type | Match my line | Match my line, Fixed, Follow my voice (Echo only) |
| Gap multiplier | 1.3 | 0.5 to 3.0 |
| Shortest gap | 1.0 s | 0 to 5 s |
| Fixed gap | 3.0 s | 0.5 to 30 s |
| Paragraph pause | 2.0 s | 0 to 30 s |
| Chapter pause | 3.0 s | 0 to 60 s |
| Play each sentence | 1 time | 1 to 10 |
| Play each paragraph | 1 time | 1 to 10 |
| Play each chapter | 1 time | 1 to 10 |
| Voice | Emma (Kokoro) | eight Kokoro voices, and VoiceStudio voices |
| Speed | 1.0 | 0.5 to 2.0 |
| Countdown | 3 s | 0 to 10 s |
| How it checks (Follow my voice) | Listen for me to finish | Listen for me to finish, Check my words |
| How strict (Check my words) | Normal 70% | Relaxed 50%, Normal 70%, Strict 90% |
| Quiet after finishing | 0.8 s | 0.4 to 3 s |
| Quiet after enough words | 0.6 s | 0.3 to 3 s |
| No words for | 2.5 s | 0.5 to 30 s, then replay the line |
| Say nothing for | 8 s | 1 to 60 s, then replay the line |

"Play each X" is the total number of plays, so 1 means no repeat.

The six settings from "How it checks" down apply only when Gap type is Follow my voice. "Check my words" uses on-device Whisper (Transformers.js): the recogniser runs in a Web Worker of the page, the first use downloads the model once (up to 290 MB on a computer, about 40 MB on a phone, cached by the browser), and after that it works offline. Nothing is recorded and audio never leaves the device.

Kokoro voices (`onnx-community/Kokoro-82M-v1.0-ONNX`, through `kokoro-js`) are made in a Web Worker in this browser, on any device. WebGPU uses the fp32 file (330 MB); without it, and on touch devices, the q8 file runs on the processor (100 MB). fp16 is not used: it gave NaN samples on WebGPU. If the graphics card fails or gives silence, the worker changes to the processor and remembers that. The download starts only when the user presses Prepare voice, never from tapping a voice. The worker is closed when a session starts, so it does not compete with the word checker. A stored voice that no longer exists (the browser voices were removed) is treated as Emma.

VoiceStudio voices come from a separate program on the same computer (`http://127.0.0.1:3900`). They are never generated during a session. For both kinds, Prepare voice records every speech item the engine can ask for with the current settings (in Cue me, both the cue and the whole unit), at normal speed, one at a time. Each recording has its silence trimmed and its loudness evened, is rejected if it holds no speech or is implausibly short, and is kept in IndexedDB under voice + exact text. Speed is applied at playback. Start is disabled until every item is recorded. The app contacts VoiceStudio only after the user asks for something that needs it.

Kept per device, not per script: Keep the screen awake, Sound cues, and Spoken commands. Sound cues are never played while the microphone is listening.

Spoken commands ("repeat that", "go back", "skip this line", "pause") work only with "Check my words". A command must be the whole utterance and is ignored when its words are part of the current line, so a script can still contain them.

Optional, not a playback setting: Take log (default Off) and the sync beep speaker (default output). See section 11.

## 5. Splitting into speech items
- Echo with unit = Phrase: each phrase is a speech item. Sentences at or under the longest-phrase limit are a single phrase.
- All other cases: each sentence is one speech item. Only sentences over 30 words are split, using the same rules with a limit of 30, to keep recordings short.

Splitting rules for a sentence over the limit:
1. Split after , ; : and dashes when followed by a space. Never split inside a number such as 1,000.
2. Join neighbouring pieces, left to right, while the result stays within the limit. Avoid pieces under 3 words where possible.
3. If a piece is still over the limit, split it before the joining word nearest its middle (and, but, or, so, because, which, that, when, while, if). Only consider joining words that leave at least 3 words on each side. If there are none, split at the word boundary nearest the middle. Repeat until every piece fits.

No text may be lost, duplicated or reordered. Joining the phrases gives back the sentence.

## 6. Playback order
    countdown
    for each chapter, chapterPlays times:
      for each paragraph, paragraphPlays times:
        for each sentence, sentencePlays times:
          speak its speech items in order
            (unit = Phrase: gap after every phrase)
          (unit = Sentence: gap here)
        (unit = Paragraph: gap here)
        (Follow my voice: a listening state replaces every gap)
        then a boundary pause

- A gap follows every play of a unit, including repeats and the last one.
- The boundary pause is added on top of the gap. It follows every paragraph play: normally the paragraph pause, but the chapter pause instead after the final play of the last paragraph in a chapter play. After the very last play of the script there is no boundary pause; playback finishes.
- With unit = Paragraph, "Play each sentence" is ignored and shown as disabled.

Gap length:
- Match my line: max(shortest gap, S x speed x multiplier), where S is the measured speaking time of the whole unit. Multiplying by speed means listening at 1.5x still leaves time to say the line at a normal pace.
- Fixed: the fixed gap.
- Follow my voice: no timed gap; a listening state replaces the gap.

Follow my voice (Echo only):
- After a unit is spoken the app enters a listening state instead of the timed gap. It listens through the microphone and moves on only once it has heard the line. With repeats on, every play must be heard.
- The rule that matters most: the app never moves on by itself until it has heard the line. When unsure, it waits or replays the line. It never skips ahead.
- While the user is speaking, none of the decision timers (quiet after finishing, quiet after enough words, no words, or the recognition wait) start, run or fire. A result that arrives mid-burst is applied only after the user stops, so the app never speaks over a continuing burst or moves on while the user is still talking.
- "Listen for me to finish": moves on once the user started speaking and then was quiet for "Quiet after finishing" (default 0.8 s). It does not know which words were said.
- "Check my words": on-device Whisper recognises the utterance after the user stops and reports the words it heard; once enough of the line's words were heard, in order, and the user was quiet for "Quiet after enough words" (default 0.6 s), it moves on. Words arriving after speech end re-arm that quiet timer, so the next line follows within about a second of the user finishing. While listening, the screen shows the last recognition delay in milliseconds.
- Word matching ignores capitals and punctuation, treats "three" and "3" or "it's" and "it is" as equal, and allows near matches, because names and accents are often misheard. A restarted line counts on the second attempt. Words from every burst in one listening session are kept in order, so a pause mid-line or a restarted line still contains the whole line.
- How strict (Check my words): Relaxed 50%, Normal 70% (default), Strict 90% of the words. At least one of the last two words must also be heard, so a half-finished line doesn't pass. For lines of 1 to 3 words, allow at most one missed word, and always require at least one match.
- If the user stops for "No words for" (2.5 s) without enough words matching, or says nothing for "Say nothing for" (8 s), replay the line and listen again. These timers do not run while a recognition result (or the model's first load) is still pending: the screen shows "Checking...", Accept keeps working, and the app waits up to a generous 15 s for the recogniser. If nothing has arrived by then it stops waiting, keeps listening, and shows "Say it again, or press Accept" — it never skips ahead or replays because recognition was slow. A match arriving after that can still be accepted; an unmatched late result does not trigger a replay. After two replays of the same unit, stop replaying, keep listening, and show "Say it again, or press Accept". The replay counter never exceeds 2.
- Microphone audio is captured continuously (an AudioWorklet feeding the main thread), not by polling the analyser, so no audio is dropped between 50 ms analyser frames. The half second before speech is detected is kept, so the first word isn't lost. Nothing is recorded or stored.
- When the line is heard, playback continues as it would after a gap, including paragraph and chapter pauses.
- Permission is asked only when needed: when this mode is turned on, or when Start is pressed in Follow my voice while the microphone is closed (first use, after a page reload, or after Stop). Start reopens the same microphone automatically and waits until it is ready before the countdown starts. If it still cannot open, the app stays on the script screen, shows the reason and a "Turn on the microphone" button, and never starts a session that would pause immediately with "The microphone is not open".
- If permission is refused or the microphone disconnects during a session, playback pauses; the prompter offers "Turn on microphone and resume" and "Use timed gaps instead", and it never switches silently. If recognition itself fails, playback also pauses; the message tells the user to press Resume to try again or switch to a timed gap. A successful Resume clears the old microphone/recognition error.
- Pausing turns listening off. Resume replays the current unit and listens again.

## 7. Controls
"Current unit" means the unit being spoken or, during a gap, a listening state or boundary pause, the one just spoken. In Shadow mode a unit is a sentence.

- Pause: stops speech or silence at once. Works in every active state.
- Resume: replays the current unit from its start, then continues. If paused during the countdown, the countdown restarts.
- Repeat: replays the current unit from its start immediately. It is an extra play and does not use up a repeat.
- Next: goes to the first play of the next sentence and skips the current sentence's remaining repeats. Leaving a paragraph or chapter this way also skips its remaining repeats. On the last sentence, playback finishes.
- Back: goes to the start of the current sentence's first play. If already in that sentence's first unit on its first play, goes to the first play of the previous sentence. On the first sentence, restarts it.
- With unit = Paragraph, Next and Back move by paragraph instead of sentence.
- Redo paragraph: restarts the current paragraph from its first sentence.
- Redo chapter: runs the countdown, then restarts the current chapter from its first sentence. This is the main "retake" button.
- Jump: choosing a sentence or chapter moves there.
- Stop: ends playback, closes the microphone and returns to the beginning. The next Start in Follow my voice reopens the same microphone automatically (asking for permission if it has never been granted or the page was reloaded) and waits until it is ready before the countdown starts. If it still cannot open, the app stays on the script screen and shows "Turn on the microphone" instead of starting.
- Accept (while listening): treat the current unit as heard and continue. A large button, shown only while listening; the Enter key does the same; Page Down means Accept while listening and Next otherwise. All other controls work in the listening state as they do in a gap.
- Mark good take (G) / Mark bad take (B): mark the current unit in the take log (section 11). The buttons are shown on the prompter only while the take log is on; the last mark wins. With the take log off, G and B do nothing. During the countdown and while idle there is no current unit, so marking does nothing.

Next, Back, Jump and Repeat act immediately and drop any remaining gap or pause.

Play counts: moving within a paragraph keeps the current paragraph and chapter play numbers. Redo keeps the play number of the thing being redone. Entering a different paragraph or chapter with a control starts its count at 1.

While paused, Next, Back and Jump move the position but stay paused. Repeat, Redo paragraph and Redo chapter start playing. During the countdown, only Pause and Stop do anything. When finished, Play starts from the beginning, Repeat and Back act from the last unit, and Next does nothing. When idle or finished, Jump sets the starting position and Play starts from there, with the countdown.

Error state (speech failed): Resume or Repeat retries the current unit. Next, Back and Jump move the position and switch to paused. Redo works as when paused. Stop exits.

Changing settings during playback:
- Voice and speed apply from the next speech item. Gap and pause settings apply from the next gap or pause.
- Play counts apply immediately. If the current play number is now at or above the total, this play is the last.
- Mode, unit and longest phrase restart the current sentence (or paragraph, if the unit is now Paragraph) with the new setting. If paused, stay paused.

## 8. Worked example (use as a test)
Script:

    # Intro
    Hi there. Today I tested three tools, and one of them surprised me.

    Let's start.

    # Outro
    Thanks for watching.

Test voice: every word takes exactly 0.3 s.

Example settings: Echo, unit = Phrase, longest phrase 10 words, Match my line, multiplier 1.3, shortest gap 1.0 s, paragraph pause 2.0 s, chapter pause 3.0 s, every "Play each" = 1, speed 1.0, countdown 3 s. These are fixed test values, even if the defaults in section 4 change.

Example A: the example settings except Play each sentence = 2.

    countdown 3.00
    speak "Hi there." 0.60, gap 1.00
    speak "Hi there." 0.60, gap 1.00
    speak "Today I tested three tools," 1.50, gap 1.95
    speak "and one of them surprised me." 1.80, gap 2.34
    speak "Today I tested three tools," 1.50, gap 1.95
    speak "and one of them surprised me." 1.80, gap 2.34
    paragraph pause 2.00
    speak "Let's start." 0.60, gap 1.00
    speak "Let's start." 0.60, gap 1.00
    chapter pause 3.00
    speak "Thanks for watching." 0.90, gap 1.17
    speak "Thanks for watching." 0.90, gap 1.17
    finished at 33.72

Example B: the example settings except unit = Sentence and Play each paragraph = 2. The first chapter runs:

    countdown 3.00
    speak "Hi there." 0.60, gap 1.00
    speak "Today I tested three tools, and one of them surprised me." 3.30, gap 4.29
    paragraph pause 2.00
    speak "Hi there." 0.60, gap 1.00
    speak "Today I tested three tools, and one of them surprised me." 3.30, gap 4.29
    paragraph pause 2.00
    speak "Let's start." 0.60, gap 1.00
    paragraph pause 2.00
    speak "Let's start." 0.60, gap 1.00
    chapter pause 3.00

## 9. Architecture
- Vite, React, TypeScript in strict mode, Vitest. Runs entirely in the browser, without analytics. Scripts stay on the device, unless the user logs in.
- The parser and playback engine are plain TypeScript with no React or browser imports.
- The engine receives a Speaker (makes sound), a Clock (time and timers) and a Listener (the microphone, for Follow my voice), so tests can use fakes and the voice and recogniser can be replaced later.
- `studioSpeaker.ts` implements Speaker over the recordings. The engine does not know which voice made them.
- The word highlight spreads the words evenly over each recording. It is display only and never affects timing.
- The wrap-up (time, tricky lines) is a passive observer of snapshots. "Practise these lines" runs a separate session and does not change the script's saved place.
- The take log (section 11) is a passive observer of published snapshots. It never calls into the engine, so it cannot change playback. With the log off, no recorder, AudioContext, beep or flash exists. Its recorder is plain TypeScript with an injected clock; the sync beep and CSV download are the only browser parts.
- Keep dependencies few. Ask before adding a large one.

Accounts (optional, Firebase): `cloud.ts` holds every Firebase call and is loaded only when needed, `scriptSync.ts` decides per script what to send, fetch or keep twice, and `useAccount.ts` joins them to the app.
- The library in localStorage stays the working copy. The app works the same offline or logged out.
- Each online script has a version that rises by one per change; the database rules refuse any other step, so no device can write over a change it has not seen.
- A script missing on a device is fetched again. Only an explicit delete removes it online, leaving an empty marker for the other devices.
- Words changed on both sides: both versions are kept. Settings or place alone: the later one wins.
- Nothing changes under a session: sync waits until it is over. One browser tab syncs for all.
- Logging out removes from the device the scripts that are safely online, and keeps any that are not.

## 10. Known platform problems
Handle these and test on real devices:
- Chrome refuses to put one very large file in its cache (325 MB fails, 200 MB works), so `modelCache.ts` stores the voice model in 64 MB parts.
- The service worker may delete only its own old caches. The models live in others.
- Speech must be started by a tap or key press.
- A speech "end" event can fail to arrive, or arrive late from speech that was cancelled.
- Bluetooth earbuds can sleep during silence and clip the first syllable afterwards.
- Screen wake lock, offline use and installing need HTTPS (localhost is exempt). A phone opening http://<computer's IP> will not have them.
- Locked-screen playback and earbud buttons are offered only in Pocket mode (section 12).
- On iPhones a locked page's timers and Web Audio stop, but one playing audio element carries on. A Home Screen app that is paused for more than a few seconds may not be resumable from the lock screen (WebKit bug 243258), so Pocket mode never really pauses. Registering seek actions replaces next/previous on the lock screen with 10-second skips.
- The microphone needs HTTPS on phones, like screen wake lock (localhost is exempt). A phone opening http://<computer's IP> cannot use Follow my voice.
- A Bluetooth headset microphone usually lowers the sound quality the user hears. Let the user choose the microphone and warn them.
- "Check my words" uses on-device Whisper (Prompt 4 Part C). The first use downloads the model once (up to 290 MB on a computer, about 40 MB on a phone) from the Hugging Face CDN and the browser caches it; after that it works offline. The one-time download needs the network.
- On touch devices the model is whisper-tiny.en (q8) on the CPU, never WebGPU: measured in desktop Chrome, base on WebGPU adds about 2.7 GB of memory and tiny on the CPU about 0.6 GB. There it is loaded at Start and closed at the end of the session, on Stop and for Pocket mode, so it is never in memory together with the Kokoro voice.
- On computers the model prefers WebGPU and falls back to the CPU when WebGPU is absent. The CPU path downloads an extra runtime binary (about 27 MB) once, also cached.
- Recognition accuracy with a real accent is untested until the user tries it. The models are chosen in src/whisperModel.ts.
- The English-only model onnx-community/whisper-base.en must be called without language/task options: Transformers.js rejects those options on English-only Whisper models. The loader passes no options and resamples the audio to 16 kHz mono itself.
- The built-in browser speech recognition API was not used: it varies by platform and some engines send audio online. The Listener interface keeps the recogniser swappable.
- Follow my voice capture uses an AudioWorklet for continuous audio while the AnalyserNode still drives the level meter and speech start/end detection. AudioWorklet needs the same secure context as the microphone. The browser capture path was checked in Chrome; a full spoken run on a real phone microphone still needs the user's real-device test.
- The take log's sync beep reaches a chosen speaker through HTMLMediaElement.setSinkId, which Chromium supports; other browsers may not switch outputs. When they cannot, the app tells the user to clap at the flash. Routing, the beep's timing against the flash, and the camera actually hearing the beep are untested on real devices. Audio output labels can be blank until the browser has media permission; the app falls back to "Output device N".
- CSV download uses a Blob and a temporary link. It is unit-tested (CSV text, quoting, filename) but its download was not checked in every browser or video editor. Only CSV is built; before adding another format, ask which video editor is used and check what it can import.

## 11. Take log (optional)

A record of the session for lining the teleprompter up with video in an editor. Off by default. Turning it off changes nothing else: nothing in section 6 or 7 changes, and no recorder, sync beep or flash is created.

Settings:
- Take log: Off or On, remembered on the device.
- Sync beep speaker (shown when Take log is On): Default output or one of the browser's audio outputs, remembered on the device. Choosing this device's own speaker lets the camera microphone hear the sync beep while the script still plays through the earbuds.

Session start and sync:
- With the log on, a short double sync beep plays and the whole screen flashes white once at the start, before the countdown. The log's time zero is that beep/flash moment.
- The beep plays on the chosen output when the browser can switch outputs. If it cannot, or no speaker has been chosen, or routing fails, the beep plays on the default output and the user is told to clap once at the flash so the camera has a sync point. Starting a new run from finished (Play again, and Repeat, Back, Redo paragraph or Redo chapter from finished) also gets its own beep/flash and starts a fresh log.

Log contents: one row per unit play (the "current unit" of section 7; Shadow mode reads sentence units):
- Time since the session started. It is the time the unit started being spoken and includes countdowns, gaps, pauses and repeats. A row keeps its original time if Follow my voice later replays the line.
- The full spoken text of the unit: the phrase for phrase units, the sentence for sentence units, every speakable sentence of the paragraph for paragraph units. Directions are excluded because they are never spoken. The text is the whole unit even if the user skips it part-way.
- 1-based chapter, paragraph and sentence numbers.
- Play: the play number of the unit's own repeated container — sentence play for phrase and sentence units, paragraph play for paragraph units. A paragraph or chapter repeat resets the inner play numbers; the origin column marks that round.
- Origin: first (normal start, Next, or Jump to another unit), repeat setting (every row of a round produced by the "Play each ..." settings), repeat (Repeat key or button), redo paragraph, redo chapter, resume, back, jump, or settings change. A repeat round or a Redo covers every row in its paragraph or chapter until playback leaves it. An explicit control (Repeat, Back, Jump, Resume, a settings change or a new Redo) ends that scope; its own row carries that control as the origin.
- Outcome, only with Follow my voice: heard (the listening check accepted the line, even if the line had been replayed), replayed (the engine replayed the line and it was not heard or accepted), accepted (Accept pressed by hand), or blank. Timed gaps leave it blank. A manual Accept wins over a later heard confirmation.
- Mark: good or bad from G/B, or blank. The last mark applied to the current unit wins. The current mark is shown on the prompter.

Marks work while a unit is being spoken or just spoken, including gaps, listening and pauses. During the countdown, while idle, and when the log is off, G/B do nothing.

After a session:
- When playback finishes or Stop ends the session with the log on, the app shows the log: one row per take with its time, text, place, play, origin, outcome and mark, plus a Download CSV button and a Close button. The panel is modal; playback shortcuts wait until it is closed (Escape closes it on the prompter).
- The log lives in memory in this tab only. It is not saved across reloads, is not uploaded, and a new session (or loading another script) discards an unfinished one.
- CSV columns, in order: time_s, text, chapter, paragraph, sentence, play, origin, outcome, mark. Time is seconds to one decimal (0.1 s). Fields containing commas, quotes or line breaks are quoted per RFC 4180, with quotes doubled. The filename is take-log-YYYY-MM-DD.csv.
- Only CSV is offered for now. Before adding another format, ask which video editor the user uses and check what it can import.

## 12. Phone and Pocket mode

Pocket mode plays a script with the phone locked. It needs a recording of every speech item (section 4), so it is offered only when none is missing.

- The whole session is one sound file, made when Pocket mode opens: countdown, voice, gaps, pauses, cues and the earbud tone. Its timing comes from running the playback engine with a pretend clock and the lengths of the recordings, never from a second copy of the rules. Follow my voice becomes a "Match my line" gap.
- Silent parts are written longer or shorter by the reading speed, because the speed is applied at playback.
- Start is one tap and runs the countdown. "From line N" uses the script's saved place, and Pocket mode saves its place in the same way.
- One earbud press, or Play/Pause on the lock screen: pause, or say the current line again and carry on. Next: the next line, leaving out repeats. Previous: say the line again; within 1.5 s of its start, the line before. During the countdown only pause works.
- Pause plays a quiet stretch at the end of the file in a loop, for at most 20 minutes. After the last line the same loop waits, and one press starts again from line 1 with the countdown.
- A pause the user did not ask for (a call, earbuds taken out) counts as a pause. Nothing is read out until the user asks.
- In Cue me, saying the line again repeats the cue, not the whole line.

Send to phone:

- `phone-link.ts` is a Vite plugin for the dev server. The app's own page on localhost puts a script with its recordings in `.phone-link/`. A second server on 127.0.0.1:5210 gives the phone the built app and those scripts. It only answers GET, and only for localhost or this computer's Tailscale name. Share it with `tailscale serve`, never with `funnel`.
- The phone asks for new scripts only while the script screen is visible and no session is running. A script keeps its id, so sending it again replaces it; a version edited on the phone is kept as a copy.
- On the phone VoiceStudio is never contacted, so its missing lines must be sent again from the computer. Kokoro lines can be recorded there.
- The phone's app opens from its saved copy when the computer does not answer within 2.5 s.
