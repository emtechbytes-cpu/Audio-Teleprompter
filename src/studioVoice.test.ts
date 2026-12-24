import { describe, expect, it, vi } from 'vitest';
import type { Clip, ClipStore } from './clipStore';
import { clipKey } from './clipStore';
import type { PlaybackSettings } from './engine';
import { DEFAULT_SETTINGS } from './engine';
import { parseScript } from './parser';
import { prepareLine, prepareLines, textsToPrepare } from './prepare';
import type { PrepareDeps } from './prepare';
import { StudioError, isStudioVoice, listStudioVoices, recordLine } from './studioApi';
import { createStudioSpeaker } from './studioSpeaker';
import { tidyWav, writeWav } from './wav';
import { DEFAULT_VOICE_ID } from './kokoroVoices';
import { WordTracker } from './wordTracker';

const RATE = 24000;
const VOICE = 'voicestudio:abc';

/** `before` and `after` ms of silence around `ms` of tone. */
function toneWav(ms: number, before = 0, after = 0, level = 0.3): ArrayBuffer {
  const at = (t: number): number => Math.round((t / 1000) * RATE);
  const samples = new Float32Array(at(before + ms + after));
  for (let i = at(before); i < at(before + ms); i++) samples[i] = level * Math.sin(i / 6);
  return writeWav(samples, RATE);
}

function memoryStore(): ClipStore & { map: Map<string, Clip> } {
  const map = new Map<string, Clip>();
  return {
    map,
    keys: async () => [...map.keys()],
    get: async (key) => map.get(key),
    put: async (key, clip) => void map.set(key, clip),
    remove: async (keys) => keys.forEach((key) => map.delete(key)),
  };
}

describe('tidyWav', () => {
  it('cuts silence at both ends, so gaps fit the spoken part', () => {
    const clip = tidyWav(toneWav(1000, 800, 1500));
    expect(clip?.ms).toBeGreaterThan(1150);
    expect(clip?.ms).toBeLessThan(1250);
  });

  it('brings quiet and loud lines to a similar level', () => {
    const peak = (level: number): number => {
      const wav = tidyWav(toneWav(500, 0, 0, level))?.wav;
      return Math.max(...new Int16Array(wav ?? new ArrayBuffer(0), 44)) / 0x7fff;
    };
    expect(Math.abs(peak(0.05) - peak(0.8))).toBeLessThan(0.02);
  });

  it('reads 32-bit float stereo, and tells silence and nonsense apart', () => {
    const frames = 2400;
    const buffer = new ArrayBuffer(44 + frames * 8);
    new Uint8Array(buffer).set(new Uint8Array(writeWav(new Float32Array(0), RATE)));
    const view = new DataView(buffer);
    view.setUint16(20, 3, true);
    view.setUint16(22, 2, true);
    view.setUint16(34, 32, true);
    view.setUint32(40, frames * 8, true);
    for (let i = 0; i < frames * 2; i++) view.setFloat32(44 + i * 4, 0.5 * Math.sin(i / 9), true);
    expect(tidyWav(buffer)?.ms).toBe(100);
    expect(tidyWav(writeWav(new Float32Array(5000), RATE))).toBeNull();
    expect(() => tidyWav(new TextEncoder().encode('x'.repeat(80)).buffer as ArrayBuffer)).toThrow();
  });
});

describe('textsToPrepare', () => {
  const script = parseScript(
    'Yes. [wave]\n\nToday I tested three brand new tools, and one of them really surprised me.\n\nYes.',
  );
  const texts = (patch: Partial<PlaybackSettings>): string[] =>
    textsToPrepare(script, { ...DEFAULT_SETTINGS, ...patch });

  it('lists each piece once, as the engine will ask for it', () => {
    expect(texts({ unit: 'phrase' })).toEqual([
      'Yes.',
      'Today I tested three brand new tools,',
      'and one of them really surprised me.',
    ]);
    expect(texts({ unit: 'sentence' })).toHaveLength(2);
  });

  it('includes both the cue and the full line in Cue me', () => {
    const cue = texts({ unit: 'phrase', cueWords: 3 });
    expect(cue).toContain('Today I tested');
    expect(cue).toContain('Today I tested three brand new tools,');
  });
});

