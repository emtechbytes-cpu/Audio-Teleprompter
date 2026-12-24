/**
 * Browser Speaker: implements the engine's `Speaker` interface on top of the
 * Web Speech API (`window.speechSynthesis`).
 *
 * Rules this implementation follows (Prompt 2 brief, SPEC sections 4 and 10):
 *
 * - Events (onStart / onEnd / onError) are never fired synchronously inside
 *   `speak()`. The engine assigns the returned handle *after* the call
 *   returns, so a synchronous callback could run before that assignment.
 *   Error paths that can complete synchronously (unknown voice, disallowed
 *   online voice, `synth.speak` throwing) are deferred by a 0 ms timer.
 * - `speechSynthesis.pause()` and `resume()` are never used; the engine
 *   cancels and replays instead (SPEC section 10).
 * - The active utterance is kept in a field so the browser cannot
 *   garbage-collect it before it ends.
 * - Missing "end" events are detected by polling `synth.speaking` /
 *   `synth.pending` after "start": if the browser reports it is no longer
 *   speaking, the item is treated as ended.
 * - A line that "ends" sooner than any voice could say it was never spoken
 *   (Chrome's speech can get stuck and end every line at once). It is tried
 *   once more, then reported, so a script is never skipped in silence.
 * - If speech never starts, or stays stuck, no retry happens here; the
 *   engine's item time limit owns retries and the error state.
 * - Voices load late in some browsers: an empty voice list is waited on
 *   briefly (`voiceschanged` plus a deadline) before reporting "no voices".
 * - `cancel()` is idempotent and never fires onEnd or onError; the engine
 *   interrupts by starting a new run.
 */
import type { Speaker } from './engine';

export interface BrowserVoiceInfo {
  /** Stable identifier passed back as `Speaker` options.voiceId. */
  voiceId: string;
  name: string;
  lang: string;
  /** true = on-device voice; false = online service that receives the text. */
  localService: boolean;
  /** Human-readable label; online voices are marked per SPEC section 4. */
  label: string;
}

/** Where the voice is within the text it was given. */
export type SpeechProgress =
  /** durationMs is known only for recordings. */
  | { type: 'start'; text: string; speed: number; durationMs?: number }
  | { type: 'word'; charIndex: number }
  | { type: 'end' };

export interface BrowserSpeaker extends Speaker {
  /** The current voice list (may be empty until voices have loaded). */
  getVoices(): BrowserVoiceInfo[];
  /** Subscribe to voice-list changes; returns an unsubscribe function. */
  onVoicesChanged(callback: () => void): () => void;
  /** The voice the default selection would pick, or null if there is none. */
  defaultVoiceId(): string | null;
  /**
   * Follow the voice word by word, for the on-screen highlight. Kept apart
   * from the engine's Speaker events on purpose: it is display only and can
   * never affect timing. Some voices never report words; they send 'start'
   * and 'end' only.
   */
  onProgress(callback: (event: SpeechProgress) => void): () => void;
  /** Stop listening for voice changes and cancel any active speech. */
  dispose(): void;
}

/** The slice of the Web Speech API this module uses (injectable for tests). */
export interface SpeechSynthesisLike {
  getVoices(): SpeechSynthesisVoice[];
  speak(utterance: SpeechSynthesisUtterance): void;
  cancel(): void;
  readonly speaking: boolean;
  readonly pending: boolean;
  addEventListener(type: 'voiceschanged', listener: () => void): void;
  removeEventListener(type: 'voiceschanged', listener: () => void): void;
}

export interface BrowserSpeakerDeps {
  synth: SpeechSynthesisLike;
  makeUtterance(text: string): SpeechSynthesisUtterance;
  /** Device language for the default voice match, e.g. "en-GB". */
  deviceLanguage: string;
  /**
   * Asked before an online voice is used when no on-device voice exists.
   * Return true to allow one. Online voices send the script text away
   * (SPEC section 4), so the default answer is no.
   */
  askUseOnlineVoice(): boolean;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  /** Clock in ms, used to spot lines that ended without being spoken. */
  now(): number;
}

