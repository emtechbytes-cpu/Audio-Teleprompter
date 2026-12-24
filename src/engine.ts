/**
 * Playback engine (SPEC sections 6 and 7).
 *
 * The engine walks a parsed script aloud through an injected Speaker and
 * measures time through an injected Clock, so tests can use fakes and the
 * voice can be replaced later (SPEC section 9). It is pure TypeScript: no
 * React, no browser APIs.
 *
 * Design:
 * - The engine never builds one long fixed list of steps. It keeps a
 *   position (chapter, chapter play, paragraph, paragraph play, sentence,
 *   sentence play, speech item) and works out the next step from the
 *   position and the current settings, because settings can change during
 *   playback (SPEC section 7).
 * - Every speak call and timer belongs to a numbered run. Any control that
 *   interrupts starts a new run; callbacks from older runs are ignored.
 *   This stops late "end" events from skipping lines.
 * - Remaining time is based on clock timestamps (a deadline), not on
 *   counting ticks.
 * - An item that does not end within a generous maximum (based on its word
 *   count and speed) is cancelled and retried once. A second timeout, or a
 *   Speaker error, goes to the error state. A line is never skipped
 *   silently.
 */

import type { Chapter } from './parser';
import type { PromptMode, PauseUnit } from './speechItems';
import { sentenceSpeechItems } from './speechItems';
import { matchLine } from './wordMatch';
import type { Strictness, WordMatchResult } from './wordMatch';

// ---------------------------------------------------------------------------
// Injected dependencies (SPEC section 9; idea kept, names as in the brief)
// ---------------------------------------------------------------------------

/** Makes sound. One call speaks one speech item. */
export interface Speaker {
  speak(
    text: string,
    options: { voiceId?: string; speed: number },
    events: { onStart(): void; onEnd(): void; onError(e: Error): void },
  ): { cancel(): void };
}

/** Time and timers. All times in milliseconds. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

/**
 * The microphone side of the engine (Prompt 4, "Follow my voice"), injected
 * beside Speaker and Clock so tests can use a fake one (SPEC section 9).
 *
 * The listener reports what happens at the microphone; every timeout and
 * every decision stays in the engine, on the injected Clock. The listener
 * must not record or store audio (brief: "Do not save recordings").
 */
export interface ListenerHandlers {
  /** The user started speaking. */
  onSpeechStart(): void;
  /** The user stopped speaking. */
  onSpeechEnd(): void;
  /** Words recognised so far for the expected line ("Check my words" mode). */
  onWords(words: string[]): void;
  /**
   * "Check my words": the recogniser started working on the utterance
   * (true), or finished without producing words (false). A normal result
   * ends the wait through onWords(). While a result is pending the engine
   * does not run its "no words" replay timer.
   */
  onWordsPending?(pending: boolean): void;
  /** Current microphone level, 0 to 1, for the level meter. */
  onLevel(level: number): void;
  /** The microphone is gone mid-session (unplugged, permission revoked). */
  onDeviceLost(reason: string): void;
  /** Listening could not start, or failed. */
  onError(message: string): void;
}

export interface Listener {
  /**
   * Start listening for the user to repeat `expectedText`. Returns a handle
   * whose stop() ends listening immediately: events must not fire after it.
   * The engine also guards every callback with its run number and the
   * listen attempt, so late results from an earlier line are ignored.
   */
  listen(expectedText: string, handlers: ListenerHandlers): { stop(): void };
}

// ---------------------------------------------------------------------------
// Settings (SPEC section 4) and published state
// ---------------------------------------------------------------------------

export interface PlaybackSettings {
  mode: PromptMode;
  /** Echo only; Shadow always behaves as unit = Sentence (SPEC section 7). */
  unit: PauseUnit;
  /** Longest phrase in words (5 to 20; clamped by the splitter). */
  longestPhrase: number;
  gapType: 'match' | 'fixed' | 'follow';
  /** Gap multiplier for "Match my line" (0.5 to 3.0). */
  gapMultiplier: number;
  /** Shortest gap, in seconds (0 to 5). */
  shortestGap: number;
  /** Fixed gap, in seconds (0.5 to 30). */
  fixedGap: number;
  /** Paragraph pause, in seconds (0 to 30). */
  paragraphPause: number;
  /** Chapter pause, in seconds (0 to 60). */
  chapterPause: number;
  /** Total plays of each sentence (1 to 10); 1 means no repeat. */
  sentencePlays: number;
  /** Total plays of each paragraph (1 to 10). */
  paragraphPlays: number;
  /** Total plays of each chapter (1 to 10). */
  chapterPlays: number;
  voiceId?: string;
  /** Speech rate (0.5 to 2.0). */
  speed: number;
  /**
   * "Cue me" (Echo only): speak just the first few words of each piece and
   * leave the rest to memory. 0 = speak the whole piece; otherwise 1 to 8.
   */
  cueWords: number;
  /** Countdown, in seconds (0 to 10). */
  countdown: number;
  /** Prompt 4, "Follow my voice": how the app decides the line was said. */
  howItChecks: 'finish' | 'words';
  /** Prompt 4, "Check my words": how much of the line must be heard. */
  strictness: Strictness;
  /** Prompt 4: quiet time after speech that counts as finished, in seconds (0.4 to 3). */
  finishQuiet: number;
  /** Prompt 4, "Check my words": quiet time after enough words, in seconds (0.3 to 3). */
  wordsQuiet: number;
  /** Prompt 4: quiet time without enough words before the line is replayed, in seconds. */
  noWordsTimeout: number;
  /** Prompt 4: total silence before the line is replayed when nothing was said, in seconds. */
  silenceTimeout: number;
}

/** SPEC section 4 defaults. */
export const DEFAULT_SETTINGS: PlaybackSettings = {
  mode: 'echo',
  unit: 'phrase',
  longestPhrase: 10,
  gapType: 'match',
  gapMultiplier: 1.3,
  shortestGap: 1.0,
  fixedGap: 3.0,
  paragraphPause: 2.0,
  chapterPause: 3.0,
  sentencePlays: 1,
  paragraphPlays: 1,
  chapterPlays: 1,
  speed: 1.0,
  cueWords: 0,
  countdown: 3,
  howItChecks: 'finish',
  strictness: 'normal',
  finishQuiet: 0.8,
  wordsQuiet: 0.6,
  noWordsTimeout: 2.5,
  silenceTimeout: 8,
};

export type EngineStateName =
  | 'idle'
  | 'countdown'
  | 'speaking'
  | 'gap'
  | 'listening'
  | 'boundaryPause'
  | 'paused'
  | 'finished'
  | 'error';

/** Which state Pause was pressed from, so Resume can restore it. */
export type PausedFrom = 'countdown' | 'speaking' | 'gap' | 'boundaryPause' | 'listening';

/** Playback position. All indices are 0-based; all plays are 1-based. */
export interface Position {
  chapter: number;
  chapterPlay: number;
  paragraph: number;
  paragraphPlay: number;
  sentence: number;
  sentencePlay: number;
  /** Speech item within the current sentence. */
  item: number;
}

/** What the engine publishes so an interface can show it. */
export interface EngineSnapshot {
  state: EngineStateName;
  /** Null when idle and nothing has been started yet. */
  position: Position | null;
  /** Text of the current unit (being spoken or, in a gap, just spoken). */
  currentText: string;
  plays: {
    chapter: { current: number; total: number };
    paragraph: { current: number; total: number };
    sentence: { current: number; total: number };
  };
  /** Ms left in the current gap, boundary pause or countdown; null otherwise. */
  remainingMs: number | null;
  /** Total ms of the current timed phase, for progress display. */
  phaseTotalMs: number | null;
  /** Plain-language failure message while in the error state. */
  error: string | null;
  /** True when the loaded script has no speakable text. */
  nothingToPlay: boolean;
  /**
   * Prompt 4: listening details while the engine is in the "listening"
   * state ("Follow my voice"). The engine always sets it; optional so
   * snapshot fixtures built before Prompt 4 stay valid unchanged.
   */
  listening?: ListeningInfo | null;
}

/**
 * Prompt 4: what the screens need to show while the engine listens for the
 * user to repeat the line. Read through getSnapshot() on a tick: level
 * changes are frequent and are deliberately not published.
 */
