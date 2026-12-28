/**
 * The recogniser worker and the page's side of it. Transformers.js is mocked
 * so the tests see exactly which model is asked for.
 */
import { describe, expect, it, vi } from 'vitest';
import { WhisperApi } from './whisperApi';
import { whisperChoice } from './whisperModel';
import type { WhisperReply, WhisperRequest } from './whisperWorker';

const calls: unknown[][] = [];
const transcribeOptions: unknown[] = [];
let failing: string[] = [];

vi.mock('@huggingface/transformers', () => ({
  pipeline: async (...args: [string, string, { device: string }]) => {
    calls.push(args);
    if (failing.includes(args[2].device)) throw new Error('no adapter');
    return async (_audio: Float32Array, options: unknown) => {
      transcribeOptions.push(options);
      return { text: ' hello world' };
    };
  },
}));

vi.stubGlobal('self', { addEventListener: () => undefined });

async function run(phone: boolean): Promise<WhisperReply> {
  vi.resetModules();
  calls.length = 0;
  transcribeOptions.length = 0;
  const { handleWhisper } = await import('./whisperWorker');
  return handleWhisper({ id: 7, choice: whisperChoice(phone), audio: new Float32Array(16000) });
}

const TASK = 'automatic-speech-recognition';

describe('recogniser worker', () => {
  it('uses only the small model on a phone, and passes no language or task', async () => {
    failing = [];
    expect(await run(true)).toEqual({ id: 7, text: 'hello world' });
    expect(calls).toEqual([[TASK, 'onnx-community/whisper-tiny.en', { device: 'wasm', dtype: 'q8' }]]);
    expect(transcribeOptions).toEqual([{}]);
  });

  it('uses the graphics card on a computer, else the processor', async () => {
    failing = ['webgpu'];
    expect(await run(false)).toEqual({ id: 7, text: 'hello world' });
    expect(calls).toEqual([
      [TASK, 'onnx-community/whisper-base.en', { device: 'webgpu' }],
      [TASK, 'onnx-community/whisper-base.en', { device: 'wasm' }],
    ]);
  });

  it('reports a model that cannot load', async () => {
    failing = ['wasm'];
    expect(await run(true)).toMatchObject({ id: 7, error: 'no adapter' });
  });
});

describe('WhisperApi', () => {
  class FakeWorker {
    onmessage: ((event: { data: WhisperReply }) => void) | null = null;
    onerror: (() => void) | null = null;
    sent: WhisperRequest[] = [];
    terminate = vi.fn();
    postMessage(request: WhisperRequest): void {
      this.sent.push(request);
    }
    reply(text = ''): void {
      this.onmessage?.({ data: { id: this.sent.at(-1)!.id, text } });
    }
  }
  function setup() {
    const workers: FakeWorker[] = [];
    const keepWorker = vi.fn();
    const api = new WhisperApi(whisperChoice(true), {
      makeWorker: () => {
        workers.push(new FakeWorker());
        return workers.at(-1) as unknown as Worker;
      },
      keepWorker,
      isOnline: () => true,
    });
    return { api, workers, keepWorker };
  }

  it('loads, recognises, and opens a new worker after a release', async () => {
    const { api, workers, keepWorker } = setup();
    const loading = api.load();
    workers[0].reply();
    const transcribe = await loading;
    expect(keepWorker).toHaveBeenCalledOnce();
    const heard = transcribe(new Float32Array(10));
    workers[0].reply('hi');
    expect(await heard).toEqual({ text: 'hi' });
    api.release();
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    void api.load();
    expect(workers).toHaveLength(2);
  });

  it('fails everything that waits when the worker crashes', async () => {
    const { api, workers } = setup();
    const loading = api.load();
    workers[0].reply();
    const transcribe = await loading;
    const heard = [transcribe(new Float32Array(1)), transcribe(new Float32Array(1))];
    workers[0].onerror?.();
    for (const one of heard) await expect(one).rejects.toThrow('short of memory');
    expect(workers[0].terminate).toHaveBeenCalledOnce();
  });
});
