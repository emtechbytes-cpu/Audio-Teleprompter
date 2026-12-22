/**
 * The real microphone side of "Follow my voice" (Prompt 4, Part A).
 *
 * Part A needs no speech recogniser: the engine asks the listener to watch
 * the microphone, and the listener reports when the user starts and stops
 * speaking ("Listen for me to finish"). Every decision and every timeout
 * stays in the engine, on the injected Clock; this module only measures the
 * microphone. Part C ("Check my words") will add a recogniser behind the
 * same Listener interface and warm it up with drainPreRoll().
 *
 * Privacy (brief): nothing here records or stores audio. The only buffer is
 * the half-second pre-roll held in RAM, drained by the recogniser and never
 * written anywhere.
 */
import type { Listener, ListenerHandlers } from './engine';

/** One analyser tick, as far as this module is concerned. */
export interface AnalyserLike {
  getFloatTimeDomainData(buf: Float32Array): void;
}

/** Continuous mono microphone samples, in order, as they arrive. */
export interface AudioCapture {
  /** Called once after open() to start delivery of consecutive PCM blocks. */
  onSamples(callback: (samples: Float32Array) => void): void;
}

export interface OpenAnalyser {
  analyser: AnalyserLike;
  /**
   * Continuous audio capture. The analyser is only for level metering and
   * speech start/end detection; recognition and pre-roll use every sample
   * from here, so 50 ms polling cannot lose ~15% of the microphone audio.
   */
  capture: AudioCapture;
  dispose(): void;
}

/**
 * Everything this module needs from the browser, injected so tests can fake
 * it. App.tsx wires the real implementations: getUserMedia, an AudioContext
 * with an AnalyserNode and an AudioWorklet capture, and a one-shot ~50 ms
 * timer as the frame pump.
 */
export interface BrowserListenerDeps {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  openAnalyser(stream: MediaStream): OpenAnalyser | Promise<OpenAnalyser>;
  /** Frame pump. Tests pump by hand; the browser uses a one-shot timer. */
  scheduleFrame(fn: () => void): number;
  cancelFrame(id: number): void;
  /**
   * For the microphone picker. Browsers hide device labels until permission
   * is granted, so App.tsx calls this after open(), not before.
   */
  enumerateDevices(): Promise<MediaDeviceInfo[]>;
}

/** 24000 samples is about half a second at 48 kHz (0.55 s at 44.1 kHz). */
export const PREROLL_SAMPLES = 24000;
/** Two frames above the threshold (~100 ms at 50 ms frames) counts as speech. */
const START_FRAMES = 2;
/** Five frames below the threshold (~250 ms at 50 ms frames) ends speech. */
const END_FRAMES = 5;
/** Distance from the running noise floor to the speech threshold. */
const THRESHOLD_MARGIN = 0.05;
const MIN_THRESHOLD = 0.03;
const MAX_THRESHOLD = 0.3;
/** Microphone RMS to meter level: speech at ~0.05-0.2 RMS fills ~25-100%. */
const LEVEL_GAIN = 5;
/** Slow adaptation of the noise floor while the user is not speaking. */
const FLOOR_SLEW = 0.02;

/**
 * True for labels that look like a Bluetooth headset microphone. Using one
 * usually lowers the sound quality the user hears (the brief), so the setup
 * screen warns about it.
 */
export function isBluetoothMic(label: string): boolean {
  const l = label.toLowerCase();
  return (
    l.includes('bluetooth') ||
    l.includes('headset') ||
    l.includes('hands-free') ||
    l.includes('airpod') ||
    l.includes('buds')
  );
}

function describeGetUserMediaError(e: unknown): string {
  const name = e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'The microphone was refused. Allow microphone access for this page, or switch the gap type to a timed gap.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone was found. Connect one, or switch the gap type to a timed gap.';
  }
  if (name === 'NotReadableError') {
    return 'Another app is using the microphone. Close it, or switch the gap type to a timed gap.';
  }
  return 'The microphone could not start. Switch the gap type to a timed gap, or try again.';
}

interface ListenSession {
  handlers: ListenerHandlers;
  above: number;
  below: number;
  started: boolean;
}

export class BrowserListener implements Listener {
  private readonly deps: BrowserListenerDeps;
  private stream: MediaStream | null = null;
  private opened: OpenAnalyser | null = null;
  private frameId: number | null = null;
  private measureId: number | null = null;
  private readonly buf = new Float32Array(2048);
  private session: ListenSession | null = null;
  private noiseFloor = MIN_THRESHOLD;

