/**
 * Prepare voice: record every line of a script before filming, so nothing is
 * generated while the camera runs. Pure apart from the injected recorder and
 * store.
 */
import type { Chapter } from './parser';
import type { PlaybackSettings } from './engine';
import { cueTextOf } from './engine';
import { itemsOf } from './lines';
import type { ClipStore } from './clipStore';
import { clipKey } from './clipStore';
import { StudioError } from './studioApi';
import { tidyWav } from './wav';

/** No voice speaks faster than this; a shorter recording is broken. */
const MIN_MS_PER_CHAR = 10;
const BUSY_RETRIES = 5;
const BUSY_WAIT_MS = 3000;

/** Every piece of text the engine can ask for with these settings, once each. */
export function textsToPrepare(chapters: Chapter[], settings: PlaybackSettings): string[] {
  const texts = new Set<string>();
  const cue = settings.mode === 'echo' ? settings.cueWords : 0;
  for (const chapter of chapters) {
    for (const paragraph of chapter.paragraphs) {
      for (const sentence of paragraph.sentences) {
        if (!sentence.hasSpeech) continue;
        for (const item of itemsOf(sentence, settings)) {
          // Cue me speaks the opening words, but Repeat reads the whole line.
          texts.add(cueTextOf(item, cue));
          texts.add(item);
        }
      }
    }
  }
  return [...texts];
}

export type Recorder = (
  text: string,
  voiceId: string,
  options: { signal?: AbortSignal; seed?: number },
) => Promise<ArrayBuffer>;

export interface PrepareDeps {
  record: Recorder;
  store: ClipStore;
  wait(ms: number): Promise<void>;
  now(): number;
}

/** Record one line, check that it really holds speech, and keep it. */
export async function prepareLine(
  text: string,
  voiceId: string,
  deps: PrepareDeps,
  options: { signal?: AbortSignal; seed?: number } = {},
): Promise<void> {
  const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  let seed = options.seed;
  for (let attempt = 0, busy = 0; ; ) {
    let audio: ArrayBuffer;
    try {
      audio = await deps.record(text, voiceId, { signal: options.signal, seed });
    } catch (error) {
      if (error instanceof StudioError && error.problem === 'busy' && busy < BUSY_RETRIES) {
        busy += 1;
        await deps.wait(BUSY_WAIT_MS);
        options.signal?.throwIfAborted();
        continue;
      }
      throw error;
    }
    const clip = tidyWav(audio);
    if (clip !== null && clip.ms >= letters * MIN_MS_PER_CHAR) {
      await deps.store.put(clipKey(voiceId, text), {
        blob: new Blob([clip.wav], { type: 'audio/wav' }),
        ms: clip.ms,
        savedAt: deps.now(),
      });
      return;
    }
    attempt += 1;
    if (attempt === 2) {
      throw new StudioError('failed', `VoiceStudio returned no speech for “${text}”.`);
    }
    // The same request can give the same bad result; ask for another reading.
    seed = attempt;
  }
}

/** Record lines one after another. Finished lines are kept if it stops early. */
export async function prepareLines(
  texts: string[],
  voiceId: string,
  deps: PrepareDeps,
  options: { signal: AbortSignal; onDone(text: string, done: number): void },
): Promise<void> {
  for (const [i, text] of texts.entries()) {
    options.signal.throwIfAborted();
    await prepareLine(text, voiceId, deps, { signal: options.signal });
    options.onDone(text, i + 1);
  }
}
