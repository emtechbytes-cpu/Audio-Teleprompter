/**
 * Named setting presets (Prompt 5).
 *
 * Four built-ins ship with the app. They live in code, not in storage, so an
 * import file can never replace them; user-named presets are stored in the
 * library (see libraryStore.ts).
 */

import { DEFAULT_SETTINGS } from './engine';
import type { PlaybackSettings } from './engine';

export interface Preset {
  /** Set for user presets from the library; built-ins have none. */
  id?: string;
  name: string;
  settings: PlaybackSettings;
  builtIn: boolean;
}

export const BUILT_IN_PRESETS: Preset[] = [
  { name: 'Repeat after me', settings: { ...DEFAULT_SETTINGS }, builtIn: true },
  { name: 'Follow my voice', settings: { ...DEFAULT_SETTINGS, gapType: 'follow' }, builtIn: true },
  { name: 'Two takes', settings: { ...DEFAULT_SETTINGS, sentencePlays: 2 }, builtIn: true },
  { name: 'Speak along', settings: { ...DEFAULT_SETTINGS, mode: 'shadow' }, builtIn: true },
];

/** The four names the brief fixes, for tests and for the import rules. */
export const BUILT_IN_PRESET_NAMES: string[] = BUILT_IN_PRESETS.map((preset) => preset.name);

export function findPreset(name: string, custom: Preset[]): Preset | null {
  const all = [...BUILT_IN_PRESETS, ...custom];
  const lower = name.toLowerCase();
  return all.find((preset) => preset.name.toLowerCase() === lower) ?? null;
}