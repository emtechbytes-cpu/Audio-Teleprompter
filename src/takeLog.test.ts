/**
 * Prompt 7: unit tests for the take-log recorder, its text helpers and its
 * CSV export.
 *
 * Snapshots are hand-built fixtures (the recorder only reads the snapshot
 * shape), so these tests pin the recording rules without the engine. The
 * engine-driven tests that check the log against real playback live in
 * takeLogIntegration.test.ts.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { EngineSnapshot, ListeningInfo, Position } from './engine';
import {
  TakeRecorder,
  effectiveUnitOf,
  readBeepDeviceId,
  readTakeLogEnabled,
  takeEntryToCsvRow,
  takeLogCsvFileName,
  takeLogToCsv,
  takePlayKey,
  takePlayNumber,
  takeUnitKey,
  unitTextAt,
  writeBeepDeviceId,
  writeTakeLogEnabled,
  TAKE_LOG_CSV_HEADER,
} from './takeLog';
import type { TakeEntry, TinyStore, UnitSetting } from './takeLog';
import { parseScript } from './parser';

// --- fixtures ---------------------------------------------------------------

let nowMs = 0;
const now = (): number => nowMs;

beforeEach(() => {
  nowMs = 0; // every test starts from a clean clock
});

function pos(
  chapter = 0,
  paragraph = 0,
  sentence = 0,
  item = 0,
  extra: Partial<Position> = {},
): Position {
  return {
    chapter,
    chapterPlay: 1,
    paragraph,
    paragraphPlay: 1,
    sentence,
    sentencePlay: 1,
    item,
    ...extra,
  };
}

function listening(phase: ListeningInfo['phase'] = 'your-turn', replays = 0): ListeningInfo {
  return {
    phase,
    speechStarted: false,
    level: 0,
    heardWords: [],
    matchedWords: [],
    missedWords: [],
    replays,
  };
}

function snap(
  state: EngineSnapshot['state'],
  extra: Partial<EngineSnapshot> = {},
): EngineSnapshot {
  return {
    state,
    position: null,
    currentText: '',
    plays: {
      chapter: { current: 1, total: 1 },
      paragraph: { current: 1, total: 1 },
      sentence: { current: 1, total: 1 },
    },
    remainingMs: null,
    phaseTotalMs: null,
    error: null,
    nothingToPlay: false,
    listening: null,
    ...extra,
  };
}

interface Harness {
  recorder: TakeRecorder;
  starts: number;
  ended: TakeEntry[][];
}

function harness(): Harness {
  const h: Harness = { starts: 0, ended: [], recorder: null as unknown as TakeRecorder };
  h.recorder = new TakeRecorder(now, {
    onSessionStart: () => {
      h.starts += 1;
    },
    onSessionEnd: (entries) => {
      h.ended.push(entries);
    },
  });
  return h;
}

/** Pass a per-position text lookup to observe() in these fixture tests. */
function speak(
  h: Harness,
  unit: UnitSetting,
  position: Position,
  text: string,
  textOf?: (position: Position) => string,
): void {
  h.recorder.observe(
    snap('speaking', { position, currentText: text }),
    unit,
    textOf ?? (() => text),
  );
}

function begin(h: Harness): void {
  h.recorder.observe(snap('countdown', { position: pos() }), 'phrase');
}

// --- unit identity helpers --------------------------------------------------

