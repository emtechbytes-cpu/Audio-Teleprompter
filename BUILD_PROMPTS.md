# Audio Teleprompter: build prompts

Seven prompts to hand to your coding agent, in order, plus one for reporting bugs.

## How to use them

1. Open your coding agent in the project folder and paste **Prompt 1**. It contains the full spec, which the agent saves as `SPEC.md`. Every later prompt relies on that file.
2. When the agent stops and reports, do the "Try it yourself" steps before moving on.
3. Paste the next prompt. A fresh agent session for each one is fine.

| Prompt | What you have afterwards |
|---|---|
| 1. Spec and script splitting | You paste a script and see how it is divided |
| 2. Playback engine | It speaks, pauses and repeats, on a plain test page |
| 3. The real interface | A usable prompter |
| 4. Follow my voice | It waits until it hears you say the line before reading the next |
| 5. Saved scripts, phone, going online | Version 1, installed on your phone |
| 6. Better audio and earbud controls | Your own voice or a natural one, export as an audio file |
| 7. Take log (optional) | A list of good and bad takes to speed up editing |

Use Prompts 1 to 5 on a real recording before you start 6. What annoys you in practice should shape what comes next.

To change a default, such as pause length, edit the settings table in Prompt 1 before you paste it.

---

## Prompt 1: spec and script splitting

