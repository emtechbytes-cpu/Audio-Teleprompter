/**
 * Prompt 7: the take log's sync beep.
 *
 * One clear double beep at the start of a session (App pairs it with a
 * full-screen flash) so the recorded log can be lined up against video.
 *
 * The beep normally plays through the default output. When the browser can
 * move audio to a chosen output device (Chromium's HTMLMediaElement.setSinkId)
 * the beep can be routed to the device speaker instead, so a phone camera
 * recording the screen can hear it. When the browser cannot switch outputs —
 * or routing fails at runtime — playOn() resolves false and App falls back to
 * the default output and tells the user to clap instead.
 *
 * The routed path plays a silent MediaStream through an <audio> element on
 * the chosen sink first and only schedules the tones once that element is
 * actually playing. Scheduling into the stream before the element starts
 * would let the whole beep play into the void. The full-screen flash itself
 * lives in App (it is UI, not audio).
 *
 * Same house style as tone.ts: lazy AudioContext, best-effort everywhere,
 * tests inject fakes.
 */

/** One selectable audio output device. Labels are empty until permission. */
export interface AudioOutputDevice {
  deviceId: string;
  label: string;
}

/** The bits of an <audio> element the routed beep needs. */
export interface SinkElementLike {
  srcObject: unknown;
  setSinkId?(deviceId: string): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  remove(): void;
}

export interface SyncBeepDeps {
  createContext(): AudioContext | null;
  supportsSinkId(): boolean;
  enumerateOutputs(): Promise<AudioOutputDevice[]>;
  createSinkElement(stream: MediaStream): SinkElementLike | null;
}

export interface SyncBeep {
  /** Call from a user gesture so the context is allowed to make sound. */
  resume(): void;
  /** The double beep on the default output. Never throws. */
  play(): void;
  /**
   * The double beep routed to `deviceId`. Resolves true once the beep has
   * been scheduled onto the chosen sink, false when routing is not possible
   * (no setSinkId, permission denied, device gone, no audio). The caller then
   * falls back to play() and tells the user to clap.
   */
  playOn(deviceId: string): Promise<boolean>;
  /** Whether this browser can move audio to a chosen output device. */
  canSwitchOutput(): boolean;
  /** Audio output devices, best effort; empty when unavailable. */
  listOutputs(): Promise<AudioOutputDevice[]>;
  dispose(): void;
}

// A5 rising to E6: clearly not the soft countdown beep, short enough not to
// grate, loud enough for a phone camera to pick up.
const SYNC_HZ_FIRST = 880;
const SYNC_HZ_SECOND = 1318.5;
const SYNC_TONE_SECONDS = 0.12;
const SYNC_GAP_SECONDS = 0.04;
const SYNC_PEAK = 0.3;

function defaultCreateContext(): AudioContext | null {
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

function defaultSupportsSinkId(): boolean {
  if (typeof HTMLMediaElement === 'undefined') return false;
  return 'setSinkId' in HTMLMediaElement.prototype;
}

async function defaultEnumerateOutputs(): Promise<AudioOutputDevice[]> {
  if (typeof navigator === 'undefined' || navigator.mediaDevices == null) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audiooutput')
      .map((d) => ({ deviceId: d.deviceId, label: d.label }));
  } catch {
    return [];
  }
}

function defaultCreateSinkElement(stream: MediaStream): SinkElementLike | null {
  if (typeof document === 'undefined') return null;
  const el = document.createElement('audio');
  el.srcObject = stream;
  el.autoplay = false;
  return el;
}

/** Schedule the two-tone beep into `target` (destination or a stream node). */
function scheduleSyncBeep(c: AudioContext, target: AudioNode): void {
  const t0 = c.currentTime;
  const tone = (hz: number, at: number): void => {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'sine';
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(SYNC_PEAK, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + SYNC_TONE_SECONDS);
    osc.connect(gain);
    gain.connect(target);
    osc.start(at);
    osc.stop(at + SYNC_TONE_SECONDS + 0.02);
  };
  tone(SYNC_HZ_FIRST, t0);
  tone(SYNC_HZ_SECOND, t0 + SYNC_TONE_SECONDS + SYNC_GAP_SECONDS);
}

export function createSyncBeep(overrides: Partial<SyncBeepDeps> = {}): SyncBeep {
  const deps: SyncBeepDeps = {
    createContext: overrides.createContext ?? defaultCreateContext,
    supportsSinkId: overrides.supportsSinkId ?? defaultSupportsSinkId,
    enumerateOutputs: overrides.enumerateOutputs ?? defaultEnumerateOutputs,
    createSinkElement: overrides.createSinkElement ?? defaultCreateSinkElement,
  };

  let ctx: AudioContext | null = null;
  let broken = false;
  let sinkEl: SinkElementLike | null = null;
  let sinkDest: MediaStreamAudioDestinationNode | null = null;

  const ensure = (): AudioContext | null => {
    if (broken) return null;
    if (ctx === null) {
      ctx = deps.createContext();
      if (ctx === null) {
        broken = true;
        return null;
      }
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    return ctx;
  };

  return {
    resume() {
      ensure();
    },
    play() {
      const c = ensure();
      if (c === null) return;
      try {
        scheduleSyncBeep(c, c.destination);
      } catch {
        /* audio is best-effort; the flash and the clap cover the rest */
      }
    },
    async playOn(deviceId: string): Promise<boolean> {
      const c = ensure();
      if (c === null) return false;
      if (!deps.supportsSinkId()) return false;
      try {
        let el = sinkEl;
        let dest = sinkDest;
        if (el === null || dest === null) {
          // Route through a media stream so an <audio> element with setSinkId
          // can play it on the chosen device. The stream is NOT connected to
          // ctx.destination, so the beep does not double up on the default
          // output while routed.
          dest = c.createMediaStreamDestination();
          el = deps.createSinkElement(dest.stream);
          if (el === null) return false;
          sinkDest = dest;
          sinkEl = el;
        }
        el.srcObject = dest.stream;
        if (typeof el.setSinkId !== 'function') return false;
        await el.setSinkId(deviceId);
        // Start the element first; then the stream is live and the tones are
        // not lost before playback begins.
        await el.play();
        scheduleSyncBeep(c, dest);
        return true;
      } catch {
        return false;
      }
    },
    canSwitchOutput() {
      return deps.supportsSinkId();
    },
    listOutputs() {
      return deps.enumerateOutputs();
    },
    dispose() {
      const el = sinkEl;
      sinkEl = null;
      sinkDest = null;
      if (el !== null) {
        try {
          el.pause();
          el.remove();
        } catch {
          /* best effort */
        }
      }
      const c = ctx;
      ctx = null;
      if (c !== null) void c.close().catch(() => undefined);
    },
  };
}