describe('take log: unit text and identity', () => {
  const chapters = parseScript(
    '# Intro\nHi there. Today I tested three tools, and one of them surprised me.\n\nLet\'s start.\n\n# Outro\nThanks for watching.',
  );
  const echoPhrase = { mode: 'echo' as const, unit: 'phrase' as const, longestPhrase: 10 };

  it('finds the phrase at the position', () => {
    expect(unitTextAt(chapters, echoPhrase, pos(0, 0, 1, 0), 'phrase')).toBe(
      'Today I tested three tools,',
    );
    expect(unitTextAt(chapters, echoPhrase, pos(0, 0, 1, 1), 'phrase')).toBe(
      'and one of them surprised me.',
    );
  });

  it('returns the whole sentence or paragraph as the unit text', () => {
    expect(unitTextAt(chapters, echoPhrase, pos(0, 0, 1, 0), 'sentence')).toBe(
      'Today I tested three tools, and one of them surprised me.',
    );
    expect(unitTextAt(chapters, echoPhrase, pos(0, 0, 0, 0), 'paragraph')).toBe(
      "Hi there. Today I tested three tools, and one of them surprised me.",
    );
  });

  it('returns empty for a position outside the script', () => {
    expect(unitTextAt(chapters, echoPhrase, pos(9, 0, 0, 0), 'phrase')).toBe('');
    expect(unitTextAt(chapters, echoPhrase, pos(0, 9, 0, 0), 'sentence')).toBe('');
    expect(unitTextAt(chapters, echoPhrase, pos(0, 0, 9, 0), 'phrase')).toBe('');
  });

  it('treats Shadow mode as sentence units', () => {
    expect(effectiveUnitOf({ mode: 'shadow', unit: 'paragraph' })).toBe('sentence');
    expect(effectiveUnitOf({ mode: 'shadow', unit: 'phrase' })).toBe('sentence');
    expect(effectiveUnitOf({ mode: 'echo', unit: 'paragraph' })).toBe('paragraph');
    expect(effectiveUnitOf({ mode: 'echo', unit: 'phrase' })).toBe('phrase');
  });

  it('keeps phrases of one sentence distinct but treats a paragraph as one unit', () => {
    expect(takeUnitKey(pos(0, 0, 1, 0), 'phrase')).not.toBe(
      takeUnitKey(pos(0, 0, 1, 1), 'phrase'),
    );
    expect(takeUnitKey(pos(0, 0, 1, 0), 'sentence')).toBe(takeUnitKey(pos(0, 0, 1, 1), 'sentence'));
    expect(takeUnitKey(pos(0, 0, 0, 0), 'paragraph')).toBe(
      takeUnitKey(pos(0, 0, 1, 0), 'paragraph'),
    );
  });

  it('uses the repeated container play number', () => {
    expect(takePlayNumber(pos(0, 0, 0, 0, { sentencePlay: 3 }), 'phrase')).toBe(3);
    expect(takePlayNumber(pos(0, 0, 0, 0, { paragraphPlay: 2 }), 'paragraph')).toBe(2);
    expect(takePlayNumber(pos(0, 0, 0, 0, { sentencePlay: 3 }), 'sentence')).toBe(3);
  });

  it('includes all three counters in the play key', () => {
    expect(takePlayKey(pos(0, 0, 0, 0, { sentencePlay: 2 }), 'phrase')).not.toBe(
      takePlayKey(pos(0, 0, 0, 0), 'phrase'),
    );
    expect(takePlayKey(pos(0, 0, 0, 0, { paragraphPlay: 2 }), 'phrase')).not.toBe(
      takePlayKey(pos(0, 0, 0, 0), 'phrase'),
    );
    expect(takePlayKey(pos(0, 0, 0, 0, { chapterPlay: 2 }), 'phrase')).not.toBe(
      takePlayKey(pos(0, 0, 0, 0), 'phrase'),
    );
  });
});

// --- session lifecycle ------------------------------------------------------

