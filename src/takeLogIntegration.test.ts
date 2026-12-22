/**
 * Prompt 7: log-contents tests driven by the real playback engine.
 *
 * The engine, a fake Clock, a fake Speaker and (for Follow my voice) a fake
 * Listener produce real snapshots at exact times; the recorder observes them
 * exactly as App does. These tests pin what ends up in the log: time since
 * the session started, full unit text, play number, origins, outcomes and
 * marks.
 */
import { describe, expect, it } from 'vitest';
import { countWords, parseScript } from './parser';
import { PlaybackEngine, DEFAULT_SETTINGS } from './engine';
import type { Clock, Listener, ListenerHandlers, Speaker } from './engine';
import { TakeRecorder, effectiveUnitOf, unitTextAt } from './takeLog';
import type { TakeEntry } from './takeLog';

// --- the SPEC section 8 script and settings ---------------------------------

const EXAMPLE_SCRIPT = `# Intro
Hi there. Today I tested three tools, and one of them surprised me.

Let's start.

# Outro
Thanks for watching.`;

const EXAMPLE_A_SETTINGS = {
  mode: 'echo' as const,
  unit: 'phrase' as const,
  longestPhrase: 10,
  gapType: 'match' as const,
  gapMultiplier: 1.3,
  shortestGap: 1.0,
  paragraphPause: 2.0,
  chapterPause: 3.0,
  sentencePlays: 2,
  paragraphPlays: 1,
  chapterPlays: 1,
  speed: 1.0,
  countdown: 3,
};

const EXAMPLE_B_SETTINGS = {
  ...EXAMPLE_A_SETTINGS,
  unit: 'sentence' as const,
  sentencePlays: 1,
  paragraphPlays: 2,
};

// --- fakes ------------------------------------------------------------------

class FakeClock implements Clock {
  private t = 0;
  private nextId = 1;
  private timers = new Map<number, { at: number; fn: () => void }>();

