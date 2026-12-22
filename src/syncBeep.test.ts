/**
 * Unit tests for the sync beep (Prompt 7).
 *
 * The AudioContext, the setSinkId support check, the device enumeration and
 * the <audio> element are all injected, so nothing here touches a real
 * browser. The real-browser behaviour of setSinkId cannot be proven in a
 * headless test and is disclosed as untested in the report.
 */
import { describe, expect, it } from 'vitest';
import { createSyncBeep } from './syncBeep';
import type { AudioOutputDevice, SinkElementLike } from './syncBeep';

interface FakeOsc {
  type: string;
  frequency: { value: number };
  connect(target: unknown): void;
  start(at: number): void;
  stop(at: number): void;
}

function makeFakeAudio() {
  const calls: string[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime: (v: number) => calls.push(`set:${v.toFixed(4)}`),
    exponentialRampToValueAtTime: (v: number) => calls.push(`exp:${v.toFixed(4)}`),
    cancelScheduledValues: () => calls.push('cancel'),
  });
  const destination = { tag: 'destination' };
  const stream = { tag: 'stream' };
  const ctx = {
    state: 'running',
    currentTime: 0,
    destination,
    resume: () => {
      calls.push('resume');
      return Promise.resolve();
    },
    close: () => {
      calls.push('close');
      return Promise.resolve();
    },
    createOscillator: (): FakeOsc => {
      const osc: FakeOsc = {
        type: 'sine',
        frequency: { value: 0 },
        connect: (target: unknown) =>
          calls.push(`osc.connect:${(target as { tag?: string }).tag ?? 'node'}`),
        start: (at: number) => calls.push(`osc.start:${osc.frequency.value}@${at.toFixed(3)}`),
        stop: (at: number) => calls.push(`osc.stop@${at.toFixed(3)}`),
      };
      return osc;
    },
    createGain: () => ({
      gain: param(),
      connect: (target: unknown) =>
        calls.push(`gain.connect:${(target as { tag?: string }).tag ?? 'node'}`),
    }),
    createMediaStreamDestination: () => ({ tag: 'streamdest', stream }),
  };
  return { ctx, calls, destination, stream };
}

interface FakeSinkOptions {
  hasSetSinkId?: boolean;
  sinkRejects?: boolean;
  playRejects?: boolean;
}

function makeFakeSink(options: FakeSinkOptions = {}) {
  const calls: string[] = [];
  const el: Record<string, unknown> = {
    srcObject: null,
    play: async () => {
      calls.push('play');
      if (options.playRejects === true) throw new Error('play blocked');
    },
    pause: () => calls.push('pause'),
    remove: () => calls.push('remove'),
  };
  if (options.hasSetSinkId !== false) {
    el['setSinkId'] = async (deviceId: string) => {
      calls.push(`sink:${deviceId}`);
      if (options.sinkRejects === true) throw new Error('setSinkId denied');
    };
  }
  return { el: el as unknown as SinkElementLike, calls };
}

describe('sync beep: default output', () => {
  it('plays a two-tone beep into the default destination', () => {
    const { ctx, calls } = makeFakeAudio();
    const beep = createSyncBeep({ createContext: () => ctx as unknown as AudioContext });
    beep.play();
    const starts = calls.filter((c) => c.startsWith('osc.start:'));
    expect(starts).toHaveLength(2);
    expect(starts[0]).toBe('osc.start:880@0.000');
    expect(starts[1]).toBe('osc.start:1318.5@0.160'); // 0.12 tone + 0.04 gap
    expect(calls.filter((c) => c === 'gain.connect:destination')).toHaveLength(2);
  });

  it('resumes a suspended context', () => {
    const { ctx, calls } = makeFakeAudio();
    ctx.state = 'suspended';
    const beep = createSyncBeep({ createContext: () => ctx as unknown as AudioContext });
    beep.resume();
    expect(calls).toContain('resume');
  });

  it('is silent and never throws when no context can be created', () => {
    let creations = 0;
    const beep = createSyncBeep({
      createContext: () => {
        creations += 1;
        return null;
      },
    });
    expect(() => beep.play()).not.toThrow();
    expect(() => beep.resume()).not.toThrow();
    // The failure is latched: the factory is not called again.
    beep.play();
    expect(creations).toBe(1);
  });

  it('closes the context on dispose and is safe to dispose twice', () => {
    const { ctx, calls } = makeFakeAudio();
    const beep = createSyncBeep({ createContext: () => ctx as unknown as AudioContext });
    beep.play();
    beep.dispose();
    expect(calls).toContain('close');
    expect(() => beep.dispose()).not.toThrow();
  });
});