`````text
You are building "Audio Teleprompter", a web app, in the current folder. The work is split into several prompts. This one covers project setup and the script parser only.

FIRST: save everything between the lines SPEC START and SPEC END, word for word, as SPEC.md in the project root. It is the source of truth for all later work. If you think something in it is wrong or contradictory, tell me instead of silently changing it.

===== SPEC START =====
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

## 3. Modes
- Echo (default): hear a unit, then a silent gap to repeat it.
- Shadow: the voice reads continuously and the user speaks along. There are no gaps. Paragraph pauses, chapter pauses and repeats still apply.

## 4. Settings
| Setting | Default | Range |
|---|---|---|
| Mode | Echo | Echo, Shadow |
| Pause after each (unit) | Phrase | Phrase, Sentence, Paragraph (Echo only) |
| Longest phrase | 10 words | 5 to 20 |
| Gap type | Match my line | Match my line, Fixed |
| Gap multiplier | 1.3 | 0.5 to 3.0 |
| Shortest gap | 1.0 s | 0 to 5 s |
| Fixed gap | 3.0 s | 0.5 to 30 s |
| Paragraph pause | 2.0 s | 0 to 30 s |
| Chapter pause | 3.0 s | 0 to 60 s |
| Play each sentence | 1 time | 1 to 10 |
| Play each paragraph | 1 time | 1 to 10 |
| Play each chapter | 1 time | 1 to 10 |
| Voice | best on-device match for the device language | available voices |
| Speed | 1.0 | 0.5 to 2.0 |
| Countdown | 3 s | 0 to 10 s |

"Play each X" is the total number of plays, so 1 means no repeat.

Some browser voices are online services that receive the text. Default to an on-device voice. Label the others "Online: sends your text to the voice provider" and use one only if the user picks it.

## 5. Splitting into speech items
- Echo with unit = Phrase: each phrase is a speech item. Sentences at or under the longest-phrase limit are a single phrase.
- All other cases: each sentence is one speech item. Only sentences over 30 words are split, using the same rules with a limit of 30, because browser voices can cut off long text.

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
        then a boundary pause

- A gap follows every play of a unit, including repeats and the last one.
- The boundary pause is added on top of the gap. It follows every paragraph play: normally the paragraph pause, but the chapter pause instead after the final play of the last paragraph in a chapter play. After the very last play of the script there is no boundary pause; playback finishes.
- With unit = Paragraph, "Play each sentence" is ignored and shown as disabled.

Gap length:
- Match my line: max(shortest gap, S x speed x multiplier), where S is the measured speaking time of the whole unit. Multiplying by speed means listening at 1.5x still leaves time to say the line at a normal pace.
- Fixed: the fixed gap.

## 7. Controls
"Current unit" means the unit being spoken or, during a gap or boundary pause, the one just spoken. In Shadow mode a unit is a sentence.

- Pause: stops speech or silence at once. Works in every active state.
- Resume: replays the current unit from its start, then continues. If paused during the countdown, the countdown restarts.
- Repeat: replays the current unit from its start immediately. It is an extra play and does not use up a repeat.
- Next: goes to the first play of the next sentence and skips the current sentence's remaining repeats. Leaving a paragraph or chapter this way also skips its remaining repeats. On the last sentence, playback finishes.
- Back: goes to the start of the current sentence's first play. If already in that sentence's first unit on its first play, goes to the first play of the previous sentence. On the first sentence, restarts it.
- With unit = Paragraph, Next and Back move by paragraph instead of sentence.
- Redo paragraph: restarts the current paragraph from its first sentence.
- Redo chapter: runs the countdown, then restarts the current chapter from its first sentence. This is the main "retake" button.
- Jump: choosing a sentence or chapter moves there.
- Stop: ends playback and returns to the beginning.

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
- Vite, React, TypeScript in strict mode, Vitest. Runs entirely in the browser: no backend, accounts or analytics. Scripts stay on the device unless the user chooses an online voice.
- The parser and playback engine are plain TypeScript with no React or browser imports.
- The engine receives a Speaker (makes sound) and a Clock (time and timers), so tests can use fakes and the voice can be replaced later.
- Keep dependencies few. Ask before adding a large one.

## 10. Known platform problems
Handle these and test on real devices:
- Browser voices load late, may change, and may be missing entirely.
- Speech must be started by a tap or key press.
- Online browser voices send text away and fail offline (see section 4).
- A speech "end" event can fail to arrive, or arrive late from speech that was cancelled.
- The browser's own speech pause and resume are unreliable. Do not use them; cancel and replay.
- Bluetooth earbuds can sleep during silence and clip the first syllable afterwards.
- Screen wake lock, offline use and installing need HTTPS (localhost is exempt). A phone opening http://<computer's IP> will not have them.
- Locked-screen playback and earbud buttons are not reliable with browser voices. Do not promise them until real audio files are used.
===== SPEC END =====

NOW BUILD, in this prompt only:

1. Project setup. Set up Vite, React, TypeScript (strict) and Vitest in the current folder itself, not a subfolder. The folder name contains a space and capitals, so set the package name to "audio-teleprompter". Keep existing files such as BUILD_PROMPTS.md. Add npm scripts: dev, build, test, typecheck. Initialise git if it isn't already a repository.

2. The parser, following SPEC sections 2 and 5. Input: script text. Output: chapters > paragraphs > sentences, each with a stable id and its display text, spoken text (directions removed) and word count. Provide a separate function that turns a sentence into speech items for given settings. Convert Windows line endings. Display text keeps the user's original punctuation. Intl.Segmenter is a reasonable starting point for finding sentences, but it will need corrections, so let the tests decide.

3. A plain page with a text box on one side and the live split on the other, showing chapters, paragraphs, sentences and phrase breaks, plus an input for the longest phrase. No styling effort yet.

Parser tests must cover:
- the SPEC section 8 script
- abbreviations and initials (Dr. Smith, e.g., U.S., 9 a.m.), decimals (3.5), prices, website addresses, 1,000
- ? and !, "?!", ellipses, straight and curly quotes, a sentence ending inside quotes
- one sentence per line with no punctuation
- several blank lines, blank lines containing spaces, empty input
- no headings, text before the first heading, a heading with nothing under it
- directions mid-sentence and alone on a line
- a 60-word sentence with no punctuation
- a piece over the limit that starts with "and" and has no other joining word (this must not loop forever)
- a check over many inputs that no text is lost and no phrase exceeds the limit

DO NOT build in this prompt: speech, playback, the real interface, saving.

DONE WHEN: test, typecheck and build all pass, and the page shows the example script split as in SPEC section 8.

Then stop. Report what you built, the actual test results, anything uncertain, and the command to run it. Commit locally with a clear message. Do not push or publish anything.
`````

