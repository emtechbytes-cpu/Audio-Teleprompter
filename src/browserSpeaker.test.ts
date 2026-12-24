/**
 * Browser Speaker tests (Prompt 2). The Web Speech API is injected through
 * BrowserSpeakerDeps, so these run in the node test environment with no DOM
 * and no real waiting: a fake synth, fake utterances and fake timers.
 */
import { describe, expect, it } from 'vitest';
import {
  createBrowserSpeaker,
  pickBest,
  pickOnDeviceVoice,
  type BrowserSpeakerDeps,
  type SpeechSynthesisLike,
} from './browserSpeaker';

interface FakeUtterance {
  text: string;
  voice: SpeechSynthesisVoice | null;
  lang: string;
  rate: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
}

class FakeSynth implements SpeechSynthesisLike {
  voices: SpeechSynthesisVoice[] = [];
  speaking = false;
  pending = false;
  readonly spoken: SpeechSynthesisUtterance[] = [];
  cancelCount = 0;
  private readonly listeners = new Set<() => void>();

  getVoices(): SpeechSynthesisVoice[] {
    return this.voices;
  }

  speak(utterance: SpeechSynthesisUtterance): void {
    this.spoken.push(utterance);
    this.speaking = true;
    this.pending = false;
  }

  cancel(): void {
    this.cancelCount += 1;
    this.speaking = false;
    this.pending = false;
  }

  addEventListener(_type: 'voiceschanged', listener: () => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'voiceschanged', listener: () => void): void {
    this.listeners.delete(listener);
  }

  emitVoicesChanged(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

function makeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout(fn: () => void, ms: number): number {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id: number): void {
      timers.delete(id);
    },
    /** Fires every timer whose deadline falls within the next `ms` ms. */
    advance(ms: number): void {
      const target = now + ms;
      for (;;) {
        let bestId: number | null = null;
        let bestAt = Number.POSITIVE_INFINITY;
        for (const [id, timer] of timers) {
          if (timer.at <= target && timer.at < bestAt) {
            bestAt = timer.at;
            bestId = id;
          }
        }
        if (bestId === null) break;
        const timer = timers.get(bestId);
        timers.delete(bestId);
        now = bestAt;
        timer?.fn();
      }
      now = target;
    },
  };
}

function fakeVoice(
  name: string,
  lang: string,
  localService: boolean,
  isDefault = false,
): SpeechSynthesisVoice {
  return {
    voiceURI: name,
    name,
    lang,
    localService,
    default: isDefault,
  } as unknown as SpeechSynthesisVoice;
}

function makeHarness(overrides: Partial<BrowserSpeakerDeps> = {}) {
  const synth = new FakeSynth();
  const timers = makeTimers();
  const utterances: FakeUtterance[] = [];
  const eventsLog: string[] = [];
  const deps: BrowserSpeakerDeps = {
    synth,
    makeUtterance(text: string): SpeechSynthesisUtterance {
      const u: FakeUtterance = {
        text,
        voice: null,
        lang: '',
        rate: 1,
        onstart: null,
        onend: null,
        onerror: null,
      };
      utterances.push(u);
      return u as unknown as SpeechSynthesisUtterance;
    },
    deviceLanguage: 'en-GB',
    askUseOnlineVoice: () => true,
    setTimeout: (fn, ms) => timers.setTimeout(fn, ms),
    clearTimeout: (id) => timers.clearTimeout(id),
    now: () => timers.now(),
    ...overrides,
  };
  const speaker = createBrowserSpeaker(deps);

  function speak(
    text: string,
    options: { voiceId?: string; speed: number } = { speed: 1 },
  ): { cancel(): void } {
    return speaker.speak(text, options, {
      onStart: () => eventsLog.push('start'),
      onEnd: () => eventsLog.push('end'),
      onError: (e: Error) => eventsLog.push(`error: ${e.message}`),
    });
  }

  return { synth, timers, utterances, eventsLog, deps, speaker, speak };
}