describe('take log: session lifecycle', () => {
  it('starts on the first countdown and ends on finished, firing handlers once', () => {
    const h = harness();
    expect(h.recorder.isActive()).toBe(false);

    begin(h);
    expect(h.recorder.isActive()).toBe(true);
    expect(h.starts).toBe(1);

    h.recorder.observe(snap('finished'), 'phrase');
    expect(h.recorder.isActive()).toBe(false);
    expect(h.ended).toHaveLength(1);
    expect(h.ended[0]).toEqual([]);

    // A second finished/idle must not fire again.
    h.recorder.observe(snap('idle'), 'phrase');
    expect(h.ended).toHaveLength(1);
  });

  it('ignores states before the session starts', () => {
    const h = harness();
    h.recorder.observe(snap('idle'), 'phrase');
    h.recorder.observe(snap('gap', { position: pos() }), 'phrase');
    expect(h.recorder.isActive()).toBe(false);
    expect(h.starts).toBe(0);
  });

  it('anchors the clock at startSession, before the first countdown snapshot', () => {
    const h = harness();
    nowMs = 100;
    h.recorder.startSession();
    expect(h.recorder.isActive()).toBe(true);
    expect(h.starts).toBe(1);

    nowMs = 300; // countdown snapshot arrives later; the clock must not reset
    begin(h);
    nowMs = 2500;
    speak(h, 'phrase', pos(), 'Hello.');
    h.recorder.finish();
    expect(h.ended[0][0].tMs).toBe(2400); // 2500 - 100
  });

  it('startSession is idempotent while active', () => {
    const h = harness();
    h.recorder.startSession();
    nowMs = 500;
    h.recorder.startSession();
    expect(h.starts).toBe(1);
    h.recorder.finish();
    expect(h.ended[0]).toEqual([]);
  });

  it('resets entries and the clock for a new session after finished', () => {
    const h = harness();
    nowMs = 0;
    begin(h);
    nowMs = 500;
    speak(h, 'phrase', pos(), 'One.');
    h.recorder.observe(snap('finished'), 'phrase');
    expect(h.ended[0]).toHaveLength(1);

    nowMs = 9000;
    h.recorder.observe(snap('countdown', { position: pos() }), 'phrase');
    nowMs = 9500;
    speak(h, 'phrase', pos(), 'Two.');
    h.recorder.observe(snap('finished'), 'phrase');
    expect(h.starts).toBe(2);
    expect(h.ended[1]).toHaveLength(1);
    expect(h.ended[1][0].text).toBe('Two.');
    expect(h.ended[1][0].tMs).toBe(500); // fresh baseline, not 9500
  });

  it('finish() force-ends a session (the Stop path) and is idempotent', () => {
    const h = harness();
    begin(h);
    nowMs = 250;
    speak(h, 'phrase', pos(), 'Kept.');

    h.recorder.finish();
    expect(h.recorder.isActive()).toBe(false);
    expect(h.ended).toHaveLength(1);
    expect(h.ended[0][0].text).toBe('Kept.');
    expect(h.ended[0][0].tMs).toBe(250);

    h.recorder.finish();
    expect(h.ended).toHaveLength(1);
  });

  it('cancel() discards the session without reporting it', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(), 'Gone.');
    expect(h.recorder.getEntries()).toHaveLength(1);

    h.recorder.cancel();
    expect(h.recorder.isActive()).toBe(false);
    expect(h.recorder.getEntries()).toHaveLength(0);
    expect(h.ended).toHaveLength(0);
    // A later finish is a no-op.
    h.recorder.finish();
    expect(h.ended).toHaveLength(0);
  });

  it('clears a stale note when the session ends', () => {
    const h = harness();
    begin(h);
    h.recorder.note('repeat'); // engine no-ops; the note would go stale
    h.recorder.finish();

    h.recorder.observe(snap('countdown', { position: pos() }), 'phrase');
    speak(h, 'phrase', pos(), 'Fresh.');
    h.recorder.finish();
    expect(h.ended[1][0].origin).toBe('first');
  });
});

// --- entries: time, text, play, origin --------------------------------------

