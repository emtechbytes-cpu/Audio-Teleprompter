/**
 * Prompt 7: the optional take log.
 *
 * Records what the engine does during a session — one entry per unit play —
 * so a session can be lined up against video in an editor. The recorder is a
 * snapshot observer: it never touches the engine and never changes playback
 * behaviour. When the take log is off, App never constructs a recorder and
 * none of this runs.
 *
 * Pure module: no DOM, no timers. Time comes from an injected clock so tests
 * can drive it deterministically (the same pattern engine.test.ts uses).
 */
import type { EngineSnapshot, Position } from './engine';
import type { Chapter } from './parser';
import { sentenceSpeechItems } from './speechItems';
import type { PromptMode, PauseUnit } from './speechItems';

/** Why a unit was played. */
export type TakeOrigin =
  | 'first' // normal progression: first play, Next, Start/Play again
  | 'repeatSetting' // the "Play each X" settings brought the unit round again
  | 'repeat' // the Repeat key or button
  | 'redoParagraph' // Redo paragraph
  | 'redoChapter' // Redo chapter
  | 'resume' // resumed from pause or error; the unit was re-spoken
  | 'back' // the Back key or button
  | 'jump' // Jump to a sentence or chapter re-spoke the current unit
  | 'settings'; // a mode/unit/longest-phrase change re-spoke the unit

/** How a Follow-my-voice line ended. '' when it did not end in listening. */
export type TakeOutcome = '' | 'heard' | 'replayed' | 'accepted';

/** A manual take mark (G / B keys). */
export type TakeMark = '' | 'good' | 'bad';

export interface TakeEntry {
  /** Milliseconds since the session started (the beep/flash moment). */
  tMs: number;
  /** The full spoken unit text. */
  text: string;
  /** 1-based chapter / paragraph / sentence indices, for humans. */
  chapter: number;
  paragraph: number;
  sentence: number;
  /**
   * 1-based play of the unit: sentence plays for phrase/sentence units
   * (Shadow mode reads sentence units), paragraph plays for paragraph units.
   */
  play: number;
  origin: TakeOrigin;
  outcome: TakeOutcome;
  mark: TakeMark;
}

export type UnitSetting = 'phrase' | 'sentence' | 'paragraph';

/** The unit the engine actually reads: Shadow always pauses per sentence. */
export function effectiveUnitOf(settings: {
  mode: PromptMode;
  unit: PauseUnit;
}): UnitSetting {
  return settings.mode === 'shadow' ? 'sentence' : settings.unit;
}

/** Settings the unit-text lookup needs (a subset of PlaybackSettings). */
export interface UnitTextSettings {
  mode: PromptMode;
  unit: PauseUnit;
  longestPhrase: number;
}

/**
 * The full spoken text of the unit at `position`, matching what the engine
 * speaks:
 * - phrase: the one phrase at `position.item`;
 * - sentence: the whole sentence;
 * - paragraph: every speakable sentence of the paragraph.
 * Directions are already removed (they are never spoken).
 */
export function unitTextAt(
  chapters: readonly Chapter[],
  settings: UnitTextSettings,
  position: Position,
  unit: UnitSetting,
): string {
  const chapter = chapters[position.chapter];
  const paragraph = chapter?.paragraphs[position.paragraph];
  if (paragraph === undefined) return '';
  if (unit === 'paragraph') return paragraph.spokenText;
  const sentence = paragraph.sentences[position.sentence];
  if (sentence === undefined) return '';
  if (unit === 'sentence') return sentence.spokenText;
  const items = sentenceSpeechItems(sentence, {
    mode: settings.mode,
    unit: 'phrase',
    longestPhrase: settings.longestPhrase,
  });
  return items[position.item] ?? '';
}

/**
 * Identity of the unit's content (not which play it is). A phrase is one
 * speech item, a sentence is the whole sentence, a paragraph ignores its
 * sentences and items.
 */
