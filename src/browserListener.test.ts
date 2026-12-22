/**
 * Tests for the real microphone side of "Follow my voice", with the browser
 * faked out entirely: getUserMedia, the analyser and the frame pump are all
 * injected, so these run in the plain node test environment.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserListener, isBluetoothMic } from './browserListener';
import type {
  AnalyserLike,
  AudioCapture,
  BrowserListenerDeps,
  OpenAnalyser,
} from './browserListener';
import type { ListenerHandlers } from './engine';
import { FRAME_INTERVAL_MS, timerFramePump } from './framePump';

// --- fakes ------------------------------------------------------------------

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

/** Fills the buffer with a constant value equal to the requested RMS. */
class FakeAnalyser implements AnalyserLike {
  levels: number[] = [0];
  frame = 0;
  getFloatTimeDomainData(buf: Float32Array): void {
    const rms = this.levels[Math.min(this.frame, this.levels.length - 1)] ?? 0;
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
  /** Run one pending frame, if any. Returns whether a frame ran. */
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
  levels: number[];
}

function recordHandlers(): ListenerHandlers & HandlerLog {
  const log: string[] = [];
  const levels: number[] = [];
  return {
    log,
    levels,
    onSpeechStart: () => log.push('start'),
    onSpeechEnd: () => log.push('end'),
    onWords: () => log.push('words'),
    onLevel: (l) => levels.push(l),
    onDeviceLost: (r) => log.push('lost:' + r),
    onError: (m) => log.push('error:' + m),
  };
}

interface FakeEnv {
  deps: BrowserListenerDeps;
  scheduler: FakeScheduler;
  analyser: FakeAnalyser;
  capture: FakeCapture;
  stream: FakeStream;
  disposed: boolean;
  constraints: MediaStreamConstraints | null;
  rejectWith: { name: string } | null;
}

function makeEnv(): FakeEnv {
  const scheduler = new FakeScheduler();
  const analyser = new FakeAnalyser();
  const capture = new FakeCapture();
  const stream = new FakeStream();
  const env: FakeEnv = {
    deps: null as unknown as BrowserListenerDeps,
    scheduler,
    analyser,
    capture,
    stream,
    disposed: false,
    constraints: null,
    rejectWith: null,
  };
  env.deps = {
    getUserMedia: async (constraints) => {
      env.constraints = constraints;
      if (env.rejectWith !== null) throw env.rejectWith;
      return stream as unknown as MediaStream;
    },
    openAnalyser: (): OpenAnalyser => ({
      analyser,
      capture,
      dispose: () => {
        env.disposed = true;
      },
    }),
    scheduleFrame: (fn) => scheduler.schedule(fn),
    cancelFrame: (id) => scheduler.cancel(id),
    enumerateDevices: async () => [],
  };
  return env;
}

async function openListener(env: FakeEnv): Promise<BrowserListener> {
  const listener = new BrowserListener(env.deps);
  await listener.open();
  return listener;
}

// --- tests -------------------------------------------------------------------

describe('BrowserListener', () => {
  it('open asks for permission with echo settings and opens the analyser', async () => {
    const env = makeEnv();
    const listener = await openListener(env);
    expect(listener.isOpen).toBe(true);
    const audio = env.constraints?.audio as MediaTrackConstraints | undefined;
    expect(audio?.echoCancellation).toBe(true);
    expect(audio?.noiseSuppression).toBe(true);
    expect(audio?.autoGainControl).toBe(true);
    expect(env.scheduler.pending).toBe(1); // the frame loop is running
  });

  it('a refused permission throws a plain message that offers a timed gap', async () => {
    const env = makeEnv();
    env.rejectWith = { name: 'NotAllowedError' };
    const listener = new BrowserListener(env.deps);
    await expect(listener.open()).rejects.toThrow(/timed gap/);
    expect(listener.isOpen).toBe(false);
  });

  it('reports speech start and end by frame count, and levels every frame', async () => {
    const env = makeEnv();
    const listener = await openListener(env);
    // 3 quiet frames, 2 loud (start), 4 quiet (not yet), 1 more quiet (end).
    env.analyser.levels = [0.001, 0.001, 0.001, 0.5, 0.5, 0.001, 0.001, 0.001, 0.001, 0.001];
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    env.scheduler.pumpFrames(9);
    expect(handlers.log).toEqual(['start']);
    env.scheduler.pumpFrames(1);
    expect(handlers.log).toEqual(['start', 'end']);
    // Levels are reported while listening; loud frames fill the meter.
    expect(handlers.levels.length).toBeGreaterThanOrEqual(10);
    expect(handlers.levels[3]).toBe(1); // 0.5 RMS * gain 5, clamped to 1
  });

  it('a short dip mid-line does not end the burst (a stumble is one turn)', async () => {
    const env = makeEnv();
    const listener = await openListener(env);
    env.analyser.levels = [0.5, 0.5, 0.5, 0.001, 0.001, 0.001, 0.001, 0.5, 0.5];
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    env.scheduler.pumpFrames(9);
    expect(handlers.log).toEqual(['start']); // never ended: 4 quiet frames < 5
  });

  it('constant background noise never starts a burst', async () => {
    const env = makeEnv();
    const listener = await openListener(env);
    // A steady fan at 0.01 RMS (meter level 0.05): below every threshold the
    // noise floor can settle at.
    env.analyser.levels = new Array(200).fill(0.01);
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    env.scheduler.pumpFrames(200);
    expect(handlers.log).toEqual([]);
  });

  it('the pre-roll keeps the last half second of continuous capture and drains once', async () => {
    const env = makeEnv();
    const listener = await openListener(env);
    // Audio from before listen(), delivered continuously rather than polled.
    env.capture.emit(new Float32Array(30000).fill(0.25));
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    const pre = listener.drainPreRoll();
    expect(pre).not.toBeNull();
    expect(pre!.length).toBe(24000);
    expect(pre![0]).toBeCloseTo(0.25, 5); // the audio from before listening survived
    expect(listener.drainPreRoll()).toBeNull(); // drained once
  });

  it('a disconnected microphone ends the session with onDeviceLost', async () => {
    const env = makeEnv();
    const listener = await openListener(env);
    const handlers = recordHandlers();
    listener.listen('Hello there.', handlers);
    env.stream.tracks[0].onended?.();
    expect(handlers.log).toEqual(['lost:The microphone was disconnected.']);
    expect(listener.isOpen).toBe(false);
    expect(env.disposed).toBe(true);
    expect(env.stream.tracks[0].stopped).toBe(true);
  });

  it('stop detaches the handlers but keeps the microphone open', async () => {
    const env = makeEnv();
    const listener = await openListener(env);
    env.analyser.levels = [0.5, 0.5, 0.5];
    const first = recordHandlers();
    const handle = listener.listen('One.', first);
    handle.stop();
    env.scheduler.pumpFrames(3);
    expect(first.log).toEqual([]); // nothing after stop()
    expect(listener.isOpen).toBe(true);
    // The next unit listens again on the same open microphone.
    const second = recordHandlers();
    listener.listen('Two.', second);
    env.scheduler.pumpFrames(2);
    expect(second.log).toEqual(['start']);
  });

  it('listen before open throws, and the engine can offer a way out', () => {
    const env = makeEnv();
    const listener = new BrowserListener(env.deps);
    const handlers = recordHandlers();
    expect(() => listener.listen('Hello.', handlers)).toThrow(/timed gap/);
  });

  it('measureRoomNoise averages the scripted levels', async () => {
    const env = makeEnv();
    const listener = await openListener(env);
    env.analyser.levels = new Array(40).fill(0.1);
    const done = listener.measureRoomNoise();
    // The main frame loop and the measure sampler share the scheduler, so
    // pumps alternate; 40 pumps give the sampler its 20 frames.
    env.scheduler.pumpFrames(40);
    expect(await done).toBeCloseTo(0.5, 5); // 0.1 RMS * gain 5
  });

  it('closing stops the frame loop and the tracks', async () => {
    const env = makeEnv();
    const listener = await openListener(env);
    listener.close();
    expect(listener.isOpen).toBe(false);
    expect(env.scheduler.pending).toBe(0);
    expect(env.stream.tracks[0].stopped).toBe(true);
    expect(env.disposed).toBe(true);
  });
});

// Prompt 7 bug fix: App's real timer wiring must be one-shot. BrowserListener
// schedules the next frame inside the previous one, so a repeating interval
// would add an extra timer on every tick and freeze the app.
describe('the real timer frame pump', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps exactly one frame timer pending across ticks, and none after close', async () => {
    vi.useFakeTimers();
    const analyser = new FakeAnalyser();
    const stream = new FakeStream();
    const listener = new BrowserListener({
      getUserMedia: async () => stream as unknown as MediaStream,
      openAnalyser: (): OpenAnalyser => ({
        analyser,
        capture: { onSamples: () => undefined },
        dispose: () => undefined,
      }),
      scheduleFrame: timerFramePump.scheduleFrame,
      cancelFrame: timerFramePump.cancelFrame,
      enumerateDevices: async () => [],
    });

    await listener.open();
    expect(vi.getTimerCount()).toBe(1);

    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(FRAME_INTERVAL_MS);
      expect(vi.getTimerCount()).toBe(1);
    }

    listener.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('isBluetoothMic', () => {
  it('recognises headset labels and leaves built-in mics alone', () => {
    expect(isBluetoothMic('Wh-1000XM4 Hands-Free AG Audio')).toBe(true);
    expect(isBluetoothMic('AirPods Stereo')).toBe(true);
    expect(isBluetoothMic('Bluetooth Headset')).toBe(true);
    expect(isBluetoothMic('Galaxy Buds')).toBe(true);
    expect(isBluetoothMic('MacBook Pro Microphone')).toBe(false);
    expect(isBluetoothMic('Realtek Digital Input')).toBe(false);
  });
});