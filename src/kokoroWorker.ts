/** Makes Kokoro speech away from the page, so the screen never freezes. */
import { env } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
import type { GenerateOptions } from 'kokoro-js';
import type { KokoroDevice } from './kokoroModel';
import { KOKORO_FILES, KOKORO_MODEL } from './kokoroModel';
import { createSplitCache } from './modelCache';

export interface KokoroRequest {
  id: number;
  text: string;
  voice: string;
  device: KokoroDevice;
}

export type KokoroReply =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'loaded'; device: KokoroDevice }
  | { type: 'speech'; id: number; samples: Float32Array<ArrayBuffer>; rate: number }
  | { type: 'failed'; id: number; offline: boolean; message: string };

env.useCustomCache = true;
env.customCache = createSplitCache() as unknown as typeof env.customCache;

const reply = (message: KokoroReply, transfer: Transferable[] = []): void =>
  (self as unknown as Worker).postMessage(message, transfer);

let device: KokoroDevice | null = null;
let loading: Promise<KokoroTTS> | null = null;

const isOffline = (error: unknown): boolean =>
  !navigator.onLine || (error instanceof TypeError && /fetch|network|load failed/i.test(error.message));

async function open(on: KokoroDevice): Promise<KokoroTTS> {
  const { dtype, path } = KOKORO_FILES[on];
  const tts = await KokoroTTS.from_pretrained(KOKORO_MODEL, {
    device: on,
    dtype,
    progress_callback: (event) => {
      if (event.status === 'progress' && event.file === path) {
        reply({ type: 'download', loaded: event.loaded, total: event.total });
      }
    },
  });
  reply({ type: 'loaded', device: on });
  return tts;
}

function load(on: KokoroDevice): Promise<KokoroTTS> {
  if (loading === null || device !== on) {
    device = on;
    loading = open(on);
    loading.catch(() => {
      loading = null;
    });
  }
  return loading;
}

async function speak(request: KokoroRequest, on: KokoroDevice): Promise<{ samples: Float32Array; rate: number }> {
  const tts = await load(on);
  const sound = await tts.generate(request.text, { voice: request.voice as GenerateOptions['voice'] });
  const samples = sound.audio as Float32Array;
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  // A graphics driver can "succeed" and return nothing but NaN or silence.
  if (!(peak > 0.003)) throw new Error('The voice made no sound.');
  return { samples, rate: sound.sampling_rate };
}

async function handle(request: KokoroRequest): Promise<void> {
  // Once the graphics card has failed, stay on the processor.
  const on = device === 'wasm' ? 'wasm' : request.device;
  try {
    const made = await speak(request, on).catch((error: unknown) => {
      if (on === 'wasm' || isOffline(error)) throw error;
      return speak(request, 'wasm');
    });
    const samples = new Float32Array(made.samples);
    reply({ type: 'speech', id: request.id, samples, rate: made.rate }, [samples.buffer]);
  } catch (error) {
    reply({
      type: 'failed',
      id: request.id,
      offline: isOffline(error),
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

// One at a time: the model cannot make two lines at once.
let queue: Promise<void> = Promise.resolve();
self.addEventListener('message', (event: MessageEvent<KokoroRequest>) => {
  queue = queue.then(() => handle(event.data));
});
