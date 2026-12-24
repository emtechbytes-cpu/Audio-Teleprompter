import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from './engine';
import type { EngineSnapshot, Listener, ListenerHandlers } from './engine';
import { parseScript } from './parser';
import { buildLines, lineIndexAt, wordsBeforeItem } from './lines';
import { MODES, modeOf, modePatch } from './modes';
import { WordTracker, heardTokens, tokenise } from './wordTracker';
import { voiceCommandIn, withVoiceCommands } from './voiceCommands';
import { SessionStats } from './sessionStats';
import { DEFAULT_PREFERENCES, readPreferences, writePreferences } from './preferences';
import { sanitizeSettings } from './library';

const at = (over: object) => ({
  chapter: 0,
  chapterPlay: 1,
  paragraph: 0,
  paragraphPlay: 1,
  sentence: 0,
  sentencePlay: 1,
  item: 0,
  ...over,
});

describe('modes', () => {
  it('every mode patch is recognised as that mode, from any other mode', () => {
    for (const from of MODES) {
      const start = { ...DEFAULT_SETTINGS, ...modePatch(from.id, DEFAULT_SETTINGS) };
      for (const to of MODES) {
        expect(modeOf({ ...start, ...modePatch(to.id, start) })).toBe(to.id);
      }
    }
  });

  it('never resets speed, voice, pauses or repeats', () => {
    const mine = { ...DEFAULT_SETTINGS, speed: 1.4, voiceId: 'v', paragraphPause: 9, sentencePlays: 3 };
    for (const mode of MODES) expect({ ...mine, ...modePatch(mode.id, mine) }).toMatchObject({
      speed: 1.4,
      voiceId: 'v',
      paragraphPause: 9,
      sentencePlays: 3,
    });
  });

  it('keeps the microphone on when going from Follow my voice to Cue me', () => {
    const follow = { ...DEFAULT_SETTINGS, gapType: 'follow' as const };
    expect({ ...follow, ...modePatch('cue', follow) }).toMatchObject({ gapType: 'follow', cueWords: 3 });
  });

  it('the cue length survives saving and is kept in range', () => {
    expect(sanitizeSettings({ cueWords: 4 }).cueWords).toBe(4);
    expect(sanitizeSettings({ cueWords: 99 }).cueWords).toBe(8);
    expect(sanitizeSettings({}).cueWords).toBe(0);
  });
});

describe('lines', () => {
  const chapters = parseScript(
    '# A\nHi there [wave]. Today I tested three tools, and one of them surprised me.\n\n[hold up phone]\nLook at this.',
  );

  it('splits by phrase, sentence and paragraph, with directions kept apart', () => {
    const phrase = buildLines(chapters, DEFAULT_SETTINGS);
    expect(phrase.map((l) => l.text)).toEqual([
      'Hi there.',
      'Today I tested three tools,',
      'and one of them surprised me.',
      'Look at this.',
    ]);
    expect(phrase[0].directions).toEqual(['wave']);
    expect(phrase[3].directions).toEqual(['hold up phone']);
    expect(buildLines(chapters, { ...DEFAULT_SETTINGS, unit: 'sentence' })).toHaveLength(3);
    expect(buildLines(chapters, { ...DEFAULT_SETTINGS, unit: 'paragraph' })).toHaveLength(2);
    expect(buildLines(chapters, { ...DEFAULT_SETTINGS, mode: 'shadow' })).toHaveLength(3);
  });

  it('finds the current line and the words spoken before the current item', () => {
    const lines = buildLines(chapters, DEFAULT_SETTINGS);
    expect(lineIndexAt(lines, at({ sentence: 1, item: 1 }), DEFAULT_SETTINGS)).toBe(2);
    expect(lineIndexAt(lines, null, DEFAULT_SETTINGS)).toBe(-1);
    const paragraph = { ...DEFAULT_SETTINGS, unit: 'paragraph' as const };
    expect(wordsBeforeItem(chapters, paragraph, at({ sentence: 1 }))).toBe(2);
    expect(wordsBeforeItem(chapters, DEFAULT_SETTINGS, at({ sentence: 1, item: 1 }))).toBe(0);
  });
});

