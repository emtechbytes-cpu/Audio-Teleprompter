/**
 * Beeps and the "keep earbuds awake" tone.
 *
 * Both go through the Web Audio API rather than the speech queue: a constant
 * tone spoken through the voice's audio element would collide with the voice, and the
 * engine must not know about either. Beeps and the tone come out of the same
 * audio output as the voice because the operating system mixes both streams.
 *
 * The AudioContext is created lazily (after a user gesture, which is when
 * browsers allow sound) and every method is safe to call when audio is
 * unavailable; tests inject a fake factory.
 */

export type CueKind = 'turn' | 'heard' | 'done';

/** Notes per cue: [frequency in Hz, start in seconds, length in seconds]. */
export const CUE_NOTES: Record<CueKind, ReadonlyArray<readonly [number, number, number]>> = {
  turn: [[587, 0, 0.09]],
  heard: [
    [784, 0, 0.06],
    [1175, 0.06, 0.09],
  ],
  done: [
    [587, 0, 0.12],
    [784, 0.12, 0.12],
    [1175, 0.24, 0.24],
  ],
};
export const CUE_PEAK = 0.05;

export interface TonePlayer {
  /** Call from a user gesture so the context is allowed to make sound. */
  resume(): void;
  /** One short, soft countdown beep. */
  beep(): void;
  /**
   * A short sound that says what is happening, for someone looking at the
   * lens and not the screen: 'turn' (say it now), 'heard' (line accepted),
   * 'done' (end of the script).
   */
  cue(kind: CueKind): void;
  /** Start the constant, extremely quiet keep-awake tone. */
  startHum(): void;
  /** Fade the keep-awake tone out. */
  stopHum(): void;
  isHumOn(): boolean;
  dispose(): void;
}

export type AudioContextFactory = () => AudioContext | null;

export const BEEP_HZ = 880;
export const BEEP_SECONDS = 0.09;
export const BEEP_PEAK = 0.06;
export const HUM_HZ = 110;
export const HUM_GAIN = 0.004;
const FADE_SECONDS = 0.05;

function defaultFactory(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (Ctor === undefined) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

export function createTonePlayer(
  createContext: AudioContextFactory = defaultFactory,
): TonePlayer {
  let ctx: AudioContext | null = null;
  let broken = false;
  let hum: { osc: OscillatorNode; gain: GainNode } | null = null;

  const ensure = (): AudioContext | null => {
    if (broken) return null;
    if (ctx === null) {
      ctx = createContext();
      if (ctx === null) {
        broken = true;
        return null;
      }
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    return ctx;
  };

  const stopHumInternal = (): void => {
    if (hum === null || ctx === null) return;
    const { osc, gain } = hum;
    hum = null;
    try {
      const t = ctx.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setValueAtTime(gain.gain.value, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + FADE_SECONDS);
      osc.stop(t + FADE_SECONDS + 0.02);
    } catch {
      /* the nodes may already be gone */
    }
  };

  return {
    resume() {
      ensure();
    },
    beep() {
      const c = ensure();
      if (c === null) return;
      try {
        const t = c.currentTime;
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.value = BEEP_HZ;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(BEEP_PEAK, t + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + BEEP_SECONDS);
        osc.connect(gain);
        gain.connect(c.destination);
        osc.start(t);
        osc.stop(t + BEEP_SECONDS + 0.02);
      } catch {
        /* audio is best-effort; the voice and the timers carry the session */
      }
    },
    cue(kind) {
      const c = ensure();
      if (c === null) return;
      try {
        for (const [hz, at, length] of CUE_NOTES[kind]) {
          const t = c.currentTime + at;
          const osc = c.createOscillator();
          const gain = c.createGain();
          osc.type = 'triangle';
          osc.frequency.value = hz;
          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.exponentialRampToValueAtTime(CUE_PEAK, t + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
          osc.connect(gain);
          gain.connect(c.destination);
          osc.start(t);
          osc.stop(t + length + 0.02);
        }
      } catch {
        /* best-effort, like the beep */
      }
    },
    startHum() {
      const c = ensure();
      if (c === null || hum !== null) return;
      try {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.value = HUM_HZ;
        gain.gain.value = HUM_GAIN;
        osc.connect(gain);
        gain.connect(c.destination);
        osc.start();
        hum = { osc, gain };
      } catch {
        hum = null;
      }
    },
    stopHum() {
      stopHumInternal();
    },
    isHumOn() {
      return hum !== null;
    },
    dispose() {
      stopHumInternal();
      const c = ctx;
      ctx = null;
      hum = null;
      if (c !== null) void c.close().catch(() => undefined);
    },
  };
}