describe('take log: entries', () => {
  it('records time since session start, 1-based indices, text and play', () => {
    const h = harness();
    nowMs = 0;
    begin(h);
    nowMs = 1200;
    speak(h, 'phrase', pos(0, 0, 0), 'Hello there.');
    nowMs = 4000;
    speak(h, 'phrase', pos(0, 0, 1), 'Second line.');
    h.recorder.observe(snap('finished'), 'phrase');

    const entries = h.ended[0];
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      tMs: 1200,
      text: 'Hello there.',
      chapter: 1,
      paragraph: 1,
      sentence: 1,
      play: 1,
      origin: 'first',
      outcome: '',
      mark: '',
    });
    expect(entries[1]).toMatchObject({ tMs: 4000, text: 'Second line.', sentence: 2 });
  });

  it('logs each phrase of a sentence as its own row', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 1, 0), 'Today I tested three tools,');
    h.recorder.observe(snap('gap', { position: pos(0, 0, 1, 0) }), 'phrase');
    speak(h, 'phrase', pos(0, 0, 1, 1), 'and one of them surprised me.');
    h.recorder.finish();
    const entries = h.ended[0];
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => e.text)).toEqual([
      'Today I tested three tools,',
      'and one of them surprised me.',
    ]);
    expect(entries.every((e) => e.play === 1 && e.origin === 'first')).toBe(true);
  });

  it('keeps the speech items of one sentence unit in one row', () => {
    const h = harness();
    begin(h);
    h.recorder.observe(
      snap('speaking', { position: pos(0, 0, 0, 0), currentText: 'One two' }),
      'sentence',
      () => 'One two three four',
    );
    h.recorder.observe(snap('speaking', { position: pos(0, 0, 0, 1), currentText: 'three four' }), 'sentence', () => 'One two three four');
    h.recorder.observe(snap('gap', { position: pos(0, 0, 0, 1) }), 'sentence');
    h.recorder.finish();
    expect(h.ended[0]).toHaveLength(1);
    expect(h.ended[0][0].text).toBe('One two three four');
  });

  it('keeps every sentence of a paragraph unit in one row', () => {
    const h = harness();
    begin(h);
    h.recorder.observe(
      snap('speaking', { position: pos(0, 0, 0, 0), currentText: 'First sentence.' }),
      'paragraph',
      () => 'First sentence. Second sentence.',
    );
    h.recorder.observe(
      snap('speaking', { position: pos(0, 0, 1, 0), currentText: 'Second sentence.' }),
      'paragraph',
      () => 'First sentence. Second sentence.',
    );
    h.recorder.finish();
    expect(h.ended[0]).toHaveLength(1);
    expect(h.ended[0][0]).toMatchObject({
      text: 'First sentence. Second sentence.',
      chapter: 1,
      paragraph: 1,
      sentence: 1,
      play: 1,
    });
  });

  it('uses the snapshot current text when no text lookup is supplied', () => {
    const h = harness();
    begin(h);
    h.recorder.observe(snap('speaking', { position: pos(), currentText: 'Fallback.' }), 'phrase');
    h.recorder.finish();
    expect(h.ended[0][0].text).toBe('Fallback.');
  });

  it('ignores a republished utterance (item-timeout retry)', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 0, 0), 'Same.');
    speak(h, 'phrase', pos(0, 0, 0, 0), 'Same.');
    h.recorder.finish();
    expect(h.ended[0]).toHaveLength(1);
  });

  it('logs the sentence repeat setting as new rows for every phrase of the round', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 0, 0, { sentencePlay: 1 }), 'A.');
    speak(h, 'phrase', pos(0, 0, 0, 1, { sentencePlay: 1 }), 'B.');
    speak(h, 'phrase', pos(0, 0, 0, 0, { sentencePlay: 2 }), 'A.');
    speak(h, 'phrase', pos(0, 0, 0, 1, { sentencePlay: 2 }), 'B.');
    h.recorder.finish();
    const entries = h.ended[0];
    expect(entries).toHaveLength(4);
    expect(entries.map((e) => [e.play, e.origin])).toEqual([
      [1, 'first'],
      [1, 'first'],
      [2, 'repeatSetting'],
      [2, 'repeatSetting'],
    ]);
  });

  it('logs a paragraph repeat round for sentence units, then returns to first', () => {
    const h = harness();
    begin(h);
    speak(h, 'sentence', pos(0, 0, 0, 0, { paragraphPlay: 1 }), 'One.');
    speak(h, 'sentence', pos(0, 0, 1, 0, { paragraphPlay: 1 }), 'Two.');
    // Paragraph repeat: back to the first sentence, paragraph play 2.
    speak(h, 'sentence', pos(0, 0, 0, 0, { paragraphPlay: 2 }), 'One.');
    speak(h, 'sentence', pos(0, 0, 1, 0, { paragraphPlay: 2 }), 'Two.');
    // Next paragraph starts at play 1.
    speak(h, 'sentence', pos(0, 1, 0, 0, { paragraphPlay: 1 }), 'Three.');
    h.recorder.finish();
    const entries = h.ended[0];
    expect(entries.map((e) => [e.play, e.origin])).toEqual([
      [1, 'first'],
      [1, 'first'],
      [1, 'repeatSetting'], // sentence play resets in a paragraph repeat
      [1, 'repeatSetting'],
      [1, 'first'],
    ]);
  });

  it('logs a paragraph repeat round for paragraph units', () => {
    const h = harness();
    begin(h);
    speak(h, 'paragraph', pos(0, 0, 0, 0, { paragraphPlay: 1 }), 'Whole paragraph.');
    speak(h, 'paragraph', pos(0, 0, 0, 0, { paragraphPlay: 2 }), 'Whole paragraph.');
    h.recorder.finish();
    expect(h.ended[0]).toHaveLength(2);
    expect(h.ended[0][1].origin).toBe('repeatSetting');
    expect(h.ended[0][1].play).toBe(2);
  });

  it('logs a whole chapter repeat round, then first rows for the next chapter', () => {
    const h = harness();
    begin(h);
    speak(h, 'sentence', pos(0, 0, 0, 0, { chapterPlay: 1 }), 'Intro one.');
    speak(h, 'sentence', pos(0, 0, 1, 0, { chapterPlay: 1 }), 'Intro two.');
    // Chapter repeat: chapter 0 again, chapter play 2.
    speak(h, 'sentence', pos(0, 0, 0, 0, { chapterPlay: 2 }), 'Intro one.');
    speak(h, 'sentence', pos(0, 0, 1, 0, { chapterPlay: 2 }), 'Intro two.');
    // Next chapter starts at chapter play 1.
    speak(h, 'sentence', pos(1, 0, 0, 0, { chapterPlay: 1 }), 'Outro.');
    h.recorder.finish();
    const entries = h.ended[0];
    expect(entries.map((e) => e.origin)).toEqual([
      'first',
      'first',
      'repeatSetting',
      'repeatSetting',
      'first',
    ]);
    expect(entries[2].play).toBe(1); // sentence play resets; origin carries the round
  });

  it('a new session does not continue the previous repeat round or redo scope', () => {
    const h = harness();
    begin(h);
    h.recorder.note('redoChapter');
    speak(h, 'sentence', pos(0, 0, 0, 0, { chapterPlay: 2 }), 'Redone.');
    h.recorder.observe(snap('finished'), 'phrase');
    // A new session begins at chapter play 2 by jumping there; it must be first.
    h.recorder.observe(snap('countdown', { position: pos(0, 0, 0, 0, { chapterPlay: 2 }) }), 'sentence');
    speak(h, 'sentence', pos(0, 0, 0, 0, { chapterPlay: 2 }), 'Redone.');
    h.recorder.finish();
    expect(h.ended[1][0].origin).toBe('first');
  });
});

