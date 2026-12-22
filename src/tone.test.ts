import { describe, expect, it } from 'vitest';
import { createTonePlayer } from './tone';

interface FakeParam {
  value: number;
  setValueAtTime(v: number): void;
  exponentialRampToValueAtTime(v: number): void;
  cancelScheduledValues(t: number): void;
}

function makeFakeAudio() {
  const calls: string[] = [];
  const param = (): FakeParam => ({
    value: 0,
    setValueAtTime: (v) => calls.push(`set:${v.toFixed(4)}`),
    exponentialRampToValueAtTime: (v) => calls.push(`exp:${v.toFixed(4)}`),
    cancelScheduledValues: () => calls.push('cancel'),
  });
  const ctx = {
    state: 'running',
    currentTime: 0,
    destination: {},
    resume: () => {
      calls.push('resume');
      return Promise.resolve();
    },
    close: () => {
      calls.push('close');
      return Promise.resolve();
    },
    createOscillator: () => ({
      type: 'sine',
      frequency: { value: 0 },
      connect: () => calls.push('osc.connect'),
      start: () => calls.push('osc.start'),
      stop: () => calls.push('osc.stop'),
    }),
    createGain: () => ({ gain: param(), connect: () => calls.push('gain.connect') }),
  };
  return { ctx, calls };
}

describe('createTonePlayer', () => {
  it('plays a beep and starts/stops the hum on demand', () => {
    const { ctx, calls } = makeFakeAudio();
    const tone = createTonePlayer(() => ctx as unknown as AudioContext);
    tone.beep();
    expect(calls.filter((c) => c === 'osc.start')).toHaveLength(1);
    tone.startHum();
    expect(tone.isHumOn()).toBe(true);
    tone.startHum(); // idempotent: the hum is already running
    expect(calls.filter((c) => c === 'osc.start')).toHaveLength(2); // beep + hum
    tone.stopHum();
    expect(tone.isHumOn()).toBe(false);
    expect(calls).toContain('cancel'); // the fade-out is scheduled
    tone.dispose();
    expect(calls).toContain('close');
  });

  it('is silent when no audio context can be created', () => {
    const tone = createTonePlayer(() => null);
    tone.resume();
    tone.beep();
    tone.startHum();
    expect(tone.isHumOn()).toBe(false);
    tone.stopHum();
    tone.dispose(); // must not throw
  });
});