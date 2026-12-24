/**
 * Plays prepared recordings through the engine's Speaker interface. Any line
 * without a recording, and any other voice, goes to the browser's own voice.
 *
 * As in browserSpeaker.ts, no event is ever fired inside speak() itself, and
 * cancel() never fires one.
 */
import type { Speaker } from './engine';
import type { SpeechProgress } from './browserSpeaker';
import type { Clip } from './clipStore';
import { clipKey } from './clipStore';
import { isStudioVoice } from './studioApi';

export interface StudioSpeakerDeps {
  /** The browser voice, or null when this browser has none. */
  backup(): Speaker | null;
  load(key: string): Promise<Clip | undefined>;
  /** Reused for every line: browsers allow sound per element, after a tap. */
  audio: HTMLAudioElement;
  makeUrl(blob: Blob): string;
  freeUrl(url: string): void;
  onProgress(event: SpeechProgress): void;
}

export function createStudioSpeaker(deps: StudioSpeakerDeps): Speaker {
  const { audio } = deps;
  /** Which speak() call owns the audio element. */
  let owner = 0;

  return {
    speak(text, options, events) {
      const { voiceId, speed } = options;
      const mine = ++owner;
      let settled = false;
      let url: string | null = null;
      let other: { cancel(): void } | null = null;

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
      const useBackup = (id: string | undefined): void => {
        const backup = deps.backup();
        if (backup === null) {
          fail('This line has no recording, and this browser has no voice of its own.');
          return;
        }
        settled = true;
        other = backup.speak(text, { voiceId: id, speed }, events);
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

      if (!isStudioVoice(voiceId)) {
        useBackup(voiceId);
      } else {
        void deps
          .load(clipKey(voiceId, text))
          .catch(() => undefined)
          .then((clip) => {
            if (settled) return;
            if (clip === undefined) useBackup(undefined);
            else play(clip);
          });
      }

      return {
        cancel() {
          other?.cancel();
          if (settled) return;
          settled = true;
          if (mine === owner) audio.pause();
          release();
        },
      };
    },
  };
}
