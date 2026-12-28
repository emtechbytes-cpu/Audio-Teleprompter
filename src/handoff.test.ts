import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './engine';
import { HANDOFF_KEY, SCRIPT, readHandoff, takeHandoff } from './handoff';
import { LibraryStore, createMemoryStore } from './libraryStore';
import type { TinyStore } from './takeLog';

const first = { id: 'viralscript:1:0', name: 'Clip apps', text: 'One.\n\nTwo.' };

let clock: number;
let library: LibraryStore;
let memory: TinyStore;

beforeEach(() => {
  clock = 1;
  let ids = 0;
  library = new LibraryStore({
    storage: createMemoryStore(),
    now: () => clock++,
    makeId: () => `own-${++ids}`,
    setTimer: () => 0,
    clearTimer: () => undefined,
  });
  const kept = new Map<string, string>();
  memory = {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
});

describe('readHandoff', () => {
  it('takes a script and nothing else', () => {
    expect(readHandoff({ type: SCRIPT, ...first })).toEqual(first);
    expect(readHandoff({ ...first, type: 'other' })).toBeNull();
    expect(readHandoff({ type: SCRIPT, ...first, text: '  ' })).toBeNull();
    expect(readHandoff({ type: SCRIPT, ...first, id: 7 })).toBeNull();
    expect(readHandoff('hello')).toBeNull();
    expect(readHandoff(null)).toBeNull();
  });
});

describe('takeHandoff', () => {
  it('stores a new script with the settings used last', () => {
    const own = library.createScript('Mine', 'Hi.');
    library.updateScript(own.id, { settings: { ...DEFAULT_SETTINGS, voiceId: 'kokoro:x', speed: 1.2 } });
    const got = takeHandoff(first, library, memory);
    expect(got).toMatchObject(first);
    expect(got.settings).toMatchObject({ voiceId: 'kokoro:x', speed: 1.2 });
  });

  it('starts with the defaults in an empty library', () => {
    expect(takeHandoff(first, library, memory).settings).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps edits, name and place when the same text arrives again', () => {
    takeHandoff(first, library, memory);
    library.updateScript(first.id, {
      text: 'One, changed.',
      lastPosition: { chapter: 0, paragraph: 0, sentence: 0 },
    });
    library.renameScript(first.id, 'My name');
    const again = takeHandoff(first, library, memory);
    expect(again.text).toBe('One, changed.');
    expect(again.name).toBe('My name');
    expect(again.lastPosition).not.toBeNull();
    expect(library.listScripts()).toHaveLength(1);
  });

  it('replaces the text but not the settings when a new text arrives', () => {
    takeHandoff(first, library, memory);
    library.updateScript(first.id, { settings: { ...DEFAULT_SETTINGS, speed: 1.4 } });
    const next = takeHandoff({ ...first, text: 'Three.' }, library, memory);
    expect(next.text).toBe('Three.');
    expect(next.settings.speed).toBe(1.4);
    expect(library.listScripts()).toHaveLength(1);
  });

  it('keeps a copy of an edited script before replacing it', () => {
    takeHandoff(first, library, memory);
    library.updateScript(first.id, { text: 'My own words.' });
    takeHandoff({ ...first, text: 'Three.' }, library, memory);
    expect(library.listScripts().map((s) => [s.name, s.text])).toEqual([
      ['Clip apps', 'Three.'],
      ['Clip apps (edited here)', 'My own words.'],
    ]);
  });

  it('brings back a script that was deleted here', () => {
    takeHandoff(first, library, memory);
    library.deleteScript(first.id);
    expect(takeHandoff(first, library, memory).text).toBe(first.text);
    expect(library.listScripts()).toHaveLength(1);
  });

  it('survives unreadable memory', () => {
    memory.setItem(HANDOFF_KEY, '{broken');
    expect(takeHandoff(first, library, memory).text).toBe(first.text);
  });
});
