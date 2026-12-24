/**
 * Preferences that belong to the device, not to a script: earbud tone, sound
 * cues and spoken commands. Anything missing or unreadable is the default.
 */
import type { TinyStore } from './takeLog';

export interface Preferences {
  /** Constant quiet tone so Bluetooth earbuds do not clip the first word. */
  keepAwake: boolean;
  /** Short sounds for "your turn", "heard" and "done". */
  cues: boolean;
  /** Act on "repeat that", "go back"... while words are being checked. */
  voiceCommands: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  keepAwake: true,
  cues: true,
  voiceCommands: true,
};

export const PREFERENCES_KEY = 'audio-teleprompter.preferences';

export function readPreferences(store: TinyStore): Preferences {
  const out = { ...DEFAULT_PREFERENCES };
  try {
    const raw: unknown = JSON.parse(store.getItem(PREFERENCES_KEY) ?? '{}');
    if (typeof raw !== 'object' || raw === null) return out;
    for (const key of Object.keys(out) as Array<keyof Preferences>) {
      const value = (raw as Record<string, unknown>)[key];
      if (typeof value === 'boolean') out[key] = value;
    }
  } catch {
    // Unreadable: use the defaults.
  }
  return out;
}

export function writePreferences(store: TinyStore, preferences: Preferences): void {
  store.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
}
