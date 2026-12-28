/**
 * On-device speech recognition for "Check my words" (Prompt 4, Part C).
 *
 * Extends the Part A microphone listener with a recogniser behind the same
 * Listener interface: while the user repeats a line, this taps the
 * continuous microphone audio, runs an on-device model over each spoken
 * burst, and reports every word heard in this listening session with
 * onWords(). The engine still makes every decision on its injected Clock —
 * this module only recognises.
 *
 * The model (Whisper, via Transformers.js) runs in a worker of this page:
 * audio never leaves the device and it works offline after a one-time
 * download. Nothing is recorded or stored; the only buffer is the RAM
 * utterance being recognised, cleared when the take is done.
 *
 * Everything browser-facing is injected (WhisperDeps) so tests run in plain
 * node with fakes — the same pattern as BrowserListener and BrowserSpeaker.
 */
import { BrowserListener, PREROLL_SAMPLES } from './browserListener';
import type { BrowserListenerDeps } from './browserListener';
import type { ListenerHandlers } from './engine';

/** A loaded recogniser: 16 kHz mono samples in, text out. */
export type Transcriber = (audio: Float32Array) => Promise<{ text: string }>;

export interface WhisperDeps extends BrowserListenerDeps {
  /** Load the recogniser model. Tests inject a fake; App uses whisperApi.ts. */
  loadTranscriber(): Promise<Transcriber>;
  /** Close the recogniser and give its memory back. */
  releaseTranscriber(): void;
  /**
   * Keep the model in memory between sessions (computers). Without it (phones)
   * the model is there only while a session runs, so it never shares the
   * memory with the voice that records lines.
   */
  keepModel: boolean;
  /** Resample microphone-rate samples to the 16 kHz Whisper expects. */
  resample16k(samples: Float32Array, fromRate: number): Promise<Float32Array>;
  /** The microphone AudioContext's sample rate. */
  sampleRate(): number;
  /** End-of-speech -> words latency in ms, for the Part C delay report. */
  reportLatency?(ms: number): void;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function tokenise(text: string): string[] {
  return text.split(/\s+/).filter((w) => w.length > 0);
}

/**
 * BrowserListener plus on-device transcription. With words mode off it
 * behaves exactly like Part A: no model, no extra work. With words mode on it
 * keeps every word heard during one listening session, in order, even when
 * the user pauses mid-line (one burst per pause) or restarts the line.
 */
export class WhisperListener extends BrowserListener {
  private readonly whisper: WhisperDeps;
  private wordsMode = false;
  private modelPromise: Promise<Transcriber> | null = null;
  private modelFailure: string | null = null;
  private activeHandlers: ListenerHandlers | null = null;
  private inBurst = false;

  // The rolling half second before speech is detected, and the current burst.
  private preChunks: Float32Array[] = [];
  private preLen = 0;
  private burstChunks: Float32Array[] = [];
  private burstLen = 0;

  // Bursts waiting for recognition, in the order they were spoken.
  private burstQueue: Float32Array[] = [];
  private queueRunning = false;
  private queueToken = 0;

  /** Every word heard in this listening session so far, in order. */
  private sessionWords: string[] = [];

  // One error per listening session: a model load failure is reported once,
  // not again when the burst transcription hits the same failure.
  private sessionReported = false;

  constructor(deps: WhisperDeps) {
    super(deps);
    this.whisper = deps;
  }

  /** True when "Check my words" is on. */
  get isWordsMode(): boolean {
    return this.wordsMode;
  }

  /**
   * Turn word checking on or off (a settings change). Where the model may stay
   * in memory, turning it on also loads it, so the first line is not delayed.
   * A running session keeps the mode it started with.
   */
  setWordsMode(on: boolean): void {
    this.wordsMode = on;
    if (this.whisper.keepModel) this.warmUp();
  }

  /** Load the model now, if word checking is on: a session is starting. */
  warmUp(): void {
    if (this.wordsMode) void this.loadModel().catch(() => undefined);
  }

  /** The session is over: give the model's memory back where it is scarce. */
  rest(): void {
    if (this.whisper.keepModel) return;
    this.modelPromise = null;
    this.whisper.releaseTranscriber();
  }

  listen(_expectedText: string, handlers: ListenerHandlers): { stop(): void } {
    if (!this.wordsMode) {
      // Part A behaviour, untouched: the sample tap and buffers stay off.
      this.sampleSink = null;
      this.activeHandlers = null;
      this.resetAudioState();
      return super.listen(_expectedText, handlers);
    }
    this.resetAudioState();
    this.sessionReported = false;
    this.activeHandlers = handlers;

    // Audio from just before listening started seeds the rolling pre-buffer.
    const pre = this.drainPreRoll();
    if (pre !== null) this.rememberPre(pre);

    this.sampleSink = (data: Float32Array): void => {
      this.onCaptureSamples(data);
    };
    const wrapped: ListenerHandlers = {
      onSpeechStart: () => {
        this.inBurst = true;
        // Include the half second before speech was detected, so the first
        // word is not clipped even though detection happens a beat later.
        const preSpeech = this.snapshotPre();
        if (preSpeech.length > 0) this.pushBurst(preSpeech);
        handlers.onSpeechStart();
      },
      onSpeechEnd: () => {
        this.inBurst = false;
        handlers.onSpeechEnd();
        const audio = this.takeBurst();
        if (audio.length > 0) this.enqueueBurst(audio, handlers);
      },
      onWords: (words: string[]) => handlers.onWords(words),
      onLevel: (level: number) => handlers.onLevel(level),
      onDeviceLost: (reason: string) => {
        this.resetAudioState();
        handlers.onDeviceLost(reason);
      },
      onError: (message: string) => {
        this.resetAudioState();
        handlers.onError(message);
      },
    };
    const handle = super.listen(_expectedText, wrapped);
    // Load the model while the user is being invited to speak. A failure is
    // reported like any listener failure: the engine pauses and offers timed
    // gaps — it never switches silently and never skips ahead.
    void this.loadModel().catch(() => {
      if (this.activeHandlers === handlers && !this.sessionReported) {
        this.sessionReported = true;
        handlers.onError(this.modelFailure ?? 'The recogniser failed to load.');
      }
    });
    return {
      stop: () => {
        this.activeHandlers = null;
        this.sampleSink = null;
        this.resetAudioState();
        handle.stop();
      },
    };
  }

