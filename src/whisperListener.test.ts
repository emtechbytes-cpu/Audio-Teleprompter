/**
 * Tests for the Part C recogniser side, with the browser faked out entirely:
 * the microphone harness is the one from browserListener.test.ts, and the
 * model + resampler are injected fakes, so these run in the plain node test
 * environment.
 */
import { describe, expect, it } from 'vitest';
import { WhisperListener } from './whisperListener';
import type { Transcriber, WhisperDeps } from './whisperListener';
import type { AnalyserLike, AudioCapture, OpenAnalyser } from './browserListener';
import type { ListenerHandlers } from './engine';
import { matchLine } from './wordMatch';

// --- fakes (the microphone harness, as in browserListener.test.ts) ---------

class FakeTrack {
  onended: (() => void) | null = null;
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}

class FakeStream {
  readonly tracks: FakeTrack[] = [new FakeTrack()];
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
}

/** Fills the buffer with a constant value equal to the requested RMS.
 *  Assigning a new level script restarts the frame counter, so each burst
 *  in a test plays from its first frame. */
class FakeAnalyser implements AnalyserLike {
  private _levels: number[] = [0];
  frame = 0;
  set levels(v: number[]) {
    this._levels = v;
    this.frame = 0;
  }
  get levels(): number[] {
    return this._levels;
  }
  /** The level the next getFloatTimeDomainData() call will report. */
  get currentLevel(): number {
    return this._levels[Math.min(this.frame, this._levels.length - 1)] ?? 0;
  }
  getFloatTimeDomainData(buf: Float32Array): void {
    const rms = this._levels[Math.min(this.frame, this._levels.length - 1)] ?? 0;
    this.frame += 1;
    for (let i = 0; i < buf.length; i++) buf[i] = rms;
  }
}

class FakeCapture implements AudioCapture {
  private callback: ((samples: Float32Array) => void) | null = null;
  onSamples(callback: (samples: Float32Array) => void): void {
    this.callback = callback;
  }
  emit(samples: Float32Array | number[]): void {
    this.callback?.(samples instanceof Float32Array ? samples : new Float32Array(samples));
  }
}

class FakeScheduler {
  private nextId = 1;
  private readonly fns = new Map<number, () => void>();
  schedule(fn: () => void): number {
    const id = this.nextId++;
    this.fns.set(id, fn);
    return id;
  }
  cancel(id: number): void {
    this.fns.delete(id);
  }
  pump(): boolean {
    const first = this.fns.keys().next();
    if (first.done) return false;
    const fn = this.fns.get(first.value);
    this.fns.delete(first.value);
    fn?.();
    return true;
  }
  pumpFrames(n: number): void {
    for (let i = 0; i < n; i++) {
      if (!this.pump()) return;
    }
  }
  get pending(): number {
    return this.fns.size;
  }
}

interface HandlerLog {
  log: string[];
  words: string[][];
  pending: boolean[];
}

function recordHandlers(): ListenerHandlers & HandlerLog {
  const log: string[] = [];
  const words: string[][] = [];
  const pending: boolean[] = [];
  return {
    log,
    words,
    pending,
    onSpeechStart: () => log.push('start'),
    onSpeechEnd: () => log.push('end'),
    onWords: (w) => {
      log.push('words');
      words.push(w);
    },
    onWordsPending: (p) => pending.push(p),
    onLevel: () => undefined,
    onDeviceLost: (r) => log.push('lost:' + r),
    onError: (m) => log.push('error:' + m),
  };
}

interface WhisperFake {
  deps: WhisperDeps;
  scheduler: FakeScheduler;
  analyser: FakeAnalyser;
  capture: FakeCapture;
  stream: FakeStream;
  /** Scripted transcripts, consumed in order by each transcriber call. */
  transcripts: string[];
  /** Every load of the model, and every time it was closed. */
  loaded: string[];
  resampled: Array<{ length: number; fromRate: number }>;
  latencies: number[];
  transcribeCalls: number;
  failLoad: string | null;
  failTranscribe: boolean;
  /** When set, each transcribe call waits on this promise instead. */
  gate: { promise: Promise<void>; release: () => void } | null;
  micRate: number;
}

