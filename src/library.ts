/**
 * Library data (Prompt 5): the shape of scripts, settings and presets stored
 * on the device, plus migration, sanitising and the export/import merge plan.
 *
 * Plain TypeScript with no React and no browser imports (SPEC section 9), so
 * the tests cover saving, migration and import conflicts directly.
 *
 * Stored data is versioned (DATA_VERSION). `migrateLibraryData` normalises
 * every version the app knows how to read and refuses newer ones without
 * destroying them, so future updates have a tested place to add migrations.
 */

import { DEFAULT_SETTINGS } from './engine';
import type { PlaybackSettings } from './engine';
import { RANGES } from './clamp';
import { BUILT_IN_PRESET_NAMES } from './presets';

/** Bump when the stored shape changes, and add a step to MIGRATIONS below. */
export const DATA_VERSION = 1;

/** Marker inside export files so imports can be told apart from other JSON. */
export const EXPORT_FORMAT = 'audio-teleprompter';

export interface StoredPosition {
  chapter: number;
  paragraph: number;
  sentence: number;
}

export interface StoredScript {
  id: string;
  name: string;
  text: string;
  settings: PlaybackSettings;
  /** Where playback was last left, or null when the script was never played. */
  lastPosition: StoredPosition | null;
  createdAt: number;
  updatedAt: number;
}

export interface StoredPreset {
  id: string;
  name: string;
  settings: PlaybackSettings;
}

export interface LibraryData {
  version: number;
  scripts: StoredScript[];
  /** User-named presets only; the four built-ins live in code (presets.ts). */
  presets: StoredPreset[];
}

/** What to call a script in a list: one never named goes by its first words. */
export function scriptTitle({ name, text }: Pick<StoredScript, 'name' | 'text'>): string {
  if (name !== 'Untitled script') return name;
  const firstLine = text
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find((line) => line !== '');
  if (firstLine === undefined) return name;
  return firstLine.length > 60 ? `${firstLine.slice(0, 60).trimEnd()}…` : firstLine;
}