describe('sync beep: output routing', () => {
  it('reports canSwitchOutput from the injected support check', () => {
    const yes = createSyncBeep({ supportsSinkId: () => true });
    const no = createSyncBeep({ supportsSinkId: () => false });
    expect(yes.canSwitchOutput()).toBe(true);
    expect(no.canSwitchOutput()).toBe(false);
  });

  it('routes the beep to the chosen device and resolves true', async () => {
    const { ctx, calls, stream } = makeFakeAudio();
    const sink = makeFakeSink();
    let elements = 0;
    const beep = createSyncBeep({
      createContext: () => ctx as unknown as AudioContext,
      supportsSinkId: () => true,
      createSinkElement: (s: MediaStream) => {
        elements += 1;
        expect(s).toBe(stream);
        return sink.el;
      },
    });
    const ok = await beep.playOn('speaker-1');
    expect(ok).toBe(true);
    expect(elements).toBe(1);
    expect(sink.calls).toEqual(['sink:speaker-1', 'play']);
    expect(sink.el.srcObject).toBe(stream);
    // Routed through the stream only: no double beep on the default output.
    expect(calls.filter((c) => c === 'gain.connect:destination')).toHaveLength(0);
    expect(calls.filter((c) => c === 'gain.connect:streamdest')).toHaveLength(2);
    expect(calls.filter((c) => c.startsWith('osc.start:'))).toHaveLength(2);
  });

  it('reuses one element across calls', async () => {
    const { ctx } = makeFakeAudio();
    const sink = makeFakeSink();
    let elements = 0;
    const beep = createSyncBeep({
      createContext: () => ctx as unknown as AudioContext,
      supportsSinkId: () => true,
      createSinkElement: () => {
        elements += 1;
        return sink.el;
      },
    });
    expect(await beep.playOn('a')).toBe(true);
    expect(await beep.playOn('b')).toBe(true);
    expect(elements).toBe(1);
    expect(sink.calls).toEqual(['sink:a', 'play', 'sink:b', 'play']);
  });

  it('waits for the sink element to play before scheduling the tones', async () => {
    const { ctx, calls } = makeFakeAudio();
    let releasePlay = (): void => undefined;
    const played = new Promise<void>((resolve) => {
      releasePlay = resolve;
    });
    const el: Record<string, unknown> = {
      srcObject: null,
      setSinkId: async () => undefined,
      play: () => played,
      pause: () => undefined,
      remove: () => undefined,
    };
    const beep = createSyncBeep({
      createContext: () => ctx as unknown as AudioContext,
      supportsSinkId: () => true,
      createSinkElement: () => el as unknown as SinkElementLike,
    });
    const result = beep.playOn('speaker-1');
    // Give the awaited setSinkId a turn, then check before play() resolves.
    await Promise.resolve();
    await Promise.resolve();
    expect(calls.filter((c) => c.startsWith('osc.start:'))).toHaveLength(0);
    releasePlay();
    expect(await result).toBe(true);
    expect(calls.filter((c) => c.startsWith('osc.start:'))).toHaveLength(2);
    expect(calls.filter((c) => c === 'gain.connect:streamdest')).toHaveLength(2);
  });

  it('resolves false when the browser cannot switch outputs', async () => {
    const { ctx } = makeFakeAudio();
    let elements = 0;
    const beep = createSyncBeep({
      createContext: () => ctx as unknown as AudioContext,
      supportsSinkId: () => false,
      createSinkElement: () => {
        elements += 1;
        return makeFakeSink().el;
      },
    });
    expect(await beep.playOn('speaker-1')).toBe(false);
    expect(elements).toBe(0); // nothing was even set up
  });

  it('resolves false when the element has no setSinkId', async () => {
    const { ctx } = makeFakeAudio();
    const sink = makeFakeSink({ hasSetSinkId: false });
    const beep = createSyncBeep({
      createContext: () => ctx as unknown as AudioContext,
      supportsSinkId: () => true,
      createSinkElement: () => sink.el,
    });
    expect(await beep.playOn('speaker-1')).toBe(false);
    expect(sink.calls).toEqual([]);
  });

  it('resolves false when setSinkId or play rejects, and schedules no tones', async () => {
    const deniedAudio = makeFakeAudio();
    const denied = createSyncBeep({
      createContext: () => deniedAudio.ctx as unknown as AudioContext,
      supportsSinkId: () => true,
      createSinkElement: () => makeFakeSink({ sinkRejects: true }).el,
    });
    expect(await denied.playOn('speaker-1')).toBe(false);
    expect(deniedAudio.calls.filter((c) => c.startsWith('osc.start:'))).toHaveLength(0);

    const blockedAudio = makeFakeAudio();
    const blocked = createSyncBeep({
      createContext: () => blockedAudio.ctx as unknown as AudioContext,
      supportsSinkId: () => true,
      createSinkElement: () => makeFakeSink({ playRejects: true }).el,
    });
    expect(await blocked.playOn('speaker-1')).toBe(false);
    expect(blockedAudio.calls.filter((c) => c.startsWith('osc.start:'))).toHaveLength(0);
  });

  it('resolves false when no element can be created', async () => {
    const { ctx } = makeFakeAudio();
    const beep = createSyncBeep({
      createContext: () => ctx as unknown as AudioContext,
      supportsSinkId: () => true,
      createSinkElement: () => null,
    });
    expect(await beep.playOn('speaker-1')).toBe(false);
  });

  it('resolves false when there is no audio at all', async () => {
    const beep = createSyncBeep({
      createContext: () => null,
      supportsSinkId: () => true,
      createSinkElement: () => makeFakeSink().el,
    });
    expect(await beep.playOn('speaker-1')).toBe(false);
  });

  it('pauses and removes the element on dispose', async () => {
    const { ctx } = makeFakeAudio();
    const sink = makeFakeSink();
    const beep = createSyncBeep({
      createContext: () => ctx as unknown as AudioContext,
      supportsSinkId: () => true,
      createSinkElement: () => sink.el,
    });
    await beep.playOn('speaker-1');
    beep.dispose();
    expect(sink.calls).toEqual(['sink:speaker-1', 'play', 'pause', 'remove']);
  });
});

describe('sync beep: device list', () => {
  it('passes the injected enumeration through', async () => {
    const devices: AudioOutputDevice[] = [
      { deviceId: 'spk', label: 'Speakers' },
      { deviceId: 'hp', label: 'Headset' },
    ];
    const beep = createSyncBeep({ enumerateOutputs: async () => devices });
    expect(await beep.listOutputs()).toEqual(devices);
  });

  it('is empty without a mediaDevices API', async () => {
    // Node has no navigator.mediaDevices, so the default enumeration must
    // return [] instead of throwing.
    const beep = createSyncBeep();
    expect(await beep.listOutputs()).toEqual([]);
  });
});

describe('sync beep: defaults in a non-browser environment', () => {
  it('cannot switch outputs and never throws', async () => {
    const beep = createSyncBeep();
    expect(beep.canSwitchOutput()).toBe(false);
    expect(() => beep.play()).not.toThrow();
    expect(await beep.playOn('anything')).toBe(false);
  });
});
