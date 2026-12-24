/**
 * Plays recorded lines through the engine's Speaker interface. No event is
 * ever fired inside speak() itself, and cancel() never fires one.
 */
import type { Speaker } from './engine';
import type { Clip } from './clipStore';
import { clipKey } from './clipStore';
import { resolveVoiceId } from './kokoroVoices';
import { writeWav } from './wav';

/** For the word highlight. */
export type SpeechProgress =
  | { type: 'start'; text: string; speed: number; durationMs: number }
  | { type: 'end' };

export interface StudioSpeakerDeps {
  load(key: string): Promise<Clip | undefined>;
  /** Reused for every line: browsers allow sound per element, after a tap. */
  audio: HTMLAudioElement;
  makeUrl(blob: Blob): string;
  freeUrl(url: string): void;
  onProgress(event: SpeechProgress): void;
}

export interface StudioSpeaker extends Speaker {
  /** Call inside a tap: iPhones then allow sound that starts later. */
  unlock(): void;
}

const NOT_RECORDED =
  'This line has no recording in the chosen voice. Press Stop, then Prepare voice.';

export function createStudioSpeaker(deps: StudioSpeakerDeps): StudioSpeaker {
  const { audio } = deps;
  /** Which speak() call owns the audio element. */
  let owner = 0;

  return {
    unlock() {
      const url = deps.makeUrl(new Blob([writeWav(new Float32Array(240), 24000)], { type: 'audio/wav' }));
      audio.onplaying = audio.onended = audio.onerror = null;
      audio.src = url;
      // Refused or replaced by a real line: that line reports its own trouble.
      void audio.play().catch(() => undefined).finally(() => deps.freeUrl(url));
    },

    speak(text, options, events) {
      const { voiceId, speed } = options;
      const mine = ++owner;
      let settled = false;
      let url: string | null = null;

      const release = (): void => {
        if (url === null) return;
        deps.freeUrl(url);
        url = null;
        deps.onProgress({ type: 'end' });
      };
      const fail = (message: string): void => {
        if (settled) return;
        settled = true;
        release();
        events.onError(new Error(message));
      };
      const play = (clip: Clip): void => {
        url = deps.makeUrl(clip.blob);
        let started = false;
        audio.onplaying = () => {
          if (settled || started || mine !== owner) return;
          started = true;
          deps.onProgress({ type: 'start', text, speed, durationMs: clip.ms / speed });
          events.onStart();
        };
        audio.onended = () => {
          if (settled || mine !== owner) return;
          settled = true;
          release();
          events.onEnd();
        };
        audio.onerror = () => {
          if (mine === owner) fail('The recording of this line could not be played.');
        };
        audio.src = url;
        audio.preservesPitch = true;
        audio.defaultPlaybackRate = speed;
        audio.playbackRate = speed;
        audio.play().catch((error: unknown) => {
          if (mine !== owner) return;
          fail(
            error instanceof DOMException && error.name === 'NotAllowedError'
              ? 'The browser blocked sound until you tap the page. Press Resume.'
              : 'The recording of this line could not be played.',
          );
        });
      };

      void deps
        .load(clipKey(resolveVoiceId(voiceId), text))
        .catch(() => undefined)
        .then((clip) => {
          if (settled) return;
          if (clip === undefined) fail(NOT_RECORDED);
          else play(clip);
        });

      return {
        cancel() {
          if (settled) return;
          settled = true;
          if (mine === owner) audio.pause();
          release();
        },
      };
    },
  };
}