export function emptyLibrary(): LibraryData {
  return { version: DATA_VERSION, scripts: [], presets: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

const MODES = ['echo', 'shadow'] as const;
const UNITS = ['phrase', 'sentence', 'paragraph'] as const;
const GAP_TYPES = ['match', 'fixed', 'follow'] as const;
const CHECKS = ['finish', 'words'] as const;
const STRICTNESS = ['relaxed', 'normal', 'strict'] as const;

/** Whole-number settings: stored values are rounded into their range. */
const INTEGER_KEYS = ['longestPhrase', 'sentencePlays', 'paragraphPlays', 'chapterPlays', 'countdown', 'cueWords'] as const;

type NumberSettingKey = 'longestPhrase' | 'gapMultiplier' | 'shortestGap' | 'fixedGap' | 'paragraphPause' | 'chapterPause' | 'sentencePlays' | 'paragraphPlays' | 'chapterPlays' | 'speed' | 'cueWords' | 'countdown' | 'finishQuiet' | 'wordsQuiet' | 'noWordsTimeout' | 'silenceTimeout';

/**
 * Rebuild a PlaybackSettings object from anything: missing fields fall back
 * to the defaults, numbers are clamped to the SPEC ranges, unknown values are
 * dropped. Never throws.
 */
export function sanitizeSettings(raw: unknown): PlaybackSettings {
  const out: PlaybackSettings = { ...DEFAULT_SETTINGS };
  if (!isRecord(raw)) return out;

  const pickEnum = <T extends string>(key: 'mode' | 'unit' | 'gapType' | 'howItChecks' | 'strictness', allowed: readonly T[]): void => {
    const value = raw[key];
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) {
      // The value is one of the allowed literals; the cast is checked by the
      // includes() above.
      Object.assign(out, { [key]: value as T });
    }
  };
  const pickNumber = (key: NumberSettingKey): void => {
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    const range = RANGES[key];
    let clamped = range ? Math.min(range[1], Math.max(range[0], value)) : value;
    if ((INTEGER_KEYS as readonly string[]).includes(key)) clamped = Math.round(clamped);
    out[key] = clamped;
  };

  pickEnum('mode', MODES);
  pickEnum('unit', UNITS);
  pickEnum('gapType', GAP_TYPES);
  pickEnum('howItChecks', CHECKS);
  pickEnum('strictness', STRICTNESS);

  pickNumber('longestPhrase');
  pickNumber('gapMultiplier');
  pickNumber('shortestGap');
  pickNumber('fixedGap');
  pickNumber('paragraphPause');
  pickNumber('chapterPause');
  pickNumber('sentencePlays');
  pickNumber('paragraphPlays');
  pickNumber('chapterPlays');
  pickNumber('speed');
  pickNumber('cueWords');
  pickNumber('countdown');
  pickNumber('finishQuiet');
  pickNumber('wordsQuiet');
  pickNumber('noWordsTimeout');
  pickNumber('silenceTimeout');

  if (typeof raw.voiceId === 'string' && raw.voiceId !== '') out.voiceId = raw.voiceId;
  else delete out.voiceId;

  return out;
}

function sanitizePosition(raw: unknown): StoredPosition | null {
  if (!isRecord(raw)) return null;
  const { chapter, paragraph, sentence } = raw;
  const valid =
    typeof chapter === 'number' && Number.isInteger(chapter) && chapter >= 0 &&
    typeof paragraph === 'number' && Number.isInteger(paragraph) && paragraph >= 0 &&
    typeof sentence === 'number' && Number.isInteger(sentence) && sentence >= 0;
  if (!valid) return null;
  return { chapter, paragraph, sentence };
}

interface SanitizeResult<T> {
  value: T | null;
  problem: string | null;
}

function sanitizeScript(raw: unknown, now: number, makeId: () => string): SanitizeResult<StoredScript> {
  if (!isRecord(raw)) return { value: null, problem: 'One saved script was not readable and was skipped.' };
  if (typeof raw.text !== 'string') return { value: null, problem: 'One saved script had no text and was skipped.' };
  const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : makeId();
  const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : 'Untitled script';
  const createdAt = finiteNumber(raw.createdAt, now);
  const updatedAt = finiteNumber(raw.updatedAt, createdAt);
  return {
    value: {
      id,
      name,
      text: raw.text,
      settings: sanitizeSettings(raw.settings),
      lastPosition: sanitizePosition(raw.lastPosition),
      createdAt,
      updatedAt,
    },
    problem: null,
  };
}

function sanitizePreset(raw: unknown, makeId: () => string): SanitizeResult<StoredPreset> {
  if (!isRecord(raw)) return { value: null, problem: 'One saved preset was not readable and was skipped.' };
  if (typeof raw.name !== 'string' || raw.name.trim() === '') {
    return { value: null, problem: 'One saved preset had no name and was skipped.' };
  }
  const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : makeId();
  return { value: { id, name: raw.name.trim(), settings: sanitizeSettings(raw.settings) }, problem: null };
}

/**
 * Migration steps, keyed by the version they migrate FROM.
 *
 * No version 0 has ever shipped; step 0 exists so the chain is exercised by
 * the tests and so future versions have an obvious, tested place to go.
 */
const MIGRATIONS: Record<number, (raw: unknown) => unknown> = {
  0: (raw) => ({ ...(isRecord(raw) ? raw : {}), version: 1 }),
};

/**
 * Turn stored JSON into LibraryData. Problems come back as messages instead
 * of throws; the caller decides what to show and keeps a backup of anything
 * it could not read.
 */
export function migrateLibraryData(raw: unknown, makeId: () => string = () => `migrated-${Math.random().toString(36).slice(2, 10)}`): { data: LibraryData; problems: string[] } {
  if (raw === null || raw === undefined) return { data: emptyLibrary(), problems: [] };

  if (!isRecord(raw)) {
    return {
      data: emptyLibrary(),
      problems: ['Saved scripts could not be read. A copy was kept under a backup key so nothing is lost.'],
    };
  }

  const version = typeof raw.version === 'number' && Number.isFinite(raw.version) ? Math.floor(raw.version) : 0;

  if (version > DATA_VERSION) {
    return {
      data: emptyLibrary(),
      problems: [
        `Saved scripts were made by a newer version of the app (data version ${version}). ` +
        'They were kept under a backup key and were not changed.',
      ],
    };
  }

  let current: unknown = raw;
  for (let from = version; from < DATA_VERSION; from += 1) {
    const step = MIGRATIONS[from];
    if (step === undefined) {
      return {
        data: emptyLibrary(),
        problems: [`Saved scripts use data version ${from}, which this app cannot migrate. A copy was kept.`],
      };
    }
    current = step(current);
  }

  const now = Date.now();
  const data = emptyLibrary();
  const problems: string[] = [];

  const rawScripts = isRecord(current) ? current.scripts : undefined;
  if (rawScripts === undefined) {
    // A version that simply had no scripts yet: fine.
  } else if (Array.isArray(rawScripts)) {
    for (const entry of rawScripts) {
      const { value, problem } = sanitizeScript(entry, now, makeId);
      if (problem !== null) problems.push(problem);
      if (value !== null) data.scripts.push(value);
    }
  } else {
    problems.push('Saved scripts could not be read. A copy was kept under a backup key.');
  }

  const rawPresets = isRecord(current) ? current.presets : undefined;
  if (Array.isArray(rawPresets)) {
    for (const entry of rawPresets) {
      const { value, problem } = sanitizePreset(entry, makeId);
      if (problem !== null) problems.push(problem);
      if (value !== null) data.presets.push(value);
    }
  } else if (rawPresets !== undefined) {
    problems.push('Saved presets could not be read. A copy was kept under a backup key.');
  }

  return { data, problems };
}

// ---------------------------------------------------------------------------
// Export and import
// ---------------------------------------------------------------------------

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  data: LibraryData;
}