describe('word tracker', () => {
  it('follows the positions the voice reports', () => {
    const t = new WordTracker();
    expect(t.current(0)).toBeNull();
    t.start('Today I tested three tools,', 1, 0);
    t.report(0);
    expect(t.current(10)).toBe(0);
    t.report(6);
    expect(t.current(200)).toBe(1);
    t.report(8);
    expect(t.current(300)).toBe(2);
    t.end();
    expect(t.current(400)).toBeNull();
  });

  it('estimates when the voice reports nothing, and never runs past the end', () => {
    const t = new WordTracker();
    t.start('one two three four', 1, 0);
    expect(t.current(0)).toBe(0);
    expect(t.current(400)).toBeGreaterThan(0);
    expect(t.current(60000)).toBe(3);
  });

  it('marks heard words, including repeats and numbers', () => {
    const line = 'The phone has 3 cameras and the best screen.';
    const tokens = tokenise(line);
    const heard = heardTokens(line, tokens, ['the', 'phone', 'has', 'three', 'cameras', 'and', 'the']);
    expect(heard).toEqual([true, true, true, true, true, true, true, false, false]);
    expect(heardTokens(line, tokens, [])).toEqual(tokens.map(() => false));
  });
});

describe('voice commands', () => {
  it('needs the whole utterance to be the command', () => {
    expect(voiceCommandIn(['Repeat', 'that.'], 'Hello there.')).toBe('repeat');
    expect(voiceCommandIn(['go', 'back'], 'Hello there.')).toBe('back');
    expect(voiceCommandIn(['Skip', 'this', 'line'], 'Hello there.')).toBe('next');
    expect(voiceCommandIn(['please', 'go', 'back', 'home'], 'Hello there.')).toBeNull();
    expect(voiceCommandIn([], 'Hello there.')).toBeNull();
  });

  it('is never a command when the line itself contains those words', () => {
    expect(voiceCommandIn(['go', 'back'], 'Then go back to the menu.')).toBeNull();
    expect(voiceCommandIn(['pause'], 'Press pause.')).toBeNull();
  });

  it('acts on a command without counting it as an attempt, and passes the rest on', () => {
    let handlers!: ListenerHandlers;
    const inner: Listener = { listen: (_t, h) => ((handlers = h), { stop: () => undefined }) };
    const onCommand = vi.fn();
    const onWords = vi.fn();
    let enabled = true;
    withVoiceCommands(inner, { enabled: () => enabled, onCommand }).listen('Hello there friend.', {
      onSpeechStart: vi.fn(),
      onSpeechEnd: vi.fn(),
      onLevel: vi.fn(),
      onDeviceLost: vi.fn(),
      onError: vi.fn(),
      onWords,
    });
    handlers.onWords(['hello']);
    // Reports are cumulative: only the new words are the command.
    handlers.onWords(['hello', 'say', 'that', 'again']);
    expect(onCommand).toHaveBeenCalledExactlyOnceWith('repeat');
    expect(onWords).toHaveBeenCalledTimes(1);
    enabled = false;
    handlers.onWords(['hello', 'say', 'that', 'again', 'pause']);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onWords).toHaveBeenCalledTimes(2);
  });
});

describe('session stats', () => {
  const lines = buildLines(parseScript('One two. Three four five.'), DEFAULT_SETTINGS);
  const snap = (state: EngineSnapshot['state'], replays = 0): EngineSnapshot =>
    ({ state, listening: state === 'listening' ? { replays } : null }) as unknown as EngineSnapshot;

  it('counts running time without pauses, and lines once each', () => {
    const s = new SessionStats();
    s.observe(snap('speaking'), 0, lines[0], 0);
    s.observe(snap('gap'), 0, lines[0], 1000);
    s.observe(snap('paused'), 0, lines[0], 2000);
    s.observe(snap('speaking'), 0, lines[0], 60000);
    s.observe(snap('speaking'), 1, lines[1], 61000);
    s.observe(snap('finished'), 1, lines[1], 62000);
    expect(s.summary()).toMatchObject({ activeMs: 4000, lines: 2, words: 5, retries: 0, tricky: [] });
  });

  it('ranks the lines that needed another go', () => {
    const s = new SessionStats();
    s.observe(snap('listening'), 0, lines[0], 0);
    s.observe(snap('listening', 1), 0, lines[0], 1);
    s.observe(snap('listening', 1), 0, lines[0], 2);
    s.observe(snap('listening'), 1, lines[1], 3);
    s.observe(snap('listening', 1), 1, lines[1], 4);
    s.noteRepeat();
    expect(s.summary().tricky.map((t) => [t.index, t.retries])).toEqual([
      [1, 2],
      [0, 1],
    ]);
  });
});

describe('preferences', () => {
  it('round-trips, and falls back to the defaults', () => {
    const data = new Map<string, string>();
    const store = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
    expect(readPreferences(store)).toEqual(DEFAULT_PREFERENCES);
    writePreferences(store, { ...DEFAULT_PREFERENCES, keepAwake: false });
    expect(readPreferences(store).keepAwake).toBe(false);
    store.setItem('audio-teleprompter.preferences', '{broken');
    expect(readPreferences(store)).toEqual(DEFAULT_PREFERENCES);
  });
});