describe('VoiceStudio requests', () => {
  it('lists saved voices only', async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        voices: [
          { voice_id: 'alloy', name: 'Alloy', type: 'openai_alias' },
          { voice_id: 'abc', name: 'My voice 26', type: 'profile', language: 'English' },
        ],
        engines: [],
      }),
    );
    expect(await listStudioVoices(fetcher as unknown as typeof fetch)).toEqual([
      { voiceId: VOICE, name: 'My voice 26' },
    ]);
    expect(isStudioVoice(VOICE)).toBe(true);
    expect(isStudioVoice('Microsoft Hazel')).toBe(false);
  });

  it('sends the line as VoiceStudio expects it', async () => {
    let body: unknown;
    const fetcher = async (_url: unknown, init?: RequestInit): Promise<Response> => {
      body = JSON.parse(String(init?.body));
      return new Response(new ArrayBuffer(8));
    };
    await recordLine('Hello.', VOICE, {}, fetcher as typeof fetch);
    expect(body).toEqual({ model: 'tts-1', input: 'Hello.', voice: 'abc', response_format: 'wav' });
  });

  it('tells closed, blocked and refused apart', async () => {
    const problem = async (fetcher: (url: string, init?: RequestInit) => Promise<Response>) =>
      listStudioVoices(fetcher as unknown as typeof fetch).catch((e: StudioError) => [e.problem, e.message]);
    const fails = async (): Promise<Response> => {
      throw new TypeError('Failed to fetch');
    };
    expect((await problem(fails))[0]).toBe('closed');
    expect(
      (await problem(async (url) => (url.endsWith('/health') ? new Response('') : fails())))[0],
    ).toBe('blocked');
    expect(
      await problem(async () => Response.json({ detail: 'Needs a transcript' }, { status: 500 })),
    ).toEqual(['failed', 'Needs a transcript']);
    expect(
      (await problem(async () => Response.json({ detail: 'CUDA out of memory.' }, { status: 500 })))[1],
    ).toContain('graphics card is full');
    expect(
      (
        await problem(async () =>
          Response.json(
            { detail: 'Automatic reference transcription needs an installed speech-to-text model.' },
            { status: 500 },
          ),
        )
      )[1],
    ).toContain('3 to 10 second sample');
    expect((await problem(async () => new Response('', { status: 503 })))[0]).toBe('busy');
  });
});

describe('preparing lines', () => {
  const make = (record: PrepareDeps['record']) => {
    const store = memoryStore();
    return { store, deps: { record, store, wait: async () => undefined, now: () => 1 } };
  };

  it('keeps finished lines when a later one fails', async () => {
    const { store, deps } = make(async (text) => {
      if (text === 'Two.') throw new StudioError('failed', 'out of memory');
      return toneWav(900);
    });
    const done: string[] = [];
    await expect(
      prepareLines(['One.', 'Two.', 'Three.'], VOICE, deps, {
        signal: new AbortController().signal,
        onDone: (text) => done.push(text),
      }),
    ).rejects.toThrow('out of memory');
    expect(done).toEqual(['One.']);
    expect([...store.map.keys()]).toEqual([clipKey(VOICE, 'One.')]);
  });

  it('waits while VoiceStudio is busy', async () => {
    let calls = 0;
    const { store, deps } = make(async () => {
      calls += 1;
      if (calls < 3) throw new StudioError('busy', 'starting');
      return toneWav(900);
    });
    await prepareLine('One.', VOICE, deps);
    expect(store.map.size).toBe(1);
  });

  it('never keeps a silent or cut-off recording', async () => {
    const seeds: unknown[] = [];
    const { store, deps } = make(async (_text, _voice, options) => {
      seeds.push(options.seed);
      return seeds.length === 1 ? writeWav(new Float32Array(9000), RATE) : toneWav(20);
    });
    await expect(
      prepareLine('This line is far too long for twenty milliseconds.', VOICE, deps),
    ).rejects.toThrow('no speech');
    expect(seeds).toEqual([undefined, 1]);
    expect(store.map.size).toBe(0);
  });

  it('stops when cancelled', async () => {
    const abort = new AbortController();
    const { store, deps } = make(async () => toneWav(900));
    await prepareLines(['One.', 'Two.'], VOICE, deps, {
      signal: abort.signal,
      onDone: () => abort.abort(),
    }).catch(() => undefined);
    expect(store.map.size).toBe(1);
  });
});