export function takeUnitKey(position: Position, unit: UnitSetting): string {
  const base = `${position.chapter}.${position.paragraph}`;
  if (unit === 'paragraph') return base;
  if (unit === 'sentence') return `${base}.${position.sentence}`;
  return `${base}.${position.sentence}.${position.item}`;
}

/**
 * Everything that changes when the same unit is played again: the three play
 * counters. Chapter and paragraph repeats reset the inner counters, so they
 * must take part in the comparison.
 */
export function takePlayKey(position: Position, _unit: UnitSetting): string {
  return `${position.chapterPlay}.${position.paragraphPlay}.${position.sentencePlay}`;
}

/** The play number shown in the log: the repeated container of the unit. */
export function takePlayNumber(position: Position, unit: UnitSetting): number {
  return unit === 'paragraph' ? position.paragraphPlay : position.sentencePlay;
}

export interface TakeRecorderHandlers {
  /** Fired once when a session starts recording. */
  onSessionStart?(): void;
  /** Fired once when a session ends (finished, stopped, or finished by hand). */
  onSessionEnd?(entries: TakeEntry[]): void;
}

/** One active repeat round ("Play each X") that marks its rows. */
type RepeatScope =
  | { kind: 'chapter'; chapter: number; chapterPlay: number }
  | { kind: 'paragraph'; chapter: number; paragraph: number; paragraphPlay: number }
  | {
      kind: 'sentence';
      chapter: number;
      paragraph: number;
      sentence: number;
      sentencePlay: number;
    };

/** The paragraph or chapter currently being redone. */
interface RedoScope {
  origin: 'redoParagraph' | 'redoChapter';
  chapter: number;
  /** Null for a chapter redo. */
  paragraph: number | null;
}

function repeatScopeMatches(scope: RepeatScope, position: Position): boolean {
  switch (scope.kind) {
    case 'chapter':
      return (
        position.chapter === scope.chapter && position.chapterPlay === scope.chapterPlay
      );
    case 'paragraph':
      return (
        position.chapter === scope.chapter &&
        position.paragraph === scope.paragraph &&
        position.paragraphPlay === scope.paragraphPlay
      );
    case 'sentence':
      return (
        position.chapter === scope.chapter &&
        position.paragraph === scope.paragraph &&
        position.sentence === scope.sentence &&
        position.sentencePlay === scope.sentencePlay
      );
  }
}

function redoScopeMatches(scope: RedoScope, position: Position): boolean {
  if (position.chapter !== scope.chapter) return false;
  return scope.paragraph === null || position.paragraph === scope.paragraph;
}

/**
 * A new repeat round began between two rows: a play counter increased inside
 * the same container. Chapter beats paragraph beats sentence.
 */
function nextRepeatScope(
  previous: Position | null,
  position: Position,
  unit: UnitSetting,
): RepeatScope | null {
  if (previous === null) return null;
  if (position.chapter !== previous.chapter) return null;
  if (position.chapterPlay > previous.chapterPlay) {
    return { kind: 'chapter', chapter: position.chapter, chapterPlay: position.chapterPlay };
  }
  if (position.paragraph !== previous.paragraph) return null;
  if (position.paragraphPlay > previous.paragraphPlay) {
    return {
      kind: 'paragraph',
      chapter: position.chapter,
      paragraph: position.paragraph,
      paragraphPlay: position.paragraphPlay,
    };
  }
  if (unit !== 'paragraph' && position.sentence === previous.sentence && position.sentencePlay > previous.sentencePlay) {
    return {
      kind: 'sentence',
      chapter: position.chapter,
      paragraph: position.paragraph,
      sentence: position.sentence,
      sentencePlay: position.sentencePlay,
    };
  }
  return null;
}

/** localStorage keys (off by default: a missing key means off). */
export const TAKE_LOG_STORAGE_KEY = 'audio-teleprompter.take-log';
export const TAKE_LOG_DEVICE_STORAGE_KEY = 'audio-teleprompter.take-log-device';

/** The minimal storage surface the helpers need (KeyValueStore-compatible). */
export interface TinyStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** Optional: real localStorage has it; minimal stores may not. */
  removeItem?(key: string): void;
}

