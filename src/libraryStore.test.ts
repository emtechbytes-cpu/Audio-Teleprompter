import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS } from './engine';
import { AUTOSAVE_DELAY_MS, classifyStorageError, LibraryStore, UNDO_WINDOW_MS, createMemoryStore } from './libraryStore';
import type { KeyValueStore } from './libraryStore';

interface TimerHarness {
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  run: () => void;
  pendingCount: () => number;
  delays: () => number[];
}

function createTimers(): TimerHarness {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  return {
    setTimer: (fn, ms) => {
      const handle = next;
      next += 1;
      pending.set(handle, { fn, ms });
      return handle;
    },
    clearTimer: (handle) => {
      pending.delete(handle as number);
    },
    run: () => {
      const due = [...pending.entries()];
      pending.clear();
      for (const [, entry] of due) entry.fn();
    },
    pendingCount: () => pending.size,
    delays: () => [...pending.values()].map((entry) => entry.ms),
  };
}

interface TestStorage extends KeyValueStore {
  failWith?: unknown;
  writes: number;
  snapshot(): Record<string, string>;
}

function createStorage(initial?: Record<string, string>): TestStorage {
  const base = createMemoryStore(initial);
  const harness: TestStorage = {
    get: base.get,
    set: base.set,
    remove: base.remove,
    failWith: undefined,
    writes: 0,
    snapshot: () => base.readAll(),
  };
  harness.set = (key, value) => {
    if (harness.failWith !== undefined) throw harness.failWith;
    harness.writes += 1;
    base.set(key, value);
  };
  return harness;
}

function makeStore(overrides: Partial<ConstructorParameters<typeof LibraryStore>[0]> & { storage: KeyValueStore }) {
  const timers = createTimers();
  let now = 1_000;
  let ids = 0;
  const store = new LibraryStore({
    now: () => (now += 1),
    makeId: () => `id-${(ids += 1)}`,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    ...overrides,
  });
  return { store, timers };
}

describe('LibraryStore loading and migration', () => {
  it('starts empty when nothing is stored', () => {
    const { store } = makeStore({ storage: createStorage() });
    expect(store.load()).toBeNull();
    expect(store.snapshot().scripts).toHaveLength(0);
    expect(store.getLoadProblem()).toBeNull();
  });

  it('keeps a backup when the stored data is corrupt and starts empty', () => {
    const storage = createStorage({ 'audio-teleprompter.library': '{corrupt json!' });
    const { store } = makeStore({ storage });
    const problem = store.load();
    expect(problem).toMatch(/could not be read/i);
    expect(store.snapshot().scripts).toHaveLength(0);
    expect(storage.snapshot()['audio-teleprompter.library:unreadable']).toBe('{corrupt json!');
  });

  it('refuses data from a newer version and keeps the backup', () => {
    const future = JSON.stringify({ version: 99, scripts: [{ id: 'a', text: 'Future.' }] });
    const storage = createStorage({ 'audio-teleprompter.library': future });
    const { store } = makeStore({ storage });
    const problem = store.load();
    expect(problem).toMatch(/newer version/i);
    expect(storage.snapshot()['audio-teleprompter.library:unreadable']).toBe(future);
  });

  it('survives a store that throws on read', () => {
    const storage = createStorage();
    storage.get = () => {
      throw new Error('SecurityError');
    };
    const { store } = makeStore({ storage });
    expect(store.load()).toBeNull();
    expect(store.snapshot().scripts).toHaveLength(0);
  });
});