describe('take log: explicit origins and redo scopes', () => {
  it.each([
    'repeat',
    'redoParagraph',
    'redoChapter',
    'resume',
    'back',
    'jump',
    'settings',
  ] as const)('notes a %s origin that survives identical text', (origin) => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 0, 0), 'Same text.');
    h.recorder.note(origin);
    speak(h, 'phrase', pos(0, 0, 0, 0), 'Same text.');
    h.recorder.finish();
    const entries = h.ended[0];
    expect(entries).toHaveLength(2);
    expect(entries[1].origin).toBe(origin);
    expect(entries[1].play).toBe(1); // Repeat does not advance counters
  });

  it('a noted redo to a different unit still opens a new row', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 1), 'Later unit.');
    h.recorder.note('redoParagraph');
    speak(h, 'phrase', pos(0, 0, 0), 'First unit.');
    h.recorder.finish();
    expect(h.ended[0][1].origin).toBe('redoParagraph');
    expect(h.ended[0][1].sentence).toBe(1);
  });

  it('tags every unit of a redone paragraph, then stops at the next paragraph', () => {
    const h = harness();
    begin(h);
    speak(h, 'sentence', pos(0, 0, 0), 'One.');
    h.recorder.note('redoParagraph');
    speak(h, 'sentence', pos(0, 0, 0), 'One.');
    speak(h, 'sentence', pos(0, 0, 1), 'Two.');
    speak(h, 'sentence', pos(0, 1, 0), 'Next paragraph.');
    h.recorder.finish();
    expect(h.ended[0].map((e) => e.origin)).toEqual([
      'first',
      'redoParagraph',
      'redoParagraph',
      'first',
    ]);
  });

  it('tags every unit of a redone chapter, then stops at the next chapter', () => {
    const h = harness();
    begin(h);
    speak(h, 'sentence', pos(0, 0, 0), 'Intro.');
    h.recorder.note('redoChapter');
    speak(h, 'sentence', pos(0, 0, 0), 'Intro.');
    speak(h, 'sentence', pos(0, 1, 0), 'Second paragraph.');
    speak(h, 'sentence', pos(1, 0, 0), 'Outro.');
    h.recorder.finish();
    expect(h.ended[0].map((e) => e.origin)).toEqual([
      'first',
      'redoChapter',
      'redoChapter',
      'first',
    ]);
  });

  it('an explicit control ends the ongoing repeat round', () => {
    const h = harness();
    begin(h);
    speak(h, 'sentence', pos(0, 0, 0, 0, { paragraphPlay: 1 }), 'One.');
    speak(h, 'sentence', pos(0, 0, 0, 0, { paragraphPlay: 2 }), 'One.');
    // Repeat the current sentence; the rest of the paragraph is manual now.
    h.recorder.note('repeat');
    speak(h, 'sentence', pos(0, 0, 0, 0, { paragraphPlay: 2 }), 'One.');
    speak(h, 'sentence', pos(0, 0, 1, 0, { paragraphPlay: 2 }), 'Two.');
    h.recorder.finish();
    expect(h.ended[0].map((e) => e.origin)).toEqual([
      'first',
      'repeatSetting',
      'repeat',
      'first',
    ]);
  });

  it('treats a paused -> speaking restart without a note as a resume', () => {
    const h = harness();
    begin(h);
    speak(h, 'sentence', pos(0, 0, 0), 'Line.');
    h.recorder.observe(snap('paused', { position: pos(0, 0, 0) }), 'sentence');
    speak(h, 'sentence', pos(0, 0, 0), 'Line.');
    h.recorder.finish();
    expect(h.ended[0]).toHaveLength(2);
    expect(h.ended[0][1].origin).toBe('resume');
  });
});