describe('browser speaker', () => {
  it('speaks the text with the on-device default voice and the given speed', () => {
    const h = makeHarness();
    h.synth.voices = [
      fakeVoice('Google US English', 'en-US', false),
      fakeVoice('Microsoft Ryan', 'en-GB', true),
    ];
    h.speak('Hello there.', { speed: 1.2 });
    expect(h.synth.spoken).toHaveLength(1);
    const u = h.utterances[0];
    expect(u.text).toBe('Hello there.');
    expect(u.rate).toBe(1.2);
    // On-device voices are preferred (SPEC section 4); en-GB matches exactly.
    expect(u.voice?.name).toBe('Microsoft Ryan');
    expect(u.lang).toBe('en-GB');
    // Nothing fires synchronously inside speak().
    expect(h.eventsLog).toEqual([]);
  });

  it('uses the voice chosen by voiceId', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Voice A', 'en-GB', true), fakeVoice('Voice B', 'en-GB', true)];
    h.speak('Hi.', { voiceId: 'Voice B', speed: 1 });
    expect(h.utterances[0].voice?.name).toBe('Voice B');
  });

  it('reports a plain-language error when the chosen voice is gone', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Voice A', 'en-GB', true)];
    h.speak('Hi.', { voiceId: 'Ghost', speed: 1 });
    expect(h.synth.spoken).toHaveLength(0);
    h.timers.advance(0); // the error is deferred, never synchronous
    expect(h.eventsLog).toHaveLength(1);
    expect(h.eventsLog[0]).toContain('no longer available');
  });

  it('asks before using an online voice when there is no on-device voice', () => {
    const asked: string[] = [];
    const h = makeHarness({
      askUseOnlineVoice: () => {
        asked.push('asked');
        return true;
      },
    });
    h.synth.voices = [fakeVoice('Google US English', 'en-US', false)];
    h.speak('Hi.', { speed: 1 });
    expect(asked).toEqual(['asked']);
    expect(h.synth.spoken).toHaveLength(1);
    expect(h.utterances[0].voice?.localService).toBe(false);
  });

  it('refuses an online voice when the user does not allow it', () => {
    const h = makeHarness({ askUseOnlineVoice: () => false });
    h.synth.voices = [fakeVoice('Google US English', 'en-US', false)];
    h.speak('Hi.', { speed: 1 });
    expect(h.synth.spoken).toHaveLength(0);
    h.timers.advance(0);
    expect(h.eventsLog).toHaveLength(1);
    expect(h.eventsLog[0]).toContain('online voices were not allowed');
  });

  it('waits for voices to load, then speaks when they arrive', () => {
    const h = makeHarness();
    h.speak('Hi.', { speed: 1 });
    expect(h.synth.spoken).toHaveLength(0);
    h.timers.advance(1000); // before the deadline: still waiting, no error
    expect(h.eventsLog).toEqual([]);
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    h.synth.emitVoicesChanged();
    expect(h.synth.spoken).toHaveLength(1);
    expect(h.eventsLog).toEqual([]);
  });

  it('reports no voices after waiting, with a clear message', () => {
    const h = makeHarness();
    h.speak('Hi.', { speed: 1 });
    h.timers.advance(2000);
    expect(h.eventsLog).toHaveLength(1);
    expect(h.eventsLog[0]).toContain('No speech voices');
  });

  it('treats a missing end event as ended once the browser stops speaking', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    h.speak('Hello there.', { speed: 1 });
    const u = h.utterances[0];
    u.onstart?.();
    expect(h.eventsLog).toEqual(['start']);
    // The browser lost track: no end event, and it reports it is not speaking.
    h.synth.speaking = false;
    h.synth.pending = false;
    h.timers.advance(250);
    expect(h.eventsLog).toEqual(['start', 'end']);
    h.timers.advance(1000); // polling stopped: no further end
    expect(h.eventsLog).toEqual(['start', 'end']);
  });

  it('tries a line again when the browser ends it without speaking it', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    h.speak('This line is far too long to end at once.');
    h.utterances[0].onend?.();
    expect(h.eventsLog).toEqual([]);
    h.timers.advance(200);
    expect(h.utterances).toHaveLength(2);
    h.utterances[0].onend?.(); // late event from the first try is ignored
    h.utterances[1].onstart?.();
    h.synth.speaking = true;
    h.timers.advance(2500);
    h.utterances[1].onend?.();
    expect(h.eventsLog).toEqual(['start', 'end']);
  });

  it('reports a line the browser skips twice instead of racing on', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    h.speak('This line is far too long to end at once.');
    h.utterances[0].onend?.();
    h.timers.advance(200);
    h.utterances[1].onend?.();
    expect(h.eventsLog).toHaveLength(1);
    expect(h.eventsLog[0]).toContain('skipped this line without speaking it');
  });

  it('does not try a skipped line again after it was cancelled', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    const handle = h.speak('This line is far too long to end at once.');
    h.utterances[0].onend?.();
    handle.cancel();
    h.timers.advance(1000);
    expect(h.utterances).toHaveLength(1);
    expect(h.eventsLog).toEqual([]);
  });

  it('keeps waiting while the browser is still speaking', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    h.speak('Hello there.', { speed: 1 });
    h.utterances[0].onstart?.();
    h.synth.speaking = true;
    h.timers.advance(5000);
    expect(h.eventsLog).toEqual(['start']);
  });

  it('fires onEnd once even when the end event arrives twice', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    h.speak('Hi.', { speed: 1 });
    const u = h.utterances[0];
    u.onstart?.();
    h.synth.speaking = true;
    h.timers.advance(1000);
    u.onend?.();
    u.onend?.();
    expect(h.eventsLog).toEqual(['start', 'end']);
  });

  it('maps error events to plain-language messages', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    h.speak('Hi.', { speed: 1 });
    h.utterances[0].onerror?.({ error: 'synthesis-failed' });
    expect(h.eventsLog).toHaveLength(1);
    expect(h.eventsLog[0]).toContain('failed to speak');
  });

  it('treats an outside cancellation as ended', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    h.speak('Hi.', { speed: 1 });
    h.utterances[0].onstart?.();
    h.synth.speaking = true;
    h.timers.advance(1000);
    h.utterances[0].onerror?.({ error: 'interrupted' });
    expect(h.eventsLog).toEqual(['start', 'end']);
  });

  it('cancel stops speech without firing events, and is idempotent', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    const handle = h.speak('Hi.', { speed: 1 });
    h.utterances[0].onstart?.();
    handle.cancel();
    handle.cancel();
    expect(h.synth.cancelCount).toBe(1);
    // A late end event from the cancelled utterance must not reach the engine.
    h.utterances[0].onend?.();
    expect(h.eventsLog).toEqual(['start']);
    h.timers.advance(5000); // polling stopped
    expect(h.eventsLog).toEqual(['start']);
  });

  it('notifies voice-list changes until unsubscribed', () => {
    const h = makeHarness();
    let calls = 0;
    const unsubscribe = h.speaker.onVoicesChanged(() => {
      calls += 1;
    });
    h.synth.emitVoicesChanged();
    expect(calls).toBe(1);
    unsubscribe();
    h.synth.emitVoicesChanged();
    expect(calls).toBe(1);
  });

  it('exposes the default voice id and stops cleanly on dispose', () => {
    const h = makeHarness();
    h.synth.voices = [fakeVoice('Microsoft Ryan', 'en-GB', true)];
    expect(h.speaker.defaultVoiceId()).toBe('Microsoft Ryan');
    h.speaker.dispose();
    // After dispose the voiceschanged listener is gone: no callback, no crash.
    let calls = 0;
    h.speaker.onVoicesChanged(() => {
      calls += 1;
    });
    h.synth.emitVoicesChanged();
    expect(calls).toBe(0);
  });
});

