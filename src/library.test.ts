import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS } from './engine';
import {
  analyseImport,
  applyImport,
  buildExportFile,
  DATA_VERSION,
  describeImportPlan,
  emptyLibrary,
  EXPORT_FORMAT,
  migrateLibraryData,
  parseExportFile,
  sanitizeSettings,
  scriptTitle,
} from './library';
import type { ImportResolutions, LibraryData, StoredScript } from './library';

function script(id: string, overrides: Partial<StoredScript> = {}): StoredScript {
  return {
    id,
    name: `Script ${id}`,
    text: `Text of ${id}.`,
    settings: { ...DEFAULT_SETTINGS },
    lastPosition: null,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function library(scripts: StoredScript[], presets: LibraryData['presets'] = []): LibraryData {
  return { version: DATA_VERSION, scripts, presets };
}

describe('sanitizeSettings', () => {
  it('keeps the defaults when the input is not an object', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('junk')).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
  });

  it('fills missing fields from the defaults', () => {
    const result = sanitizeSettings({ mode: 'shadow', speed: 1.25 });
    expect(result.mode).toBe('shadow');
    expect(result.speed).toBe(1.25);
    expect(result.unit).toBe(DEFAULT_SETTINGS.unit);
    expect(result.gapType).toBe(DEFAULT_SETTINGS.gapType);
  });

  it('clamps numbers into the SPEC ranges', () => {
    const result = sanitizeSettings({
      longestPhrase: 999,
      gapMultiplier: -3,
      silenceTimeout: 500,
      countdown: -1,
    });
    expect(result.longestPhrase).toBe(20);
    expect(result.gapMultiplier).toBe(0.5);
    expect(result.silenceTimeout).toBe(60);
    expect(result.countdown).toBe(0);
  });

  it('rounds whole-number settings', () => {
    const result = sanitizeSettings({ longestPhrase: 10.6, sentencePlays: 2.4, countdown: 3.5 });
    expect(result.longestPhrase).toBe(11);
    expect(result.sentencePlays).toBe(2);
    expect(result.countdown).toBe(4);
  });

  it('drops invalid enum values and unknown fields', () => {
    const result = sanitizeSettings({ mode: 'loud', unit: 'clause', somethingElse: true, gapType: 'follow' });
    expect(result.mode).toBe(DEFAULT_SETTINGS.mode);
    expect(result.unit).toBe(DEFAULT_SETTINGS.unit);
    expect(result.gapType).toBe('follow');
    expect('somethingElse' in result).toBe(false);
  });

  it('keeps a voiceId and drops an empty one', () => {
    expect(sanitizeSettings({ voiceId: 'voice-1' }).voiceId).toBe('voice-1');
    expect(sanitizeSettings({ voiceId: '' }).voiceId).toBeUndefined();
    expect(sanitizeSettings({ voiceId: 42 }).voiceId).toBeUndefined();
  });
});