**Try it yourself:** paste a real script. Are the breaks where you would naturally breathe? If not, change the longest phrase number and tell the agent which lines split badly.

---

## Prompt 2: playback engine

`````text
Read SPEC.md in full first, then look at the existing code. This prompt builds the playback engine for Audio Teleprompter: the part that speaks, waits and repeats. Reliability matters more than anything else here, because a skipped or doubled line ruins a recording.

BUILD:

1. The engine, in plain TypeScript with no React or browser imports.
   - States: idle, countdown, speaking, gap, boundary pause, paused, finished, error.
   - It tracks a position (chapter, chapter play, paragraph, paragraph play, sentence, sentence play, speech item) and works out the next step from the position and current settings. Do not build one long fixed list up front, because settings can change during playback.
   - It implements every control and live-change rule in SPEC section 7.
   - It publishes its state so an interface can show: state, position, current text, play numbers, and time remaining in the current gap, pause or countdown.
   - It takes these two dependencies (adjust names if needed, keep the idea):

     interface Speaker {
       speak(
         text: string,
         options: { voiceId?: string; speed: number },
         events: { onStart(): void; onEnd(): void; onError(e: Error): void }
       ): { cancel(): void };
     }

     interface Clock {
       now(): number; // milliseconds
       setTimeout(fn: () => void, ms: number): number;
       clearTimeout(id: number): void;
     }

   - Every speak call and timer belongs to a numbered run. Any control that interrupts starts a new run, and callbacks from older runs are ignored. This stops late "end" events from skipping lines.
   - Base remaining time on clock timestamps, not on counting ticks.
   - Time limit for lost events: if an item hasn't ended within a generous maximum based on its word count and speed, cancel it and retry once. If that also times out, or the Speaker reports an error, go to the error state. Never skip a line silently.

2. A browser Speaker using speechSynthesis.
   - Wait for voices to load, handle the voice list changing, and give a clear message if there are none.
   - Use the voice's localService value to default to an on-device voice and to label online ones, as in SPEC section 4. If there are only online voices, ask the user before using one.
   - Measure speaking time from the start event to the end event.
   - Detect missing end events: if speech started and the browser reports it is no longer speaking, treat the item as ended. If speech never starts, or the browser stays stuck, leave the retry to the engine's time limit. Failures need a plain-language message.
   - Do not use speechSynthesis.pause() or resume().
   - Keep a reference to the active utterance so it isn't garbage-collected before it ends.

3. A plain test page: script box, all settings from SPEC section 4, a button for every control, and a readout of state, position and time remaining. Add an event log with timestamps so I can report problems.

TESTS, using a fake Clock and a fake Speaker with no real waiting:
- SPEC section 8, Examples A and B, checking exact order and times
- every control in every state, including pressing Pause during speech, a gap, a boundary pause and the countdown
- pressing the same control quickly several times
- sentence, paragraph and chapter plays combined (2 x 2 x 2)
- speed 1.5 with matched gaps; fixed gaps; the shortest-gap limit
- Shadow mode, and unit = Paragraph
- changing each setting mid-speech and mid-gap
- end events that arrive late after a cancel or arrive twice
- end events that never arrive: one retry, then the error state, then every control from the error state
- empty scripts, one-word scripts, and parts containing only directions

DO NOT build: visual design, saving, phone installation, other voices.

DONE WHEN: test, typecheck and build pass, and you have run the test page in a real browser with the SPEC example. If you cannot run a browser or hear audio, say so clearly and tell me exactly what to check.

Then stop and report results honestly, including anything untested. Commit locally. Do not push.
`````

**Try it yourself:** put your earpiece in and run a real paragraph. Is the gap long enough to say the line comfortably? Try 1.1, 1.3 and 1.6. Hit Pause and Repeat at awkward moments and check that no line is skipped.

---

## Prompt 3: the real interface