/**
 * Fastest believable speech, per letter or digit at speed 1. Real voices take
 * about 60 ms, so this only catches lines that were not spoken at all.
 */
const MIN_MS_PER_CHAR = 10;
/** Pause before trying a silent line again, so a stuck browser can reset. */
const SILENT_RETRY_MS = 200;
const SILENT_MESSAGE =
  'The browser skipped this line without speaking it. Try it again. ' +
  'If that fails, close the browser completely and open it again.';

/** How long to wait for voices to load before reporting "no voices". */
const VOICES_LOAD_WAIT_MS = 2000;
/** How often to check `synth.speaking` while looking for a missing "end". */
const END_POLL_MS = 250;

const ONLINE_VOICE_LABEL = 'Online: sends your text to the voice provider';

function toVoiceId(voice: SpeechSynthesisVoice): string {
  return voice.voiceURI !== '' ? voice.voiceURI : `${voice.name}|${voice.lang}`;
}

function toVoiceInfo(voice: SpeechSynthesisVoice): BrowserVoiceInfo {
  return {
    voiceId: toVoiceId(voice),
    name: voice.name,
    lang: voice.lang,
    localService: voice.localService,
    label: voice.localService
      ? `${voice.name} (${voice.lang})`
      : `${voice.name} (${voice.lang}) — ${ONLINE_VOICE_LABEL}`,
  };
}

/**
 * Best voice for the device language out of a list: exact language match
 * first, then the same language family, then the browser's default voice,
 * then the first entry. Returns null for an empty list.
 */
export function pickBest(
  voices: SpeechSynthesisVoice[],
  deviceLanguage: string,
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  const family = deviceLanguage.split('-')[0];
  return (
    voices.find((v) => v.lang === deviceLanguage) ??
    voices.find((v) => v.lang.split('-')[0] === family) ??
    voices.find((v) => v.default) ??
    voices[0]
  );
}

/**
 * The best *on-device* voice for the device language, or null when the
 * device has no on-device voice (SPEC section 4: default to on-device).
 */
export function pickOnDeviceVoice(
  voices: SpeechSynthesisVoice[],
  deviceLanguage: string,
): SpeechSynthesisVoice | null {
  return pickBest(
    voices.filter((v) => v.localService),
    deviceLanguage,
  );
}

function clampRate(speed: number): number {
  if (!Number.isFinite(speed)) return 1;
  return Math.min(10, Math.max(0.1, speed));
}

/**
 * Plain-language messages for speechSynthesis error codes. A failure needs
 * a plain-language message (Prompt 2 brief); 'canceled' and 'interrupted'
 * are handled by the caller and never reach this function.
 */
function plainErrorMessage(code: string | undefined): string {
  switch (code) {
    case 'audio-busy':
      return 'The audio device is busy. Close other apps or tabs using audio, then press Resume.';
    case 'audio-hardware':
      return 'No audio hardware was found on this device.';
    case 'network':
      return 'The online voice service could not be reached. Check the network connection, or pick an on-device voice.';
    case 'not-allowed':
      return 'The browser blocked speech because the page has not been interacted with. Click anywhere on the page (for example the Play button), then press Resume.';
    case 'synthesis-failed':
      return 'The voice failed to speak this text. Press Resume to try it again.';
    case 'synthesis-unavailable':
      return 'Speech synthesis is not available in this browser.';
    case 'language-unavailable':
      return 'No voice is available for the language of this text. Pick another voice in the Voice list.';
    default:
      return code
        ? `Speech failed (${code}). Press Resume to try again.`
        : 'Speech failed for an unknown reason. Press Resume to try again.';
  }
}