describe('studio speaker', () => {
  const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  function harness(clips: Record<string, Clip>) {
    const audio = {
      play: vi.fn(async () => undefined),
      pause: vi.fn(),
      onplaying: null as null | (() => void),
      onended: null as null | (() => void),
      onerror: null as null | (() => void),
      playbackRate: 1,
    };
    const seen: unknown[] = [];
    const log: string[] = [];
    const speaker = createStudioSpeaker({
      load: async (key) => clips[key],
      audio: audio as unknown as HTMLAudioElement,
      makeUrl: () => 'blob:x',
      freeUrl: () => log.push('freed'),
      onProgress: (event) => seen.push(event),
    });
    const speak = (text: string, voiceId: string | undefined, speed = 1) =>
      speaker.speak(text, { voiceId, speed }, {
        onStart: () => log.push('start'),
        onEnd: () => log.push('end'),
        onError: (e) => log.push(e.message),
      });
    return { audio, seen, log, speak, speaker };
  }
  const clip: Clip = { blob: new Blob([]), ms: 3000, savedAt: 0 };

  it('plays the recording at the chosen speed and reports its exact length', async () => {
    const h = harness({ [clipKey(VOICE, 'Hi.')]: clip });
    h.speak('Hi.', VOICE, 1.5);
    await tick();
    expect(h.audio.playbackRate).toBe(1.5);
    h.audio.onplaying?.();
    h.audio.onplaying?.(); // after a stall
    h.audio.onended?.();
    expect(h.log).toEqual(['start', 'freed', 'end']);
    expect(h.seen).toEqual([
      { type: 'start', text: 'Hi.', speed: 1.5, durationMs: 2000 },
      { type: 'end' },
    ]);
  });

  it('plays the default voice for a script that names a removed browser voice', async () => {
    const h = harness({ [clipKey(DEFAULT_VOICE_ID, 'Hi.')]: clip });
    h.speak('Hi.', 'Microsoft Hazel - English (United Kingdom)');
    await tick();
    h.audio.onplaying?.();
    h.audio.onended?.();
    h.speak('Hi.', undefined);
    await tick();
    h.audio.onplaying?.();
    expect(h.log).toEqual(['start', 'freed', 'end', 'start']);
  });

  it('stops and says so when a line has no recording', async () => {
    const h = harness({});
    h.speak('Hi.', VOICE);
    await tick();
    expect(h.log).toEqual([expect.stringContaining('no recording')]);
    expect(h.audio.play).not.toHaveBeenCalled();
  });

  it('unlocks sound without reporting anything', async () => {
    const h = harness({});
    h.speaker.unlock();
    await tick();
    expect(h.audio.play).toHaveBeenCalledOnce();
    expect(h.seen).toEqual([]);
  });

  it('is silent after cancel, even while the recording is loading', async () => {
    const h = harness({ [clipKey(VOICE, 'Hi.')]: clip });
    h.speak('Hi.', VOICE).cancel();
    await tick();
    expect(h.audio.play).not.toHaveBeenCalled();
    const second = h.speak('Hi.', VOICE);
    await tick();
    second.cancel();
    h.audio.onended?.();
    expect(h.audio.pause).toHaveBeenCalled();
    expect(h.log).toEqual(['freed']);
  });
});

describe('word highlight for recordings', () => {
  it('spreads the words over the exact length', () => {
    const tracker = new WordTracker();
    tracker.start('one two three four', 0, 4000);
    expect(tracker.current(0)).toBe(0);
    expect(tracker.current(2100)).toBe(2);
    expect(tracker.current(9000)).toBe(3);
  });
});