`````text
Read SPEC.md in full first, then look at the existing code. The parser and playback engine work. This prompt builds the real interface for Audio Teleprompter. Do not change engine behaviour. If the interface seems to need that, explain why and ask me.

WHO IT'S FOR: one person filming themselves, often alone, standing 1 to 3 metres from the device in a possibly dim room. They mostly listen. They glance at the screen only to check where they are.

BUILD TWO SCREENS:

1. Script screen
   - A large text box for pasting, with a short hint: "# Title" starts a chapter, a blank line starts a paragraph, [brackets] are shown but not read.
   - A preview of the split, with chapters, paragraphs and phrase breaks visible but subtle.
   - Word count and estimated session length including gaps and repeats, labelled as an estimate.
   - The main settings in plain words: Mode, Pause after each, Gap, Play each sentence / paragraph / chapter, Voice (with a preview button), Speed. The rest go under "More settings".
   - One obvious Start button.

2. Prompter screen
   - Dark, with the current phrase very large and readable from 2 metres. The previous and next lines are smaller and dimmed.
   - It must be obvious at a glance whether to LISTEN or SPEAK. Use words and layout as well as colour, and show a bar for the time left in the gap.
   - Show the current play, such as "Sentence 1 of 2", but only when repeats are on.
   - Large buttons: Back, Pause/Resume, Repeat, Next. Slightly smaller: Redo paragraph, Redo chapter.
   - A chapter list for jumping, and a way to tap any sentence in the script to jump there.
   - Speed and gap length adjustable without leaving the screen.
   - Show the countdown large, with soft beeps. Beeps come from the same audio output as the voice.
   - Stop and return to the script without losing it.

KEYBOARD (also covers cheap Bluetooth presentation clickers, which usually send Page Up and Page Down):
   Space = Pause/Resume, Left = Back, Right = Next, R = Repeat, P = Redo paragraph, C = Redo chapter, Escape = Pause and then leave, Page Down = Next, Page Up = Repeat.
   Shortcuts must not fire while typing in a field, and must not press a focused button twice. Show the list behind a "?" button.

BLUETOOTH EARBUDS: add a "Keep earbuds awake" setting, on by default, that plays a constant, extremely quiet sound while a session is active. It must stop when the session stops or is paused for over a minute. If it has stopped, restart it about a second before speech resumes. Explain in one line that it prevents the first word being cut off.

DESIGN: calm, focused and high contrast, like a piece of recording equipment. One accent colour. No gradients, glowing effects, decorative cards or emoji. Plain wording throughout. Works from 360 px wide phones to desktop, in portrait and landscape, without the page scrolling on the prompter screen. Touch targets at least 48 px, and the four main buttons much larger. Visible keyboard focus, labelled controls, reduced-motion respected.

ERRORS: no voices, speech failure and an empty script each need a clear message saying what to do.

DO NOT build: saved scripts, offline use, other voices, microphone features. The next prompt adds a mode where the app listens for me to say the line, so design the LISTEN / SPEAK area to take a "listening" state later.

DONE WHEN: all tests, typecheck and build pass; the main flow is checked in a real browser at 360x800, 800x360 and 1440x900; and very long phrases still fit. Keep the old test page only at a separate /debug address.

Then stop. Report, with screenshots if you can take them, and list anything untested. Commit locally. Do not push.
`````

**Try it yourself:** film a 30-second take with it. Note every moment you had to look away or walk to the device.

---

## Prompt 4: follow my voice