export function createBrowserSpeaker(deps: BrowserSpeakerDeps): BrowserSpeaker {
  const voiceListeners = new Set<() => void>();
  const voiceWaiters = new Set<() => void>();
  /** The active utterance, kept so it is not collected before it ends. */
  let activeUtterance: SpeechSynthesisUtterance | null = null;
  let disposed = false;
  const progressListeners = new Set<(event: SpeechProgress) => void>();
  const progress = (event: SpeechProgress): void => {
    for (const callback of [...progressListeners]) callback(event);
  };

  const onVoicesChangedInternal = (): void => {
    for (const callback of [...voiceListeners]) callback();
    for (const waiter of [...voiceWaiters]) waiter();
  };
  deps.synth.addEventListener('voiceschanged', onVoicesChangedInternal);

  function getVoices(): BrowserVoiceInfo[] {
    return deps.synth.getVoices().map(toVoiceInfo);
  }

  function onVoicesChanged(callback: () => void): () => void {
    voiceListeners.add(callback);
    return () => {
      voiceListeners.delete(callback);
    };
  }

  function defaultVoiceId(): string | null {
    const voice = pickOnDeviceVoice(deps.synth.getVoices(), deps.deviceLanguage);
    return voice === null ? null : toVoiceId(voice);
  }

  function speak(
    text: string,
    options: { voiceId?: string; speed: number },
    events: { onStart(): void; onEnd(): void; onError(e: Error): void },
  ): { cancel(): void } {
    let settled = false;
    let pollId: number | null = null;
    let waitTimerId: number | null = null;
    let waitListener: (() => void) | null = null;
    let utterance: SpeechSynthesisUtterance | null = null;
    let spokeAt = 0;
    let retried = false;
    const minimumMs =
      ((text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) * MIN_MS_PER_CHAR) / clampRate(options.speed);

    const stopPolling = (): void => {
      if (pollId !== null) {
        deps.clearTimeout(pollId);
        pollId = null;
      }
    };

    const clearWait = (): void => {
      if (waitTimerId !== null) {
        deps.clearTimeout(waitTimerId);
        waitTimerId = null;
      }
      if (waitListener !== null) {
        voiceWaiters.delete(waitListener);
        waitListener = null;
      }
    };

    const releaseUtterance = (): void => {
      if (activeUtterance === utterance) activeUtterance = null;
    };

    const finishEnd = (): void => {
      if (settled) return;
      settled = true;
      stopPolling();
      clearWait();
      releaseUtterance();
      progress({ type: 'end' });
      events.onEnd();
    };

    const finishError = (message: string): void => {
      if (settled) return;
      settled = true;
      stopPolling();
      clearWait();
      releaseUtterance();
      progress({ type: 'end' });
      events.onError(new Error(message));
    };

    /** The browser says the line is over: believe it only if it had time. */
    const finishIfSpoken = (): void => {
      if (settled) return;
      if (deps.now() - spokeAt >= minimumMs) {
        finishEnd();
        return;
      }
      stopPolling();
      if (retried) {
        finishError(SILENT_MESSAGE);
        return;
      }
      retried = true;
      // Late events from the first try must not count for the second.
      utterance = null;
      try {
        deps.synth.cancel();
      } catch {
        // Nothing was speaking; ignore.
      }
      waitTimerId = deps.setTimeout(() => {
        waitTimerId = null;
        if (!settled) beginSpeech();
      }, SILENT_RETRY_MS);
    };

    /**
     * Errors detectable synchronously inside speak() are deferred: the
     * engine assigns the returned handle after the call returns, so no
     * event may fire before that (see the module comment).
     */
    const finishErrorLater = (message: string): void => {
      deps.setTimeout(() => finishError(message), 0);
    };

    /**
     * Missing "end" detection: after "start", poll the browser. If it
     * reports it is no longer speaking and no "end" event arrived, treat
     * the item as ended. If speech never starts, or stays stuck, this does
     * nothing; the engine's item time limit owns the retry (Prompt 2).
     */
    const startPolling = (): void => {
      const tick = (): void => {
        if (settled) return;
        if (!deps.synth.speaking && !deps.synth.pending) {
          finishIfSpoken();
          return;
        }
        pollId = deps.setTimeout(tick, END_POLL_MS);
      };
      pollId = deps.setTimeout(tick, END_POLL_MS);
    };

    const beginSpeech = (): void => {
      const voices = deps.synth.getVoices();
      let voice: SpeechSynthesisVoice | null = null;

      if (options.voiceId !== undefined && options.voiceId !== '') {
        voice = voices.find((v) => toVoiceId(v) === options.voiceId) ?? null;
        if (voice === null) {
          finishErrorLater(
            `The chosen voice is no longer available (id: ${options.voiceId}). ` +
              'Pick another voice in the Voice list, then press Resume.',
          );
          return;
        }
      } else {
        voice = pickOnDeviceVoice(voices, deps.deviceLanguage);
        if (voice === null && voices.length > 0 && deps.askUseOnlineVoice()) {
          // Only online voices exist and the user allowed one (SPEC section 4).
          voice = pickBest(voices, deps.deviceLanguage);
        }
        if (voice === null) {
          finishErrorLater(
            voices.length === 0
              ? 'No speech voices are available in this browser.'
              : 'Only online voices are available, and online voices were not allowed. ' +
                  `An online voice sends your script text to the voice provider; ` +
                  'choose one in the Voice list to allow it.',
          );
          return;
        }
      }

      const u = deps.makeUtterance(text);
      utterance = u;
      // Keep a reference so the browser cannot collect it before it ends.
      activeUtterance = u;
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = clampRate(options.speed);
      u.onstart = () => {
        if (settled || utterance !== u) return;
        startPolling();
        progress({ type: 'start', text, speed: clampRate(options.speed) });
        events.onStart();
      };
      u.onboundary = (event) => {
        // Sentence boundaries repeat the first word's position; skip them.
        if (settled || utterance !== u || (event.name !== undefined && event.name === 'sentence')) return;
        progress({ type: 'word', charIndex: event.charIndex });
      };
      u.onend = () => {
        if (utterance === u) finishIfSpoken();
      };
      u.onerror = (event) => {
        if (settled || utterance !== u) return;
        const code = (event as SpeechSynthesisErrorEvent).error;
        if (code === 'canceled' || code === 'interrupted') {
          // Cancelled by something other than our own cancel() (which sets
          // settled first). The browser reports the item is no longer
          // speaking, so per the missing-end rule it is treated as ended.
          finishIfSpoken();
          return;
        }
        finishError(plainErrorMessage(code));
      };

      spokeAt = deps.now();
      try {
        deps.synth.speak(u);
      } catch (error) {
        finishErrorLater(
          error instanceof Error && error.message
            ? `Speech could not be started: ${error.message}`
            : 'Speech could not be started in this browser.',
        );
      }
    };

    // Wait for voices if the list is empty (they load late in some browsers).
    if (deps.synth.getVoices().length > 0) {
      beginSpeech();
    } else {
      const retry = (): void => {
        if (settled) return;
        clearWait();
        if (deps.synth.getVoices().length > 0) beginSpeech();
        else
          finishError(
            'No speech voices are available in this browser. ' +
              'If this browser loads voices late, press Play again.',
          );
      };
      waitListener = retry;
      voiceWaiters.add(retry);
      waitTimerId = deps.setTimeout(retry, VOICES_LOAD_WAIT_MS);
    }

    return {
      cancel(): void {
        if (settled) return;
        settled = true;
        stopPolling();
        clearWait();
        releaseUtterance();
        progress({ type: 'end' });
        // cancel() never fires onEnd or onError: the engine interrupts by
        // starting a new run (Prompt 2 design rule).
        try {
          deps.synth.cancel();
        } catch {
          // Nothing was speaking; ignore.
        }
      },
    };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    deps.synth.removeEventListener('voiceschanged', onVoicesChangedInternal);
    voiceListeners.clear();
    voiceWaiters.clear();
    progressListeners.clear();
    if (activeUtterance !== null) {
      activeUtterance = null;
      try {
        deps.synth.cancel();
      } catch {
        // Nothing was speaking; ignore.
      }
    }
  }

  function onProgress(callback: (event: SpeechProgress) => void): () => void {
    progressListeners.add(callback);
    return () => {
      progressListeners.delete(callback);
    };
  }

  return { speak, getVoices, onVoicesChanged, defaultVoiceId, onProgress, dispose };
}