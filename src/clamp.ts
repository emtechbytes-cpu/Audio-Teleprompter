/**
 * SPEC section 4 ranges, and the clamp the interface applies on the way in.
 * Mirrors the /debug test page so both screens enforce the same limits; the
 * engine itself trusts its caller (Prompt 2 design).
 */
import type { PlaybackSettings } from './engine';

/** SPEC section 4 ranges. Numbers outside them are clamped on the way in. */
export const RANGES: Partial<Record<keyof PlaybackSettings, [number, number]>> = {
  longestPhrase: [5, 20],
  gapMultiplier: [0.5, 3],
  shortestGap: [0, 5],
  fixedGap: [0.5, 30],
  paragraphPause: [0, 30],
  chapterPause: [0, 60],
  sentencePlays: [1, 10],
  paragraphPlays: [1, 10],
  chapterPlays: [1, 10],
  speed: [0.5, 2],
  countdown: [0, 10],
  // Prompt 4, "Follow my voice". The brief fixes the two quiet ranges
  // (0.4-3 s and 0.3-3 s); the replay timeouts are adjustable within
  // these bounds. howItChecks and strictness are words, not numbers,
  // and pass through untouched.
  finishQuiet: [0.4, 3],
  wordsQuiet: [0.3, 3],
  noWordsTimeout: [0.5, 30],
  silenceTimeout: [1, 60],
};

/**
 * Clamps every ranged number in a settings patch; drops values that are not
 * finite so an emptied number field never reaches the engine.
 */
export function clampSettings(patch: Partial<PlaybackSettings>): Partial<PlaybackSettings> {
  const out: Record<string, unknown> = { ...patch };
  for (const [key, value] of Object.entries(patch)) {
    const range = RANGES[key as keyof PlaybackSettings];
    if (range === undefined || typeof value !== 'number') continue;
    if (Number.isFinite(value)) {
      out[key] = Math.min(range[1], Math.max(range[0], value));
    } else {
      delete out[key];
    }
  }
  return out as Partial<PlaybackSettings>;
}