  now(): number {
    return this.t;
  }

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId++;
    this.timers.set(id, { at: this.t + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(id: number): void {
    this.timers.delete(id);
  }

  advance(ms: number): void {
    const target = this.t + Math.max(0, ms);
    for (;;) {
      let bestId = -1;
      let bestAt = Infinity;
      for (const [id, tm] of this.timers) {
        if (tm.at <= target && (tm.at < bestAt || (tm.at === bestAt && id < bestId))) {
          bestAt = tm.at;
          bestId = id;
        }
      }
      if (bestId === -1) break;
      const tm = this.timers.get(bestId)!;
      this.timers.delete(bestId);
      this.t = bestAt;
      tm.fn();
    }
    this.t = target;
  }
}

interface SpeakCall {
  text: string;
  speakT: number;
  durMs: number;
  cancelled: boolean;
}

class FakeSpeaker implements Speaker {
  readonly calls: SpeakCall[] = [];

  constructor(private clock: FakeClock, private msPerWord = 300) {}

  speak(
    text: string,
    options: { voiceId?: string; speed: number },
    events: { onStart(): void; onEnd(): void; onError(e: Error): void },
  ): { cancel(): void } {
    const words = countWords(text);
    const durMs = Math.max(
      0,
      Math.round((words * this.msPerWord) / Math.max(options.speed, 0.01)),
    );
    const call: SpeakCall = { text, speakT: this.clock.now(), durMs, cancelled: false };
    this.calls.push(call);
    const ids: number[] = [];
    ids.push(
      this.clock.setTimeout(() => {
        if (!call.cancelled) events.onStart();
      }, 0),
    );
    ids.push(
      this.clock.setTimeout(() => {
        if (!call.cancelled) events.onEnd();
      }, durMs),
    );
    return {
      cancel: () => {
        call.cancelled = true;
        for (const id of ids) this.clock.clearTimeout(id);
      },
    };
  }
}

interface ListenCall {
  expected: string;
  handlers: ListenerHandlers;
  stopped: boolean;
}

class FakeListener implements Listener {
  readonly calls: ListenCall[] = [];

  listen(expectedText: string, handlers: ListenerHandlers): { stop(): void } {
    const call: ListenCall = { expected: expectedText, handlers, stopped: false };
    this.calls.push(call);
    return {
      stop: () => {
        call.stopped = true;
      },
    };
  }

  get active(): ListenCall | null {
    for (let i = this.calls.length - 1; i >= 0; i -= 1) {
      if (!this.calls[i].stopped) return this.calls[i];
    }
    return null;
  }
}

// --- harness ----------------------------------------------------------------

interface Harness {
  clock: FakeClock;
  speaker: FakeSpeaker;
  listener: FakeListener;
  engine: PlaybackEngine;
  recorder: TakeRecorder;
  /** Snapshots delivered to the end handler. */
  ended: TakeEntry[][];
}

function setup(
  scriptText: string,
  overrides: Partial<typeof DEFAULT_SETTINGS>,
): Harness {
  const clock = new FakeClock();
  const speaker = new FakeSpeaker(clock);
  const listener = new FakeListener();
  const settings = { ...DEFAULT_SETTINGS, ...overrides };
  const chapters = parseScript(scriptText);
  const engine = new PlaybackEngine(chapters, speaker, clock, settings, listener);
  const unit = effectiveUnitOf(settings);
  const ended: TakeEntry[][] = [];
  const recorder = new TakeRecorder(() => clock.now(), {
    onSessionEnd: (entries) => ended.push(entries),
  });
  engine.subscribe((snapshot) => {
    recorder.observe(snapshot, unit, (position) =>
      unitTextAt(chapters, settings, position, unit),
    );
  });
  return { clock, speaker, listener, engine, recorder, ended };
}

function advanceUntil(
  h: Pick<Harness, 'clock' | 'engine'>,
  predicate: () => boolean,
  limitMs = 60000,
): void {
  for (let elapsed = 0; elapsed < limitMs; elapsed += 50) {
    if (predicate()) return;
    h.clock.advance(50);
  }
  if (!predicate()) throw new Error('condition was never reached');
}

function entry(overrides: Partial<TakeEntry>): TakeEntry {
  return {
    tMs: 0,
    text: '',
    chapter: 1,
    paragraph: 1,
    sentence: 1,
    play: 1,
    origin: 'first',
    outcome: '',
    mark: '',
    ...overrides,
  };
}

// --- SPEC section 8 Example A ----------------------------------------------

describe('take log contents: SPEC example A (phrase units, sentence plays = 2)', () => {
  it('records every phrase play with its time, text, play and repeat-setting origin', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.recorder.startSession();
    h.engine.play();
    h.clock.advance(34000);
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended).toHaveLength(1);
    expect(h.ended[0]).toEqual([
      entry({ tMs: 3000, text: 'Hi there.', sentence: 1, play: 1 }),
      entry({
        tMs: 4600,
        text: 'Hi there.',
        sentence: 1,
        play: 2,
        origin: 'repeatSetting',
      }),
      entry({ tMs: 6200, text: 'Today I tested three tools,', sentence: 2, play: 1 }),
      entry({ tMs: 9650, text: 'and one of them surprised me.', sentence: 2, play: 1 }),
      entry({
        tMs: 13790,
        text: 'Today I tested three tools,',
        sentence: 2,
        play: 2,
        origin: 'repeatSetting',
      }),
      entry({
        tMs: 17240,
        text: 'and one of them surprised me.',
        sentence: 2,
        play: 2,
        origin: 'repeatSetting',
      }),
      entry({
        tMs: 23380,
        text: "Let's start.",
        paragraph: 2,
        sentence: 1,
        play: 1,
      }),
      entry({
        tMs: 24980,
        text: "Let's start.",
        paragraph: 2,
        sentence: 1,
        play: 2,
        origin: 'repeatSetting',
      }),
      entry({
        tMs: 29580,
        text: 'Thanks for watching.',
        chapter: 2,
        play: 1,
      }),
      entry({
        tMs: 31650,
        text: 'Thanks for watching.',
        chapter: 2,
        play: 2,
        origin: 'repeatSetting',
      }),
    ]);
  });
});

