/**
 * The four ways to use the app, as shown on the script screen. A mode is a
 * small patch over the current settings: choosing one never resets the
 * user's voice, speed, pauses or repeats.
 */
import type { PlaybackSettings } from './engine';

export type ModeId = 'repeat' | 'follow' | 'cue' | 'along';

export interface ModeInfo {
  id: ModeId;
  name: string;
  /** What happens, in one line. */
  summary: string;
}

export const MODES: readonly ModeInfo[] = [
  {
    id: 'repeat',
    name: 'Repeat after me',
    summary: 'Hear a line, then say it in the timed gap.',
  },
  {
    id: 'follow',
    name: 'Follow my voice',
    summary: 'It listens, and only moves on once you have said the line.',
  },
  {
    id: 'cue',
    name: 'Cue me',
    summary: 'Hear only the first few words. You say the whole line.',
  },
  {
    id: 'along',
    name: 'Speak along',
    summary: 'It keeps reading with no gaps, and you talk with it.',
  },
];

export const DEFAULT_CUE_WORDS = 3;

export function modeOf(settings: PlaybackSettings): ModeId {
  if (settings.mode === 'shadow') return 'along';
  if (settings.cueWords > 0) return 'cue';
  return settings.gapType === 'follow' ? 'follow' : 'repeat';
}

export function modePatch(id: ModeId, current: PlaybackSettings): Partial<PlaybackSettings> {
  const timed = current.gapType === 'follow' ? 'match' : current.gapType;
  switch (id) {
    case 'repeat':
      return { mode: 'echo', cueWords: 0, gapType: timed };
    case 'follow':
      return { mode: 'echo', cueWords: 0, gapType: 'follow' };
    case 'cue':
      // Cue me works with either a timed gap or the microphone, so the way
      // the app waits is left as it was.
      return {
        mode: 'echo',
        cueWords: current.cueWords > 0 ? current.cueWords : DEFAULT_CUE_WORDS,
      };
    case 'along':
      return { mode: 'shadow', cueWords: 0, gapType: timed };
  }
}
