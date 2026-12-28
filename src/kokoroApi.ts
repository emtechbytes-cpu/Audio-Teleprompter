/** The page's side of the Kokoro worker: ask for a line, get a recording. */
import type { KokoroDevice } from './kokoroModel';
import { KOKORO_FILES, isDownloaded } from './kokoroModel';
import { kokoroName } from './kokoroVoices';
import type { KokoroReply, KokoroRequest } from './kokoroWorker';
import workerUrl from './kokoroWorker?worker&url';
import { StudioError } from './studioApi';
import { writeWav } from './wav';

const DEVICE_KEY = 'audio-teleprompter.kokoro-device';

export interface KokoroNeeds {
  /** What is still to be downloaded, or null when the voices are here. */
  megabytes: number | null;
}

export interface KokoroDeps {
  makeWorker(): Worker;
  /** Have the worker's own file saved, for recording without internet. */
  keepWorker(): void;
  isOnline(): boolean;
  pickDevice(): Promise<KokoroDevice>;
  rememberDevice(device: KokoroDevice): void;
  onDownload(progress: { loaded: number; total: number } | null): void;
}

interface Waiting {
  resolve(wav: ArrayBuffer): void;
  reject(error: unknown): void;
}

const NO_INTERNET =
  'The voice could not be downloaded. Check the internet connection, then try again.';
const CRASHED =
  'The voice stopped working. This device may be short of memory. Close other tabs and apps, then try again.';

export class Kokoro {
  private worker: Worker | null = null;
  private loaded = false;
  private nextId = 0;
  private readonly waiting = new Map<number, Waiting>();

  constructor(private readonly deps: KokoroDeps) {}

  async needs(): Promise<KokoroNeeds> {
    const device = await this.deps.pickDevice();
    if (!(await isDownloaded(device))) return { megabytes: KOKORO_FILES[device].megabytes };
    this.deps.keepWorker();
    return { megabytes: null };
  }

  async record(text: string, voiceId: string, options: { signal?: AbortSignal } = {}): Promise<ArrayBuffer> {
    const device = await this.deps.pickDevice();
    const { signal } = options;
    signal?.throwIfAborted();
    const worker = this.open();
    const id = this.nextId++;
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const onAbort = (): void => {
        this.waiting.delete(id);
        reject(signal?.reason);
        // Also ends a download that is no longer wanted.
        if (!this.loaded && this.waiting.size === 0) this.release();
      };
      const settle = <T,>(then: (value: T) => void) => (value: T): void => {
        signal?.removeEventListener('abort', onAbort);
        then(value);
      };
      this.waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      signal?.addEventListener('abort', onAbort, { once: true });
      worker.postMessage({ id, text, voice: kokoroName(voiceId), device } satisfies KokoroRequest);
    });
  }

  /** Give back the memory and the graphics card, e.g. while filming. */
  release(): void {
    this.fail(new StudioError('failed', 'The voice was stopped.'));
  }

  private open(): Worker {
    if (this.worker !== null) return this.worker;
    const worker = this.deps.makeWorker();
    worker.onmessage = (event: MessageEvent<KokoroReply>) => this.receive(event.data);
    worker.onerror = () => this.fail(new StudioError('failed', this.deps.isOnline() || this.loaded ? CRASHED : NO_INTERNET));
    this.worker = worker;
    return worker;
  }

  private fail(error: Error): void {
    this.worker?.terminate();
    this.worker = null;
    this.loaded = false;
    this.deps.onDownload(null);
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    for (const { reject } of waiting) reject(error);
  }

  private receive(reply: KokoroReply): void {
    if (reply.type === 'download') {
      this.deps.onDownload({ loaded: reply.loaded, total: reply.total });
      return;
    }
    if (reply.type === 'loaded') {
      this.loaded = true;
      this.deps.rememberDevice(reply.device);
      this.deps.onDownload(null);
      return;
    }
    const waiting = this.waiting.get(reply.id);
    this.waiting.delete(reply.id);
    if (reply.type === 'speech') {
      waiting?.resolve(writeWav(reply.samples, reply.rate));
      return;
    }
    this.deps.onDownload(null);
    waiting?.reject(
      new StudioError('failed', reply.offline ? NO_INTERNET : reply.message),
    );
  }
}

async function pickDevice(): Promise<KokoroDevice> {
  try {
    // Set when the graphics card turned out not to work here.
    if (localStorage.getItem(DEVICE_KEY) === 'wasm') return 'wasm';
  } catch {
    // Storage blocked: find out again.
  }
  // The full model is too large for a phone's memory.
  if (window.matchMedia('(pointer: coarse)').matches) return 'wasm';
  const { gpu } = navigator as unknown as { gpu?: { requestAdapter(): Promise<object | null> } };
  const adapter = await gpu?.requestAdapter().catch(() => null);
  return adapter === null || adapter === undefined ? 'wasm' : 'webgpu';
}

export function createKokoro(onDownload: KokoroDeps['onDownload'], beforeOpen: () => void): Kokoro {
  let device: Promise<KokoroDevice> | null = null;
  return new Kokoro({
    makeWorker: () => {
      beforeOpen();
      return new Worker(workerUrl, { type: 'module' });
    },
    // The service worker keeps whatever this page fetches.
    keepWorker: () => void fetch(workerUrl).catch(() => undefined),
    isOnline: () => navigator.onLine,
    pickDevice: () => (device ??= pickDevice()),
    rememberDevice: (used) => {
      void device?.then((picked) => {
        if (picked === used) return;
        device = Promise.resolve(used);
        try {
          localStorage.setItem(DEVICE_KEY, used);
        } catch {
          // It is found out again next time.
        }
      });
    },
    onDownload,
  });
}