function makeWhisperEnv(): WhisperFake {
  const scheduler = new FakeScheduler();
  const analyser = new FakeAnalyser();
  const capture = new FakeCapture();
  const stream = new FakeStream();
  const env: WhisperFake = {
    deps: null as unknown as WhisperDeps,
    scheduler,
    analyser,
    capture,
    stream,
    transcripts: [''],
    loaded: [],
    resampled: [],
    latencies: [],
    transcribeCalls: 0,
    failLoad: null,
    failTranscribe: false,
    gate: null,
    micRate: 48000,
  };
  env.deps = {
    getUserMedia: async () => stream as unknown as MediaStream,
    openAnalyser: (): OpenAnalyser => ({
      analyser,
      capture,
      dispose: () => undefined,
    }),
    scheduleFrame: (fn) => scheduler.schedule(fn),
    cancelFrame: (id) => scheduler.cancel(id),
    enumerateDevices: async () => [],
    keepModel: true,
    releaseTranscriber: () => env.loaded.push('closed'),
    loadTranscriber: async () => {
      env.loaded.push('loaded');
      if (env.failLoad !== null) throw new Error(env.failLoad);
      let call = 0;
      const transcriber: Transcriber = async () => {
        env.transcribeCalls += 1;
        if (env.gate !== null) await env.gate.promise;
        if (env.failTranscribe) throw new Error('model exploded');
        const text = env.transcripts[Math.min(call, env.transcripts.length - 1)] ?? '';
        call += 1;
        return { text };
      };
      return transcriber;
    },
    resample16k: async (samples: Float32Array, fromRate: number) => {
      env.resampled.push({ length: samples.length, fromRate });
      // Fake resampling: keep every third sample (48k -> 16k), like the real one.
      const out = new Float32Array(Math.ceil(samples.length / 3));
      for (let i = 0; i < out.length; i++) out[i] = samples[i * 3] ?? 0;
      return out;
    },
    sampleRate: () => env.micRate,
    reportLatency: (ms: number) => env.latencies.push(ms),
  };
  return env;
}

async function openWhisper(
  env: WhisperFake,
  wordsMode: boolean,
): Promise<WhisperListener> {
  const listener = new WhisperListener(env.deps);
  await listener.open();
  listener.setWordsMode(wordsMode);
  return listener;
}

/** Let pending microtasks (the transcribe chain) run. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Pump `n` ~50 ms frames. Each frame also delivers the continuous 2400-
 * sample block (48 kHz) the real AudioWorklet capture would provide, at the
 * level the analyser is about to report for that frame.
 */
function pumpFrames(env: WhisperFake, n: number): void {
  for (let i = 0; i < n; i += 1) {
    env.capture.emit(new Float32Array(2400).fill(env.analyser.currentLevel));
    env.scheduler.pump();
  }
}

// A burst: 2 quiet, 3 loud (start), 5 quiet (end). Frames are 2048 samples.
const BURST_LEVELS = [0.001, 0.001, 0.5, 0.5, 0.5, 0.001, 0.001, 0.001, 0.001, 0.001];

// --- tests -------------------------------------------------------------------