describe('LibraryStore saving', () => {
  it('writes on flush and reads back after a reload', () => {
    const storage = createStorage();
    const first = makeStore({ storage });
    first.store.load();
    const created = first.store.createScript('Intro', 'Hello world.');
    expect(storage.writes).toBe(0); // still debounced

    first.store.flush();
    expect(storage.writes).toBe(1);

    const second = makeStore({ storage });
    second.store.load();
    expect(second.store.snapshot().scripts).toHaveLength(1);
    expect(second.store.getScript(created.id)?.text).toBe('Hello world.');
  });

  it('debounces autosaves while typing', () => {
    const storage = createStorage();
    const { store, timers } = makeStore({ storage });
    store.load();
    const script = store.createScript('A', 'first');
    store.updateScript(script.id, { text: 'first typed' });

    expect(timers.delays()).toContain(AUTOSAVE_DELAY_MS);
    expect(storage.writes).toBe(0);

    timers.run();
    expect(storage.writes).toBeGreaterThan(0);
    const stored = JSON.parse(storage.snapshot()['audio-teleprompter.library'] as string);
    expect(stored.scripts[0].text).toBe('first typed');
  });

  it('flush cancels the pending debounce so nothing is written twice', () => {
    const storage = createStorage();
    const { store, timers } = makeStore({ storage });
    store.load();
    const script = store.createScript('A', 'x');
    store.updateScript(script.id, { text: 'y' });
    const writesBefore = storage.writes;
    store.flush();
    const afterFlush = storage.writes;
    timers.run();
    expect(afterFlush).toBe(writesBefore + 1);
    expect(storage.writes).toBe(afterFlush); // the cancelled timer wrote nothing
  });

  it('reports a full storage and keeps the text in memory', () => {
    const storage = createStorage();
    const problems: (string | null)[] = [];
    const { store, timers } = makeStore({ storage, onProblem: (p) => problems.push(p) });
    store.load();
    const script = store.createScript('A', 'important text');

    storage.failWith = { name: 'QuotaExceededError' };
    store.updateScript(script.id, { text: 'important text, still here' });
    timers.run();

    expect(store.getSaveProblem()).toBe('full');
    expect(problems).toContain('full');
    expect(store.getScript(script.id)?.text).toBe('important text, still here');

    // Once space frees up, the next save clears the problem.
    storage.failWith = undefined;
    store.flush();
    expect(store.getSaveProblem()).toBeNull();
    expect(problems[problems.length - 1]).toBeNull();
  });

  it('classifies storage errors', () => {
    expect(classifyStorageError({ name: 'QuotaExceededError' })).toBe('full');
    expect(classifyStorageError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe('full');
    expect(classifyStorageError({ name: 'SecurityError' })).toBe('blocked');
    expect(classifyStorageError(new Error('something else'))).toBe('blocked');
  });
});

describe('LibraryStore script operations', () => {
  it('creates, renames, duplicates and deletes', () => {
    const storage = createStorage();
    const { store } = makeStore({ storage });
    store.load();

    const created = store.createScript('  My script  ', 'text');
    expect(created.name).toBe('My script');

    store.renameScript(created.id, '  Renamed  ');
    expect(store.getScript(created.id)?.name).toBe('Renamed');

    store.renameScript(created.id, '   ');
    expect(store.getScript(created.id)?.name).toBe('Untitled script');

    const copy = store.duplicateScript(created.id);
    expect(copy?.id).not.toBe(created.id);
    expect(copy?.name).toBe('Untitled script (copy)');
    expect(store.snapshot().scripts).toHaveLength(2);

    store.deleteScript(created.id);
    expect(store.getScript(created.id)).toBeNull();
    expect(store.snapshot().scripts).toHaveLength(1);
  });

  it('undo puts a deleted script back inside the window', () => {
    const storage = createStorage();
    const { store, timers } = makeStore({ storage });
    store.load();
    const script = store.createScript('A', 'text');

    store.deleteScript(script.id);
    expect(store.getUndoable()?.id).toBe(script.id);

    const restored = store.undoDelete();
    expect(restored?.id).toBe(script.id);
    expect(store.getScript(script.id)?.text).toBe('text');
    expect(store.getUndoable()).toBeNull();
    // The undo-window timer is gone; the only pending timer is the autosave.
    expect(timers.delays()).not.toContain(UNDO_WINDOW_MS);
  });

  it('the undo option expires after the window', () => {
    const { store, timers } = makeStore({ storage: createStorage() });
    store.load();
    const script = store.createScript('A', 'text');
    store.deleteScript(script.id);
    expect(store.getUndoable()).not.toBeNull();

    timers.run(); // fires the undo-window timer
    expect(store.getUndoable()).toBeNull();
    expect(store.getScript(script.id)).toBeNull();
  });

  it('remembers settings and last position', () => {
    const storage = createStorage();
    const first = makeStore({ storage });
    first.store.load();
    const script = first.store.createScript('A', 'text');
    first.store.updateScript(script.id, {
      settings: { ...DEFAULT_SETTINGS, mode: 'shadow', sentencePlays: 3 },
      lastPosition: { chapter: 1, paragraph: 2, sentence: 0 },
    });
    first.store.flush();

    const second = makeStore({ storage });
    second.store.load();
    const reloaded = second.store.getScript(script.id);
    expect(reloaded?.settings.mode).toBe('shadow');
    expect(reloaded?.settings.sentencePlays).toBe(3);
    expect(reloaded?.lastPosition).toEqual({ chapter: 1, paragraph: 2, sentence: 0 });
  });
});

describe('LibraryStore presets', () => {
  it('saves, refuses duplicates and deletes custom presets', () => {
    const { store } = makeStore({ storage: createStorage() });
    store.load();

    expect(store.saveCustomPreset('', DEFAULT_SETTINGS).error).toBeDefined();
    const first = store.saveCustomPreset('Fast', { ...DEFAULT_SETTINGS, speed: 1.5 });
    expect(first.preset?.name).toBe('Fast');
    expect(store.saveCustomPreset('fast', DEFAULT_SETTINGS).error).toMatch(/already exists/i);
    expect(store.snapshot().presets).toHaveLength(1);

    store.deleteCustomPreset(first.preset?.id ?? '');
    expect(store.snapshot().presets).toHaveLength(0);
  });
});

describe('LibraryStore export and import', () => {
  it('exports a library and imports it into a fresh store without overwriting', () => {
    const storage = createStorage();
    const source = makeStore({ storage });
    source.store.load();
    source.store.createScript('A', 'First.');
    source.store.createScript('B', 'Second.');
    const exported = source.store.exportText();

    const targetStorage = createStorage();
    const target = makeStore({ storage: targetStorage });
    target.store.load();
    const existingA = target.store.createScript('A', 'Something else entirely.');

    const analysis = target.store.analyseImport(exported);
    expect(analysis.ok).toBe(true);
    if (!analysis.ok) return;
    // 'A' exists on both sides with different text: a conflict, not a rewrite.
    expect(analysis.analysis.conflicts.map((c) => c.incoming.name)).toEqual(['A']);
    expect(analysis.analysis.additions.map((s) => s.name)).toEqual(['B']);

    const report = target.store.applyImport(analysis.analysis, { scripts: { [analysis.analysis.conflicts[0].incoming.id]: 'keep-both' }, presets: {} });
    expect(report.keptAsCopies).toBe(1);
    expect(report.added).toBe(1);
    expect(target.store.snapshot().scripts).toHaveLength(3);
    expect(target.store.getScript(existingA.id)?.text).toBe('Something else entirely.');
    // The import saved immediately.
    expect(targetStorage.writes).toBeGreaterThan(0);
  });

  it('refuses a file that is not an export', () => {
    const { store } = makeStore({ storage: createStorage() });
    store.load();
    const result = store.analyseImport('{"hello":"world"}');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/not an export/i);
  });
});