// --- SPEC section 8 Example B ----------------------------------------------

describe('take log contents: SPEC example B (sentence units, paragraph plays = 2)', () => {
  it('records the paragraph repeat rounds as repeat-setting rows', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_B_SETTINGS);
    h.recorder.startSession();
    h.engine.play();
    h.clock.advance(40000);
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended[0]).toEqual([
      entry({ tMs: 3000, text: 'Hi there.', sentence: 1, play: 1 }),
      entry({
        tMs: 4600,
        text: 'Today I tested three tools, and one of them surprised me.',
        sentence: 2,
        play: 1,
      }),
      entry({
        tMs: 14190,
        text: 'Hi there.',
        sentence: 1,
        play: 1,
        origin: 'repeatSetting',
      }),
      entry({
        tMs: 15790,
        text: 'Today I tested three tools, and one of them surprised me.',
        sentence: 2,
        play: 1,
        origin: 'repeatSetting',
      }),
      entry({
        tMs: 25380,
        text: "Let's start.",
        paragraph: 2,
        sentence: 1,
        play: 1,
      }),
      entry({
        tMs: 28980,
        text: "Let's start.",
        paragraph: 2,
        sentence: 1,
        play: 1,
        origin: 'repeatSetting',
      }),
      entry({
        tMs: 33580,
        text: 'Thanks for watching.',
        chapter: 2,
        play: 1,
      }),
      entry({
        tMs: 37650,
        text: 'Thanks for watching.',
        chapter: 2,
        play: 1,
        origin: 'repeatSetting',
      }),
    ]);
  });

  it('does not change engine speech when the take log observes it', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_B_SETTINGS);
    h.recorder.startSession();
    h.engine.play();
    h.clock.advance(40000);

    const clock = new FakeClock();
    const speaker = new FakeSpeaker(clock);
    const plain = new PlaybackEngine(
      parseScript(EXAMPLE_SCRIPT),
      speaker,
      clock,
      { ...DEFAULT_SETTINGS, ...EXAMPLE_B_SETTINGS },
    );
    plain.play();
    clock.advance(40000);

    expect(speaker.calls.map((c) => [c.speakT, c.durMs, c.text])).toEqual(
      h.speaker.calls.map((c) => [c.speakT, c.durMs, c.text]),
    );
    expect(plain.getSnapshot().state).toBe('finished');
    expect(clock.now()).toBe(h.clock.now());
  });
});

// --- Shadow mode and paragraph units ---------------------------------------

describe('take log contents: Shadow mode and paragraph units', () => {
  it('logs shadow sentences as sentence units even when Pause after each says phrase', () => {
    const h = setup(`# One
Hi there. Second line.`, {
      ...CONTROL_SETTINGS,
      mode: 'shadow',
      unit: 'phrase',
    });
    h.recorder.startSession();
    h.engine.play();
    h.clock.advance(8000);
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended[0].map((e) => [e.tMs, e.text, e.play, e.origin])).toEqual([
      [0, 'Hi there.', 1, 'first'],
      [600, 'Second line.', 1, 'first'],
    ]);
  });

  it('logs a paragraph unit once with its whole text and paragraph play numbers', () => {
    const h = setup(
      `# One
First sentence. Second sentence.

Third sentence.`,
      {
        ...CONTROL_SETTINGS,
        unit: 'paragraph',
        paragraphPlays: 2,
        paragraphPause: 0.5,
      },
    );
    h.recorder.startSession();
    h.engine.play();
    h.clock.advance(12000);
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended[0].map((e) => [e.tMs, e.text, e.paragraph, e.play, e.origin])).toEqual([
      [0, 'First sentence. Second sentence.', 1, 1, 'first'],
      [2200, 'First sentence. Second sentence.', 1, 2, 'repeatSetting'],
      [4400, 'Third sentence.', 2, 1, 'first'],
      [6000, 'Third sentence.', 2, 2, 'repeatSetting'],
    ]);
  });
});