`````text
Read SPEC.md in full first, then look at the existing code. This prompt adds a main feature to Audio Teleprompter: "Follow my voice". After reading me a line, the app listens through the microphone. It reads the next line only once it has heard me say the current one. The app follows my pace instead of a timer.

THE RULE THAT MATTERS MOST: in this mode the app never moves on by itself until it has heard the line. When unsure, it waits or replays the line. It never skips ahead.

HOW IT BEHAVES
- It is a third Gap type, next to "Match my line" and "Fixed", for Echo mode only. The timed gap types must behave exactly as before.
- After a unit is spoken, the engine enters a new "listening" state instead of the timed gap. When the line is heard, playback continues as it would after a gap, including paragraph and chapter pauses. With repeats on, every play must be heard.
- Setting "How it checks":
  - "Listen for me to finish": moves on once I have started speaking and then been quiet for 0.8 s (adjustable, 0.4 to 3 s). It does not know which words I said.
  - "Check my words": moves on once enough of the line's words were heard, in order, and I have been quiet for 0.6 s (adjustable, 0.3 to 3 s).
- Setting "How strict", for "Check my words": Relaxed 50%, Normal 70% (default), Strict 90% of the words. At least one of the last two words must also be heard, so a half-finished line doesn't pass. For lines of 1 to 3 words, allow at most one missed word, and always require at least one match.
- Matching ignores capitals and punctuation, treats "three" and "3" or "it's" and "it is" as equal, and allows near matches, because names and accents are often misheard. If I stumble and start the line again, the second attempt counts.
- If I stop for 2.5 s without enough words matching, or say nothing for 8 s (both adjustable), replay the line and listen again. After two replays of the same unit, stop replaying, keep listening, and show "Say it again, or press Accept".
- New control, Accept: treat the current unit as heard and continue. Large button, shown only while listening; Enter key; and Page Down means Accept while listening and Next otherwise. All other controls work in the listening state as they do in a gap. Pausing turns listening off.
- People often start repeating before the voice has fully finished. Keep the last half second of microphone audio from before listening starts so the first word isn't lost.

SCREEN
- Show clearly: LISTEN (the app is talking), YOUR TURN (it is listening), HEARD (brief confirmation), and TRY AGAIN. Readable from 2 metres, without relying on colour alone.
- Show a microphone level so I can see that it hears me. With "Check my words", mark words as they are recognised, if the chosen recogniser gives results early enough.

MICROPHONE
- Ask for permission only when I turn this mode on, and explain why.
- Let me choose the microphone. Warn me if it's my Bluetooth earbuds, because using that microphone usually lowers the sound quality I hear.
- A short setup check: measure room noise, ask me to say one line from where I'll be standing, and tell me if it's too quiet. Also check whether the microphone can hear the app's own voice; if so, tell me to use an earpiece.
- If permission is refused or the microphone disconnects mid-session, pause and offer to switch to timed gaps. Don't switch silently.
- Do not save recordings. Do not send my voice anywhere unless I pick an online recogniser, and label that choice clearly.

CODE
- Add a Listener dependency beside Speaker and Clock, so the engine can be tested with a fake one. Keep all timeouts in the engine using Clock. Late results from an earlier line must be ignored, using the same run numbers as speech.
- Put word matching in its own plain function: expected text + heard text + strictness -> matched or not, and which words.

DO IT IN THIS ORDER
Part A. Build the listening state, controls, screen, microphone setup and "Listen for me to finish". This needs no speech recognition. Test and commit.

Part B. Research speech recognition for "Check my words", then STOP and ask me.
  Compare the browser's built-in speech recognition, a model that runs on my device in the browser, and one paid online service. Use current official documentation, not memory. For each: which browsers and phones it works on, whether my voice leaves the device, whether it works offline, whether it can use the microphone I chose, download size, expected delay, and cost. Recommend one.
  Give me a small test page for the free options where I read 10 lines in my own voice and see what was heard and how long it took. Accuracy with my accent matters more than published scores. Wait for my choice.

Part C. After I choose, build "Check my words" behind the Listener interface. Aim for the next line to start within one second of me finishing. Measure the delay and report it.

Update SPEC.md as part of this work: settings, playback order, controls, the listening state and platform problems.

TESTS, using a fake Listener and fake Clock:
- heard first time; heard after one replay; never heard (must never move on by itself)
- silence, a long hesitation mid-line, constant background noise
- matching: exact, one word wrong, a missing ending, a restarted line, the wrong line, numbers, contractions, a misheard name, one-word lines
- every control while listening, late results after Next or Pause, repeats, the last line of the script
- changing the gap type during playback; permission refused; microphone lost
- all earlier tests still pass unchanged

DO NOT build: saved scripts, offline use, other reading voices, recording.

DONE WHEN: tests, typecheck and build pass, and I have a checklist to run with a real microphone: normal speech, quiet speech, standing 2 metres away, a fan or traffic in the background, stumbling, and staying silent. Phones need HTTPS for the microphone, so test on the computer first and say what is still untested on a phone.

Then stop and report, including the measured delay and anything untested. Commit locally. Do not push, publish or spend money without my approval.
`````