export function readTakeLogEnabled(store: TinyStore): boolean {
  try {
    return store.getItem(TAKE_LOG_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function writeTakeLogEnabled(store: TinyStore, on: boolean): void {
  try {
    if (on) store.setItem(TAKE_LOG_STORAGE_KEY, 'on');
    else store.removeItem?.(TAKE_LOG_STORAGE_KEY);
  } catch {
    // Storage is a convenience, never a failure: the toggle still works.
  }
}

export function readBeepDeviceId(store: TinyStore): string {
  try {
    return store.getItem(TAKE_LOG_DEVICE_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function writeBeepDeviceId(store: TinyStore, deviceId: string): void {
  try {
    if (deviceId === '') store.removeItem?.(TAKE_LOG_DEVICE_STORAGE_KEY);
    else store.setItem(TAKE_LOG_DEVICE_STORAGE_KEY, deviceId);
  } catch {
    // As above.
  }
}

export const ORIGIN_LABELS: Record<TakeOrigin, string> = {
  first: 'first',
  repeatSetting: 'repeat setting',
  repeat: 'repeat',
  redoParagraph: 'redo paragraph',
  redoChapter: 'redo chapter',
  resume: 'resume',
  back: 'back',
  jump: 'jump',
  settings: 'settings change',
};

export const TAKE_LOG_CSV_HEADER = [
  'time_s',
  'text',
  'chapter',
  'paragraph',
  'sentence',
  'play',
  'origin',
  'outcome',
  'mark',
] as const;

function csvField(value: string | number): string {
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One CSV row, RFC 4180 quoting. */
export function takeEntryToCsvRow(entry: TakeEntry): string {
  return [
    (entry.tMs / 1000).toFixed(1),
    entry.text,
    entry.chapter,
    entry.paragraph,
    entry.sentence,
    entry.play,
    ORIGIN_LABELS[entry.origin],
    entry.outcome,
    entry.mark,
  ]
    .map(csvField)
    .join(',');
}

/** The whole log as CSV: header row, one row per entry, trailing newline. */
export function takeLogToCsv(entries: TakeEntry[]): string {
  const lines = [TAKE_LOG_CSV_HEADER.join(','), ...entries.map(takeEntryToCsvRow)];
  return `${lines.join('\n')}\n`;
}

/** Suggested download filename, e.g. take-log-2026-12-22.csv. */
export function takeLogCsvFileName(now: Date = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return `take-log-${day}.csv`;
}

interface OpenRow {
  entry: TakeEntry;
  /** Identity of the unit's content (see takeUnitKey). */
  unitKey: string;
  /** Which play of it (see takePlayKey). */
  playKey: string;
}

/**
 * Records a session from engine snapshots.
 *
 * Call observe() with every snapshot the engine publishes (App subscribes the
 * recorder alongside its own state update). startSession() anchors the clock
 * to the sync beep/flash; observe() also starts a session on the first
 * countdown/speaking snapshot when App has not done so (tests, and engines
 * restarted from the finished state). note() / noteAccepted() / mark() carry
 * the facts only the caller knows — which engine method the user triggered,
 * and the G/B marks.
 */
export class TakeRecorder {
  private entries: TakeEntry[] = [];
  private startMs: number | null = null;
  private open: OpenRow | null = null;
  private pendingNote: TakeOrigin | null = null;
  private prevState: EngineSnapshot['state'] | null = null;
  private previousPos: Position | null = null;
  private repeatScope: RepeatScope | null = null;
  private redoScope: RedoScope | null = null;
  private active = false;

  constructor(
    private readonly now: () => number,
    private readonly handlers: TakeRecorderHandlers = {},
  ) {}

  /** True while a session is being recorded. */
  isActive(): boolean {
    return this.active;
  }

  /** A live copy of the entries recorded so far. */
  getEntries(): TakeEntry[] {
    return [...this.entries];
  }

  /** The mark on the unit being played now, or '' when there is none. */
  getCurrentMark(): TakeMark {
    return this.open?.entry.mark ?? '';
  }

  /** True when a unit has been opened and not yet replaced (marks apply). */
  hasCurrentEntry(): boolean {
    return this.open !== null;
  }

  /**
   * Note an origin just before calling the matching engine method. Consumed
   * by the next row the recorder opens. App only notes when the engine will
   * actually act (the engine's own state guards), so notes never go stale
   * beyond one no-op.
   */
  note(origin: TakeOrigin): void {
    this.pendingNote = origin;
  }

  /** Stamp "accepted by hand" on the unit being listened to now (Accept key). */
  noteAccepted(): void {
    if (this.open !== null) this.open.entry.outcome = 'accepted';
  }

  /** Stamp a manual take mark (G / B) on the current unit. False if none. */
  mark(mark: Exclude<TakeMark, ''>): boolean {
    if (this.open === null) return false;
    this.open.entry.mark = mark;
    return true;
  }

  /**
   * Start recording a session now. The caller does this at the sync beep so
   * that t = 0 is the beep/flash, not the first snapshot after React's
   * render. Idempotent while active.
   */
  startSession(): void {
    if (this.active) return;
    this.begin();
  }

  /**
   * End the session and report its entries. Idempotent: a recorder already
   * ended by `finished` does not report twice.
   */
  finish(): void {
    if (!this.active) return;
    this.active = false;
    const entries = this.entries;
    this.reset();
    this.handlers.onSessionEnd?.(entries);
  }

  /** Throw the session away without reporting it (script replaced/start over). */
  cancel(): void {
    if (!this.active) {
      this.pendingNote = null;
      return;
    }
    this.active = false;
    this.reset();
  }

  /**
   * Feed one engine snapshot. `unit` is the effective unit setting — Shadow
   * mode reads sentence units, so App passes effectiveUnitOf(settings).
   * `textOf` returns the full spoken text of the unit at a position; when it
   * is omitted the snapshot's current speech item is used.
   */
  observe(
    snapshot: EngineSnapshot,
    unit: UnitSetting,
    textOf?: (position: Position) => string,
  ): void {
    const state = snapshot.state;

    // Session boundaries ---------------------------------------------------
    if (state === 'idle' || state === 'finished') {
      if (this.active) this.finish();
      this.prevState = state;
      return;
    }
    if (!this.active) {
      if (state === 'countdown' || state === 'speaking') this.begin();
      else {
        this.prevState = state;
        return;
      }
    }

    const prev = this.prevState;
    this.prevState = state;
    const pos = snapshot.position;
    if (pos === null) return;

    if (state === 'listening') {
      this.onListening(snapshot);
    } else if (state === 'speaking') {
      this.onSpeaking(snapshot, unit, textOf, prev);
    }
    // gap / boundaryPause / paused / error / countdown: the open row stays
    // open — the unit is done or interrupted, not yet replaced.
  }

  private begin(): void {
    this.active = true;
    this.startMs = this.now();
    this.entries = [];
    this.open = null;
    this.prevState = null;
    this.previousPos = null;
    this.repeatScope = null;
    this.redoScope = null;
    this.handlers.onSessionStart?.();
  }

  private reset(): void {
    this.entries = [];
    this.startMs = null;
    this.open = null;
    this.pendingNote = null;
    this.prevState = null;
    this.previousPos = null;
    this.repeatScope = null;
    this.redoScope = null;
  }

  private onListening(snapshot: EngineSnapshot): void {
    const info = snapshot.listening ?? null;
    if (info !== null && info.phase === 'heard' && this.open !== null) {
      // A manual Accept stamps first and wins.
      if (this.open.entry.outcome !== 'accepted') this.open.entry.outcome = 'heard';
    }
  }

  private onSpeaking(
    snapshot: EngineSnapshot,
    unit: UnitSetting,
    textOf: ((position: Position) => string) | undefined,
    prev: EngineSnapshot['state'] | null,
  ): void {
    const pos = snapshot.position;
    if (pos === null) return;
    const resolved = textOf === undefined ? snapshot.currentText : textOf(pos);
    const text = resolved !== '' ? resolved : snapshot.currentText;
    const note = this.pendingNote;
    const unitKey = takeUnitKey(pos, unit);
    const playKey = takePlayKey(pos, unit);

    if (this.open === null) {
      this.pendingNote = null;
      if (note !== null) this.applyNote(note, pos);
      this.openRow(pos, unit, text, note ?? 'first');
      this.previousPos = pos;
      return;
    }

    if (note !== null) {
      // A noted action (Repeat / Redo / Resume / Back / Jump / settings):
      // always a fresh row, even when the unit and text are identical.
      this.pendingNote = null;
      this.applyNote(note, pos);
      this.openRow(pos, unit, text, note);
      this.previousPos = pos;
      return;
    }

    const open = this.open;
    const sameUnit = open.unitKey === unitKey;
    const samePlay = open.playKey === playKey;

    if (sameUnit && samePlay) {
      if (prev === 'listening') {
        // The engine replayed the line after listening (no words). Same play
        // number and same unit, so it stays one row and records the outcome.
        if (open.entry.outcome !== 'accepted') open.entry.outcome = 'replayed';
        this.previousPos = pos;
        return;
      }
      if (prev === 'paused' || prev === 'error') {
        // Resumed without App noting it (defensive): the unit was re-spoken.
        this.open = null;
        this.clearScopes();
        this.openRow(pos, unit, text, 'resume');
        this.previousPos = pos;
        return;
      }
      // Same take continuing: the next speech item of the unit, or a
      // republished item after the engine's own timeout retry.
      this.previousPos = pos;
      return;
    }

    // A different unit, or the same unit on a new play. Work out whether a
    // repeat setting or an ongoing Redo caused it.
    const origin = this.automaticOrigin(pos, unit);
    this.openRow(pos, unit, text, origin);
    this.previousPos = pos;
  }

  /** Set/clear the scopes for an explicit action and the new repeat context. */
  private applyNote(note: TakeOrigin, pos: Position): void {
    this.repeatScope = null;
    if (note === 'redoParagraph') {
      this.redoScope = {
        origin: 'redoParagraph',
        chapter: pos.chapter,
        paragraph: pos.paragraph,
      };
    } else if (note === 'redoChapter') {
      this.redoScope = { origin: 'redoChapter', chapter: pos.chapter, paragraph: null };
    } else {
      this.redoScope = null;
    }
  }

  private automaticOrigin(pos: Position, unit: UnitSetting): TakeOrigin {
    // 1. A repeat round that is already running covers every unit in it.
    if (this.repeatScope !== null) {
      if (repeatScopeMatches(this.repeatScope, pos)) return 'repeatSetting';
      this.repeatScope = null;
    }
    // 2. A repeat counter increased since the previous row.
    const nextScope = nextRepeatScope(this.previousPos, pos, unit);
    if (nextScope !== null) {
      this.repeatScope = nextScope;
      return 'repeatSetting';
    }
    // 3. A paragraph/chapter Redo still in progress covers its units.
    if (this.redoScope !== null) {
      if (redoScopeMatches(this.redoScope, pos)) return this.redoScope.origin;
      this.redoScope = null;
    }
    return 'first';
  }

  private clearScopes(): void {
    this.repeatScope = null;
    this.redoScope = null;
  }

  private openRow(pos: Position, unit: UnitSetting, text: string, origin: TakeOrigin): void {
    const entry: TakeEntry = {
      tMs: this.startMs === null ? 0 : Math.max(0, this.now() - this.startMs),
      text,
      chapter: pos.chapter + 1,
      paragraph: pos.paragraph + 1,
      sentence: pos.sentence + 1,
      play: takePlayNumber(pos, unit),
      origin,
      outcome: '',
      mark: '',
    };
    this.entries.push(entry);
    this.open = { entry, unitKey: takeUnitKey(pos, unit), playKey: takePlayKey(pos, unit) };
  }
}
