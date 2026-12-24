import { describe, expect, it, vi } from 'vitest';
import { Kokoro } from './kokoroApi';
import type { KokoroDeps } from './kokoroApi';
import { DEFAULT_VOICE_ID, KOKORO_VOICES, resolveVoiceId } from './kokoroVoices';
import type { KokoroReply, KokoroRequest } from './kokoroWorker';
import { createSplitCache } from './modelCache';
import type { CacheLike } from './modelCache';
import { readWav } from './wav';

describe('resolveVoiceId', () => {
  it('keeps voices that exist and replaces removed browser voices', () => {
    expect(resolveVoiceId(KOKORO_VOICES[3].voiceId)).toBe(KOKORO_VOICES[3].voiceId);
    expect(resolveVoiceId('voicestudio:abc')).toBe('voicestudio:abc');
    for (const old of [undefined, 'Microsoft Hazel', 'kokoro:gone']) {
      expect(resolveVoiceId(old)).toBe(DEFAULT_VOICE_ID);
    }
  });
});

describe('split cache', () => {
  function memory(refuseOver = Infinity) {
    const map = new Map<string, Response>();
    const cache = {
      match: async (key: string) => map.get(key)?.clone(),
      put: async (key: string, response: Response) => {
        const copy = response.clone();
        if ((await copy.arrayBuffer()).byteLength > refuseOver) throw new Error('Unexpected internal error');
        map.set(key, response);
      },
    } as unknown as CacheLike;
    return { map, split: createSplitCache(async () => cache, 4) };
  }
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);

  it('stores a file larger than the browser accepts, and gives it back whole', async () => {
    const { map, split } = memory(4);
    await split.put('https://x/model', new Response(bytes));
    expect(map.size).toBe(4);
    const back = await split.match('https://x/model');
    expect(back?.headers.get('content-length')).toBe('9');
    expect(new Uint8Array(await back!.arrayBuffer())).toEqual(bytes);
  });

  it('keeps small files as they are, and knows nothing of others', async () => {
    const { map, split } = memory();
    await split.put('https://x/config', new Response('{}'));
    expect(map.size).toBe(1);
    expect(await (await split.match('https://x/config'))?.text()).toBe('{}');
    expect(await split.match('https://x/none')).toBeUndefined();
  });

  it('counts a file with a lost part as not stored', async () => {
    const { map, split } = memory();
    await split.put('https://x/model', new Response(bytes));
    map.delete('https://x/model?part=1');
    expect(await split.match('https://x/model')).toBeUndefined();
  });
});

describe('Kokoro', () => {
  function harness(online = true) {
    const workers: Array<{
      sent: KokoroRequest[];
      terminate: ReturnType<typeof vi.fn>;
      onmessage?(event: { data: KokoroReply }): void;
      onerror?(): void;
    }> = [];
    const onDownload = vi.fn();
    const rememberDevice = vi.fn();
    const kokoro = new Kokoro({
      makeWorker: () => {
        const sent: KokoroRequest[] = [];
        const worker = { sent, terminate: vi.fn(), postMessage: (m: KokoroRequest) => sent.push(m) };
        workers.push(worker);
        return worker as unknown as Worker;
      },
      keepWorker: vi.fn(),
      isOnline: () => online,
      pickDevice: async () => 'webgpu',
      rememberDevice,
      onDownload,
    } satisfies KokoroDeps);
    const answer = (reply: KokoroReply): void => workers.at(-1)?.onmessage?.({ data: reply });
    return { kokoro, workers, answer, onDownload, rememberDevice };
  }
  const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  it('asks the worker for the line and returns it as a WAV', async () => {
    const h = harness();
    const made = h.kokoro.record('Hello.', DEFAULT_VOICE_ID);
    await tick();
    expect(h.workers[0].sent).toEqual([{ id: 0, text: 'Hello.', voice: 'bf_emma', device: 'webgpu' }]);
    h.answer({ type: 'speech', id: 0, samples: new Float32Array([0, 0.5]), rate: 24000 });
    const { samples, rate } = readWav(await made);
    expect(rate).toBe(24000);
    expect(samples[1]).toBeCloseTo(0.5, 3);
  });

  it('gives each line its own answer', async () => {
    const h = harness();
    const one = h.kokoro.record('One.', DEFAULT_VOICE_ID);
    const two = h.kokoro.record('Two.', DEFAULT_VOICE_ID);
    await tick();
    expect(h.workers).toHaveLength(1);
    h.answer({ type: 'failed', id: 1, offline: false, message: 'broken' });
    h.answer({ type: 'speech', id: 0, samples: new Float32Array(3), rate: 24000 });
    await expect(two).rejects.toThrow('broken');
    expect((await one).byteLength).toBe(50);
  });

  it('explains a failed download', async () => {
    const h = harness();
    const made = h.kokoro.record('Hello.', DEFAULT_VOICE_ID);
    await tick();
    h.answer({ type: 'failed', id: 0, offline: true, message: 'Failed to fetch' });
    await expect(made).rejects.toThrow('internet connection');
  });

  it('blames the connection, not the memory, when the worker cannot load offline', async () => {
    const h = harness(false);
    const made = h.kokoro.record('Hello.', DEFAULT_VOICE_ID);
    await tick();
    h.workers[0].onerror?.();
    await expect(made).rejects.toThrow('internet connection');
  });

  it('stops the download when it is cancelled', async () => {
    const h = harness();
    const abort = new AbortController();
    const made = h.kokoro.record('Hello.', DEFAULT_VOICE_ID, { signal: abort.signal });
    await tick();
    h.answer({ type: 'download', loaded: 1, total: 2 });
    expect(h.onDownload).toHaveBeenLastCalledWith({ loaded: 1, total: 2 });
    abort.abort();
    await expect(made).rejects.toThrow();
    expect(h.workers[0].terminate).toHaveBeenCalled();
    expect(h.onDownload).toHaveBeenLastCalledWith(null);
  });

  it('keeps a loaded voice when one line is cancelled', async () => {
    const h = harness();
    const abort = new AbortController();
    const made = h.kokoro.record('Hello.', DEFAULT_VOICE_ID, { signal: abort.signal });
    await tick();
    h.answer({ type: 'loaded', device: 'wasm' });
    expect(h.rememberDevice).toHaveBeenCalledWith('wasm');
    abort.abort();
    await expect(made).rejects.toThrow();
    expect(h.workers[0].terminate).not.toHaveBeenCalled();
  });

  it('recovers with a new worker after a crash', async () => {
    const h = harness();
    const made = h.kokoro.record('Hello.', DEFAULT_VOICE_ID);
    await tick();
    h.workers[0].onerror?.();
    await expect(made).rejects.toThrow('memory');
    void h.kokoro.record('Again.', DEFAULT_VOICE_ID).catch(() => undefined);
    await tick();
    expect(h.workers).toHaveLength(2);
  });
});