describe('migrateLibraryData', () => {
  it('returns an empty library when there is nothing stored', () => {
    const { data, problems } = migrateLibraryData(null);
    expect(problems).toEqual([]);
    expect(data).toEqual(emptyLibrary());
  });

  it('reads current-version data and normalises it', () => {
    const raw = {
      version: DATA_VERSION,
      scripts: [
        { id: 'a', name: 'A', text: 'Hello.', settings: { mode: 'shadow' }, lastPosition: { chapter: 0, paragraph: 1, sentence: 2 }, createdAt: 5, updatedAt: 6 },
        { id: 'b', name: '  ', text: 'World.', settings: {}, lastPosition: null },
      ],
      presets: [{ id: 'p1', name: 'Mine', settings: { speed: 0.75 } }],
    };
    const { data, problems } = migrateLibraryData(raw);
    expect(problems).toEqual([]);
    expect(data.scripts).toHaveLength(2);
    expect(data.scripts[0].settings.mode).toBe('shadow');
    expect(data.scripts[0].lastPosition).toEqual({ chapter: 0, paragraph: 1, sentence: 2 });
    expect(data.scripts[1].name).toBe('Untitled script');
    expect(data.scripts[1].settings).toEqual(DEFAULT_SETTINGS);
    expect(data.presets).toEqual([{ id: 'p1', name: 'Mine', settings: expect.objectContaining({ speed: 0.75 }) }]);
  });

  it('migrates data with no version number through the chain', () => {
    const raw = { scripts: [{ id: 'a', text: 'Old shape.', settings: { speed: 1.1 } }] };
    const { data, problems } = migrateLibraryData(raw);
    expect(problems).toEqual([]);
    expect(data.version).toBe(DATA_VERSION);
    expect(data.scripts[0].text).toBe('Old shape.');
    expect(data.scripts[0].settings.speed).toBe(1.1);
  });

  it('refuses data from a newer version without changing it', () => {
    const raw = { version: DATA_VERSION + 5, scripts: [{ id: 'a', text: 'From the future.' }] };
    const { data, problems } = migrateLibraryData(raw);
    expect(data.scripts).toHaveLength(0);
    expect(problems.length).toBe(1);
    expect(problems[0]).toMatch(/newer version/i);
  });

  it('reports unreadable data and keeps it recoverable', () => {
    const { data, problems } = migrateLibraryData(['not', 'an', 'object']);
    expect(data.scripts).toHaveLength(0);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0]).toMatch(/could not be read/i);
  });

  it('skips scripts with no text but keeps the rest', () => {
    const raw = {
      version: DATA_VERSION,
      scripts: [
        { id: 'good', text: 'Fine.' },
        { id: 'bad', name: 'No text here' },
        'nonsense',
      ],
    };
    const { data, problems } = migrateLibraryData(raw);
    expect(data.scripts.map((s) => s.id)).toEqual(['good']);
    expect(problems).toHaveLength(2);
  });

  it('drops an invalid last position instead of trusting it', () => {
    const raw = {
      version: DATA_VERSION,
      scripts: [{ id: 'a', text: 'x', lastPosition: { chapter: 'one', paragraph: -2, sentence: 1.5 } }],
    };
    const { data } = migrateLibraryData(raw);
    expect(data.scripts[0].lastPosition).toBeNull();
  });

  it('clamps numbers that arrive out of range in stored data', () => {
    const raw = {
      version: DATA_VERSION,
      scripts: [{ id: 'a', text: 'x', settings: { longestPhrase: 500, speed: 99, gapMultiplier: 0 } }],
    };
    const { data } = migrateLibraryData(raw);
    expect(data.scripts[0].settings.longestPhrase).toBe(20);
    expect(data.scripts[0].settings.speed).toBe(2);
    expect(data.scripts[0].settings.gapMultiplier).toBe(0.5);
  });
});

describe('export and import parsing', () => {
  it('round-trips a library through an export file', () => {
    const data = library([script('a'), script('b', { text: 'Other.' })], [{ id: 'p1', name: 'Mine', settings: { ...DEFAULT_SETTINGS, speed: 1.5 } }]);
    const json = buildExportFile(data, '2026-12-22T00:00:00.000Z');
    const parsed = parseExportFile(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.scripts).toHaveLength(2);
      expect(parsed.data.presets).toHaveLength(1);
      expect(parsed.data.presets[0].settings.speed).toBe(1.5);
    }
  });

  it('rejects files that are not exports of this app', () => {
    expect(parseExportFile('not json').ok).toBe(false);
    expect(parseExportFile('{"format":"something-else","version":1}').ok).toBe(false);
    expect(parseExportFile('{"format":"' + EXPORT_FORMAT + '","version":99}').ok).toBe(false);
  });

  it('names the problem when the file comes from a newer version', () => {
    const result = parseExportFile('{"format":"' + EXPORT_FORMAT + '","version":77,"data":{"version":77,"scripts":[]}}');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/newer version/i);
  });
});