**Try it yourself:** first use "Listen for me to finish" for a full script. Then, on the test page, read 10 lines the way you talk on camera and look at what it heard. Try stumbling on purpose: it should replay the line, not move on.

---

## Prompt 5: saved scripts, phone and going online

`````text
Read SPEC.md in full first, then look at the existing code. This prompt finishes version 1 of Audio Teleprompter: saving, phone support and getting it online.

BUILD:

1. Saved scripts
   - A list of scripts stored on the device: create, open, rename, duplicate, delete with undo.
   - Save automatically while typing, and save immediately when the page is hidden or closed.
   - Each script remembers its settings and last position. On opening, offer "Continue" and "Start over".
   - Named setting presets. Include four: "Repeat after me" (the defaults), "Follow my voice" (Gap type = Follow my voice), "Two takes" (Play each sentence = 2), "Speak along" (Shadow mode).
   - Export all scripts and settings to one file, and import it again without silently overwriting anything.
   - Version the stored data so future updates can migrate it. If storage is full or blocked, say so and keep the text on screen.

2. Phone support
   - Installable, and opens offline after the first visit. When a new version is available, offer to update, but never reload during a session.
   - Keep the screen awake during a session, and request it again when the page becomes visible. If unsupported, tell the user to raise their screen timeout.
   - If the app goes into the background or a call interrupts, pause cleanly. On return, wait for the user to press Resume.
   - Respect notches and home bars. Prevent double-tap zoom on the controls.

3. A short in-app help page
   - How Echo and Shadow differ, and when to use each. What "Follow my voice" does and how to set up the microphone.
   - Recommend running the prompter on a different device from the camera, because filming on the same phone may stop the audio or switch the microphone to the earbuds.
   - Use one earbud, at a volume the camera's microphone won't pick up.

4. Going online
   - The result is a static site. Suggest two or three free HTTPS hosts, checking their current terms rather than relying on memory. Recommend one, then STOP and ask me before creating an account, uploading or publishing anything.
   - Until then, give me a way to test on my phone. Note which features need HTTPS.

5. A README: what it is, how to run, test and build it, and the known limits.

DONE WHEN: tests cover saving, migration, import conflicts and blocked storage; typecheck and build pass; and the production build opens offline in a real browser and speaks a script with an on-device voice.

Then give me a checklist to run on a real phone, for both iPhone Safari and Android Chrome: voices appear, 10-minute session without a skipped line, screen stays on, first word not clipped on Bluetooth, incoming call, switching apps, rotation, opening and speaking offline, and "Follow my voice" (microphone permission, voice still playing in the earpiece at normal quality while the microphone is on, hearing me from 2 metres). State whether "Follow my voice" works offline. Say plainly what you could not test yourself. Commit locally. Do not push or publish without my approval.
`````

**Try it yourself:** run the phone checklist, then use it for a few real videos before continuing.

---

## Prompt 6: better audio and earbud controls