// --- explicit controls ------------------------------------------------------

const CONTROL_SCRIPT = `# One
First sentence. Second sentence.

Third sentence.`;

const CONTROL_SETTINGS = {
  mode: 'echo' as const,
  unit: 'sentence' as const,
  longestPhrase: 10,
  gapType: 'fixed' as const,
  fixedGap: 0.5,
  paragraphPause: 0,
  chapterPause: 0,
  sentencePlays: 1,
  paragraphPlays: 1,
  chapterPlays: 1,
  speed: 1,
  countdown: 0,
};

describe('take log contents: controls', () => {
  it('logs Repeat as a new row of the same play, then continues', () => {
    const h = setup(`# One\nHello there. Second line.`, {
      ...CONTROL_SETTINGS,
      fixedGap: 2.0,
    });
    h.recorder.startSession();
    h.engine.play();
    advanceUntil(h, () => h.engine.getSnapshot().state === 'gap');
    h.clock.advance(400); // t = 1000, still in the gap
    h.recorder.note('repeat');
    h.engine.repeat();
    h.clock.advance(8000);

    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended[0]).toEqual([
      entry({ tMs: 0, text: 'Hello there.', sentence: 1, play: 1 }),
      entry({
        tMs: 1000,
        text: 'Hello there.',
        sentence: 1,
        play: 1,
        origin: 'repeat',
      }),
      entry({ tMs: 3600, text: 'Second line.', sentence: 2, play: 1 }),
    ]);
  });

  it('logs Redo paragraph for every unit of the redone paragraph, then returns to first', () => {
    const h = setup(CONTROL_SCRIPT, CONTROL_SETTINGS);
    h.recorder.startSession();
    h.engine.play();
    advanceUntil(
      h,
      () =>
        h.engine.getSnapshot().state === 'speaking' &&
        h.engine.getSnapshot().currentText === 'Second sentence.',
    );

    h.recorder.note('redoParagraph');
    h.engine.redoParagraph();
    h.clock.advance(8000);

    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(
      h.ended[0].map((e) => [e.tMs, e.text, e.origin]),
    ).toEqual([
      [0, 'First sentence.', 'first'],
      [1100, 'Second sentence.', 'first'],
      [1100, 'First sentence.', 'redoParagraph'],
      [2200, 'Second sentence.', 'redoParagraph'],
      [3300, 'Third sentence.', 'first'],
    ]);
  });

  it('logs Redo chapter for every unit of the redone chapter, then returns to first', () => {
    const h = setup(
      `# One
Alpha one.

Beta two.

# Two
Gamma three.`,
      CONTROL_SETTINGS,
    );
    h.recorder.startSession();
    h.engine.play();
    advanceUntil(
      h,
      () =>
        h.engine.getSnapshot().state === 'speaking' &&
        h.engine.getSnapshot().currentText === 'Beta two.',
    );

    h.recorder.note('redoChapter');
    h.engine.redoChapter();
    h.clock.advance(8000);

    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended[0].map((e) => [e.tMs, e.text, e.origin])).toEqual([
      [0, 'Alpha one.', 'first'],
      [1100, 'Beta two.', 'first'],
      [1100, 'Alpha one.', 'redoChapter'],
      [2200, 'Beta two.', 'redoChapter'],
      [3300, 'Gamma three.', 'first'],
    ]);
  });

  it('tags every unit of a chapter repeat round, then starts the next chapter as first', () => {
    const h = setup(
      `# One
Alpha one. Beta two.

# Two
Gamma three.`,
      { ...CONTROL_SETTINGS, chapterPlays: 2 },
    );
    h.recorder.startSession();
    h.engine.play();
    h.clock.advance(12000);
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended[0].map((e) => [e.tMs, e.text, e.origin])).toEqual([
      [0, 'Alpha one.', 'first'],
      [1100, 'Beta two.', 'first'],
      [2200, 'Alpha one.', 'repeatSetting'],
      [3300, 'Beta two.', 'repeatSetting'],
      [4400, 'Gamma three.', 'first'],
      [5500, 'Gamma three.', 'repeatSetting'],
    ]);
  });

  it('applies G/B marks to the unit being played or just played', () => {
    const h = setup(`# One\nHello there. Second line.`, {
      ...CONTROL_SETTINGS,
      fixedGap: 1.0,
    });
    h.recorder.startSession();
    h.engine.play();
    h.clock.advance(700); // first unit ended at 600; now in the gap
    expect(h.engine.getSnapshot().state).toBe('gap');
    h.recorder.mark('good');
    advanceUntil(
      h,
      () =>
        h.engine.getSnapshot().state === 'speaking' &&
        h.engine.getSnapshot().currentText === 'Second line.',
    );
    h.recorder.mark('bad');
    h.clock.advance(8000);
    expect(h.ended[0].map((e) => [e.text, e.mark])).toEqual([
      ['Hello there.', 'good'],
      ['Second line.', 'bad'],
    ]);
  });
});

