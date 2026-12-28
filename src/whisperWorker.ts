/**
 * Recognises speech away from the page: the screen never freezes, and closing
 * the worker gives all of its memory back.
 *
 * The model downloads once from the Hugging Face CDN and is cached by the
 * browser. Audio never leaves the device and nothing is stored.
 */
import { pipeline } from '@huggingface/transformers';
import type { WhisperChoice } from './whisperModel';

/** Without audio, a request only loads the model. */
export interface WhisperRequest {
  id: number;
  choice: WhisperChoice;
  audio?: Float32Array;
}

export type WhisperReply =
  | { id: number; text: string }
  | { id: number; error: string; offline: boolean };

/** The slice of the pipeline this app uses: 16 kHz mono audio in, text out. */
type AsrCall = (audio: Float32Array, options: Record<string, unknown>) => Promise<unknown>;

let loading: Promise<AsrCall> | null = null;

async function open({ model, device, dtype }: WhisperChoice): Promise<AsrCall> {
  const load = async (on: WhisperChoice['device']): Promise<AsrCall> =>
    (await pipeline('automatic-speech-recognition', model, {
      device: on,
      ...(dtype === undefined ? {} : { dtype }),
    })) as unknown as AsrCall;
  try {
    return await load(device);
  } catch (error) {
    if (device === 'wasm') throw error;
    // No usable graphics card: use the processor.
    return load('wasm');
  }
}

function textOf(out: unknown): string {
  return (Array.isArray(out) ? out : [out])
    .map((part: { text?: unknown } | null) => (typeof part?.text === 'string' ? part.text : ''))
    .join(' ')
    .trim();
}

export async function handleWhisper({ id, choice, audio }: WhisperRequest): Promise<WhisperReply> {
  try {
    loading ??= open(choice);
    const asr = await loading.catch((error: unknown) => {
      loading = null;
      throw error;
    });
    // English-only models reject language and task options, so none are passed.
    return { id, text: audio === undefined ? '' : textOf(await asr(audio, {})) };
  } catch (error) {
    return {
      id,
      error: error instanceof Error ? error.message : String(error),
      offline:
        !navigator.onLine ||
        (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)),
    };
  }
}

// One at a time: the model cannot recognise two pieces at once.
let queue: Promise<void> = Promise.resolve();
self.addEventListener('message', (event: MessageEvent<WhisperRequest>) => {
  queue = queue.then(async () => {
    (self as unknown as Worker).postMessage(await handleWhisper(event.data));
  });
});
