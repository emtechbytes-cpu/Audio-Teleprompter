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

## 4. Settings
| Setting | Default | Range |
|---|---|---|
| Mode | Echo | Echo, Shadow |
| Pause after each (unit) | Phrase | Phrase, Sentence, Paragraph (Echo only) |
| Longest phrase | 10 words | 5 to 20 |
| Gap type | Match my line | Match my line, Fixed, Follow my voice (Echo only) |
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
| How it checks (Follow my voice) | Listen for me to finish | Listen for me to finish, Check my words |
| How strict (Check my words) | Normal 70% | Relaxed 50%, Normal 70%, Strict 90% |
| Quiet after finishing | 0.8 s | 0.4 to 3 s |
| Quiet after enough words | 0.6 s | 0.3 to 3 s |
| No words for | 2.5 s | 0.5 to 30 s, then replay the line |
| Say nothing for | 8 s | 1 to 60 s, then replay the line |

"Play each X" is the total number of plays, so 1 means no repeat.

The last six settings apply only when Gap type is Follow my voice. "Check my words" uses on-device Whisper (Transformers.js): the recogniser runs inside the browser tab, the first use downloads the model once (about 80 MB for the default size, cached by the browser), and after that it works offline. Nothing is recorded and audio never leaves the device.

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
- "Listen for me to finish": moves on once the user started speaking and then was quiet for "Quiet after finishing" (default 0.8 s). It does not know which words were said.
- "Check my words": on-device Whisper recognises the utterance after the user stops and reports the words it heard; once enough of the line's words were heard, in order, and the user was quiet for "Quiet after enough words" (default 0.6 s), it moves on. Words arriving after speech end re-arm that quiet timer, so the next line follows within about a second of the user finishing. While listening, the screen shows the last recognition delay in milliseconds.
- Word matching ignores capitals and punctuation, treats "three" and "3" or "it's" and "it is" as equal, and allows near matches, because names and accents are often misheard. A restarted line counts on the second attempt.
- How strict (Check my words): Relaxed 50%, Normal 70% (default), Strict 90% of the words. At least one of the last two words must also be heard, so a half-finished line doesn't pass. For lines of 1 to 3 words, allow at most one missed word, and always require at least one match.
- If the user stops for "No words for" (2.5 s) without enough words matching, or says nothing for "Say nothing for" (8 s), replay the line and listen again. After two replays of the same unit, stop replaying, keep listening, and show "Say it again, or press Accept".
- The last half second of microphone audio from before listening starts is kept, so the first word isn't lost. Nothing is recorded or stored.
- When the line is heard, playback continues as it would after a gap, including paragraph and chapter pauses.
- Permission is asked for only when this mode is turned on. If permission is refused or the microphone disconnects, playback pauses and the app offers to switch to timed gaps; it never switches silently.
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
- Stop: ends playback and returns to the beginning.
- Accept (while listening): treat the current unit as heard and continue. A large button, shown only while listening; the Enter key does the same; Page Down means Accept while listening and Next otherwise. All other controls work in the listening state as they do in a gap.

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
- The engine receives a Speaker (makes sound), a Clock (time and timers) and a Listener (the microphone, for Follow my voice), so tests can use fakes and the voice and recogniser can be replaced later.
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
- The microphone needs HTTPS on phones, like screen wake lock (localhost is exempt). A phone opening http://<computer's IP> cannot use Follow my voice.
- A Bluetooth headset microphone usually lowers the sound quality the user hears. Let the user choose the microphone and warn them.
- "Check my words" uses on-device Whisper (Prompt 4 Part C). The first use downloads the model once (about 80 MB for the default size) from the Hugging Face CDN and the browser caches it; after that it works offline. The one-time download needs the network.
- The model prefers WebGPU and falls back to the CPU when WebGPU is absent. The CPU path downloads an extra runtime binary (about 27 MB) once, also cached.
- Recognition accuracy with a real accent is untested until the user tries it. The test page at /recognisers.html compares the tiny, base and small models by ear; the app's model size is one constant (WHISPER_MODEL in src/whisperListener.ts).
- The built-in browser speech recognition API was not used: it varies by platform and some engines send audio online. The Listener interface keeps the recogniser swappable.