describe('analyseImport', () => {
  it('separates additions, identical scripts and conflicts', () => {
    const existing = library([
      script('same', { text: 'Same text.' }),
      script('changed', { text: 'Old text.' }),
    ]);
    const incoming = library([
      script('same', { text: 'Same text.' }),
      script('changed', { text: 'New text.' }),
      script('brand-new', { text: 'Fresh.' }),
    ]);
    const analysis = analyseImport(existing, incoming);
    expect(analysis.additions.map((s) => s.id)).toEqual(['brand-new']);
    expect(analysis.identical.map((s) => s.id)).toEqual(['same']);
    expect(analysis.conflicts.map((c) => c.incoming.id)).toEqual(['changed']);
    expect(analysis.conflicts[0].existing.text).toBe('Old text.');
  });

  it('treats settings with the same content in a different key order as identical', () => {
    const existing = library([script('a', { settings: { ...DEFAULT_SETTINGS, speed: 1.25 } })]);
    const reordered = { ...DEFAULT_SETTINGS, speed: 1.25 };
    const shuffled = Object.fromEntries(Object.entries(reordered).reverse());
    const incoming = library([script('a', { settings: shuffled as unknown as typeof DEFAULT_SETTINGS })]);
    const analysis = analyseImport(existing, incoming);
    expect(analysis.identical).toHaveLength(1);
    expect(analysis.conflicts).toHaveLength(0);
  });

  it('never imports presets that match a built-in name', () => {
    const existing = library([]);
    const incoming = library([], [
      { id: 'x1', name: 'Follow my voice', settings: { ...DEFAULT_SETTINGS } },
      { id: 'x2', name: 'My own', settings: { ...DEFAULT_SETTINGS, speed: 0.9 } },
    ]);
    const analysis = analyseImport(existing, incoming);
    expect(analysis.builtInSkipped).toEqual(['Follow my voice']);
    expect(analysis.presetAdditions.map((p) => p.name)).toEqual(['My own']);
  });

  it('finds preset conflicts by name and identical presets', () => {
    const existing = library([], [{ id: 'p1', name: 'Mine', settings: { ...DEFAULT_SETTINGS, speed: 1 } }]);
    const incoming = library([], [
      { id: 'p1', name: 'Mine', settings: { ...DEFAULT_SETTINGS, speed: 1 } },
      { id: 'p2', name: 'mine', settings: { ...DEFAULT_SETTINGS, speed: 1.4 } },
    ]);
    const analysis = analyseImport(existing, incoming);
    expect(analysis.presetIdentical).toHaveLength(1);
    expect(analysis.presetConflicts).toHaveLength(1);
    expect(analysis.presetConflicts[0].incoming.settings.speed).toBe(1.4);
  });

  it('summarises the plan in plain words', () => {
    const existing = library([script('a', { text: 'Old.' })]);
    const incoming = library([script('a', { text: 'New.' }), script('b')]);
    const plan = describeImportPlan(analyseImport(existing, incoming));
    expect(plan).toMatch(/1 new/);
    expect(plan).toMatch(/different version/);
  });
});