export interface ListeningInfo {
  /**
   * 'your-turn' = the app is listening; 'heard' = brief confirmation that
   * the line was heard; 'try-again' = replays are exhausted, "Say it again,
   * or press Accept".
   */
  phase: 'your-turn' | 'heard' | 'try-again';
  /** The user has started speaking at least once in this listen session. */
  speechStarted: boolean;
  /** Microphone level, 0 to 1. */
  level: number;
  /** Words the recogniser has heard so far ("Check my words" mode). */
  heardWords: string[];
  /** Expected words matched so far, in script order ("Check my words" mode). */
  matchedWords: string[];
  /** Expected words not matched yet ("Check my words" mode). */
  missedWords: string[];
  /** Automatic replays used so far for this unit (see MAX_LISTEN_REPLAYS). */
  replays: number;
  /**
   * "Check my words": the recogniser is still working on what was just said.
   * The screen shows "Checking..." and Accept keeps working.
   */
  checking?: boolean;
}

// ---------------------------------------------------------------------------
// Generous item timeout (lost "end" events)
// ---------------------------------------------------------------------------

/**
 * An item that has not ended within this maximum is cancelled and retried
 * once. Based on word count and speed: a generous per-word budget (real
 * voices run roughly 0.3 to 0.6 s per word at speed 1.0) plus a constant.
 */
export function itemTimeoutMs(wordCount: number, speed: number): number {
  const perWord = 1500 / Math.max(speed, 0.1);
  return Math.round(5000 + wordCount * perWord);
}

/**
 * Prompt 4: automatic replays of a unit before the engine stops replaying
 * and shows "Say it again, or press Accept" (brief: "After two replays of
 * the same unit, stop replaying, keep listening").
 */
const MAX_LISTEN_REPLAYS = 2;

/**
 * Prompt 4: how long the brief HEARD confirmation shows before the next
 * line starts. Kept short so the next line begins within one second of
 * the user finishing (Part C goal).
 */
const HEARD_CONFIRM_MS = 400;

/**
 * "Check my words": a transcription (including a first-time model load) can
 * take a while. While a result is pending, the normal "no words" replay timer
 * is suspended. After this generous maximum the app stops waiting and asks
 * the user to say the line again or press Accept; it never skips ahead.
 */
const MAX_RECOGNITION_WAIT_MS = 15000;

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

interface TimedPhase {
  kind: 'countdown' | 'gap' | 'boundaryPause';
  endsAt: number;
  totalMs: number;
  timerId: number;
}

/** A pending sentence-level or paragraph-level step after a unit completes. */
type UnitStep =
  | { kind: 'sentenceRepeat' }
  | { kind: 'nextSentence' }
  | { kind: 'paragraphRepeat' }
  | { kind: 'nextParagraph' }
  | { kind: 'chapterRepeat' }
  | { kind: 'nextChapter' }
  | { kind: 'finished' };

export class PlaybackEngine {
  private chapters: Chapter[] = [];
  private settings: PlaybackSettings;
  private speaker: Speaker;
  private clock: Clock;

  private state: EngineStateName = 'idle';
  private runId = 0;
  private position: Position | null = null;
  /** Starting position chosen by Jump while idle or finished. */
  private pendingStart: Position | null = null;

  private phase: TimedPhase | null = null;
  private pausedFrom: PausedFrom | null = null;
  /** Measured speaking time of the whole current unit, in ms. */
  private unitMeasuredMs = 0;
  private speakStartMs: number | null = null;
  private activeSpeak: { cancel(): void } | null = null;
  private itemTimerId: number | null = null;
  private itemRetried = false;
  /** Cue me: whole-piece words / spoken words, so gaps still fit the line. */
  private itemCueScale = 1;
  /** Cue me: this play reads the whole piece (a Repeat or a missed line). */
  private speakFull = false;
  /** Increments on every speak call, so events from a superseded speak are
   * ignored even within the same run (e.g. after a cancel-and-retry). */
  private speakAttempt = 0;
  private currentText = '';
  private errorMessage: string | null = null;

  // -- Prompt 4: "Follow my voice" listening state ---------------------------

  /** The microphone dependency; null when the app has none. */
  private listener: Listener | null;
  /** Ends the current listen session; stopped by interrupt(). */
  private listenHandle: { stop(): void } | null = null;
  /**
   * Bumped for every listen session, like speakAttempt for speech. Events
   * and timers from an older session are ignored, so late results from an
   * earlier line never move the engine on.
   */
  private listenAttempt = 0;
  /** The text the user should repeat for the current unit. */
  private listenExpected = '';
  private listenSpeechStarted = false;
  private listenSilenceTimerId: number | null = null;
  private listenQuietTimerId: number | null = null;
  private listenConfirmTimerId: number | null = null;
  /** Automatic replays used for the current unit (MAX_LISTEN_REPLAYS). */
  private listenReplays = 0;
  /** True when the next listening session is an automatic replay. */
  private listenAutoReplay = false;
  /** Latest microphone level, 0 to 1; read via getSnapshot(), not published. */
  private listenLevel = 0;
  /** Latest words the recogniser heard. */
  private listenHeardWords: string[] = [];
  /** Latest word match against the expected line ("Check my words" mode). */
  private listenMatch: WordMatchResult | null = null;
  /** The phase word shown while listening. */
  private listenPhase: 'your-turn' | 'heard' | 'try-again' = 'your-turn';
  /** "Check my words": a recogniser result is still pending for this burst. */
  private listenWordsPending = false;
  /** Shown on the prompter as "Checking...". */
  private listenChecking = false;
  /** True from the listener's speech start until its speech end. */
  private listenSpeakingNow = false;
  /** Generous cap on waiting for a pending recogniser result. */
  private listenMaxWaitTimerId: number | null = null;

  private listeners: Array<(s: EngineSnapshot) => void> = [];

  constructor(
    chapters: Chapter[],
    speaker: Speaker,
    clock: Clock,
    settings?: Partial<PlaybackSettings>,
    /**
     * Prompt 4: the microphone dependency, beside Speaker and Clock.
     * Optional so every earlier call site keeps working; the engine only
     * needs it for the "Follow my voice" gap type. Without it, follow mode
     * fails loudly instead of skipping lines silently.
     */
    listener?: Listener,
  ) {
    this.chapters = chapters;
    this.speaker = speaker;
    this.clock = clock;
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    this.listener = listener ?? null;
  }

  // -- public API ----------------------------------------------------------

  /** Replace the script. Stops playback and returns to the beginning. */
  loadScript(chapters: Chapter[]): void {
    this.interrupt();
    this.chapters = chapters;
    this.state = 'idle';
    this.position = null;
    this.pendingStart = null;
    this.currentText = '';
    this.errorMessage = null;
    this.publish();
  }

  getSettings(): PlaybackSettings {
    return { ...this.settings };
  }

  /**
   * Live settings change (SPEC section 7). Voice and speed apply from the
   * next speech item; gap and pause settings from the next gap or pause;
   * play counts immediately; mode, unit and longest phrase restart the
   * current sentence (or paragraph, if the unit is now Paragraph) with the
   * new setting — and if paused, stay paused.
   */
  setSettings(next: Partial<PlaybackSettings>): void {
    const prev = this.settings;
    this.settings = { ...prev, ...next };
    const restarts =
      (next.mode !== undefined && next.mode !== prev.mode) ||
      (next.unit !== undefined && next.unit !== prev.unit) ||
      (next.longestPhrase !== undefined && next.longestPhrase !== prev.longestPhrase);
    if (!restarts) {
      this.publish();
      return;
    }
    if (this.state === 'paused' || this.state === 'error' || this.state === 'idle' || this.state === 'finished') {
      // Stay paused (or wherever we are), but the position now reflects the
      // new structure so a later Resume/Play/Repeat uses it.
      this.repositionForSettingsChange();
      this.publish();
      return;
    }
    // During the countdown only Pause and Stop act (SPEC section 7): the
    // countdown keeps running and the position is repositioned for the new
    // structure, so when it elapses the new setting is spoken.
    if (this.state === 'countdown') {
      this.repositionForSettingsChange();
      this.publish();
      return;
    }
    // Active (speaking, gap, boundaryPause): restart now with the new setting.
    this.interrupt();
    this.repositionForSettingsChange();
    this.state = 'speaking';
    this.startCurrentUnit();
    this.publish();
  }

  /** Play from the beginning, or from where Jump set the start. */
  play(): void {
    if (this.state === 'paused') {
      this.resume();
      return;
    }
    if (this.state === 'error') {
      // SPEC section 7 names Resume and Repeat as the error-state retries;
      // Play doing the same is the least surprising behaviour.
      this.resume();
      return;
    }
    if (this.state !== 'idle' && this.state !== 'finished') return;
    if (this.state === 'finished' && this.pendingStart === null) {
      // Play starts from the beginning when finished (SPEC section 7).
      this.position = this.startPosition();
    }
    if (this.position === null) this.position = this.pendingStart ?? this.startPosition();
    // The jump target is consumed: a later Play after finishing again starts
    // from the beginning, not from the old jump.
    this.pendingStart = null;
    if (this.hasNothingToPlay()) {
      this.state = 'finished';
      this.currentText = '';
      this.publish();
      return;
    }
    this.interrupt();
    this.errorMessage = null;
    this.state = 'countdown';
    this.beginCountdown();
    this.publish();
  }