  override close(): void {
    this.sampleSink = null;
    this.activeHandlers = null;
    this.resetAudioState();
    this.rest();
    super.close();
  }

  private loadModel(): Promise<Transcriber> {
    if (this.modelPromise !== null) return this.modelPromise;
    const loading = this.whisper
      .loadTranscriber()
      .catch((e: unknown) => {
        if (this.modelPromise === loading) this.modelPromise = null; // allow a retry on the next line
        this.modelFailure =
          e instanceof Error && e.message.trim() !== ''
            ? e.message.trim()
            : 'The recogniser failed to load.';
        throw e;
      });
    this.modelPromise = loading;
    return loading;
  }

  /** Continuous microphone blocks while this listening session is live. */
  private onCaptureSamples(data: Float32Array): void {
    if (this.activeHandlers === null) return;
    this.rememberPre(data);
    if (this.inBurst) this.pushBurst(data);
  }

  /** Keep the most recent half second, exactly. */
  private rememberPre(data: Float32Array): void {
    if (data.length === 0) return;
    this.preChunks.push(data);
    this.preLen += data.length;
    while (
      this.preChunks.length > 1 &&
      this.preLen - this.preChunks[0].length >= PREROLL_SAMPLES
    ) {
      const first = this.preChunks.shift();
      if (first !== undefined) this.preLen -= first.length;
    }
    if (this.preLen > PREROLL_SAMPLES) {
      const excess = this.preLen - PREROLL_SAMPLES;
      const first = this.preChunks[0];
      this.preChunks[0] = first.subarray(excess);
      this.preLen -= excess;
    }
  }

  private snapshotPre(): Float32Array {
    if (this.preLen === 0) return new Float32Array(0);
    const out = new Float32Array(this.preLen);
    let at = 0;
    for (const chunk of this.preChunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  private pushBurst(data: Float32Array): void {
    if (data.length === 0) return;
    this.burstChunks.push(new Float32Array(data));
    this.burstLen += data.length;
  }

  private takeBurst(): Float32Array {
    if (this.burstLen === 0) return new Float32Array(0);
    const out = new Float32Array(this.burstLen);
    let at = 0;
    for (const chunk of this.burstChunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    this.burstChunks = [];
    this.burstLen = 0;
    return out;
  }

  /**
   * Queue a burst and process bursts one at a time, in speech order, so a
   * slow first result cannot be overtaken by a second one.
   */
  private enqueueBurst(audio: Float32Array, handlers: ListenerHandlers): void {
    this.burstQueue.push(audio);
    if (!this.queueRunning) {
      this.queueRunning = true;
      void this.processQueue(handlers, this.queueToken);
    }
  }

  private async processQueue(handlers: ListenerHandlers, token: number): Promise<void> {
    try {
      while (
        token === this.queueToken &&
        this.activeHandlers === handlers &&
        this.burstQueue.length > 0
      ) {
        const audio = this.burstQueue.shift();
        if (audio === undefined) break;
        handlers.onWordsPending?.(true);
        const t0 = nowMs();
        try {
          const model = await this.loadModel();
          if (token !== this.queueToken || this.activeHandlers !== handlers) return;
          const audio16k = await this.whisper.resample16k(audio, this.whisper.sampleRate());
          if (token !== this.queueToken || this.activeHandlers !== handlers) return;
          const out = await model(audio16k);
          if (token !== this.queueToken || this.activeHandlers !== handlers) return;
          this.whisper.reportLatency?.(Math.round(nowMs() - t0));
          this.sessionWords.push(...tokenise(out.text));
          // Report the whole session so far, in order: a pause mid-line or a
          // restarted line keeps the words heard before it.
          handlers.onWords([...this.sessionWords]);
        } catch {
          if (token !== this.queueToken || this.activeHandlers !== handlers) return;
          // The recogniser may have crashed: Resume asks for it afresh.
          this.modelPromise = null;
          handlers.onWordsPending?.(false);
          if (!this.sessionReported) {
            this.sessionReported = true;
            handlers.onError(
              'The line could not be recognised. Press Resume to try again, or switch to a timed gap.',
            );
          }
          this.burstQueue = [];
          return;
        }
      }
    } finally {
      if (token === this.queueToken) this.queueRunning = false;
    }
  }

  private resetAudioState(): void {
    this.inBurst = false;
    this.preChunks = [];
    this.preLen = 0;
    this.burstChunks = [];
    this.burstLen = 0;
    this.burstQueue = [];
    this.sessionWords = [];
    this.queueToken += 1;
    this.queueRunning = false;
  }
}