  // The half-second pre-roll ring (brief: keep the audio from just before
  // listening starts so the first word is not lost). RAM only, never written.
  private readonly preRing = new Float32Array(PREROLL_SAMPLES);
  private preCount = 0;
  private prePos = 0;
  // Part C hook: a recogniser subclass sets this to receive the continuous
  // microphone samples while a listening session is live. Blocks are fresh
  // from the capture (or a fake in tests); copy anything you keep. RAM only,
  // never written anywhere.
  protected sampleSink: ((data: Float32Array) => void) | null = null;

  constructor(deps: BrowserListenerDeps) {
    this.deps = deps;
  }

  /** True while the microphone is open. */
  get isOpen(): boolean {
    return this.opened !== null;
  }

  /**
   * Open the microphone. This is where the browser asks for permission, so
   * App.tsx calls it only when the user turns Follow my voice on. Throws a
   * plain, actionable message on refusal; the caller shows it and offers
   * timed gaps — it never switches silently.
   */
  async open(deviceId?: string): Promise<void> {
    this.close();
    let stream: MediaStream;
    try {
      stream = await this.deps.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (e) {
      throw new Error(describeGetUserMediaError(e));
    }
    this.stream = stream;
    let opened: OpenAnalyser;
    try {
      opened = await this.deps.openAnalyser(stream);
    } catch (e) {
      for (const track of stream.getTracks()) track.stop();
      this.stream = null;
      throw e instanceof Error && e.message.trim() !== ''
        ? e
        : new Error('The microphone could not start.');
    }
    if (this.stream !== stream) {
      // close() or another open() overtook this await; drop the stale capture.
      opened.dispose();
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.opened = opened;
    opened.capture.onSamples((samples) => this.onAudioSamples(samples));
    // A track that ends mid-session (unplugged, revoked) is a lost microphone:
    // the engine pauses and offers timed gaps.
    for (const track of stream.getTracks()) {
      track.onended = () => {
        this.failSession('The microphone was disconnected.');
      };
    }
    this.noiseFloor = MIN_THRESHOLD;
    this.startFrames();
  }

  /** Close the microphone and forget everything about it. */
  close(): void {
    if (this.frameId !== null) {
      this.deps.cancelFrame(this.frameId);
      this.frameId = null;
    }
    if (this.measureId !== null) {
      this.deps.cancelFrame(this.measureId);
      this.measureId = null;
    }
    if (this.opened !== null) {
      this.opened.dispose();
      this.opened = null;
    }
    if (this.stream !== null) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.stream = null;
    }
    this.session = null;
  }

  /**
   * Start watching for the user's voice. expectedText is unused in Part A
   * (no recogniser); Part C will hand it to the recogniser together with
   * the pre-roll. The microphone stays open between units — stop() only
   * detaches this session's handlers.
   */
  listen(_expectedText: string, handlers: ListenerHandlers): { stop(): void } {
    if (this.opened === null) {
      throw new Error('The microphone is not open. Turn Follow my voice on again, or use a timed gap.');
    }
    this.session = { handlers, above: 0, below: 0, started: false };
    return {
      stop: () => {
        if (this.session !== null && this.session.handlers === handlers) {
          this.session = null;
        }
      },
    };
  }

  /** Devices for the picker. Labels are hidden until permission is granted. */
  async listDevices(): Promise<MediaDeviceInfo[]> {
    try {
      return await this.deps.enumerateDevices();
    } catch {
      return [];
    }
  }

  /**
   * Average microphone level over ~20 frames, for the setup check's
   * "is it too quiet?" answer. Returns 0 if the microphone is not open.
   */
  measureRoomNoise(): Promise<number> {
    return new Promise<number>((resolve) => {
      if (this.opened === null) {
        resolve(0);
        return;
      }
      let sum = 0;
      let frames = 0;
      const TOTAL = 20;
      const sample = (): void => {
        this.measureId = null;
        if (this.opened === null) {
          resolve(frames === 0 ? 0 : sum / frames);
          return;
        }
        try {
          this.opened.analyser.getFloatTimeDomainData(this.buf);
        } catch {
          resolve(0);
          return;
        }
        sum += this.rmsOf(this.buf) * LEVEL_GAIN;
        frames += 1;
        if (frames >= TOTAL) {
          resolve(sum / frames);
          return;
        }
        this.measureId = this.deps.scheduleFrame(sample);
      };
      this.measureId = this.deps.scheduleFrame(sample);
    });
  }

  /**
   * Loudest microphone level over about `ms` milliseconds — for the setup
   * check's "say one line" and echo tests. Returns 0 if the microphone is
   * not open. Frames run on the injected pump, ~50 ms apart.
   */
  measurePeak(ms: number): Promise<number> {
    return new Promise<number>((resolve) => {
      if (this.opened === null) {
        resolve(0);
        return;
      }
      const total = Math.max(1, Math.ceil(ms / 50));
      let peak = 0;
      let frames = 0;
      const sample = (): void => {
        this.measureId = null;
        if (this.opened === null) {
          resolve(peak);
          return;
        }
        try {
          this.opened.analyser.getFloatTimeDomainData(this.buf);
        } catch {
          resolve(peak);
          return;
        }
        peak = Math.max(peak, Math.min(1, this.rmsOf(this.buf) * LEVEL_GAIN));
        frames += 1;
        if (frames >= total) {
          resolve(peak);
          return;
        }
        this.measureId = this.deps.scheduleFrame(sample);
      };
      this.measureId = this.deps.scheduleFrame(sample);
    });
  }

  /**
   * The audio held since the last drain, oldest first, or null when there is
   * none. Part C's recogniser drains this once when it starts, so the first
   * word of an eager repeat is not lost.
   */
  drainPreRoll(): Float32Array | null {
    if (this.preCount === 0) return null;
    const out = new Float32Array(this.preCount);
    const start = (this.prePos - this.preCount + PREROLL_SAMPLES * 2) % PREROLL_SAMPLES;
    for (let i = 0; i < this.preCount; i++) {
      out[i] = this.preRing[(start + i) % PREROLL_SAMPLES];
    }
    this.preCount = 0;
    this.prePos = 0;
    return out;
  }

  // --- internals -----------------------------------------------------------

  /**
   * Every continuous microphone block: the half-second pre-roll is kept for
   * the next listening session, and a live recogniser gets the raw samples.
   */
  private onAudioSamples(samples: Float32Array): void {
    if (this.opened === null) return;
    this.pushPreRoll(samples);
    if (this.session !== null && this.sampleSink !== null) {
      this.sampleSink(samples);
    }
  }

  private startFrames(): void {
    const loop = (): void => {
      this.tick();
      if (this.opened !== null) {
        this.frameId = this.deps.scheduleFrame(loop);
      }
    };
    this.frameId = this.deps.scheduleFrame(loop);
  }

  private tick(): void {
    this.frameId = null;
    if (this.opened === null) return;
    let level: number;
    try {
      this.opened.analyser.getFloatTimeDomainData(this.buf);
      level = Math.min(1, this.rmsOf(this.buf) * LEVEL_GAIN);
    } catch (e) {
      // The analyser died mid-session: report it, do not strand the engine.
      const message = e instanceof Error && e.message.trim() !== '' ? e.message.trim() : 'The microphone stopped working.';
      const s = this.session;
      this.close();
      if (s !== null) s.handlers.onError(message);
      return;
    }
    const s = this.session;
    if (s === null) {
      // Nobody is listening: the noise floor keeps adapting, nothing else.
      this.adaptFloor(level);
      return;
    }
    s.handlers.onLevel(level);
    const threshold = this.threshold();
    if (!s.started) {
      if (level >= threshold) {
        s.above += 1;
        s.below = 0;
      } else {
        s.above = 0;
      }
      this.adaptFloor(level);
      if (s.above >= START_FRAMES) {
        s.started = true;
        s.above = 0;
        s.below = 0;
        s.handlers.onSpeechStart();
      }
      return;
    }
    // In a burst: watch for the end. A short dip (a breath, a stumble) must
    // not end it; only a real pause does.
    if (level < threshold) {
      s.below += 1;
      s.above = 0;
    } else {
      s.below = 0;
    }
    if (s.below >= END_FRAMES) {
      s.started = false;
      s.above = 0;
      s.below = 0;
      s.handlers.onSpeechEnd();
    }
  }

  private adaptFloor(level: number): void {
    // While a burst is playing the floor does not move, so a loud line cannot
    // raise the bar for the next one.
    this.noiseFloor += FLOOR_SLEW * (level - this.noiseFloor);
  }

  private threshold(): number {
    return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, this.noiseFloor + THRESHOLD_MARGIN));
  }

  private rmsOf(buf: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  }

  private pushPreRoll(data: Float32Array): void {
    for (let i = 0; i < data.length; i++) {
      this.preRing[this.prePos] = data[i];
      this.prePos = (this.prePos + 1) % PREROLL_SAMPLES;
    }
    this.preCount = Math.min(this.preCount + data.length, PREROLL_SAMPLES);
  }

  private failSession(message: string): void {
    const s = this.session;
    this.close();
    if (s !== null) s.handlers.onDeviceLost(message);
  }
}