describe('applyImport', () => {
  const noResolutions: ImportResolutions = { scripts: {}, presets: {} };

  it('adds new scripts and leaves existing ones untouched', () => {
    const existing = library([script('keep', { text: 'Original.' })]);
    const incoming = library([script('keep', { text: 'Original.' }), script('new-one', { text: 'Added.' })]);
    const analysis = analyseImport(existing, incoming);
    const { data, report } = applyImport(existing, analysis, noResolutions, 5000, () => 'generated-id');
    expect(report.added).toBe(1);
    expect(report.skippedIdentical).toBe(1);
    expect(data.scripts).toHaveLength(2);
    expect(data.scripts.find((s) => s.id === 'keep')?.text).toBe('Original.');
    expect(data.scripts.find((s) => s.id === 'new-one')?.text).toBe('Added.');
  });

  it('skips conflicts by default, so nothing is overwritten without a decision', () => {
    const existing = library([script('a', { text: 'Mine.' })]);
    const incoming = library([script('a', { text: 'Theirs.' })]);
    const analysis = analyseImport(existing, incoming);
    const { data, report } = applyImport(existing, analysis, noResolutions, 5000, () => 'gen');
    expect(data.scripts[0].text).toBe('Mine.');
    expect(report.skipped).toBe(1);
  });

  it('replaces a conflict when the user says replace', () => {
    const existing = library([script('a', { text: 'Mine.', createdAt: 100 })]);
    const incoming = library([script('a', { text: 'Theirs.', updatedAt: 9999 })]);
    const analysis = analyseImport(existing, incoming);
    const resolutions: ImportResolutions = { scripts: { a: 'replace' }, presets: {} };
    const { data, report } = applyImport(existing, analysis, resolutions, 5000, () => 'gen');
    expect(data.scripts).toHaveLength(1);
    expect(data.scripts[0].text).toBe('Theirs.');
    expect(data.scripts[0].id).toBe('a');
    expect(data.scripts[0].createdAt).toBe(100);
    expect(data.scripts[0].updatedAt).toBe(5000);
    expect(report.replaced).toBe(1);
  });

  it('keeps both when the user says keep-both', () => {
    const existing = library([script('a', { text: 'Mine.', name: 'Shared' })]);
    const incoming = library([script('a', { text: 'Theirs.', name: 'Shared' })]);
    const analysis = analyseImport(existing, incoming);
    const resolutions: ImportResolutions = { scripts: { a: 'keep-both' }, presets: {} };
    let nextId = 0;
    const { data, report } = applyImport(existing, analysis, resolutions, 5000, () => `gen-${(nextId += 1)}`);
    expect(data.scripts).toHaveLength(2);
    expect(data.scripts.map((s) => s.text).sort()).toEqual(['Mine.', 'Theirs.']);
    const copy = data.scripts.find((s) => s.id === 'gen-1');
    expect(copy?.name).toBe('Shared (imported)');
    expect(report.keptAsCopies).toBe(1);
  });

  it('applies preset resolutions the same way', () => {
    const existing = library([], [{ id: 'p1', name: 'Mine', settings: { ...DEFAULT_SETTINGS, speed: 1 } }]);
    const incoming = library([], [{ id: 'p2', name: 'Mine', settings: { ...DEFAULT_SETTINGS, speed: 1.8 } }]);
    const analysis = analyseImport(existing, incoming);

    const replace = applyImport(existing, analysis, { scripts: {}, presets: { mine: 'replace' } }, 5000, () => 'gen');
    expect(replace.data.presets).toHaveLength(1);
    expect(replace.data.presets[0].settings.speed).toBe(1.8);

    const keepBoth = applyImport(existing, analysis, { scripts: {}, presets: { mine: 'keep-both' } }, 5000, () => 'gen');
    expect(keepBoth.data.presets).toHaveLength(2);
    expect(keepBoth.data.presets[1].name).toBe('Mine (imported)');

    const skip = applyImport(existing, analysis, noResolutions, 5000, () => 'gen');
    expect(skip.data.presets).toHaveLength(1);
    expect(skip.data.presets[0].settings.speed).toBe(1);
  });

  it('never touches the incoming data objects it was given', () => {
    const existing = library([script('a', { text: 'Mine.' })]);
    const incoming = library([script('a', { text: 'Theirs.' })]);
    const analysis = analyseImport(existing, incoming);
    const before = JSON.stringify(incoming);
    applyImport(existing, analysis, { scripts: { a: 'replace' }, presets: {} }, 5000, () => 'gen');
    expect(JSON.stringify(incoming)).toBe(before);
  });
});

describe('scriptTitle', () => {
  it('names a script that was never named by its first words', () => {
    expect(scriptTitle({ name: 'Launch video', text: 'Hello.' })).toBe('Launch video');
    expect(scriptTitle({ name: 'Untitled script', text: '\n# Three tips\nHello.' })).toBe('Three tips');
    expect(scriptTitle({ name: 'Untitled script', text: ' \n' })).toBe('Untitled script');
    expect(scriptTitle({ name: 'Untitled script', text: 'word '.repeat(40) }).length).toBeLessThanOrEqual(61);
  });
});