  /** Pause: stops speech or silence at once. Works in every active state. */
  pause(): void {
    if (this.state === 'countdown') this.pausedFrom = 'countdown';
    else if (this.state === 'speaking') this.pausedFrom = 'speaking';
    else if (this.state === 'gap') this.pausedFrom = 'gap';
    else if (this.state === 'boundaryPause') this.pausedFrom = 'boundaryPause';
    // Prompt 4: pausing turns listening off; Resume replays the line and
    // listens again.
    else if (this.state === 'listening') this.pausedFrom = 'listening';
    else return;
    this.interrupt();
    this.state = 'paused';
    this.publish();
  }

  /**
   * Resume: replays the current unit from its start, then continues. If
   * paused during the countdown, the countdown restarts.
   */
  resume(): void {
    if (this.state === 'error') {
      this.errorMessage = null;
      this.state = 'speaking';
      this.startCurrentUnit();
      this.publish();
      return;
    }
    if (this.state !== 'paused') return;
    // A successful Resume clears any error left by the microphone/recogniser
    // failure that paused playback; the next error will set a fresh one.
    this.errorMessage = null;
    if (this.pausedFrom === 'countdown') {
      this.interrupt();
      this.state = 'countdown';
      this.beginCountdown();
      this.publish();
      return;
    }
    this.interrupt();
    this.state = 'speaking';
    this.startCurrentUnit();
    this.publish();
  }

  /**
   * Repeat: replays the current unit from its start immediately. It is an
   * extra play and does not use up a repeat (play counters do not advance).
   */
  repeat(): void {
    if (this.state === 'error') {
      this.errorMessage = null;
      this.state = 'speaking';
      this.startCurrentUnit();
      this.publish();
      return;
    }
    if (
      this.state !== 'speaking' &&
      this.state !== 'gap' &&
      this.state !== 'listening' &&
      this.state !== 'boundaryPause' &&
      this.state !== 'paused' &&
      this.state !== 'finished'
    ) {
      return;
    }
    this.interrupt();
    // Cue me: asking for the line again means the cue was not enough.
    this.speakFull = true;
    this.state = 'speaking';
    this.startCurrentUnit();
    this.publish();
  }

  /**
   * Prompt 4: Accept — treat the current unit as heard and continue. Only
   * acts while listening; ignored otherwise. Shows the brief HEARD
   * confirmation, then continues exactly as if the line had been heard.
   */
  accept(): void {
    if (this.state !== 'listening') return;
    if (this.listenConfirmTimerId !== null) return; // already confirming
    this.markHeard();
  }

  /**
   * Next: goes to the first play of the next sentence (or paragraph, if the
   * unit is Paragraph), skipping the current one's remaining repeats. On
   * the last sentence, playback finishes. Does nothing when finished.
   */
  next(): void {
    if (this.state === 'countdown') return; // only Pause and Stop act
    if (this.state === 'finished') return; // Next does nothing when finished
    if (this.state === 'idle') return;
    const pos = this.position ?? this.startPosition();
    const target = this.nextTarget(pos);
    if (target === null) {
      this.interrupt();
      this.state = 'finished';
      this.publish();
      return;
    }
    this.position = target;
    if (this.state === 'paused') {
      this.publish();
      return;
    }
    if (this.state === 'error') {
      this.state = 'paused';
      this.publish();
      return;
    }
    this.interrupt();
    this.errorMessage = null;
    this.state = 'speaking';
    this.startCurrentUnit();
    this.publish();
  }

  /**
   * Back: goes to the start of the current sentence's first play. If
   * already in that sentence's first unit on its first play, goes to the
   * first play of the previous sentence. On the first sentence, restarts it.
   */
  back(): void {
    if (this.state === 'countdown') return;
    if (this.state === 'idle') return;
    const pos = this.position ?? this.startPosition();
    this.position = this.previousTarget(pos);
    if (this.state === 'paused') {
      this.publish();
      return;
    }
    if (this.state === 'error') {
      this.state = 'paused';
      this.publish();
      return;
    }
    this.interrupt();
    this.errorMessage = null;
    this.state = 'speaking';
    this.startCurrentUnit();
    this.publish();
  }

  /** Redo paragraph: restarts the current paragraph from its first sentence. */
  redoParagraph(): void {
    if (this.state === 'countdown') return;
    if (this.state === 'idle') return;
    const pos = this.position ?? this.startPosition();
    const target = this.clampPosition({
      ...pos,
      sentence: this.firstSpeakableSentence(pos),
      sentencePlay: 1,
      item: 0,
    });
    this.position = target;
    this.beginPlayback(target, false);
  }

  /**
   * Redo chapter: runs the countdown, then restarts the current chapter from
   * its first sentence. Keeps the chapter play number. The main retake.
   */
  redoChapter(): void {
    if (this.state === 'countdown') return;
    if (this.state === 'idle') return;
    const pos = this.position ?? this.startPosition();
    const p = this.firstSpeakableParagraph(pos.chapter);
    if (p < 0) return;
    const target = this.clampPosition({
      chapter: pos.chapter,
      chapterPlay: pos.chapterPlay,
      paragraph: p,
      paragraphPlay: 1,
      sentence: this.firstSpeakableSentenceIn({ ...pos, paragraph: p }),
      sentencePlay: 1,
      item: 0,
    });
    this.position = target;
    this.beginPlayback(target, true);
  }

  /** Jump: choosing a sentence or chapter moves there. */
  jumpToSentence(chapter: number, paragraph: number, sentence: number): void {
    if (this.state === 'countdown') return;
    const target = this.clampPosition({
      chapter,
      chapterPlay: this.keepPlayNumber(this.position, this.position?.chapter === chapter ? this.position.chapterPlay : 1),
      paragraph,
      paragraphPlay: this.position?.chapter === chapter && this.position.paragraph === paragraph ? this.position.paragraphPlay : 1,
      sentence,
      sentencePlay: 1,
      item: 0,
    });
    this.applyJump(target);
  }

  jumpToChapter(chapter: number): void {
    if (this.state === 'countdown') return;
    const p = this.firstSpeakableParagraph(chapter);
    if (p < 0) return;
    const target = this.clampPosition({
      chapter,
      chapterPlay: this.position?.chapter === chapter ? this.position.chapterPlay : 1,
      paragraph: p,
      paragraphPlay: 1,
      sentence: this.firstSpeakableSentenceIn({ chapter, chapterPlay: 1, paragraph: p, paragraphPlay: 1, sentence: 0, sentencePlay: 1, item: 0 }),
      sentencePlay: 1,
      item: 0,
    });
    this.applyJump(target);
  }

  /** Stop: ends playback and returns to the beginning. */
  stop(): void {
    this.interrupt();
    this.state = 'idle';
    this.position = null;
    this.pendingStart = null;
    this.currentText = '';
    this.errorMessage = null;
    this.publish();
  }