export function buildExportFile(data: LibraryData, exportedAt: string): string {
  const file: ExportFile = { format: EXPORT_FORMAT, version: DATA_VERSION, exportedAt, data };
  return JSON.stringify(file, null, 2);
}

/** Parse an export file. Returns the normalised data or a clear error. */
export function parseExportFile(json: string, makeId?: () => string): { ok: true; data: LibraryData } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: 'That file is not valid JSON, so nothing was imported.' };
  }
  if (!isRecord(parsed)) return { ok: false, error: 'That file is not an export from this app.' };
  if (parsed.format !== EXPORT_FORMAT) return { ok: false, error: 'That file is not an export from this app.' };
  const version = typeof parsed.version === 'number' ? parsed.version : 0;
  if (version > DATA_VERSION) {
    return { ok: false, error: `That file was made by a newer version of the app (data version ${version}). Nothing was imported.` };
  }
  const { data, problems } = migrateLibraryData(parsed.data, makeId);
  if (problems.length > 0) return { ok: false, error: problems.join(' ') };
  return { ok: true, data };
}

export interface ImportConflict {
  incoming: StoredScript;
  existing: StoredScript;
}

export interface ImportPresetConflict {
  incoming: StoredPreset;
  existing: StoredPreset;
}

/** What an import file would do, decided before anything is written. */
export interface ImportAnalysis {
  incoming: LibraryData;
  /** Scripts with no id match: added as they are. */
  additions: StoredScript[];
  /** Same id and same content: skipped, nothing to do. */
  identical: StoredScript[];
  /** Same id, different content: the user decides. */
  conflicts: ImportConflict[];
  presetAdditions: StoredPreset[];
  presetIdentical: StoredPreset[];
  presetConflicts: ImportPresetConflict[];
  /** Preset names matching a built-in: never imported, they live in code. */
  builtInSkipped: string[];
}

export type ConflictResolution = 'keep-both' | 'replace' | 'skip';

export interface ImportResolutions {
  /** Keyed by incoming script id. A conflict with no decision defaults to skip. */
  scripts: Record<string, ConflictResolution>;
  /** Keyed by incoming preset name (lower-cased). Defaults to skip. */
  presets: Record<string, ConflictResolution>;
}

export interface ImportReport {
  added: number;
  replaced: number;
  keptAsCopies: number;
  skippedIdentical: number;
  skipped: number;
  presetNotes: string[];
}

/** Key-order-insensitive comparison, so equal settings never read as a conflict. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function sameContent(a: StoredScript, b: StoredScript): boolean {
  return (
    a.name === b.name &&
    a.text === b.text &&
    stableStringify(a.settings) === stableStringify(b.settings) &&
    stableStringify(a.lastPosition) === stableStringify(b.lastPosition)
  );
}

/** Work out what an import would change. Pure: nothing is written here. */
export function analyseImport(existing: LibraryData, incoming: LibraryData): ImportAnalysis {
  const analysis: ImportAnalysis = {
    incoming,
    additions: [],
    identical: [],
    conflicts: [],
    presetAdditions: [],
    presetIdentical: [],
    presetConflicts: [],
    builtInSkipped: [],
  };

  for (const script of incoming.scripts) {
    const match = existing.scripts.find((candidate) => candidate.id === script.id);
    if (match === undefined) {
      analysis.additions.push(script);
    } else if (sameContent(match, script)) {
      analysis.identical.push(script);
    } else {
      analysis.conflicts.push({ incoming: script, existing: match });
    }
  }

  for (const preset of incoming.presets) {
    const lower = preset.name.toLowerCase();
    if (BUILT_IN_PRESET_NAMES.some((name) => name.toLowerCase() === lower)) {
      // Built-ins are part of the app; an import never touches them.
      analysis.builtInSkipped.push(preset.name);
      continue;
    }
    const match = existing.presets.find((candidate) => candidate.name.toLowerCase() === lower);
    if (match === undefined) {
      analysis.presetAdditions.push(preset);
    } else if (stableStringify(match.settings) === stableStringify(preset.settings)) {
      analysis.presetIdentical.push(preset);
    } else {
      analysis.presetConflicts.push({ incoming: preset, existing: match });
    }
  }

  return analysis;
}