describe('voice picking', () => {
  it('prefers exact language, then language family, then the default voice', () => {
    const exact = fakeVoice('Exact', 'en-GB', true);
    const family = fakeVoice('Family', 'en-US', true);
    const def = fakeVoice('Default', 'fr-FR', true, true);
    expect(pickBest([family, exact], 'en-GB')?.name).toBe('Exact');
    expect(pickBest([family], 'en-GB')?.name).toBe('Family');
    expect(pickBest([def], 'de-DE')?.name).toBe('Default');
    expect(pickBest([], 'en-GB')).toBeNull();
  });

  it('pickOnDeviceVoice returns null when there is no on-device voice', () => {
    expect(pickOnDeviceVoice([fakeVoice('Google', 'en-US', false)], 'en-US')).toBeNull();
    expect(pickOnDeviceVoice([], 'en-US')).toBeNull();
  });
});

describe('word progress', () => {
  it('reports the start, each word and the end, and stops after cancel', () => {
    const synth = new FakeSynth();
    synth.voices = [
      { name: 'V', lang: 'en-GB', voiceURI: 'v', localService: true, default: true },
    ];
    const timers = makeTimers();
    const speaker = createBrowserSpeaker({
      synth,
      makeUtterance: (text) => ({ text }) as unknown as SpeechSynthesisUtterance,
      deviceLanguage: 'en-GB',
      askUseOnlineVoice: () => false,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      now: timers.now,
    });
    const seen: unknown[] = [];
    speaker.onProgress((event) => seen.push(event));
    const events = { onStart: () => undefined, onEnd: () => undefined, onError: () => undefined };
    type U = {
      onstart(): void;
      onend(): void;
      onboundary(e: { name: string; charIndex: number }): void;
    };

    speaker.speak('Hello there', { speed: 1.2 }, events);
    const first = synth.spoken[0] as unknown as U;
    first.onstart();
    first.onboundary({ name: 'sentence', charIndex: 0 });
    first.onboundary({ name: 'word', charIndex: 6 });
    synth.speaking = true;
    timers.advance(1000);
    first.onend();
    expect(seen).toEqual([
      { type: 'start', text: 'Hello there', speed: 1.2 },
      { type: 'word', charIndex: 6 },
      { type: 'end' },
    ]);

    seen.length = 0;
    const handle = speaker.speak('Again', { speed: 1 }, events);
    const second = synth.spoken[1] as unknown as U;
    second.onstart();
    handle.cancel();
    second.onboundary({ name: 'word', charIndex: 0 });
    expect(seen).toEqual([{ type: 'start', text: 'Again', speed: 1 }, { type: 'end' }]);
  });
});