// --- outcomes (Follow my voice) ---------------------------------------------

describe('take log: Follow my voice outcomes', () => {
  it('records heard when the listening phase reaches heard', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 0), 'Say it.');
    h.recorder.observe(snap('listening', { position: pos(0, 0, 0), listening: listening('your-turn') }), 'phrase');
    h.recorder.observe(snap('listening', { position: pos(0, 0, 0), listening: listening('heard') }), 'phrase');
    h.recorder.observe(snap('gap', { position: pos(0, 0, 0) }), 'phrase');
    h.recorder.finish();
    expect(h.ended[0][0].outcome).toBe('heard');
  });

  it('records replayed on an automatic replay, keeping one row and the full text', () => {
    const h = harness();
    const fullText = 'Try me now.';
    begin(h);
    h.recorder.observe(
      snap('speaking', { position: pos(0, 0, 0, 0), currentText: 'Try me' }),
      'sentence',
      () => fullText,
    );
    h.recorder.observe(snap('listening', { position: pos(0, 0, 0), listening: listening('your-turn') }), 'sentence');
    // replayOrGiveUp: re-speaks the same unit, same play, from its start.
    h.recorder.observe(
      snap('speaking', { position: pos(0, 0, 0, 0), currentText: 'Try me' }),
      'sentence',
      () => fullText,
    );
    h.recorder.observe(snap('listening', { position: pos(0, 0, 0), listening: listening('your-turn') }), 'sentence');
    h.recorder.observe(
      snap('speaking', { position: pos(0, 0, 0, 0), currentText: 'Try me' }),
      'sentence',
      () => fullText,
    );
    h.recorder.observe(
      snap('speaking', { position: pos(0, 0, 0, 1), currentText: 'now.' }),
      'sentence',
      () => fullText,
    );
    h.recorder.finish();
    expect(h.ended[0]).toHaveLength(1);
    expect(h.ended[0][0].outcome).toBe('replayed');
    expect(h.ended[0][0].text).toBe(fullText);
  });

  it('heard after a replay wins; accepted by hand wins over heard', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 0), 'Try me.');
    h.recorder.observe(snap('listening', { position: pos(0, 0, 0), listening: listening('your-turn') }), 'phrase');
    speak(h, 'phrase', pos(0, 0, 0), 'Try me.');
    h.recorder.observe(snap('listening', { position: pos(0, 0, 0), listening: listening('heard') }), 'phrase');
    h.recorder.finish();
    expect(h.ended[0][0].outcome).toBe('heard');

    const h2 = harness();
    begin(h2);
    speak(h2, 'phrase', pos(0, 0, 0), 'By hand.');
    h2.recorder.observe(snap('listening', { position: pos(0, 0, 0), listening: listening('your-turn') }), 'phrase');
    // App calls noteAccepted() just before engine.accept(); accept() funnels
    // into markHeard(), so a heard-phase snapshot follows immediately.
    h2.recorder.noteAccepted();
    h2.recorder.observe(snap('listening', { position: pos(0, 0, 0), listening: listening('heard') }), 'phrase');
    h2.recorder.finish();
    expect(h2.ended[0][0].outcome).toBe('accepted');
  });

  it('leaves the outcome empty when Next moves on during listening', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 0), 'Unheard.');
    h.recorder.observe(snap('listening', { position: pos(0, 0, 0), listening: listening('your-turn') }), 'phrase');
    speak(h, 'phrase', pos(0, 0, 1), 'Next unit.');
    h.recorder.finish();
    expect(h.ended[0][0].outcome).toBe('');
    expect(h.ended[0][1].origin).toBe('first');
  });

  it('keeps timed-gap outcomes empty', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 0), 'Timed.');
    h.recorder.observe(snap('gap', { position: pos(0, 0, 0) }), 'phrase');
    speak(h, 'phrase', pos(0, 0, 1), 'Next.');
    h.recorder.finish();
    expect(h.ended[0].every((e) => e.outcome === '')).toBe(true);
  });
});

