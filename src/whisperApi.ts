/** The page's side of the speech recogniser worker. */
import type { Transcriber } from './whisperListener';
import type { WhisperChoice } from './whisperModel';
import type { WhisperReply, WhisperRequest } from './whisperWorker';
import workerUrl from './whisperWorker?worker&url';

export interface WhisperApiDeps {
  makeWorker(): Worker;
  /** Have the worker's own file saved, for word checking without internet. */
  keepWorker(): void;
  isOnline(): boolean;
}

interface Waiting {
  resolve(text: string): void;
  reject(error: Error): void;
}

const NO_INTERNET =
  'The speech recogniser could not be downloaded. Check the internet connection, then press Resume.';
const CRASHED =
  'The speech recogniser stopped working. This device may be short of memory. Close other tabs and apps, then press Resume.';

export class WhisperApi {
  private worker: Worker | null = null;
  private loaded = false;
  private nextId = 0;
  private readonly waiting = new Map<number, Waiting>();

  constructor(
    private readonly choice: WhisperChoice,
    private readonly deps: WhisperApiDeps,
  ) {}

  async load(): Promise<Transcriber> {
    await this.ask();
    if (!this.loaded) {
      this.loaded = true;
      this.deps.keepWorker();
    }
    return async (audio) => ({ text: await this.ask(audio) });
  }

  /** Close the worker: the only sure way to get the memory back. */
  release(): void {
    this.fail('The speech recogniser was closed.');
  }

  private ask(audio?: Float32Array): Promise<string> {
    const worker = this.open();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      worker.postMessage({ id, choice: this.choice, audio } satisfies WhisperRequest);
    });
  }

  private open(): Worker {
    if (this.worker !== null) return this.worker;
    const worker = this.deps.makeWorker();
    worker.onmessage = ({ data }: MessageEvent<WhisperReply>) => {
      const waiting = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if ('text' in data) waiting?.resolve(data.text);
      else waiting?.reject(new Error(data.offline && !this.loaded ? NO_INTERNET : data.error));
    };
    worker.onerror = () => this.fail(this.loaded || this.deps.isOnline() ? CRASHED : NO_INTERNET);
    this.worker = worker;
    return worker;
  }

  private fail(message: string): void {
    this.worker?.terminate();
    this.worker = null;
    this.loaded = false;
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    for (const { reject } of waiting) reject(new Error(message));
  }
}

export const createWhisper = (choice: WhisperChoice): WhisperApi =>
  new WhisperApi(choice, {
    makeWorker: () => new Worker(workerUrl, { type: 'module' }),
    // The service worker keeps whatever this page fetches.
    keepWorker: () => void fetch(workerUrl).catch(() => undefined),
    isOnline: () => navigator.onLine,
  });