describe('WhisperListener', () => {
  it('words mode off behaves exactly like Part A: no model, no words', async () => {
    const env = makeWhisperEnv();
    const listener = await openWhisper(env, false);
    env.analyser.levels = BURST_LEVELS;
    const handlers = recordHandlers();
    listener.listen('The quick brown fox.', handlers);
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    expect(handlers.log).toEqual(['start', 'end']);
    expect(handlers.words).toEqual([]);
    expect(env.loaded).toEqual([]); // no model was ever loaded
    expect(listener.isWordsMode).toBe(false);
  });

  it('words mode on reports the recognised words after the burst ends', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['the quick brown fox jumps'];
    const listener = await openWhisper(env, true);
    env.analyser.levels = BURST_LEVELS;
    const handlers = recordHandlers();
    listener.listen('The quick brown fox jumps.', handlers);
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    expect(handlers.log).toEqual(['start', 'end', 'words']);
    expect(handlers.words).toEqual([['the', 'quick', 'brown', 'fox', 'jumps']]);
    expect(env.loaded).toEqual(['loaded']);
    expect(env.transcribeCalls).toBe(1);
    // Resampled at the microphone's rate, to 16 kHz.
    expect(env.resampled.length).toBe(1);
    expect(env.resampled[0].fromRate).toBe(48000);
    expect(env.resampled[0].length).toBeGreaterThan(0);
    expect(env.latencies.length).toBe(1);
    expect(env.latencies[0]).toBeGreaterThanOrEqual(0);
  });

  it('the model loads lazily once and is reused across units', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['first line', 'second line'];
    const listener = await openWhisper(env, true);
    env.analyser.levels = BURST_LEVELS;
    const first = recordHandlers();
    listener.listen('First line.', first);
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    const second = recordHandlers();
    listener.listen('Second line.', second);
    env.analyser.levels = BURST_LEVELS; // re-assign: the frame script restarts
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    expect(env.loaded.length).toBe(1); // one download, not two
    expect(env.transcribeCalls).toBe(2);
    expect(first.words[0]).toEqual(['first', 'line']);
    expect(second.words[0]).toEqual(['second', 'line']);
  });

  it('the pre-roll joins the first burst so the first word is not clipped', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['hello there'];
    const listener = await openWhisper(env, true);
    // Audio from before listen(): fills the half-second pre-roll.
    env.analyser.levels = new Array(120).fill(0.001);
    pumpFrames(env, 120);
    env.analyser.frame = 0; // the burst script starts at frame 0 again
    env.analyser.levels = BURST_LEVELS;
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    expect(env.resampled.length).toBe(1);
    // Pre-roll (24000) + burst frames (>= 3 loud frames) — clearly more than
    // the burst alone.
    expect(env.resampled[0].length).toBeGreaterThan(24000);
  });

  it('captures audio from before speech is detected, without dropping frames', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['hello there'];
    const listener = await openWhisper(env, true);
    // 9 frames: 2 quiet, 2 loud (speech start detected on the second), 5 quiet (end).
    env.analyser.levels = [0.001, 0.001, 0.5, 0.5, 0.001, 0.001, 0.001, 0.001, 0.001];
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    pumpFrames(env, 9);
    await flush();
    expect(env.resampled.length).toBe(1);
    // Every one of the 9 frames (2400 samples at 48 kHz / 50 ms) is sent to
    // the recogniser, including the frames before speech was detected.
    expect(env.resampled[0].length).toBe(9 * 2400);
  });

  it('keeps the half second before speech is detected', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['hello there'];
    const listener = await openWhisper(env, true);
    // 20 quiet frames (> half a second), 2 loud frames (start), 5 quiet (end).
    env.analyser.levels = [
      ...new Array(20).fill(0.001),
      0.5,
      0.5,
      0.001,
      0.001,
      0.001,
      0.001,
      0.001,
    ];
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    pumpFrames(env, 27);
    await flush();
    expect(env.resampled.length).toBe(1);
    // The rolling half second (24000) plus the 5 frames after speech started.
    expect(env.resampled[0].length).toBe(24000 + 5 * 2400);
  });

  it('stop() before the transcript arrives drops the words', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['too late'];
    let release = (): void => undefined;
    env.gate = {
      promise: new Promise<void>((resolve) => {
        release = resolve;
      }),
      release: () => release(),
    };
    const listener = await openWhisper(env, true);
    env.analyser.levels = BURST_LEVELS;
    const handlers = recordHandlers();
    const handle = listener.listen('Too late.', handlers);
    pumpFrames(env, BURST_LEVELS.length);
    handle.stop(); // the engine moved on before the model answered
    release();
    await flush();
    expect(handlers.words).toEqual([]);
    expect(handlers.log).not.toContain('words');
  });

  it('a model load failure is reported, so the engine can pause and offer timed gaps', async () => {
    const env = makeWhisperEnv();
    env.failLoad = 'download failed';
    const listener = await openWhisper(env, true);
    env.analyser.levels = BURST_LEVELS;
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    const errors = handlers.log.filter((l) => l.startsWith('error:'));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain('download failed');
  });

  it('a recognition failure is reported the same way', async () => {
    const env = makeWhisperEnv();
    env.failTranscribe = true;
    const listener = await openWhisper(env, true);
    env.analyser.levels = BURST_LEVELS;
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    const errors = handlers.log.filter((l) => l.startsWith('error:'));
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain('could not be recognised');
    // Recognition failure pauses the engine, where Accept does nothing: the
    // message must name what works (Resume) and the timed-gap exit.
    expect(errors[0]).not.toContain('Press Accept');
    expect(errors[0]).toContain('Resume');
    expect(errors[0]).toContain('timed gap');
  });

  it('keeps all words from two bursts in order (a stumble and a restart)', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['the quick', 'the quick brown fox'];
    const listener = await openWhisper(env, true);
    // Burst 1: start, end. Burst 2: start, end.
    env.analyser.levels = [0.5, 0.5, 0.001, 0.001, 0.001, 0.001, 0.001, 0.5, 0.5, 0.001, 0.001, 0.001, 0.001, 0.001];
    const handlers = recordHandlers();
    listener.listen('The quick brown fox.', handlers);
    pumpFrames(env, 14);
    await flush();
    expect(env.transcribeCalls).toBe(2);
    expect(handlers.words.length).toBe(2);
    // Each report is the whole listening session so far, in order, so a
    // restarted line still contains the full line.
    expect(handlers.words[0]).toEqual(['the', 'quick']);
    expect(handlers.words[1]).toEqual(['the', 'quick', 'the', 'quick', 'brown', 'fox']);
    // The restarted line passes the same matcher the engine uses.
    expect(matchLine('The quick brown fox.', handlers.words[1].join(' ')).matched).toBe(true);
  });

  it('keeps the first half of a line when a second burst continues it', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['the quick', 'brown fox jumps'];
    const listener = await openWhisper(env, true);
    env.analyser.levels = [0.5, 0.5, 0.001, 0.001, 0.001, 0.001, 0.001, 0.5, 0.5, 0.001, 0.001, 0.001, 0.001, 0.001];
    const handlers = recordHandlers();
    listener.listen('The quick brown fox jumps.', handlers);
    pumpFrames(env, 14);
    await flush();
    expect(env.transcribeCalls).toBe(2);
    expect(handlers.words[0]).toEqual(['the', 'quick']);
    expect(handlers.words[1]).toEqual(['the', 'quick', 'brown', 'fox', 'jumps']);
    expect(
      matchLine('The quick brown fox jumps.', handlers.words[1].join(' ')).matched,
    ).toBe(true);
  });

  it('signals that recognition is pending before the result arrives', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['hello there'];
    let release = (): void => undefined;
    env.gate = {
      promise: new Promise<void>((resolve) => {
        release = resolve;
      }),
      release: () => release(),
    };
    const listener = await openWhisper(env, true);
    env.analyser.levels = BURST_LEVELS;
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    pumpFrames(env, BURST_LEVELS.length);
    // The engine gets the pending signal immediately, before any words.
    expect(handlers.pending).toEqual([true]);
    expect(handlers.words).toEqual([]);
    release();
    await flush();
    expect(handlers.words[0]).toEqual(['hello', 'there']);
  });

  it('on a phone, holds the model only while a session runs', async () => {
    const env = makeWhisperEnv();
    env.deps.keepModel = false;
    const listener = await openWhisper(env, true);
    await flush();
    expect(env.loaded).not.toContain('loaded'); // the microphone alone loads nothing
    env.loaded.length = 0;
    listener.warmUp();
    listener.listen('Hello there.', recordHandlers()).stop();
    expect(env.loaded).toEqual(['loaded']);
    listener.rest();
    listener.warmUp();
    listener.close();
    expect(env.loaded).toEqual(['loaded', 'closed', 'loaded', 'closed']);
  });

  it('asks for the model again after recognition failed', async () => {
    const env = makeWhisperEnv();
    env.failTranscribe = true;
    const listener = await openWhisper(env, true);
    env.analyser.levels = BURST_LEVELS;
    listener.listen('Hello there.', recordHandlers());
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    listener.listen('Hello there.', recordHandlers());
    expect(env.loaded).toEqual(['loaded', 'loaded']);
  });

  it('a running session keeps the mode it started with', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['still counting'];
    const listener = await openWhisper(env, true);
    env.analyser.levels = BURST_LEVELS;
    const handlers = recordHandlers();
    listener.listen('Still counting.', handlers);
    listener.setWordsMode(false); // switched off mid-session
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    expect(handlers.words.length).toBe(1); // the started session still transcribes
  });

  it('close() detaches everything: no words, no sink, microphone stopped', async () => {
    const env = makeWhisperEnv();
    env.transcripts = ['after close'];
    const listener = await openWhisper(env, true);
    env.analyser.levels = BURST_LEVELS;
    const handlers = recordHandlers();
    listener.listen('After close.', handlers);
    listener.close();
    pumpFrames(env, BURST_LEVELS.length);
    await flush();
    expect(handlers.words).toEqual([]);
    expect(env.stream.tracks[0].stopped).toBe(true);
  });
});