  subscribe(listener: (s: EngineSnapshot) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  getSnapshot(): EngineSnapshot {
    const remaining = this.phase !== null ? Math.max(0, this.phase.endsAt - this.clock.now()) : null;
    return {
      state: this.state,
      position: this.position,
      currentText: this.currentText,
      plays: {
        chapter: { current: this.position?.chapterPlay ?? 0, total: this.settings.chapterPlays },
        paragraph: { current: this.position?.paragraphPlay ?? 0, total: this.settings.paragraphPlays },
        sentence: { current: this.position?.sentencePlay ?? 0, total: this.settings.sentencePlays },
      },
      remainingMs: remaining,
      phaseTotalMs: this.phase?.totalMs ?? null,
      error: this.errorMessage,
      nothingToPlay: this.hasNothingToPlay(),
      listening:
        this.state === 'listening'
          ? {
              phase: this.listenPhase,
              speechStarted: this.listenSpeechStarted,
              level: this.listenLevel,
              heardWords: [...this.listenHeardWords],
              matchedWords: this.listenMatch?.matchedWords ?? [],
              missedWords: this.listenMatch?.missedWords ?? [],
              replays: this.listenReplays,
              checking: this.listenChecking,
            }
          : null,
    };
  }

  dispose(): void {
    this.interrupt();
    this.listeners = [];
  }

  // -- run management ---------------------------------------------------------

  /** Starts a new run: cancels speech and timers of the old run. */
  private interrupt(): void {
    this.runId += 1;
    if (this.activeSpeak !== null) {
      this.activeSpeak.cancel();
      this.activeSpeak = null;
    }
    if (this.itemTimerId !== null) {
      this.clock.clearTimeout(this.itemTimerId);
      this.itemTimerId = null;
    }
    if (this.phase !== null) {
      this.clock.clearTimeout(this.phase.timerId);
      this.phase = null;
    }
    this.speakStartMs = null;
    this.itemRetried = false;
    this.speakFull = false;
    this.stopListening();
  }

  // -- timed phases -----------------------------------------------------------

  private beginCountdown(): void {
    const ms = Math.max(0, Math.round(this.settings.countdown * 1000));
    this.currentText = '';
    if (ms <= 0) {
      this.state = 'speaking';
      this.startCurrentUnit();
      return;
    }
    const run = this.runId;
    this.phase = {
      kind: 'countdown',
      endsAt: this.clock.now() + ms,
      totalMs: ms,
      timerId: 0,
    };
    this.phase.timerId = this.clock.setTimeout(() => {
      if (run !== this.runId) return;
      this.phase = null;
      this.state = 'speaking';
      this.startCurrentUnit();
      this.publish();
    }, ms);
  }

  /** Speaks the unit the position points at, from its first item. */
  private startCurrentUnit(): void {
    this.unitMeasuredMs = 0;
    const pos = this.position;
    if (pos === null) return;
    const unitStart = this.unitStartOf(pos);
    this.position = unitStart;
    this.speakItem();
  }

  /**
   * The position of the first item of the current unit (SPEC section 7).
   * Echo+Phrase: the unit is the single item at the position. Shadow and
   * Echo+Sentence: the unit is the whole sentence. Echo+Paragraph: the unit
   * is the whole paragraph.
   */
  private unitStartOf(pos: Position): Position {
    if (this.settings.mode === 'echo' && this.settings.unit === 'paragraph') {
      return { ...pos, sentence: this.firstSpeakableSentence(pos), sentencePlay: 1, item: 0 };
    }
    if (this.settings.mode === 'echo' && this.settings.unit === 'phrase') {
      return pos;
    }
    return { ...pos, item: 0 };
  }

  private speakItem(): void {
    const pos = this.position;
    if (pos === null) return;
    const items = this.itemsOf(pos.sentence);
    if (pos.item >= items.length) {
      // The structure changed under us (settings change); treat the unit as
      // complete rather than skipping text silently.
      this.onUnitComplete();
      return;
    }
    if (this.settings.mode === 'echo' && this.settings.unit === 'phrase') {
      // Each phrase is its own unit, so its gap is based on its own time.
      this.unitMeasuredMs = 0;
    }
    const text = items[pos.item];
    const run = this.runId;
    const attempt = ++this.speakAttempt;
    this.currentText = text;
    this.speakStartMs = this.clock.now();
    // Cue me: the voice gets only the opening words; the published text stays
    // the whole piece, because that is what the user has to say.
    const spoken =
      this.settings.mode === 'echo' && this.settings.cueWords > 0 && !this.speakFull
        ? cueTextOf(text, this.settings.cueWords)
        : text;
    this.itemCueScale =
      spoken === text ? 1 : countWordsOf(text) / Math.max(1, countWordsOf(spoken));
    const timeoutMs = itemTimeoutMs(countWordsOf(spoken), this.settings.speed);
    this.itemTimerId = this.clock.setTimeout(() => {
      if (run !== this.runId || attempt !== this.speakAttempt) return;
      this.onItemTimeout();
    }, timeoutMs);
    let settled = false;
    this.activeSpeak = this.speaker.speak(
      spoken,
      { voiceId: this.settings.voiceId, speed: this.settings.speed },
      {
        onStart: () => {
          if (run !== this.runId || attempt !== this.speakAttempt || settled) return;
          this.speakStartMs = this.clock.now();
        },
        onEnd: () => {
          if (run !== this.runId || attempt !== this.speakAttempt || settled) return;
          settled = true;
          this.onItemEnd();
        },
        onError: (e: Error) => {
          if (run !== this.runId || attempt !== this.speakAttempt || settled) return;
          settled = true;
          this.onError(e);
        },
      },
    );
  }

  private onItemEnd(): void {
    const pos = this.position;
    if (pos === null) return;
    if (this.itemTimerId !== null) {
      this.clock.clearTimeout(this.itemTimerId);
      this.itemTimerId = null;
    }
    if (this.activeSpeak !== null) {
      this.activeSpeak.cancel();
      this.activeSpeak = null;
    }
    // If the browser never fired "start" there is no measured speaking time;
    // measuring against 0 would produce an absurd gap length.
    const measured = Math.max(0, this.clock.now() - (this.speakStartMs ?? this.clock.now()));
    this.speakStartMs = null;
    this.unitMeasuredMs += measured * this.itemCueScale;
    this.itemRetried = false;

    if (this.settings.mode === 'shadow') {
      // Shadow: no gaps; a unit is a sentence; repeats still apply.
      const items = this.itemsOf(pos.sentence);
      if (pos.item < items.length - 1) {
        this.position = { ...pos, item: pos.item + 1 };
        this.speakItem();
        this.publish();
        return;
      }
      this.afterSentenceUnit();
      this.publish();
      return;
    }

    const unit = this.settings.unit;
    const items = this.itemsOf(pos.sentence);
    const lastItemOfSentence = pos.item >= items.length - 1;

    if (unit === 'phrase') {
      // A gap follows every phrase, every play, including the last (SPEC 6).
      // "Follow my voice" replaces the gap with listening (Prompt 4).
      this.endOfUnit();
      return;
    }
    if (unit === 'sentence') {
      if (!lastItemOfSentence) {
        this.position = { ...pos, item: pos.item + 1 };
        this.speakItem();
        this.publish();
        return;
      }
      this.endOfUnit();
      return;
    }
    // unit === 'paragraph': one gap after the whole paragraph.
    const next = this.nextItemInParagraph(pos);
    if (next !== null) {
      this.position = next;
      this.speakItem();
      this.publish();
      return;
    }
    this.endOfUnit();
  }

  private onItemTimeout(): void {
    this.itemTimerId = null;
    if (!this.itemRetried) {
      // Cancel and retry once (SPEC: time limit for lost events).
      this.itemRetried = true;
      if (this.activeSpeak !== null) {
        this.activeSpeak.cancel();
        this.activeSpeak = null;
      }
      this.speakItem();
      this.publish();
      return;
    }
    this.onError(new Error('The voice did not finish this line in time.'));
  }

  private onError(e: Error): void {
    if (this.itemTimerId !== null) {
      this.clock.clearTimeout(this.itemTimerId);
      this.itemTimerId = null;
    }
    if (this.activeSpeak !== null) {
      this.activeSpeak.cancel();
      this.activeSpeak = null;
    }
    this.state = 'error';
    this.errorMessage = plainError(e);
    this.publish();
  }

  /** Echo: a gap follows every play of a unit (SPEC section 6). */
  private beginGap(): void {
    const ms = this.gapMs();
    if (ms <= 0) {
      this.onUnitComplete();
      return;
    }
    const run = this.runId;
    this.state = 'gap';
    this.phase = {
      kind: 'gap',
      endsAt: this.clock.now() + ms,
      totalMs: ms,
      timerId: 0,
    };
    this.phase.timerId = this.clock.setTimeout(() => {
      if (run !== this.runId) return;
      this.phase = null;
      // onUnitComplete() publishes the snapshot for whatever transition it makes;
      // publishing again here would duplicate that transition for subscribers.
      this.onUnitComplete();
    }, ms);
    this.publish();
  }

  /** Gap length (SPEC section 6). */
  private gapMs(): number {
    if (this.settings.gapType === 'fixed') {
      return Math.max(0, Math.round(this.settings.fixedGap * 1000));
    }
    const matched = this.unitMeasuredMs * this.settings.speed * this.settings.gapMultiplier;
    return Math.max(Math.round(this.settings.shortestGap * 1000), Math.round(matched));
  }

  /**
   * Prompt 4: the end of a spoken unit in Echo mode. "Follow my voice"
   * replaces the timed gap with a listening session; the timed gap types
   * behave exactly as before (brief).
   */
  private endOfUnit(): void {
    if (this.settings.mode === 'echo' && this.settings.gapType === 'follow') {
      this.beginListening();
      return;
    }
    this.beginGap();
  }

  /**
   * Prompt 4: start listening for the user to repeat the current unit.
   *
   * THE RULE (brief): the app never moves on by itself until it has heard
   * the line. When unsure, it waits or replays the line. It never skips
   * ahead. Every timer runs on the injected Clock, and every callback and
   * timer is guarded by the run number and the listen attempt, so late
   * results from an earlier line are ignored exactly like late speech
   * events are.
   */
  private beginListening(): void {
    const pos = this.position;
    if (pos === null) {
      this.onUnitComplete();
      return;
    }
    this.listenExpected = this.unitTextOf(pos);
    if (this.listenExpected.trim() === '') {
      // Nothing speakable to repeat, so there is nothing to hear. The timed
      // path would move on the same way, so this is not a silent skip.
      this.onUnitComplete();
      return;
    }
    if (!this.listenAutoReplay) {
      // A fresh unit: replay counts start over. An automatic replay keeps
      // them, so one unit is only replayed MAX_LISTEN_REPLAYS times.
      this.listenReplays = 0;
    }
    this.listenAutoReplay = false;
    this.listenSpeechStarted = false;
    this.listenHeardWords = [];
    this.listenMatch = null;
    this.listenLevel = 0;
    this.listenPhase = 'your-turn';
    this.listenWordsPending = false;
    this.listenChecking = false;
    this.listenSpeakingNow = false;
    this.clearListenTimers();
    this.state = 'listening';
    if (this.listener === null) {
      // Without the microphone dependency the engine cannot follow the
      // voice, and it must never skip the line silently.
      this.errorMessage =
        'No microphone is available for Follow my voice. Switch the gap type to a timed gap, or connect a microphone.';
      this.state = 'error';
      this.publish();
      return;
    }
    const run = this.runId;
    const attempt = ++this.listenAttempt;
    const stale = (): boolean => run !== this.runId || attempt !== this.listenAttempt;
    try {
      this.listenHandle = this.listener.listen(this.listenExpected, {
        onSpeechStart: () => {
          if (stale()) return;
          this.listenSpeechStarted = true;
          this.listenSpeakingNow = true;
          // The "say nothing" and "quiet beat" clocks no longer apply while
          // the user is speaking; a new burst cancels any pending decision.
          if (this.listenSilenceTimerId !== null) {
            this.clock.clearTimeout(this.listenSilenceTimerId);
            this.listenSilenceTimerId = null;
          }
          if (this.listenQuietTimerId !== null) {
            this.clock.clearTimeout(this.listenQuietTimerId);
            this.listenQuietTimerId = null;
          }
        },
        onSpeechEnd: () => {
          if (stale()) return;
          this.listenSpeakingNow = false;
          if (!this.listenSpeechStarted) return; // nothing was said
          this.armListenEvaluateTimer(run, attempt);
        },
        onWords: (words: string[]) => {
          if (stale()) return;
          // A normal result ends the pending wait. Clear the generous cap and
          // the "Checking..." state before updating the match.
          this.listenWordsPending = false;
          this.listenChecking = false;
          if (this.listenMaxWaitTimerId !== null) {
            this.clock.clearTimeout(this.listenMaxWaitTimerId);
            this.listenMaxWaitTimerId = null;
          }
          this.listenHeardWords = words;
          if (this.settings.howItChecks === 'words') {
            this.listenMatch = matchLine(
              this.listenExpected,
              words.join(' '),
              this.settings.strictness,
            );
            if (this.wordsEnough()) {
              // Part C: the words just arrived and they match — tighten the
              // wait from noWordsTimeout to wordsQuiet so the next line
              // follows soon after the user finishes (the brief's target is
              // within about a second). The decision is still re-checked when
              // the timer fires.
              this.armListenEvaluateTimer(run, attempt);
            } else if (this.listenPhase !== 'try-again') {
              // A result that arrived after the long wait is too late to
              // trigger a replay; keep listening and let the user try or
              // Accept. Otherwise restart the normal "no words" count now,
              // after the result, so slow recognition is not a false replay.
              this.armListenEvaluateTimer(run, attempt);
            }
          }
        },
        onWordsPending: (pending: boolean) => {
          if (stale()) return;
          if (pending) {
            this.listenWordsPending = true;
            this.listenChecking = true;
            // Suspend the no-words/replay timer while the recogniser works.
            if (this.listenQuietTimerId !== null) {
              this.clock.clearTimeout(this.listenQuietTimerId);
              this.listenQuietTimerId = null;
            }
            this.armListenMaxWait(run, attempt);
          } else {
            this.listenWordsPending = false;
            this.listenChecking = false;
            if (this.listenMaxWaitTimerId !== null) {
              this.clock.clearTimeout(this.listenMaxWaitTimerId);
              this.listenMaxWaitTimerId = null;
            }
            if (
              this.state === 'listening' &&
              this.listenPhase !== 'heard' &&
              this.listenPhase !== 'try-again'
            ) {
              this.armListenEvaluateTimer(run, attempt);
            }
          }
        },
        onLevel: (level: number) => {
          if (stale()) return;
          // The level meter reads this through getSnapshot() on its tick;
          // publishing every frame would re-render the screen at 60 Hz.
          this.listenLevel = level;
        },
        onDeviceLost: (reason: string) => {
          if (stale()) return;
          this.pauseForLostMicrophone(reason);
        },
        onError: (message: string) => {
          if (stale()) return;
          this.pauseForLostMicrophone(message);
        },
      });
    } catch (e) {
      // A listener that throws synchronously must not strand the engine.
      const message =
        e instanceof Error && e.message.trim() !== ''
          ? e.message.trim()
          : 'The microphone could not start.';
      this.pauseForLostMicrophone(message);
      return;
    }
    // "Say nothing for 8 s": armed until the user starts speaking.
    const silenceMs = Math.max(0, Math.round(this.settings.silenceTimeout * 1000));
    this.listenSilenceTimerId = this.clock.setTimeout(() => {
      if (stale()) return;
      this.listenSilenceTimerId = null;
      this.replayOrGiveUp();
    }, silenceMs);
    this.publish();
  }

  /**
   * Prompt 4: after the user stops speaking, wait a beat and decide.
   * - "Listen for me to finish": quiet for finishQuiet seconds -> heard.
   * - "Check my words": enough words heard and quiet for wordsQuiet seconds
   *   -> heard; otherwise quiet for noWordsTimeout seconds -> replay.
   * The decision is re-checked when the timer fires, because a recogniser
   * can deliver words late.
   */
  private armListenEvaluateTimer(run: number, attempt: number): void {
    if (this.listenQuietTimerId !== null) {
      this.clock.clearTimeout(this.listenQuietTimerId);
      this.listenQuietTimerId = null;
    }
    // While the user is speaking there is no quiet beat to measure: results
    // that arrive mid-burst must wait until onSpeechEnd() decides. Otherwise
    // a slow result could start a replay timer that fires over the speaker.
    if (this.listenSpeakingNow) return;
    const wordsMode = this.settings.howItChecks === 'words';
    if (wordsMode && this.listenWordsPending) {
      // The recogniser has not answered yet: never count that time as "no
      // words" and never replay because of it. Wait up to the generous cap.
      this.armListenMaxWait(run, attempt);
      return;
    }
    const seconds = !wordsMode
      ? this.settings.finishQuiet
      : this.wordsEnough()
        ? this.settings.wordsQuiet
        : this.settings.noWordsTimeout;
    const ms = Math.max(0, Math.round(seconds * 1000));
    this.listenQuietTimerId = this.clock.setTimeout(() => {
      if (run !== this.runId || attempt !== this.listenAttempt) return;
      this.listenQuietTimerId = null;
      if (this.listenSpeakingNow) return; // onSpeechEnd will decide instead
      if (!wordsMode || this.wordsEnough()) {
        this.markHeard();
      } else {
        this.replayOrGiveUp();
      }
    }, ms);
  }

  /**
   * The generous cap while a recognition result is pending. If it expires, the
   * app stops waiting but stays in listening: it shows "Say it again, or press
   * Accept" and never moves on by itself.
   */
  private armListenMaxWait(run: number, attempt: number): void {
    if (this.listenSpeakingNow) return; // decided after the burst ends
    if (this.listenMaxWaitTimerId !== null) return;
    this.listenMaxWaitTimerId = this.clock.setTimeout(() => {
      if (run !== this.runId || attempt !== this.listenAttempt) return;
      this.listenMaxWaitTimerId = null;
      if (this.listenSpeakingNow) return; // onSpeechEnd re-arms the wait
      this.listenWordsPending = false;
      this.listenChecking = false;
      this.clearListenTimers();
      this.listenPhase = 'try-again';
      this.publish();
    }, MAX_RECOGNITION_WAIT_MS);
  }

  /** True when enough of the line's words were heard, in order (words mode). */
  private wordsEnough(): boolean {
    if (this.settings.howItChecks !== 'words') return true;
    return matchLine(
      this.listenExpected,
      this.listenHeardWords.join(' '),
      this.settings.strictness,
    ).matched;
  }

  /**
   * Prompt 4: the line was heard (or accepted). Show the brief HEARD
   * confirmation, then continue exactly as the engine would after a gap:
   * paragraph and chapter pauses and repeat plays are all handled by the
   * existing step logic.
   */
  private markHeard(): void {
    this.clearListenTimers();
    this.stopListenHardware();
    this.listenWordsPending = false;
    this.listenChecking = false;
    this.listenSpeakingNow = false;
    this.listenPhase = 'heard';
    this.publish();
    const run = this.runId;
    const attempt = this.listenAttempt;
    this.listenConfirmTimerId = this.clock.setTimeout(() => {
      if (run !== this.runId || attempt !== this.listenAttempt) return;
      this.listenConfirmTimerId = null;
      this.onUnitComplete();
    }, HEARD_CONFIRM_MS);
  }

  /**
   * Prompt 4: the user said nothing, or not enough of the line. Replay the
   * unit and listen again — twice. After that, stop replaying, keep
   * listening, and show "Say it again, or press Accept". The engine never
   * skips ahead on its own.
   */
  private replayOrGiveUp(): void {
    if (this.listenReplays >= MAX_LISTEN_REPLAYS) {
      this.clearListenTimers();
      this.listenWordsPending = false;
      this.listenChecking = false;
      this.listenPhase = 'try-again';
      this.publish();
      return;
    }
    this.listenReplays += 1;
    const pos = this.position;
    if (pos === null) {
      this.onUnitComplete();
      return;
    }
    // Replays follow the Repeat semantics: the same unit, same play number.
    this.interrupt();
    this.speakFull = true;
    this.listenAutoReplay = true;
    this.position = this.unitStartOf(pos);
    this.state = 'speaking';
    this.startCurrentUnit();
    this.publish();
  }

  /**
   * Prompt 4: permission refused or microphone lost mid-session. Pause and
   * say why; offer the timed-gap switch but never make it silently (brief).
   */
  private pauseForLostMicrophone(reason: string): void {
    this.clearListenTimers();
    this.stopListenHardware();
    this.listenWordsPending = false;
    this.listenChecking = false;
    this.listenSpeakingNow = false;
    this.pausedFrom = 'listening';
    this.errorMessage =
      `${reason} Playback is paused. To continue without the microphone, switch the gap type to ` +
      `a timed gap; otherwise fix the microphone and press Resume.`;
    this.state = 'paused';
    this.publish();
  }

  /** Stop the microphone hardware and invalidate its callbacks. */
  private stopListenHardware(): void {
    this.listenAttempt += 1;
    if (this.listenHandle !== null) {
      this.listenHandle.stop();
      this.listenHandle = null;
    }
  }

  /** End the listening session completely (called from interrupt()). */
  private stopListening(): void {
    this.stopListenHardware();
    this.clearListenTimers();
    this.listenSpeechStarted = false;
    this.listenHeardWords = [];
    this.listenMatch = null;
    this.listenLevel = 0;
    this.listenPhase = 'your-turn';
    this.listenWordsPending = false;
    this.listenChecking = false;
    this.listenSpeakingNow = false;
    this.listenExpected = '';
  }

  private clearListenTimers(): void {
    if (this.listenSilenceTimerId !== null) {
      this.clock.clearTimeout(this.listenSilenceTimerId);
      this.listenSilenceTimerId = null;
    }
    if (this.listenQuietTimerId !== null) {
      this.clock.clearTimeout(this.listenQuietTimerId);
      this.listenQuietTimerId = null;
    }
    if (this.listenConfirmTimerId !== null) {
      this.clock.clearTimeout(this.listenConfirmTimerId);
      this.listenConfirmTimerId = null;
    }
    if (this.listenMaxWaitTimerId !== null) {
      this.clock.clearTimeout(this.listenMaxWaitTimerId);
      this.listenMaxWaitTimerId = null;
    }
  }

  /**
   * The whole current unit's text — what the user should repeat. Phrase
   * units are the single item at the position; sentence units are the whole
   * sentence; paragraph units are every speakable sentence of the paragraph,
   * in order.
   */
  private unitTextOf(pos: Position): string {
    if (this.settings.unit === 'phrase') {
      const items = this.itemsOfSentenceAt(pos, pos.sentence);
      return items[pos.item] ?? '';
    }
    if (this.settings.unit === 'sentence') {
      return this.itemsOfSentenceAt(pos, pos.sentence).join(' ');
    }
    const parts: string[] = [];
    for (const s of this.speakableSentenceIndices(pos.chapter, pos.paragraph)) {
      parts.push(...this.itemsOfSentenceAt(pos, s));
    }
    return parts.join(' ');
  }

  /**
   * The current unit play is complete (its gap elapsed, or there was no
   * gap). Works out the next step from the position and current settings —
   * play counts apply immediately.
   */
  private onUnitComplete(): void {
    this.speakFull = false;
    const pos = this.position;
    if (pos === null) return;
    if (this.settings.mode === 'shadow') {
      this.afterSentenceUnit();
      this.publish();
      return;
    }
    const unit = this.settings.unit;
    if (unit === 'phrase') {
      const items = this.itemsOf(pos.sentence);
      if (pos.item < items.length - 1) {
        this.position = { ...pos, item: pos.item + 1 };
        this.state = 'speaking';
        this.speakItem();
        this.publish();
        return;
      }
      this.afterSentenceUnit();
      this.publish();
      return;
    }
    if (unit === 'sentence') {
      this.afterSentenceUnit();
      this.publish();
      return;
    }
    // unit === 'paragraph'
    this.afterParagraphUnit();
    this.publish();
  }

  /** After the whole sentence unit finished: repeats, next sentence, etc. */
  private afterSentenceUnit(): void {
    const step = this.nextStepAfterSentence();
    this.applyStep(step);
  }

  private afterParagraphUnit(): void {
    const step = this.nextStepAfterParagraph();
    this.applyStep(step);
  }

  /** The step that follows a completed sentence unit. */
  private nextStepAfterSentence(): UnitStep {
    const pos = this.position!;
    const items = this.itemsOf(pos.sentence);
    const lastItemOfSentence = pos.item >= items.length - 1;
    if (!lastItemOfSentence) {
      // Shadow or Sentence unit where the item ended mid-sentence should not
      // normally reach here; stay on the sentence.
      return { kind: 'nextSentence' };
    }
    // Sentence repeats: "Play each sentence" is total plays.
    if (pos.sentencePlay < this.settings.sentencePlays) {
      return { kind: 'sentenceRepeat' };
    }
    const list = this.speakableSentenceIndices(pos.chapter, pos.paragraph);
    const at = list.indexOf(pos.sentence);
    if (at >= 0 && at < list.length - 1) {
      return { kind: 'nextSentence' };
    }
    // End of the paragraph's sentences. With unit = Paragraph the paragraph
    // unit gap already elapsed, so go straight to paragraph repeats.
    if (this.settings.mode === 'echo' && this.settings.unit === 'paragraph') {
      return this.nextStepAfterParagraph();
    }
    return this.nextStepAfterParagraph();
  }

  /** The step that follows a completed paragraph (all its sentence plays). */
  private nextStepAfterParagraph(): UnitStep {
    const pos = this.position!;
    // Paragraph repeats.
    if (pos.paragraphPlay < this.settings.paragraphPlays) {
      return { kind: 'paragraphRepeat' };
    }
    // More paragraphs in this chapter?
    const paraList = this.speakableParagraphIndices(pos.chapter);
    const at = paraList.indexOf(pos.paragraph);
    if (at >= 0 && at < paraList.length - 1) {
      return { kind: 'nextParagraph' };
    }
    // Chapter repeats.
    if (pos.chapterPlay < this.settings.chapterPlays) {
      return { kind: 'chapterRepeat' };
    }
    // More chapters?
    const nextChapter = this.nextSpeakableChapter(pos.chapter);
    if (nextChapter >= 0) {
      return { kind: 'nextChapter' };
    }
    return { kind: 'finished' };
  }

  /** Applies the pending step, including boundary pauses (SPEC section 6). */
  private applyStep(step: UnitStep): void {
    switch (step.kind) {
      case 'sentenceRepeat': {
        const pos = this.position;
        if (pos === null) return;
        this.position = { ...pos, sentencePlay: pos.sentencePlay + 1, item: 0 };
        this.state = 'speaking';
        this.startCurrentUnit();
        return;
      }
      case 'nextSentence': {
        const pos = this.position;
        if (pos === null) {
          this.applyStep({ kind: 'finished' });
          return;
        }
        const target = this.nextTarget(pos);
        if (target === null) {
          this.applyStep({ kind: 'finished' });
          return;
        }
        this.position = target;
        this.state = 'speaking';
        this.startCurrentUnit();
        return;
      }
      case 'paragraphRepeat':
        // Boundary pause (the paragraph pause), then replay this paragraph
        // from its first sentence with the next paragraph play number. The
        // continuation MUST advance the play number or playback would stall.
        this.beginBoundaryPause('paragraph', () => {
          const pos = this.position;
          if (pos === null) return;
          this.position = {
            ...pos,
            paragraphPlay: pos.paragraphPlay + 1,
            sentence: this.firstSpeakableSentence(pos),
            sentencePlay: 1,
            item: 0,
          };
          this.state = 'speaking';
          this.startCurrentUnit();
        });
        return;
      case 'nextParagraph':
        // Boundary pause (the paragraph pause), then the next paragraph.
        this.beginBoundaryPause('paragraph', () => {
          const pos = this.position;
          if (pos === null) return;
          const target = this.nextParagraphTarget(pos);
          if (target === null) {
            this.applyStep({ kind: 'finished' });
            return;
          }
          this.position = target;
          this.state = 'speaking';
          this.startCurrentUnit();
        });
        return;
      case 'chapterRepeat':
        // Chapter pause (after the final play of the last paragraph in a
        // chapter play), then restart this chapter from its first paragraph
        // with the next chapter play number.
        this.beginBoundaryPause('chapter', () => {
          const pos = this.position;
          if (pos === null) return;
          const p = this.firstSpeakableParagraph(pos.chapter);
          if (p < 0) {
            this.applyStep({ kind: 'finished' });
            return;
          }
          this.position = {
            ...pos,
            chapterPlay: pos.chapterPlay + 1,
            paragraph: p,
            paragraphPlay: 1,
            sentence: this.firstSpeakableSentenceIn({ ...pos, paragraph: p }),
            sentencePlay: 1,
            item: 0,
          };
          this.state = 'speaking';
          this.startCurrentUnit();
        });
        return;
      case 'nextChapter':
        // Chapter pause (after the final play of the last paragraph in a
        // chapter play), then the next chapter.
        this.beginBoundaryPause('chapter', () => {
          const pos = this.position;
          if (pos === null) return;
          const target = this.nextParagraphTarget(pos);
          if (target === null) {
            this.applyStep({ kind: 'finished' });
            return;
          }
          this.position = target;
          this.state = 'speaking';
          this.startCurrentUnit();
        });
        return;
      case 'finished':
        // After the very last play there is no boundary pause.
        this.interrupt();
        this.state = 'finished';
        return;
    }
  }

  /**
   * Boundary pause between paragraph plays (SPEC section 6). `kind` picks the
   * pause length: the paragraph pause normally, the chapter pause after the
   * final play of the last paragraph in a chapter play. `after` runs when the
   * pause elapses; it must advance the position (play number or paragraph),
   * or playback would stall on the same step forever.
   */
  private beginBoundaryPause(kind: 'paragraph' | 'chapter', after: () => void): void {
    const seconds = kind === 'chapter' ? this.settings.chapterPause : this.settings.paragraphPause;
    const ms = Math.max(0, Math.round(seconds * 1000));
    if (ms <= 0) {
      after();
      return;
    }
    const run = this.runId;
    this.state = 'boundaryPause';
    this.phase = {
      kind: 'boundaryPause',
      endsAt: this.clock.now() + ms,
      totalMs: ms,
      timerId: 0,
    };
    this.phase.timerId = this.clock.setTimeout(() => {
      if (run !== this.runId) return;
      this.phase = null;
      after();
      this.publish();
    }, ms);
  }

  // -- control helpers ---------------------------------------------------------

  private beginPlayback(target: Position, withCountdown: boolean): void {
    this.interrupt();
    this.errorMessage = null;
    this.position = target;
    if (withCountdown) {
      this.state = 'countdown';
      this.beginCountdown();
    } else {
      this.state = 'speaking';
      this.startCurrentUnit();
    }
    this.publish();
  }

  private applyJump(target: Position): void {
    if (this.state === 'idle' || this.state === 'finished') {
      // Jump sets the starting position; Play starts from there.
      this.position = target;
      this.pendingStart = target;
      this.publish();
      return;
    }
    if (this.state === 'paused') {
      this.position = target;
      this.publish();
      return;
    }
    if (this.state === 'error') {
      this.position = target;
      this.state = 'paused';
      this.publish();
      return;
    }
    this.interrupt();
    this.errorMessage = null;
    this.position = target;
    this.state = 'speaking';
    this.startCurrentUnit();
    this.publish();
  }

  private keepPlayNumber(_pos: Position | null, n: number): number {
    return Math.max(1, n);
  }

  /** Where Next goes, or null when there is nothing after. */
  private nextTarget(pos: Position): Position | null {
    if (this.settings.mode === 'echo' && this.settings.unit === 'paragraph') {
      return this.nextParagraphTarget(pos);
    }
    // Sentence-level move (Echo Sentence/Phrase unit, or Shadow).
    const list = this.speakableSentenceIndices(pos.chapter, pos.paragraph);
    const at = list.indexOf(pos.sentence);
    if (at >= 0 && at < list.length - 1) {
      return { ...pos, sentence: list[at + 1], sentencePlay: 1, item: 0 };
    }
    return this.nextParagraphTarget(pos);
  }

  /** First play of the next paragraph (or chapter), or null at the end. */
  private nextParagraphTarget(pos: Position): Position | null {
    const paraList = this.speakableParagraphIndices(pos.chapter);
    const at = paraList.indexOf(pos.paragraph);
    if (at >= 0 && at < paraList.length - 1) {
      const p = paraList[at + 1];
      return {
        ...pos,
        paragraph: p,
        paragraphPlay: 1,
        sentence: this.firstSpeakableSentenceIn({ ...pos, paragraph: p }),
        sentencePlay: 1,
        item: 0,
      };
    }
    const nextChapter = this.nextSpeakableChapter(pos.chapter);
    if (nextChapter < 0) return null;
    const p = this.firstSpeakableParagraph(nextChapter);
    if (p < 0) return null;
    return {
      chapter: nextChapter,
      chapterPlay: 1,
      paragraph: p,
      paragraphPlay: 1,
      sentence: this.firstSpeakableSentenceIn({ chapter: nextChapter, chapterPlay: 1, paragraph: p, paragraphPlay: 1, sentence: 0, sentencePlay: 1, item: 0 }),
      sentencePlay: 1,
      item: 0,
    };
  }

  /** Where Back goes: start of the current sentence's first play, else the
   * previous sentence's first play; on the first sentence, restart it. */
  private previousTarget(pos: Position): Position {
    if (this.settings.mode === 'echo' && this.settings.unit === 'paragraph') {
      const firstSentence = this.firstSpeakableSentence(pos);
      const atParagraphStart = pos.sentence === firstSentence && pos.sentencePlay === 1 && pos.item === 0;
      if (!atParagraphStart) {
        return this.clampPosition({ ...pos, sentence: firstSentence, sentencePlay: 1, item: 0 });
      }
      const prev = this.previousParagraphTarget(pos);
      return prev ?? this.clampPosition({ ...pos, sentence: firstSentence, sentencePlay: 1, item: 0 });
    }
    const firstSentence = this.firstSpeakableSentence(pos);
    const atFirstUnitOfFirstPlay = pos.sentencePlay === 1 && pos.item === 0;
    if (!atFirstUnitOfFirstPlay) {
      return this.clampPosition({ ...pos, sentencePlay: 1, item: 0 });
    }
    const list = this.speakableSentenceIndices(pos.chapter, pos.paragraph);
    const at = list.indexOf(pos.sentence);
    if (at > 0) {
      return this.clampPosition({ ...pos, sentence: list[at - 1], sentencePlay: 1, item: 0 });
    }
    if (at === 0) {
      const prevPara = this.previousSpeakableParagraph(pos);
      if (prevPara !== null) {
        const prevList = this.speakableSentenceIndices(prevPara.chapter, prevPara.paragraph);
        if (prevList.length > 0) {
          return this.clampPosition({
            ...pos,
            chapter: prevPara.chapter,
            chapterPlay: 1,
            paragraph: prevPara.paragraph,
            paragraphPlay: 1,
            sentence: prevList[prevList.length - 1],
            sentencePlay: 1,
            item: 0,
          });
        }
      }
      // First sentence of the script: restart it.
      return this.clampPosition({ ...pos, sentence: firstSentence, sentencePlay: 1, item: 0 });
    }
    // Position not found in the list (settings changed): restart current.
    return this.clampPosition({ ...pos, sentence: firstSentence, sentencePlay: 1, item: 0 });
  }

  /** The previous paragraph's first play, crossing chapters, or null. */
  private previousParagraphTarget(pos: Position): Position | null {
    const prev = this.previousSpeakableParagraph(pos);
    if (prev === null) return null;
    return {
      chapter: prev.chapter,
      chapterPlay: 1,
      paragraph: prev.paragraph,
      paragraphPlay: 1,
      sentence: this.firstSpeakableSentenceIn({ chapter: prev.chapter, chapterPlay: 1, paragraph: prev.paragraph, paragraphPlay: 1, sentence: 0, sentencePlay: 1, item: 0 }),
      sentencePlay: 1,
      item: 0,
    };
  }

  private previousSpeakableParagraph(pos: Position): { chapter: number; paragraph: number } | null {
    const list = this.speakableParagraphIndices(pos.chapter);
    const at = list.indexOf(pos.paragraph);
    if (at > 0) return { chapter: pos.chapter, paragraph: list[at - 1] };
    if (at === 0) {
      const prevChapter = this.previousSpeakableChapter(pos.chapter);
      if (prevChapter < 0) return null;
      const prevList = this.speakableParagraphIndices(prevChapter);
      if (prevList.length === 0) return null;
      return { chapter: prevChapter, paragraph: prevList[prevList.length - 1] };
    }
    return null;
  }

  private previousSpeakableChapter(from: number): number {
    for (let c = from - 1; c >= 0; c--) {
      if (this.chapterAt(c)?.hasSpeech) return c;
    }
    return -1;
  }

  private nextSpeakableChapter(from: number): number {
    for (let c = from + 1; c < this.chapters.length; c++) {
      if (this.chapterAt(c)?.hasSpeech) return c;
    }
    return -1;
  }

  /** Next item within the current paragraph (unit = Paragraph). */
  private nextItemInParagraph(pos: Position): Position | null {
    const items = this.itemsOf(pos.sentence);
    if (pos.item < items.length - 1) {
      return { ...pos, item: pos.item + 1 };
    }
    const list = this.speakableSentenceIndices(pos.chapter, pos.paragraph);
    const at = list.indexOf(pos.sentence);
    if (at >= 0 && at < list.length - 1) {
      const nextSentence = list[at + 1];
      const nextItems = this.itemsOfSentenceAt(pos, nextSentence);
      if (nextItems.length > 0) {
        return { ...pos, sentence: nextSentence, item: 0 };
      }
    }
    return null;
  }

  // -- script navigation helpers ----------------------------------------------

  private chapterAt(index: number): Chapter | undefined {
    return this.chapters[index];
  }

  private itemsOf(sentenceIndex: number): string[] {
    const pos = this.position;
    if (pos === null) return [];
    return this.itemsOfSentenceAt(pos, sentenceIndex);
  }

  private itemsOfSentenceAt(pos: Position, sentenceIndex: number): string[] {
    const ch = this.chapters[pos.chapter];
    if (ch === undefined) return [];
    const para = ch.paragraphs[pos.paragraph];
    if (para === undefined) return [];
    const sent = para.sentences[sentenceIndex];
    if (sent === undefined) return [];
    return sentenceSpeechItems(sent, {
      mode: this.settings.mode,
      unit: this.settings.unit,
      longestPhrase: this.settings.longestPhrase,
    });
  }

  private speakableParagraphIndices(chapterIndex: number): number[] {
    const ch = this.chapterAt(chapterIndex);
    if (ch === undefined) return [];
    const out: number[] = [];
    ch.paragraphs.forEach((p, i) => {
      if (p.hasSpeech) out.push(i);
    });
    return out;
  }

  private firstSpeakableParagraph(chapterIndex: number): number {
    const list = this.speakableParagraphIndices(chapterIndex);
    return list.length > 0 ? list[0] : -1;
  }

  private speakableSentenceIndices(chapterIndex: number, paragraphIndex: number): number[] {
    const ch = this.chapterAt(chapterIndex);
    if (ch === undefined) return [];
    const para = ch.paragraphs[paragraphIndex];
    if (para === undefined) return [];
    const out: number[] = [];
    para.sentences.forEach((s, i) => {
      if (s.hasSpeech) out.push(i);
    });
    return out;
  }

  private firstSpeakableSentence(pos: Position): number {
    return this.firstSpeakableSentenceIn(pos);
  }

  private firstSpeakableSentenceIn(pos: Position): number {
    const list = this.speakableSentenceIndices(pos.chapter, pos.paragraph);
    return list.length > 0 ? list[0] : 0;
  }

  private hasNothingToPlay(): boolean {
    return !this.chapters.some((c) => c.hasSpeech);
  }

  private startPosition(): Position {
    const c = this.chapters.findIndex((ch) => ch.hasSpeech);
    if (c < 0) {
      return { chapter: 0, chapterPlay: 1, paragraph: 0, paragraphPlay: 1, sentence: 0, sentencePlay: 1, item: 0 };
    }
    const p = this.firstSpeakableParagraph(c);
    return {
      chapter: c,
      chapterPlay: 1,
      paragraph: p,
      paragraphPlay: 1,
      sentence: this.firstSpeakableSentenceIn({ chapter: c, chapterPlay: 1, paragraph: p, paragraphPlay: 1, sentence: 0, sentencePlay: 1, item: 0 }),
      sentencePlay: 1,
      item: 0,
    };
  }

  /** Clamps a target position into the script (defensive against bad jumps). */
  private clampPosition(target: Position): Position {
    const c = Math.min(Math.max(target.chapter, 0), Math.max(this.chapters.length - 1, 0));
    const ch = this.chapterAt(c);
    if (ch === undefined) return this.startPosition();
    const paraList = this.speakableParagraphIndices(c);
    let p = target.paragraph;
    if (paraList.length === 0) p = 0;
    else if (!paraList.includes(p)) p = paraList[0];
    const sentList = this.speakableSentenceIndices(c, p);
    let s = target.sentence;
    if (sentList.length === 0) s = 0;
    else if (!sentList.includes(s)) s = sentList[0];
    return {
      chapter: c,
      chapterPlay: Math.max(1, target.chapterPlay),
      paragraph: p,
      paragraphPlay: Math.max(1, target.paragraphPlay),
      sentence: s,
      sentencePlay: Math.max(1, target.sentencePlay),
      item: Math.max(0, target.item),
    };
  }

  /**
   * After a mode/unit/longest-phrase change, the position points at the
   * start of the current sentence (or paragraph, if the unit is now
   * Paragraph) with the new structure.
   */
  private repositionForSettingsChange(): void {
    const pos = this.position;
    if (pos === null) return;
    const restart =
      this.settings.mode === 'echo' && this.settings.unit === 'paragraph'
        ? { ...pos, sentence: this.firstSpeakableSentence(pos), sentencePlay: 1, item: 0 }
        : { ...pos, item: 0 };
    this.position = this.clampPosition(restart);
    this.unitMeasuredMs = 0;
  }

  private publish(): void {
    const snapshot = this.getSnapshot();
    for (const listener of [...this.listeners]) listener(snapshot);
  }
}

/**
 * Cue me: the opening `words` words of a piece, or the whole piece when no
 * more than one word would be left over. Always a prefix of `text`, so word
 * positions reported by the voice still line up with the line on screen.
 */
export function cueTextOf(text: string, words: number): string {
  if (words <= 0 || countWordsOf(text) <= words + 1) return text;
  let seen = 0;
  for (const match of text.matchAll(/\S+/g)) {
    if (/[\p{L}\p{N}]/u.test(match[0])) seen += 1;
    if (seen === words) return text.slice(0, match.index + match[0].length);
  }
  return text;
}

function countWordsOf(text: string): number {
  let count = 0;
  for (const token of text.split(/\s+/)) {
    if (token !== '' && /[\p{L}\p{N}]/u.test(token)) count += 1;
  }
  return count;
}

function plainError(e: Error): string {
  const message = e.message?.trim();
  if (!message) return 'Speech failed.';
  return `Speech failed: ${message}`;
}