// --- Follow my voice outcomes ----------------------------------------------

const FOLLOW_SCRIPT = `# One
Hi there.`;

const FOLLOW_SETTINGS = {
  ...CONTROL_SETTINGS,
  gapType: 'follow' as const,
  howItChecks: 'finish' as const,
};

function reachListening(h: Harness): ListenCall {
  advanceUntil(h, () => h.engine.getSnapshot().state === 'listening');
  const call = h.listener.active;
  if (call === null) throw new Error('the engine is not listening');
  return call;
}

function finishHeard(h: Harness, call: ListenCall): void {
  call.handlers.onSpeechStart();
  call.handlers.onSpeechEnd();
  h.clock.advance(800); // finishQuiet default 0.8 s
  expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
  h.clock.advance(400); // brief HEARD confirmation
}

describe('take log contents: Follow my voice outcomes', () => {
  it('records heard, with the time the unit was first spoken', () => {
    const h = setup(FOLLOW_SCRIPT, FOLLOW_SETTINGS);
    h.recorder.startSession();
    h.engine.play();
    finishHeard(h, reachListening(h));
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended[0]).toEqual([
      entry({ tMs: 0, text: 'Hi there.', outcome: 'heard' }),
    ]);
  });

  it('records replayed after an automatic replay and keeps one row; heard still wins', () => {
    const h = setup(FOLLOW_SCRIPT, FOLLOW_SETTINGS);
    h.recorder.startSession();
    h.engine.play();
    reachListening(h);
    h.clock.advance(8000); // silenceTimeout: the engine replays the line
    expect(h.speaker.calls.length).toBe(2); // a second spoken attempt
    expect(h.recorder.getEntries()).toHaveLength(1);
    expect(h.recorder.getEntries()[0].outcome).toBe('replayed');

    const call2 = reachListening(h);
    finishHeard(h, call2);
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended[0]).toHaveLength(1);
    expect(h.ended[0][0].outcome).toBe('heard');
  });

  it('records accepted by hand when Accept is pressed while listening', () => {
    const h = setup(FOLLOW_SCRIPT, FOLLOW_SETTINGS);
    h.recorder.startSession();
    h.engine.play();
    reachListening(h);
    h.recorder.noteAccepted();
    h.engine.accept();
    expect(h.recorder.getEntries()[0].outcome).toBe('accepted');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.ended[0][0].outcome).toBe('accepted');
  });

  it('leaves the outcome empty when Next moves on during listening', () => {
    const h = setup(
      `# One
Hi there. Second line.`,
      FOLLOW_SETTINGS,
    );
    h.recorder.startSession();
    h.engine.play();
    reachListening(h);
    h.engine.next();
    h.clock.advance(100);
    expect(h.recorder.getEntries()[0].outcome).toBe('');
    expect(h.recorder.getEntries()[1].text).toBe('Second line.');
  });
});