// --- marks -------------------------------------------------------------------

describe('take log: marks', () => {
  it('G/B stamp the current unit, last mark wins, and a new row starts blank', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 0), 'One.');
    expect(h.recorder.mark('good')).toBe(true);
    expect(h.recorder.getCurrentMark()).toBe('good');
    expect(h.recorder.mark('bad')).toBe(true);
    expect(h.recorder.getCurrentMark()).toBe('bad');
    speak(h, 'phrase', pos(0, 0, 1), 'Two.');
    expect(h.recorder.getCurrentMark()).toBe('');
    expect(h.recorder.mark('good')).toBe(true);
    h.recorder.finish();
    const entries = h.ended[0];
    expect(entries[0].mark).toBe('bad');
    expect(entries[1].mark).toBe('good');
  });

  it('marking with no open row does nothing and reports false', () => {
    const h = harness();
    h.recorder.observe(snap('idle'), 'phrase');
    expect(h.recorder.mark('good')).toBe(false);
    expect(h.recorder.hasCurrentEntry()).toBe(false);
    expect(h.recorder.getEntries()).toHaveLength(0);
  });

  it('a mark still applies during a gap, listening or pause', () => {
    const h = harness();
    begin(h);
    speak(h, 'phrase', pos(0, 0, 0), 'Line.');
    h.recorder.observe(snap('gap', { position: pos(0, 0, 0) }), 'phrase');
    expect(h.recorder.mark('good')).toBe(true);
    h.recorder.observe(snap('paused', { position: pos(0, 0, 0) }), 'phrase');
    expect(h.recorder.getCurrentMark()).toBe('good');
    h.recorder.finish();
    expect(h.ended[0][0].mark).toBe('good');
  });
});