`````text
Read SPEC.md in full first, then look at the existing code. Version 1 of Audio Teleprompter works with the browser's built-in voices. This prompt adds real audio files, which sound better and make locked-screen playback and earbud buttons possible.

START WITH RESEARCH, THEN STOP AND ASK ME:
Compare the options for natural generated voices, including at least one that runs in the browser or on my computer for free, and at least two paid services. Check current official documentation; do not rely on memory for models, prices, limits or licence terms. For each, give me: sound quality, cost for a 1,000-word script, whether my script leaves my device, whether I may use it commercially, and setup effort. Recommend one and wait for my choice before building anything.

AFTER I CHOOSE, BUILD:

1. My own voice. A recording screen that shows one speech item at a time: record, listen, redo, next. Trim silence at both ends and even out loudness. Items without a recording use the selected voice instead, and are clearly marked. Recordings are matched by text, so changing Mode, Pause after each or Longest phrase can leave items without one. Warn me first, and keep the old recordings in case I switch back.

2. The generated voice I choose.
   - If it needs a secret key, the key must never be in browser code or committed to git. Propose the smallest safe setup, with a spending limit, before building it.
   - Generate audio when I press "Prepare audio", showing progress and an estimated cost first if it isn't free. Never generate automatically while I type.
   - Store each clip on the device, keyed by its text, voice and any options that affect the sound. Editing one sentence must only regenerate that sentence.
   - If generation fails partway, keep what succeeded and allow a retry.

3. An audio-file Speaker that uses the engine's existing Speaker interface. Load the next clips early so there are no unexpected delays. Speed changes must not change pitch.

4. Export and locked-screen playback. Phones slow down timers when locked, so gaps timed in code will drift or stop. Instead, render the whole session, including speech, gaps, pauses and repeats, into a single audio track.
   - The order and times must match what the engine would do. Reuse its logic and test the two against each other.
   - Keep a map from track time to script position, so the screen, Repeat, Next, Back and Redo work by moving within the track.
   - Offer it as "Locked-screen mode" and as a downloadable audio file that plays in any music app.
   - Changing a setting means rendering again. Say so in the interface.
   - Browser voices can't be captured into a file, so this needs a recorded or generated clip for every speech item. If any are missing, list them and offer to record or generate them. Never leave them out silently.
   - "Follow my voice" can't work in a fixed track. Use "Match my line" gaps there and tell the user.
   - Watch memory use on long scripts.

5. Earbud and lock-screen buttons, using the Media Session API in locked-screen mode: play/pause = Pause/Resume, next = Next, previous = Repeat. Let me swap "previous" between Repeat and Back. Earbuds differ, so add a small screen that shows which button press was received.

Built-in voices must still work with no setup. Update SPEC.md with a new section for these features, and add tests for caching, rendering times, position mapping and fallback.

DONE WHEN: tests, typecheck and build pass; the SPEC section 8 examples hold with audio files, allowing for real clip lengths; and I have a real-phone checklist covering a locked screen for 10 minutes and earbud buttons.

Then stop and report, including anything untested. Commit locally. Do not push, publish or spend money without my approval.
`````

**Try it yourself:** export one script as an audio file, play it with your phone locked in your pocket, and film a take.

---

## Prompt 7 (optional): take log

`````text
Read SPEC.md in full first, then look at the existing code. This prompt adds an optional take log to Audio Teleprompter: a record of the session that makes video editing faster. It is off by default, and existing behaviour must not change when it is off.

- For each unit, log the time since the session started, the text, which play it was, and whether it came from a repeat setting, Repeat or a Redo.
- With "Follow my voice" on, also log whether the line was heard, replayed or accepted by hand.
- Add "Mark good take" (key G) and "Mark bad take" (key B), applied to the current unit.
- Add a sync beep plus a full-screen flash at the start, so I can line the log up with my video. The beep must be able to play from the device's speaker for the camera to hear it; if the browser can't switch outputs, tell me to clap instead.
- After a session, show the log and let me download it as CSV. Before adding another format, ask which video editor I use and check what it can import.

Update SPEC.md, and add tests for the log contents.

DONE WHEN: tests, typecheck and build pass, and turning the log off gives exactly the previous behaviour.

Then stop and report, including anything untested. Commit locally. Do not push.
`````

---

## Bug report prompt

Use this whenever something misbehaves. Replace the parts in capitals.

`````text
Read SPEC.md first. There is a bug in Audio Teleprompter.

What I did: STEPS
What I expected: EXPECTED
What happened: ACTUAL
Device, browser and earpiece: DETAILS
Script and settings used: PASTE THEM
Event log from the /debug page, if any: PASTE IT

Reproduce it first, with a failing test if possible. Find the actual cause before changing anything, then make the smallest fix and run all tests. If SPEC.md is unclear about the correct behaviour, ask me. Report the cause, the fix and the real test results. Commit locally. Do not push.
`````
