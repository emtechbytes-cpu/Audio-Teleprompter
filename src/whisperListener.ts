/**
 * On-device speech recognition for "Check my words" (Prompt 4, Part C).
 *
 * Extends the Part A microphone listener with a recogniser behind the same
 * Listener interface: while the user repeats a line, this taps the
 * microphone frames, runs an on-device model over the utterance, and reports
 * the words it heard with onWords(). The engine still makes every decision
 * on its injected Clock — this module only recognises.
 *
 * The model (Whisper, via Transformers.js) runs inside the browser tab:
 * audio never leaves the device and it works offline after a one-time
 * download. Nothing is recorded or stored; the only buffer is the RAM
 * utterance being recognised, drained when the take is done.
 *
 * Everything browser-facing is injected (WhisperDeps) so tests run in plain
 * node with fakes — the same pattern as BrowserListener and BrowserSpeaker.
 */
import { BrowserListener } from './browserListener';
import type { BrowserListenerDeps } from './browserListener';
import type { ListenerHandlers } from './engine';

/** A loaded recogniser: 16 kHz mono samples in, text out. */
export type Transcriber = (audio: Float32Array) => Promise<{ text: string }>;

/** Where the model runs. App's loader falls back to wasm when webgpu fails. */
export type WhisperDevice = 'webgpu' | 'wasm';

export interface WhisperDeps extends BrowserListenerDeps {
  /** Load the recogniser model. Tests inject a fake; App loads Transformers.js. */
  loadTranscriber(modelId: string, device: WhisperDevice): Promise<Transcriber>;
  /** Resample microphone-rate samples to the 16 kHz Whisper expects. */
  resample16k(samples: Float32Array, fromRate: number): Promise<Float32Array>;
  /** The microphone AudioContext's sample rate. */
  sampleRate(): number;
  /** End-of-speech -> words latency in ms, for the Part C delay report. */
  reportLatency?(ms: number): void;
}

/**
 * The model the app loads. The user's accent test decides tiny/base/small;
 * base is the middle ground and the current default.
 */
export const WHISPER_MODEL = 'onnx-community/whisper-base.en';

/** Prefer the GPU; the loader in App.tsx falls back to WASM when it is absent. */
export const WHISPER_DEVICE: WhisperDevice = 'webgpu';

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function tokenise(text: string): string[] {
  return text.split(/\s+/).filter((w) => w.length > 0);
}

/**
 * BrowserListener plus optional on-device transcription. With words mode off
 * it behaves exactly like Part A: no model, no extra work. With words mode
 * on it accumulates each spoken burst and reports the recognised words, so
 * the engine's "Check my words" evaluation has something to match.
 */
export class WhisperListener extends BrowserListener {
  private readonly whisper: WhisperDeps;
  private readonly modelId: string;
  private wordsMode = false;
  private modelPromise: Promise<Transcriber> | null = null;
  private modelFailure: string | null = null;
  private activeHandlers: ListenerHandlers | null = null;
  private inBurst = false;
  private chunks: Float32Array[] = [];
  private chunkLen = 0;
  // One error per listening session: a model load failure is reported once,
  // not again when the burst transcription hits the same failure.
  private sessionReported = false;

  constructor(deps: WhisperDeps, modelId: string = WHISPER_MODEL) {
    super(deps);
    this.whisper = deps;
    this.modelId = modelId;
  }

  /** True when "Check my words" is on. */
  get isWordsMode(): boolean {
    return this.wordsMode;
  }

  /**
   * Turn word checking on or off (a settings change). Turning it on warms the
   * model up in the background so the first line is not delayed by the
   * download. A running session keeps the mode it started with.
   */
  setWordsMode(on: boolean): void {
    this.wordsMode = on;
    if (on) void this.loadModel().catch(() => undefined);
  }

  listen(_expectedText: string, handlers: ListenerHandlers): { stop(): void } {
    if (!this.wordsMode) {
      // Part A behaviour, untouched: the tap and the utterance buffer stay off.
      this.frameSink = null;
      this.clearBurst();
      return super.listen(_expectedText, handlers);
    }
    this.chunks = [];
    this.chunkLen = 0;
    this.inBurst = false;
    this.sessionReported = false;
    this.activeHandlers = handlers;
    // The pre-roll joins the first burst so the first word is not clipped.
    const pre = this.drainPreRoll();
    if (pre !== null) this.pushChunk(pre);
    this.frameSink = (data: Float32Array): void => {
      if (this.inBurst) this.pushChunk(new Float32Array(data)); // the buffer is reused
    };
    const wrapped: ListenerHandlers = {
      onSpeechStart: () => {
        this.inBurst = true;
        handlers.onSpeechStart();
      },
      onSpeechEnd: () => {
        this.inBurst = false;
        handlers.onSpeechEnd();
        void this.transcribeBurst(handlers);
      },
      onWords: (words: string[]) => handlers.onWords(words),
      onLevel: (level: number) => handlers.onLevel(level),
      onDeviceLost: (reason: string) => {
        this.clearBurst();
        handlers.onDeviceLost(reason);
      },
      onError: (message: string) => {
        this.clearBurst();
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
        this.clearBurst();
        handle.stop();
      },
    };
  }

  override close(): void {
    this.frameSink = null;
    this.clearBurst();
    this.activeHandlers = null;
    super.close();
  }

  private loadModel(): Promise<Transcriber> {
    if (this.modelPromise !== null) return this.modelPromise;
    this.modelPromise = this.whisper
      .loadTranscriber(this.modelId, WHISPER_DEVICE)
      .catch((e: unknown) => {
        this.modelPromise = null; // allow a retry on the next line
        this.modelFailure =
          e instanceof Error && e.message.trim() !== ''
            ? e.message.trim()
            : 'The recogniser failed to load.';
        throw e;
      });
    return this.modelPromise;
  }

  private async transcribeBurst(handlers: ListenerHandlers): Promise<void> {
    if (this.chunkLen === 0) return;
    // The latency the brief cares about: end of speech -> words reported.
    const t0 = nowMs();
    const audio = this.takeBurst();
    try {
      const model = await this.loadModel();
      if (this.activeHandlers !== handlers) return; // stopped, lost or replaced
      const audio16k = await this.whisper.resample16k(audio, this.whisper.sampleRate());
      if (this.activeHandlers !== handlers) return;
      const out = await model(audio16k);
      if (this.activeHandlers !== handlers) return;
      this.whisper.reportLatency?.(Math.round(nowMs() - t0));
      handlers.onWords(tokenise(out.text));
    } catch {
      if (this.activeHandlers === handlers && !this.sessionReported) {
        this.sessionReported = true;
        handlers.onError(
          'The line could not be recognised. Press Accept to continue, or switch to a timed gap.',
        );
      }
    }
  }

  private pushChunk(chunk: Float32Array): void {
    this.chunks.push(chunk);
    this.chunkLen += chunk.length;
  }

  private takeBurst(): Float32Array {
    const out = new Float32Array(this.chunkLen);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    this.chunks = [];
    this.chunkLen = 0;
    return out;
  }

  private clearBurst(): void {
    this.inBurst = false;
    this.chunks = [];
    this.chunkLen = 0;
  }
}