// --- CSV ---------------------------------------------------------------------

describe('take log: CSV', () => {
  function entry(overrides: Partial<TakeEntry> = {}): TakeEntry {
    return {
      tMs: 1500,
      text: 'Plain text',
      chapter: 1,
      paragraph: 2,
      sentence: 3,
      play: 1,
      origin: 'first',
      outcome: '',
      mark: '',
      ...overrides,
    };
  }

  it('has the exact documented header', () => {
    expect(TAKE_LOG_CSV_HEADER.join(',')).toBe(
      'time_s,text,chapter,paragraph,sentence,play,origin,outcome,mark',
    );
  });

  it('formats time in seconds with one decimal and human origin labels', () => {
    const row = takeEntryToCsvRow(
      entry({ tMs: 1234, origin: 'repeatSetting', outcome: 'heard', mark: 'good' }),
    );
    expect(row).toBe('1.2,Plain text,1,2,3,1,repeat setting,heard,good');
    expect(takeEntryToCsvRow(entry({ origin: 'redoParagraph' }))).toContain('redo paragraph');
    expect(takeEntryToCsvRow(entry({ origin: 'redoChapter' }))).toContain('redo chapter');
    expect(takeEntryToCsvRow(entry({ origin: 'settings' }))).toContain('settings change');
    expect(takeEntryToCsvRow(entry({ origin: 'jump' }))).toContain('jump');
  });

  it('quotes fields containing commas, quotes or newlines (RFC 4180)', () => {
    expect(takeEntryToCsvRow(entry({ text: 'Hi, "world"' }))).toBe(
      '1.5,"Hi, ""world""",1,2,3,1,first,,',
    );
    expect(takeEntryToCsvRow(entry({ text: 'Line one\nLine two' }))).toBe(
      '1.5,"Line one\nLine two",1,2,3,1,first,,',
    );
  });

  it('writes header, one row per entry, trailing newline', () => {
    const csv = takeLogToCsv([entry(), entry({ text: 'Second', tMs: 0 })]);
    expect(csv).toBe(
      'time_s,text,chapter,paragraph,sentence,play,origin,outcome,mark\n' +
        '1.5,Plain text,1,2,3,1,first,,\n' +
        '0.0,Second,1,2,3,1,first,,\n',
    );
    expect(takeLogToCsv([])).toBe('time_s,text,chapter,paragraph,sentence,play,origin,outcome,mark\n');
  });

  it('suggests a dated filename', () => {
    expect(takeLogCsvFileName(new Date('2026-12-22T10:00:00Z'))).toBe('take-log-2026-12-22.csv');
  });
});

// --- storage helpers -----------------------------------------------------------

describe('take log: storage helpers', () => {
  function memoryStore(): TinyStore & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        data.set(k, v);
      },
      removeItem: (k: string) => {
        data.delete(k);
      },
    } as TinyStore & { data: Map<string, string> };
  }

  it('the toggle is off by default and round-trips', () => {
    const store = memoryStore();
    expect(readTakeLogEnabled(store)).toBe(false);
    writeTakeLogEnabled(store, true);
    expect(readTakeLogEnabled(store)).toBe(true);
    writeTakeLogEnabled(store, false);
    expect(readTakeLogEnabled(store)).toBe(false);
  });

  it('the beep device round-trips and empty clears it', () => {
    const store = memoryStore();
    expect(readBeepDeviceId(store)).toBe('');
    writeBeepDeviceId(store, 'dev-1');
    expect(readBeepDeviceId(store)).toBe('dev-1');
    writeBeepDeviceId(store, '');
    expect(readBeepDeviceId(store)).toBe('');
  });

  it('a throwing store degrades to off / empty', () => {
    const broken: TinyStore = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readTakeLogEnabled(broken)).toBe(false);
    expect(readBeepDeviceId(broken)).toBe('');
    expect(() => writeTakeLogEnabled(broken, true)).not.toThrow();
    expect(() => writeBeepDeviceId(broken, 'x')).not.toThrow();
  });
});