/**
 * Apply an import with the user's decisions. Nothing is overwritten unless
 * the resolution says so; anything left undecided is skipped, never guessed.
 */
export function applyImport(
  existing: LibraryData,
  analysis: ImportAnalysis,
  resolutions: ImportResolutions,
  now: number,
  makeId: () => string,
): { data: LibraryData; report: ImportReport } {
  const scripts = existing.scripts.map((script) => ({ ...script }));
  const presets = existing.presets.map((preset) => ({ ...preset }));
  const takenScriptIds = new Set(scripts.map((script) => script.id));
  const takenPresetIds = new Set(presets.map((preset) => preset.id));
  const report: ImportReport = {
    added: 0,
    replaced: 0,
    keptAsCopies: 0,
    skippedIdentical: analysis.identical.length,
    skipped: 0,
    presetNotes: [],
  };

  /** Never place two scripts or presets under the same id. */
  const uniqueScriptId = (desired: string): string => {
    let id = desired;
    let guard = 0;
    while (takenScriptIds.has(id) && guard < 100) {
      id = makeId();
      guard += 1;
    }
    takenScriptIds.add(id);
    return id;
  };
  const uniquePresetId = (desired: string): string => {
    let id = desired;
    let guard = 0;
    while (takenPresetIds.has(id) && guard < 100) {
      id = makeId();
      guard += 1;
    }
    takenPresetIds.add(id);
    return id;
  };

  for (const script of analysis.additions) {
    scripts.push({ ...script, id: uniqueScriptId(script.id) });
    report.added += 1;
  }

  for (const conflict of analysis.conflicts) {
    const resolution = resolutions.scripts[conflict.incoming.id] ?? 'skip';
    const index = scripts.findIndex((candidate) => candidate.id === conflict.existing.id);
    if (index === -1) {
      // Should not happen; treat as a plain addition rather than lose it.
      scripts.push({ ...conflict.incoming, id: uniqueScriptId(conflict.incoming.id) });
      report.added += 1;
      continue;
    }
    if (resolution === 'replace') {
      scripts[index] = { ...conflict.incoming, id: conflict.existing.id, createdAt: conflict.existing.createdAt, updatedAt: now };
      report.replaced += 1;
    } else if (resolution === 'keep-both') {
      const copyId = uniqueScriptId(makeId());
      scripts.push({ ...conflict.incoming, id: copyId, name: `${conflict.incoming.name} (imported)`, createdAt: now, updatedAt: now });
      report.keptAsCopies += 1;
    } else {
      report.skipped += 1;
    }
  }

  for (const preset of analysis.presetAdditions) {
    presets.push({ ...preset, id: uniquePresetId(preset.id) });
  }
  for (const conflict of analysis.presetConflicts) {
    const resolution = resolutions.presets[conflict.incoming.name.toLowerCase()] ?? 'skip';
    const index = presets.findIndex((candidate) => candidate.name.toLowerCase() === conflict.existing.name.toLowerCase());
    if (index === -1) {
      presets.push({ ...conflict.incoming, id: uniquePresetId(conflict.incoming.id) });
      continue;
    }
    if (resolution === 'replace') {
      presets[index] = { ...conflict.incoming, id: conflict.existing.id };
      report.replaced += 1;
    } else if (resolution === 'keep-both') {
      presets.push({ ...conflict.incoming, id: uniquePresetId(makeId()), name: `${conflict.incoming.name} (imported)` });
      report.keptAsCopies += 1;
    } else {
      report.skipped += 1;
    }
  }

  for (const name of analysis.builtInSkipped) {
    report.presetNotes.push(`Preset "${name}" matches a built-in preset and was not imported.`);
  }
  if (analysis.presetIdentical.length > 0) {
    report.presetNotes.push(`${analysis.presetIdentical.length} preset(s) were already identical and were skipped.`);
  }

  return { data: { version: DATA_VERSION, scripts, presets }, report };
}

/** One-line summary of an import plan, for the confirmation dialog. */
export function describeImportPlan(analysis: ImportAnalysis): string {
  const parts: string[] = [];
  if (analysis.additions.length > 0) parts.push(`${analysis.additions.length} new`);
  if (analysis.conflicts.length > 0) parts.push(`${analysis.conflicts.length} with a different version on this device`);
  if (analysis.identical.length > 0) parts.push(`${analysis.identical.length} identical (skipped)`);
  if (analysis.presetAdditions.length > 0) parts.push(`${analysis.presetAdditions.length} new preset(s)`);
  if (analysis.presetConflicts.length > 0) parts.push(`${analysis.presetConflicts.length} preset conflict(s)`);
  if (parts.length === 0) return 'Nothing in this file needs to be imported.';
  return `This file has: ${parts.join(', ')}.`;
}