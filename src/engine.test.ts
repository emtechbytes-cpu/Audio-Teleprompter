/**
 * Playback engine tests (SPEC sections 6, 7, 8).
 *
 * A fake Clock and a fake Speaker give exact control of time and speech
 * events, so the SPEC section 8 examples can be checked to the millisecond
 * with no real waiting.
 */
import { describe, expect, it } from 'vitest';
import { parseScript, countWords } from './parser';
import { PlaybackEngine, DEFAULT_SETTINGS, itemTimeoutMs } from './engine';
import type { Clock, Speaker, Listener, ListenerHandlers } from './engine';

// ---------------------------------------------------------------------------
// Script used by the SPEC section 8 examples
// ---------------------------------------------------------------------------

const EXAMPLE_SCRIPT = `# Intro
Hi there. Today I tested three tools, and one of them surprised me.

Let's start.

# Outro
Thanks for watching.`;

/** Fixed test values from SPEC section 8 ("even if the defaults in section 4
 * change"). */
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

// ---------------------------------------------------------------------------
// Fake Clock
// ---------------------------------------------------------------------------

class FakeClock implements Clock {
  private t = 0;
  private nextId = 1;
  private timers = new Map<number, { at: number; fn: () => void }>();

  now(): number { return this.t; }

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId++;
    this.timers.set(id, { at: this.t + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(id: number): void { this.timers.delete(id); }

  /** Move the virtual clock forward, firing every timer whose deadline is
   * reached, in deadline order. A timer scheduled by another timer at the
   * same or an earlier time also fires within the same advance. */
  advance(ms: number): void {
    const target = this.t + Math.max(0, ms);
    for (;;) {
      let bestId = -1;
      let bestAt = Infinity;
      for (const [id, tm] of this.timers) {
        if (tm.at <= target && (tm.at < bestAt || (tm.at === bestAt && id < bestId))) {
          bestAt = tm.at; bestId = id;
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

  get pendingTimerCount(): number { return this.timers.size; }
}

// ---------------------------------------------------------------------------
// Fake Speaker
// ---------------------------------------------------------------------------

interface FakeSpeakCall {
  text: string;
  speed: number;
  voiceId: string | undefined;
  speakT: number;      // clock time of the speak() call
  startT: number | null;
  endT: number | null;
  errorT: number | null;
  durMs: number;
  cancelled: boolean;
  events: { onStart(): void; onEnd(): void; onError(e: Error): void };
  timerIds: number[];
}

type SpeakerMode = 'auto' | 'silent' | 'stuck' | 'error';

class FakeSpeaker implements Speaker {
  readonly calls: FakeSpeakCall[] = [];
  mode: SpeakerMode = 'auto';
  onSpeak: ((call: FakeSpeakCall) => void) | null = null;

  constructor(private clock: FakeClock, private msPerWord = 300) {}

  speak(text: string, options: { voiceId?: string; speed: number }, events: { onStart(): void; onEnd(): void; onError(e: Error): void }): { cancel(): void } {
    const words = countWords(text);
    const durMs = Math.max(0, Math.round((words * this.msPerWord) / Math.max(options.speed, 0.01)));
    const call: FakeSpeakCall = {
      text,
      speed: options.speed,
      voiceId: options.voiceId,
      speakT: this.clock.now(),
      startT: null,
      endT: null,
      errorT: null,
      durMs,
      cancelled: false,
      events,
      timerIds: [],
    };
    this.calls.push(call);
    this.onSpeak?.(call);

    // The fake voice starts immediately (0 ms).
    const startId = this.clock.setTimeout(() => {
      if (call.cancelled || call.startT !== null) return;
      call.startT = this.clock.now();
      events.onStart();
    }, 0);
    call.timerIds.push(startId);

    if (this.mode === 'auto') {
      const endId = this.clock.setTimeout(() => {
        if (call.cancelled || call.endT !== null || call.errorT !== null) return;
        call.endT = this.clock.now();
        events.onEnd();
      }, durMs);
      call.timerIds.push(endId);
    } else if (this.mode === 'error') {
      const errId = this.clock.setTimeout(() => {
        if (call.cancelled || call.endT !== null || call.errorT !== null) return;
        call.errorT = this.clock.now();
        events.onError(new Error('the voice module exploded'));
      }, durMs);
      call.timerIds.push(errId);
    }
    // mode 'stuck' and 'silent': no end event. 'silent' also suppresses start.
    if (this.mode === 'silent') {
      this.clock.clearTimeout(startId);
      call.startT = null; // never starts
    }

    return {
      cancel: () => {
        call.cancelled = true;
        for (const id of call.timerIds) this.clock.clearTimeout(id);
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Test harness
// ---------------------------------------------------------------------------

type LogEntry = { t: number; kind: 'speak'; text: string; durMs: number } | { t: number; kind: 'state'; state: string; remainingMs: number | null; currentText: string; error: string | null };

interface Harness {
  clock: FakeClock;
  speaker: FakeSpeaker;
  engine: PlaybackEngine;
  log: LogEntry[];
  baseline: number;
}

function setup(scriptText: string, settings?: Partial<typeof DEFAULT_SETTINGS>, speakerMode: SpeakerMode = 'auto'): Harness {
  const clock = new FakeClock();
  const speaker = new FakeSpeaker(clock);
  speaker.mode = speakerMode;
  const engine = new PlaybackEngine(parseScript(scriptText), speaker, clock, settings);
  const log: LogEntry[] = [];
  engine.subscribe((s) => {
    log.push({ t: clock.now(), kind: 'state', state: s.state, remainingMs: s.remainingMs, currentText: s.currentText, error: s.error });
  });
  speaker.onSpeak = (c) => { log.push({ t: c.speakT, kind: 'speak', text: c.text, durMs: c.durMs }); };
  return { clock, speaker, engine, log, baseline: log.length };
}

function flatLog(h: Harness): string[] {
  return h.log.slice(h.baseline).map(e =>
    e.kind === 'speak'
      ? `${e.t} speak "${e.text}" ${e.durMs}ms`
      : `${e.t} ${e.state}${e.remainingMs !== null ? ` rem=${e.remainingMs}` : ''}${e.error ? ` err="${e.error}"` : ''}`
  );
}

function statePubs(h: Harness, state: string): Array<{ t: number; remainingMs: number | null; currentText: string; error: string | null }> {
  return h.log.slice(h.baseline).filter(e => e.kind === 'state' && e.state === state) as Array<{ t: number; remainingMs: number | null; currentText: string; error: string | null }>;
}

function speaks(h: Harness): FakeSpeakCall[] { return h.speaker.calls; }

// ---------------------------------------------------------------------------
// SPEC section 8, Example A
// ---------------------------------------------------------------------------

describe('SPEC section 8, Example A', () => {
  it('matches the exact sequence and times', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play();
    h.clock.advance(34000);

    const log = flatLog(h);
    expect(log).toEqual([
      '0 countdown rem=3000',
      '3000 speak "Hi there." 600ms',
      '3000 speaking',
      '3600 gap rem=1000',
      '4600 speak "Hi there." 600ms',
      '4600 speaking',
      '5200 gap rem=1000',
      '6200 speak "Today I tested three tools," 1500ms',
      '6200 speaking',
      '7700 gap rem=1950',
      '9650 speak "and one of them surprised me." 1800ms',
      '9650 speaking',
      '11450 gap rem=2340',
      '13790 speak "Today I tested three tools," 1500ms',
      '13790 speaking',
      '15290 gap rem=1950',
      '17240 speak "and one of them surprised me." 1800ms',
      '17240 speaking',
      '19040 gap rem=2340',
      '21380 boundaryPause rem=2000',
      '23380 speak "Let\'s start." 600ms',
      '23380 speaking',
      '23980 gap rem=1000',
      '24980 speak "Let\'s start." 600ms',
      '24980 speaking',
      '25580 gap rem=1000',
      '26580 boundaryPause rem=3000',
      '29580 speak "Thanks for watching." 900ms',
      '29580 speaking',
      '30480 gap rem=1170',
      '31650 speak "Thanks for watching." 900ms',
      '31650 speaking',
      '32550 gap rem=1170',
      '33720 finished',
    ]);

    expect(h.engine.getSnapshot().state).toBe('finished');
  });
});

// ---------------------------------------------------------------------------
// SPEC section 8, Example B
// ---------------------------------------------------------------------------

describe('SPEC section 8, Example B', () => {
  it('matches the exact sequence and times', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_B_SETTINGS);
    h.engine.play();
    h.clock.advance(40000);

    const log = flatLog(h);
    expect(log).toEqual([
      '0 countdown rem=3000',
      '3000 speak "Hi there." 600ms',
      '3000 speaking',
      '3600 gap rem=1000',
      '4600 speak "Today I tested three tools, and one of them surprised me." 3300ms',
      '4600 speaking',
      '7900 gap rem=4290',
      '12190 boundaryPause rem=2000',
      '14190 speak "Hi there." 600ms',
      '14190 speaking',
      '14790 gap rem=1000',
      '15790 speak "Today I tested three tools, and one of them surprised me." 3300ms',
      '15790 speaking',
      '19090 gap rem=4290',
      '23380 boundaryPause rem=2000',
      '25380 speak "Let\'s start." 600ms',
      '25380 speaking',
      '25980 gap rem=1000',
      '26980 boundaryPause rem=2000',
      '28980 speak "Let\'s start." 600ms',
      '28980 speaking',
      '29580 gap rem=1000',
      '30580 boundaryPause rem=3000',
      '33580 speak "Thanks for watching." 900ms',
      '33580 speaking',
      '34480 gap rem=1170',
      // The SPEC listing stops at the chapter pause; with paragraph plays = 2 the
      // Outro paragraph also plays twice, so the script finishes at 39.72 s.
      '35650 boundaryPause rem=2000',
      '37650 speak "Thanks for watching." 900ms',
      '37650 speaking',
      '38550 gap rem=1170',
      '39720 finished',
    ]);

    expect(h.engine.getSnapshot().state).toBe('finished');
  });
});

// ---------------------------------------------------------------------------
// Play counts 2×2×2
// ---------------------------------------------------------------------------

describe('play counts 2×2×2', () => {
  const PLAYS_SCRIPT = `# Only
Alpha beta. Gamma delta.`;

  it('runs each sentence, paragraph and chapter the right number of times', () => {
    const h = setup(PLAYS_SCRIPT, {
      ...EXAMPLE_A_SETTINGS,
      paragraphPlays: 2,
      chapterPlays: 2,
      paragraphPause: 0,
      chapterPause: 0,
    });
    h.engine.play();
    h.clock.advance(29000);

    const s = h.engine.getSnapshot();
    expect(s.state).toBe('finished');
    expect(s.plays.sentence.total).toBe(2);
    expect(s.plays.paragraph.total).toBe(2);
    expect(s.plays.chapter.total).toBe(2);

    // 16 speaks total: 2 chapter plays × 2 paragraph plays × 2 sentence plays × 2
    // sentences per paragraph play (zero-length boundary pauses add no time).
    const allSpeaks = speaks(h);
    expect(allSpeaks.length).toBe(16);
  });
});

// ---------------------------------------------------------------------------
// Gap formulas
// ---------------------------------------------------------------------------

describe('gap formulas', () => {
  it('speed 1.5 with matched gaps scales correctly', () => {
    const h = setup(EXAMPLE_SCRIPT, { ...EXAMPLE_A_SETTINGS, speed: 1.5, sentencePlays: 1 });
    h.engine.play();
    h.clock.advance(34000);

    const gapPubs = statePubs(h, 'gap');
    // "Hi there." 600ms at 1.5x -> 400ms, gap = max(1000, round(400×1.5×1.3)=780) = 1000
    expect(gapPubs[0].remainingMs).toBe(1000);
  });

  it('fixed gap ignores word count', () => {
    const h = setup(EXAMPLE_SCRIPT, { ...EXAMPLE_A_SETTINGS, gapType: 'fixed', fixedGap: 2.5, sentencePlays: 1 });
    h.engine.play();
    h.clock.advance(34000);

    const gapPubs = statePubs(h, 'gap');
    expect(gapPubs.every(g => g.remainingMs === 2500)).toBe(true);
  });

  it('shortest-gap limit floors the gap', () => {
    const h = setup(EXAMPLE_SCRIPT, { ...EXAMPLE_A_SETTINGS, shortestGap: 5.0, sentencePlays: 1 });
    h.engine.play();
    h.clock.advance(34000);

    const gapPubs = statePubs(h, 'gap');
    // "Hi there." 600ms, matched = 780ms, but floor = 5000ms
    expect(gapPubs[0].remainingMs).toBe(5000);
  });
});

// ---------------------------------------------------------------------------
// Shadow mode
// ---------------------------------------------------------------------------

describe('Shadow mode', () => {
  it('has no gaps and runs continuously', () => {
    const h = setup(EXAMPLE_SCRIPT, { ...EXAMPLE_A_SETTINGS, mode: 'shadow', sentencePlays: 1 });
    h.engine.play();
    h.clock.advance(34000);

    const gapPubs = statePubs(h, 'gap');
    expect(gapPubs.length).toBe(0);
    expect(h.engine.getSnapshot().state).toBe('finished');
  });
});

// ---------------------------------------------------------------------------
// Unit = Paragraph
// ---------------------------------------------------------------------------

describe('unit = Paragraph', () => {
  const PARA_SCRIPT = `# C
Alpha beta. Gamma delta.

Delta epsilon.`;

  it('sents within paragraph are continuous, one gap per paragraph', () => {
    const h = setup(PARA_SCRIPT, { ...EXAMPLE_A_SETTINGS, unit: 'paragraph', sentencePlays: 2 });
    h.engine.play();
    h.clock.advance(34000);

    const allSpeaks = speaks(h);
    // P0 has 2 sentences, P1 has 1; sentencePlays ignored, so 3 speaks total
    expect(allSpeaks.length).toBe(3);
    expect(h.engine.getSnapshot().state).toBe('finished');
  });
});

// ---------------------------------------------------------------------------
// Controls from every state (smoke matrix)
// ---------------------------------------------------------------------------

const STATES = ['idle', 'countdown', 'speaking', 'gap', 'boundaryPause', 'paused', 'finished', 'error'] as const;

function driveTo(state: (typeof STATES)[number], mode: SpeakerMode = 'auto'): Harness {
  const SMALL_SCRIPT = `# C
Alpha beta. Beta gamma.

Delta epsilon.`;
  const CTRL_SETTINGS = { ...EXAMPLE_A_SETTINGS, sentencePlays: 1, paragraphPlays: 1, chapterPlays: 1 };

  let h: Harness;
  if (state === 'idle') {
    h = setup(SMALL_SCRIPT, CTRL_SETTINGS, mode);
  } else if (state === 'error') {
    h = setup(SMALL_SCRIPT, CTRL_SETTINGS, 'stuck');
    h.engine.play();
    h.clock.advance(19000); // two lost-event timeouts on "Alpha beta." (8000 ms each)
  } else if (state === 'finished') {
    h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS, mode);
    h.engine.play();
    h.clock.advance(34000);
  } else {
    h = setup(SMALL_SCRIPT, CTRL_SETTINGS, mode);
    h.engine.play();
    if (state === 'speaking') h.clock.advance(3000);     // "Alpha beta." mid-speech
    if (state === 'gap') h.clock.advance(3600);          // in the unit gap
    if (state === 'boundaryPause') h.clock.advance(6200);// in the paragraph pause
    if (state === 'paused') { h.clock.advance(3000); h.engine.pause(); }
    // 'countdown': play() at t=0 and no time passes
  }
  expect(h.engine.getSnapshot().state).toBe(state);
  return h;
}

const CONTROLS = ['play', 'pause', 'resume', 'repeat', 'next', 'back', 'redoParagraph', 'redoChapter', 'jumpToSentence', 'jumpToChapter', 'stop'] as const;

describe('every control in every state', () => {
  for (const state of STATES) {
    for (const control of CONTROLS) {
      it(`${control}() from ${state} is safe`, () => {
        const h = driveTo(state);
        switch (control) {
          case 'play': h.engine.play(); break;
          case 'pause': h.engine.pause(); break;
          case 'resume': h.engine.resume(); break;
          case 'repeat': h.engine.repeat(); break;
          case 'next': h.engine.next(); break;
          case 'back': h.engine.back(); break;
          case 'redoParagraph': h.engine.redoParagraph(); break;
          case 'redoChapter': h.engine.redoChapter(); break;
          case 'jumpToSentence': h.engine.jumpToSentence(0, 0, 0); break;
          case 'jumpToChapter': h.engine.jumpToChapter(0); break;
          case 'stop': h.engine.stop(); break;
        }
        const s = h.engine.getSnapshot();
        expect(STATES).toContain(s.state);
        expect(s.remainingMs === null || s.remainingMs >= 0).toBe(true);
        // let time run on: no crash, no stray timers
        h.clock.advance(40000);
        const s2 = h.engine.getSnapshot();
        expect(STATES).toContain(s2.state);
      });
    }
  }
});

// ---------------------------------------------------------------------------
// Pause and resume semantics
// ---------------------------------------------------------------------------

describe('pause and resume', () => {
  it('pause during speech cancels the utterance and resume replays the unit', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play();
    h.clock.advance(3000);            // "Hi there." starts
    h.engine.pause();
    expect(h.engine.getSnapshot().state).toBe('paused');
    expect(h.speaker.calls[0].cancelled).toBe(true);
    h.clock.advance(5000);            // time passes while paused
    expect(h.speaker.calls.length).toBe(1);   // nothing new spoken
    h.engine.resume();
    expect(h.engine.getSnapshot().state).toBe('speaking');
    expect(h.speaker.calls.length).toBe(2);
    expect(h.speaker.calls[1].text).toBe('Hi there.');   // replayed from the start
  });

  it('pause during gap keeps the position and resume replays the unit just spoken', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play();
    h.clock.advance(3600);            // "Hi there." ended, gap running (ends 4600)
    expect(h.engine.getSnapshot().state).toBe('gap');
    h.engine.pause();
    expect(h.engine.getSnapshot().state).toBe('paused');
    h.clock.advance(5000);            // original gap end passes while paused
    expect(h.speaker.calls.length).toBe(1);  // gap did not resume on its own
    h.engine.resume();
    expect(h.speaker.calls.length).toBe(2);
    expect(h.speaker.calls[1].text).toBe('Hi there.');  // replays the unit just spoken
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('pause during countdown and resume restarts the countdown', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play();
    h.clock.advance(1000);            // 1 s into the 3 s countdown
    h.engine.pause();
    expect(h.engine.getSnapshot().state).toBe('paused');
    h.engine.resume();
    expect(h.engine.getSnapshot().state).toBe('countdown');
    h.clock.advance(2999);
    expect(h.speaker.calls.length).toBe(0);   // restarted: still counting
    h.clock.advance(1);
    expect(h.speaker.calls.length).toBe(1);   // full 3 s from resume
  });
});

// ---------------------------------------------------------------------------
// Rapid controls
// ---------------------------------------------------------------------------

describe('rapid controls', () => {
  it('five rapid play() presses from idle start exactly one run', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    for (let i = 0; i < 5; i++) h.engine.play();
    h.clock.advance(3000);
    expect(h.speaker.calls.length).toBe(1);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('five rapid pause() presses stay paused with one replay on resume', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play(); h.clock.advance(3000);
    for (let i = 0; i < 5; i++) h.engine.pause();
    expect(h.engine.getSnapshot().state).toBe('paused');
    h.engine.resume();
    expect(h.speaker.calls.length).toBe(2);
    for (let i = 0; i < 5; i++) h.engine.resume();   // extra resumes are no-ops
    expect(h.speaker.calls.length).toBe(2);
  });

  it('five rapid repeat() presses replay the unit each time without moving on', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play(); h.clock.advance(3000);
    const before = h.engine.getSnapshot();
    for (let i = 0; i < 5; i++) h.engine.repeat();
    expect(h.speaker.calls.length).toBe(6);           // original + 5 replays
    expect(h.speaker.calls.every(c => c.text === 'Hi there.')).toBe(true);
    const after = h.engine.getSnapshot();
    expect(after.position).toEqual(before.position);  // sentencePlay/item unchanged
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });
});

// ---------------------------------------------------------------------------
// Live settings changes
// ---------------------------------------------------------------------------

describe('live settings changes', () => {
  it('speed change mid-speech applies from the next item', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play(); h.clock.advance(3000);
    h.engine.setSettings({ speed: 1.5 });
    expect(h.speaker.calls[0].speed).toBe(1.0);          // current item keeps its speed
    h.clock.advance(600 + 1170 + 1);                     // item ends, matched gap at the new speed, replay speak
    const next = h.speaker.calls[1];
    expect(next.speed).toBe(1.5);
    expect(next.durMs).toBe(400);                        // 2 words at 1.5x
  });

  it('gapType change mid-speech applies to the next gap', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play(); h.clock.advance(3000);
    h.engine.setSettings({ gapType: 'fixed', fixedGap: 2.5 });
    h.clock.advance(600);           // item ends -> gap now fixed
    expect(statePubs(h, 'gap')[0].remainingMs).toBe(2500);
  });

  it('sentencePlays change mid-play adds a repeat', () => {
    const h = setup(EXAMPLE_SCRIPT, { ...EXAMPLE_A_SETTINGS, sentencePlays: 1 });
    h.engine.play(); h.clock.advance(3000);   // "Hi there." play 1 of 1
    h.engine.setSettings({ sentencePlays: 2 });
    h.clock.advance(600 + 1000 + 1);          // gap ends -> now repeats instead of advancing
    expect(h.speaker.calls.length).toBe(2);
    expect(h.speaker.calls[1].text).toBe('Hi there.');   // repeated, not the next sentence
  });

  it('unit change mid-speech restarts the current sentence with the new structure', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play();
    h.clock.advance(6200);   // speaking "Today I tested three tools," (item 0 of 2)
    expect(h.speaker.calls[h.speaker.calls.length-1].text).toBe('Today I tested three tools,');
    h.engine.setSettings({ unit: 'sentence' });
    expect(h.engine.getSnapshot().state).toBe('speaking');
    const last = h.speaker.calls[h.speaker.calls.length-1];
    expect(last.text).toBe('Today I tested three tools, and one of them surprised me.');  // whole sentence now
  });
});

// ---------------------------------------------------------------------------
// Lost, duplicate and late end events
// ---------------------------------------------------------------------------

describe('lost, duplicate and late end events', () => {
  it('a late end event after a cancel is ignored', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play(); h.clock.advance(3000);
    const stale = h.speaker.calls[0];
    h.engine.pause();
    stale.events.onEnd();          // late end from the cancelled utterance
    h.clock.advance(10000);
    expect(h.engine.getSnapshot().state).toBe('paused');
    expect(h.speaker.calls.length).toBe(1);
  });

  it('an end event that arrives twice advances once', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS);
    h.engine.play(); h.clock.advance(3000);
    const call = h.speaker.calls[0];
    call.events.onEnd();   // first (manual, early)
    call.events.onEnd();   // duplicate — must be ignored
    h.clock.advance(1001); // gap (1000) ends -> replay starts (replay ends at 4600)
    // the duplicate advanced nothing: one gap so far, one replay speak
    expect(statePubs(h, 'gap').length).toBe(1);
    expect(h.speaker.calls.length).toBe(2);
    expect(h.speaker.calls[1].text).toBe('Hi there.');
  });

  it('a lost end event retries once and then goes to the error state', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS, 'stuck');
    h.engine.play();
    h.clock.advance(3000);                 // "Hi there." starts (no end ever)
    const timeout = itemTimeoutMs(2, 1.0); // 8000 ms for 2 words at speed 1
    h.clock.advance(timeout - 1);
    expect(h.speaker.calls.length).toBe(1);          // not yet
    expect(h.engine.getSnapshot().state).toBe('speaking');
    h.clock.advance(1);                              // timeout fires
    expect(h.speaker.calls.length).toBe(2);          // retried once
    expect(h.speaker.calls[1].text).toBe('Hi there.');
    expect(h.speaker.calls[0].cancelled).toBe(true);
    expect(h.engine.getSnapshot().state).toBe('speaking');
    h.clock.advance(timeout);               // retry also times out
    expect(h.engine.getSnapshot().state).toBe('error');
    const snap = h.engine.getSnapshot();
    expect(snap.error).toBeTruthy();
  });

  it('a speaker error goes straight to the error state without retry', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS, 'error');
    h.engine.play();
    h.clock.advance(3000 + 600);   // "Hi there." errors at its end time
    expect(h.engine.getSnapshot().state).toBe('error');
    expect(h.speaker.calls.length).toBe(1);   // no retry for speaker errors
    expect(h.engine.getSnapshot().error).toBeTruthy();
  });

  it('after an error, resume retries and playback recovers', () => {
    const h = setup(EXAMPLE_SCRIPT, EXAMPLE_A_SETTINGS, 'stuck');
    h.engine.play();
    h.clock.advance(3000 + 8000 + 8000);   // two lost timeouts -> error
    expect(h.engine.getSnapshot().state).toBe('error');
    h.speaker.mode = 'auto';               // the voice recovers
    h.engine.resume();
    expect(h.engine.getSnapshot().state).toBe('speaking');
    h.clock.advance(34000);
    expect(h.engine.getSnapshot().state).toBe('finished');
  });
});

// ---------------------------------------------------------------------------
// Edge scripts
// ---------------------------------------------------------------------------

describe('edge scripts', () => {
  it('empty script finishes immediately', () => {
    const h = setup('', EXAMPLE_A_SETTINGS);
    h.engine.play();
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.speaker.calls.length).toBe(0);
  });

  it('whitespace-only script finishes immediately', () => {
    const h = setup('   \n\n  ', EXAMPLE_A_SETTINGS);
    h.engine.play();
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.speaker.calls.length).toBe(0);
  });

  it('one-word script plays and finishes', () => {
    const h = setup('Hello.', { ...EXAMPLE_A_SETTINGS, sentencePlays: 1 });
    h.engine.play();
    h.clock.advance(34000);
    expect(h.speaker.calls.length).toBe(1);
    expect(h.speaker.calls[0].text).toBe('Hello.');
    expect(h.engine.getSnapshot().state).toBe('finished');
  });

  it('directions-only script finishes immediately', () => {
    const h = setup('[hold up phone]', EXAMPLE_A_SETTINGS);
    h.engine.play();
    expect(h.engine.getSnapshot().state).toBe('finished');
    expect(h.speaker.calls.length).toBe(0);
  });

  it('directions paragraph between speakable paragraphs adds no pause', () => {
    const h = setup(`# A
Hello there.

[clap]

# B
Bye now.`, { ...EXAMPLE_A_SETTINGS, sentencePlays: 1 });
    h.engine.play();
    h.clock.advance(34000);

    const allSpeaks = speaks(h);
    expect(allSpeaks.length).toBe(2);
    expect(allSpeaks[0].text).toBe('Hello there.');
    expect(allSpeaks[1].text).toBe('Bye now.');
    expect(h.engine.getSnapshot().state).toBe('finished');
  });

  it('directions sentence within a paragraph is skipped', () => {
    // A direction on its own line is its own sentence and is skipped with no pause.
    // (An inline direction inside a sentence stays part of that sentence and is
    // simply stripped from the spoken text — see the parser tests.)
    const h = setup(`# C
Hello there.
[clap]
Bye now.`, { ...EXAMPLE_A_SETTINGS, sentencePlays: 1 });
    h.engine.play();
    h.clock.advance(34000);

    const allSpeaks = speaks(h);
    expect(allSpeaks.length).toBe(2);
    expect(allSpeaks[0].text).toBe('Hello there.');
    expect(allSpeaks[1].text).toBe('Bye now.');
    expect(h.engine.getSnapshot().state).toBe('finished');
  });

  it('empty chapter is skipped', () => {
    const h = setup(`# Intro

# Body
Hello there.`, { ...EXAMPLE_A_SETTINGS, sentencePlays: 1 });
    h.engine.play();
    h.clock.advance(34000);

    const allSpeaks = speaks(h);
    expect(allSpeaks.length).toBe(1);
    expect(allSpeaks[0].text).toBe('Hello there.');
    expect(h.engine.getSnapshot().state).toBe('finished');
  });
});

// ---------------------------------------------------------------------------
// Prompt 4: "Follow my voice" — the listening state.
//
// Everything here uses a fake Listener and the fake Clock, per the brief. The
// listener never decides anything: it records what the engine asked it to
// listen for and hands back the handlers so a test can act as the user. Every
// timeout and every heard/not-heard decision stays in the engine, on the
// FakeClock, so these tests measure the engine's behaviour and nothing else.
// ---------------------------------------------------------------------------

/** A scripted microphone. See the Listener doc in engine.ts. */
interface FakeListenCall {
  expected: string;
  handlers: ListenerHandlers;
  stopped: boolean;
}

class FakeListener implements Listener {
  readonly calls: FakeListenCall[] = [];
  /** Set to make listen() throw, as a refused permission or a dead device would. */
  throwOnListen: string | null = null;

  listen(expectedText: string, handlers: ListenerHandlers): { stop(): void } {
    if (this.throwOnListen !== null) throw new Error(this.throwOnListen);
    const call: FakeListenCall = { expected: expectedText, handlers, stopped: false };
    this.calls.push(call);
    return {
      stop: () => {
        call.stopped = true;
      },
    };
  }

  /** The listening session in progress, if any. */
  get active(): FakeListenCall | null {
    for (let i = this.calls.length - 1; i >= 0; i -= 1) {
      if (!this.calls[i].stopped) return this.calls[i];
    }
    return null;
  }
}

const FOX_SCRIPT = `# Words
The quick brown fox jumps over the lazy dog.

Thanks for watching.`;

const NUMBERS_SCRIPT = `# N
I tested three tools today.

Thanks for watching.`;

const CONTRACTION_SCRIPT = `# C
It's fine.

Thanks for watching.`;

const NAME_SCRIPT = `# N
Meredith called the meeting.

Thanks for watching.`;

const ONE_SCRIPT = `# O
Stop.

Thanks for watching.`;

const SINGLE_SCRIPT = `# Only
Say it now.`;

/** Echo + Follow my voice, no countdown, on the SPEC section 8 example script. */
const FOLLOW_A = { ...EXAMPLE_A_SETTINGS, gapType: 'follow' as const, countdown: 0 };
/** The same, but each sentence is played once (cleaner positions for Back). */
const FOLLOW_A_1 = { ...FOLLOW_A, sentencePlays: 1 };
/** "Check my words" instead of "Listen for me to finish". */
const FOLLOW_WORDS = { ...FOLLOW_A, howItChecks: 'words' as const };

interface ListenHarness {
  clock: FakeClock;
  speaker: FakeSpeaker;
  listener: FakeListener;
  engine: PlaybackEngine;
  /** How many publishes happened; levels must not cause any. */
  pubs: number;
  /** Every listening phase ever published, in order. */
  phases: string[];
}

function setupFollow(scriptText: string, settings?: Partial<typeof DEFAULT_SETTINGS>): ListenHarness {
  const clock = new FakeClock();
  const speaker = new FakeSpeaker(clock);
  const listener = new FakeListener();
  const engine = new PlaybackEngine(parseScript(scriptText), speaker, clock, settings, listener);
  const h: ListenHarness = { clock, speaker, listener, engine, pubs: 0, phases: [] };
  engine.subscribe((s) => {
    h.pubs += 1;
    if (s.listening) h.phases.push(s.listening.phase);
  });
  return h;
}

/** Play and advance until the engine reaches the first unit's listening state. */
function firstListening(h: ListenHarness): void {
  h.engine.play();
  for (let t = 0; t < 20000; t += 50) {
    h.clock.advance(50);
    const st = h.engine.getSnapshot().state;
    if (st === 'listening' || st === 'paused' || st === 'error') return;
  }
  throw new Error('never reached the listening state');
}

/** "Listen for me to finish": speak a burst, stay quiet for finishQuiet, dwell on HEARD. */
function hearCurrent(h: ListenHarness): void {
  const call = h.listener.active;
  if (call === null) throw new Error('the engine is not listening');
  call.handlers.onSpeechStart();
  call.handlers.onSpeechEnd();
  h.clock.advance(800); // finishQuiet default: 0.8 s
  expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
  h.clock.advance(400); // HEARD_CONFIRM_MS
}

describe('Follow my voice: the listening state', () => {
  it('never listens when the gap type is timed (the oracle holds)', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, { ...EXAMPLE_A_SETTINGS, countdown: 0 });
    h.engine.play();
    h.clock.advance(34000); // the whole SPEC section 8 Example A run
    expect(h.listener.calls.length).toBe(0);
    expect(h.engine.getSnapshot().state).not.toBe('listening');
    expect(h.engine.getSnapshot().listening ?? null).toBe(null);
  });

  it('is heard the first time, and every play of a repeated unit is heard', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    expect(h.engine.getSnapshot().state).toBe('listening');
    const call1 = h.listener.active;
    expect(call1).not.toBeNull();
    expect(call1!.expected).toBe('Hi there.');
    expect(h.listener.calls.length).toBe(1);

    call1!.handlers.onSpeechStart();
    call1!.handlers.onSpeechEnd();
    h.clock.advance(799); // finishQuiet is 0.8 s: not yet
    expect(h.engine.getSnapshot().listening?.phase).toBe('your-turn');
    h.clock.advance(1);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    expect(call1!.stopped).toBe(true); // the microphone is put away
    h.clock.advance(400);

    // sentencePlays is 2: the same phrase is played again, and the second
    // play must be heard too — the app never moves on by itself.
    expect(h.engine.getSnapshot().state).toBe('speaking');
    expect(h.speaker.calls.length).toBe(2);
    h.clock.advance(600); // the second play ends
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.listener.calls.length).toBe(2);

    hearCurrent(h);
    expect(h.engine.getSnapshot().state).toBe('speaking'); // now on to the next sentence
    expect(h.speaker.calls.length).toBe(3);
  });

  it('is heard after one replay when the first try was silent', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    h.clock.advance(8000); // said nothing for silenceTimeout
    expect(h.speaker.calls.length).toBe(2); // the line was replayed
    h.clock.advance(700); // the replay finishes
    expect(h.engine.getSnapshot().state).toBe('listening');
    const call2 = h.listener.active;
    expect(call2).not.toBeNull();
    expect(h.engine.getSnapshot().listening?.replays).toBe(1);

    call2!.handlers.onSpeechStart();
    call2!.handlers.onSpeechEnd();
    h.clock.advance(800);
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
    expect(h.speaker.calls.length).toBe(3);
  });

  it('never moves on by itself when the line is never heard', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    // Two replays, then it stops replaying and keeps listening.
    h.clock.advance(8700);
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.listener.calls.length).toBe(2);
    h.clock.advance(8700);
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.listener.calls.length).toBe(3);
    h.clock.advance(8700); // the third silence: no more replays
    const s = h.engine.getSnapshot();
    expect(s.state).toBe('listening');
    expect(s.listening?.phase).toBe('try-again');
    expect(h.speaker.calls.length).toBe(3);

    // A minute more of silence: still waiting, never skipping ahead.
    h.clock.advance(120000);
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.engine.getSnapshot().listening?.phase).toBe('try-again');

    // Only the user can move on now.
    h.engine.accept();
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words: a result arriving during a new burst does not start a replay timer', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    // First half of the line, then a 400 ms breath, then another burst.
    call.handlers.onSpeechStart();
    call.handlers.onSpeechEnd();
    h.clock.advance(400);
    call.handlers.onSpeechStart();
    h.clock.advance(100);
    // The first result arrives 500 ms after the first half ended — while the
    // user is speaking the second burst.
    call.handlers.onWords(['the', 'quick']);
    expect(h.engine.getSnapshot().state).toBe('listening');
    h.clock.advance(4500); // still speaking; passed noWordsTimeout and wordsQuiet
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.speaker.calls.length).toBe(1); // the app must not speak over the user
    expect(h.engine.getSnapshot().listening?.phase).toBe('your-turn');
    expect(h.engine.getSnapshot().listening?.checking).toBe(false);

    // Only after the user stops can the line be heard.
    call.handlers.onWords([
      'the',
      'quick',
      'brown',
      'fox',
      'jumps',
      'over',
      'the',
      'lazy',
      'dog',
    ]);
    call.handlers.onSpeechEnd();
    h.clock.advance(600);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
  });

  it('words: an empty result while speaking does not start a replay timer', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onSpeechEnd();
    call.handlers.onWordsPending?.(true);
    h.clock.advance(400);
    call.handlers.onSpeechStart(); // a new burst begins
    h.clock.advance(100);
    call.handlers.onWordsPending?.(false); // no result; while still speaking
    h.clock.advance(10000);
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.speaker.calls.length).toBe(1);
    expect(h.engine.getSnapshot().listening?.phase).toBe('your-turn');
  });

  it('keeps the replay counter at two when replays are exhausted', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    h.clock.advance(8700);
    h.clock.advance(8700);
    h.clock.advance(8700);
    const s = h.engine.getSnapshot();
    expect(s.state).toBe('listening');
    expect(s.listening?.phase).toBe('try-again');
    expect(s.listening?.replays).toBe(2); // never "Replay 3 of 2"
  });

  it('a successful Resume clears the old microphone error', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onError('The microphone module failed.');
    expect(h.engine.getSnapshot().state).toBe('paused');
    expect(h.engine.getSnapshot().error).not.toBeNull();
    h.engine.resume();
    const s = h.engine.getSnapshot();
    expect(s.state).toBe('speaking');
    expect(s.error).toBeNull();
  });

  it('survives a long hesitation mid-line: the silence clock waits for the speaker', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    const call1 = h.listener.active!;
    call1.handlers.onSpeechStart();
    // Starting to speak cancels the "say nothing" timer, so 30 s of silence
    // in the middle of a line cannot trigger a replay.
    h.clock.advance(30000);
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.listener.calls.length).toBe(1);
    call1.handlers.onSpeechEnd();
    h.clock.advance(800);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('reports microphone levels without publishing, and still hears speech', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    const call1 = h.listener.active!;
    const pubsBefore = h.pubs;
    call1.handlers.onLevel(0.02);
    call1.handlers.onLevel(0.7);
    expect(h.engine.getSnapshot().listening?.level).toBe(0.7);
    expect(h.pubs).toBe(pubsBefore); // the screen reads levels on its own tick
    call1.handlers.onSpeechStart();
    call1.handlers.onSpeechEnd();
    h.clock.advance(800);
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  // --- "Check my words" ---------------------------------------------------

  it('words: an exact line is heard after the quiet pause', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    expect(call.expected).toBe('The quick brown fox jumps over the lazy dog.');
    call.handlers.onSpeechStart();
    call.handlers.onWords(['the', 'Quick', 'brown', 'fox', 'jumps', 'over', 'the', 'lazy', 'dog.']);
    call.handlers.onSpeechEnd();
    const s = h.engine.getSnapshot();
    // matchedWords lists each unique word heard once, in line order: "the"
    // appears twice in the line but once in the list. The match itself
    // counts 9 of 9 words (fraction 1), which is what moves the engine on.
    expect(s.listening?.matchedWords).toEqual(['the', 'quick', 'brown', 'fox', 'jumps', 'over', 'lazy', 'dog']);
    expect(s.listening?.missedWords).toEqual([]);
    h.clock.advance(599); // wordsQuiet is 0.6 s
    expect(h.engine.getSnapshot().state).toBe('listening');
    h.clock.advance(1);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words arriving after speech end tighten the wait instead of timing out', () => {
    // Part C's recogniser answers after the user has stopped talking: the
    // engine armed noWordsTimeout (2.5 s) at speech end. Matched words must
    // re-arm the wait to wordsQuiet, so the next line follows about a second
    // after speech end instead of forcing a replay.
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onSpeechEnd(); // the recogniser is still transcribing
    h.clock.advance(1000); // noWordsTimeout has not fired yet
    expect(h.engine.getSnapshot().state).toBe('listening');
    call.handlers.onWords(['the', 'quick', 'brown', 'fox', 'jumps', 'over', 'the', 'lazy', 'dog.']);
    h.clock.advance(599);
    expect(h.engine.getSnapshot().state).toBe('listening');
    h.clock.advance(1);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
    expect(h.listener.calls.length).toBe(1); // no replay was needed
  });

  it('words: one word misheard still passes at Normal strictness', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onWords(['the', 'quick', 'brown', 'fox', 'jumped', 'over', 'the', 'lazy', 'dog']);
    call.handlers.onSpeechEnd();
    h.clock.advance(600);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    // 'jumped' is two edits from 'jumps', so it is reported as missed, but
    // 8 of 9 words is enough at 70%.
    expect(h.engine.getSnapshot().listening?.missedWords.length).toBe(1);
    expect(h.engine.getSnapshot().listening?.missedWords[0].toLowerCase()).toBe('jumps');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words: a missing ending replays the line, then the full line is heard', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    let call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onWords(['the', 'quick', 'brown', 'fox', 'jumps']);
    call.handlers.onSpeechEnd();
    // 5 of 9 words is not enough, and the last two words were not heard.
    h.clock.advance(2500); // noWordsTimeout
    expect(h.engine.getSnapshot().state).toBe('speaking'); // the line is replayed
    expect(h.speaker.calls.length).toBe(2);
    h.clock.advance(2800); // the replay finishes
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.engine.getSnapshot().listening?.replays).toBe(1);
    call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onWords(['the', 'quick', 'brown', 'fox', 'jumps', 'over', 'the', 'lazy', 'dog']);
    call.handlers.onSpeechEnd();
    h.clock.advance(600); // wordsQuiet
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words: the wrong line replays and never passes', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onWords(['yes', 'it', 'is', 'fine', 'okay', 'good', 'now', 'sure', 'nope']);
    call.handlers.onSpeechEnd();
    h.clock.advance(2500); // not enough words -> replay
    expect(h.engine.getSnapshot().state).toBe('speaking');
    expect(h.speaker.calls.length).toBe(2);
  });

  it('words: "three" and "3" are the same word', () => {
    const h = setupFollow(NUMBERS_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    expect(call.expected).toBe('I tested three tools today.');
    call.handlers.onSpeechStart();
    call.handlers.onWords(['I', 'tested', '3', 'tools', 'today']);
    call.handlers.onSpeechEnd();
    h.clock.advance(600);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words: "it\'s" and "it is" are the same words', () => {
    const h = setupFollow(CONTRACTION_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onWords(['it', 'is', 'fine']);
    call.handlers.onSpeechEnd();
    h.clock.advance(600);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words: a misheard name is missed but the line still passes', () => {
    const h = setupFollow(NAME_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onWords(['Maradith', 'called', 'the', 'meeting']);
    call.handlers.onSpeechEnd();
    h.clock.advance(600);
    // 3 of 4 words is enough at 70%; the name is reported as missed.
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    expect(h.engine.getSnapshot().listening?.missedWords.length).toBe(1);
    expect(h.engine.getSnapshot().listening?.missedWords[0].toLowerCase()).toBe('meredith');
  });

  it('words: a one-word line matches ignoring capitals', () => {
    const h = setupFollow(ONE_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    expect(call.expected).toBe('Stop.');
    call.handlers.onSpeechStart();
    call.handlers.onWords(['stop']);
    call.handlers.onSpeechEnd();
    h.clock.advance(600);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words: a different single word never passes a one-word line', () => {
    const h = setupFollow(ONE_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onWords(['go']);
    call.handlers.onSpeechEnd();
    h.clock.advance(2500); // a one-word line always needs a match -> replay
    expect(h.engine.getSnapshot().state).toBe('speaking');
    expect(h.speaker.calls.length).toBe(2);
  });

  it('words: a restarted line counts on the second attempt', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onWords(['the', 'quick', 'brown']); // a stumble
    call.handlers.onWords(['the', 'quick', 'brown', 'fox', 'jumps', 'over', 'the', 'lazy', 'dog']); // restarted
    call.handlers.onSpeechEnd();
    h.clock.advance(600);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words: does not replay while recognition is pending, then asks after a long wait', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onSpeechEnd();
    call.handlers.onWordsPending?.(true);

    // The 2.5 s "no words" timer must not fire while the recogniser works.
    h.clock.advance(2500);
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.speaker.calls.length).toBe(1); // the line was not replayed
    expect(h.engine.getSnapshot().listening?.checking).toBe(true);

    // A generous maximum wait eventually asks again; it still never skips.
    h.clock.advance(60000);
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.speaker.calls.length).toBe(1);
    expect(h.engine.getSnapshot().listening?.phase).toBe('try-again');
    expect(h.engine.getSnapshot().listening?.checking).toBe(false);

    // Accept keeps working while it was checking, and after the long wait.
    h.engine.accept();
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words: Accept still works while recognition is pending', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onSpeechEnd();
    call.handlers.onWordsPending?.(true);
    h.clock.advance(1000);
    expect(h.engine.getSnapshot().listening?.checking).toBe(true);
    h.engine.accept();
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    expect(h.engine.getSnapshot().listening?.checking).toBe(false);
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('words: a result arriving after Checking clears the checking state', () => {
    const h = setupFollow(FOX_SCRIPT, FOLLOW_WORDS);
    firstListening(h);
    const call = h.listener.active!;
    call.handlers.onSpeechStart();
    call.handlers.onSpeechEnd();
    call.handlers.onWordsPending?.(true);
    h.clock.advance(1000);
    expect(h.engine.getSnapshot().listening?.checking).toBe(true);

    call.handlers.onWords(['the', 'quick', 'brown', 'fox', 'jumps', 'over', 'the', 'lazy', 'dog']);
    expect(h.engine.getSnapshot().listening?.checking).toBe(false);
    h.clock.advance(600);
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  // --- controls while listening -------------------------------------------

  it('Pause during listening stops the microphone, and Resume re-speaks the unit', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    const call1 = h.listener.active!;
    h.engine.pause();
    expect(h.engine.getSnapshot().state).toBe('paused');
    expect(call1.stopped).toBe(true);
    expect(h.engine.getSnapshot().listening ?? null).toBe(null);
    h.engine.resume();
    expect(h.engine.getSnapshot().state).toBe('speaking'); // the unit is spoken again
    expect(h.speaker.calls.length).toBe(2);
  });

  it('Next during listening moves to the next unit and stops the microphone', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    const call1 = h.listener.active!;
    h.engine.next();
    expect(call1.stopped).toBe(true);
    expect(h.engine.getSnapshot().state).toBe('speaking');
    expect(h.speaker.calls.length).toBe(2);
    expect(h.speaker.calls[1].text).not.toBe('Hi there.');
  });

  it('Back during listening re-speaks the previous unit', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A_1);
    firstListening(h);
    hearCurrent(h); // sentence 0 done -> sentence 1 begins
    expect(h.engine.getSnapshot().state).toBe('speaking');
    h.clock.advance(3200); // sentence 1's first phrase is spoken (<= 10 words)
    expect(h.engine.getSnapshot().state).toBe('listening');
    const call2 = h.listener.active!;
    h.engine.back();
    expect(call2.stopped).toBe(true);
    expect(h.engine.getSnapshot().state).toBe('speaking');
    expect(h.speaker.calls.length).toBe(3);
    expect(h.speaker.calls[2].text).toBe('Hi there.');
  });

  it('Repeat during listening re-speaks the same unit', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    const call1 = h.listener.active!;
    h.engine.repeat();
    expect(call1.stopped).toBe(true);
    expect(h.engine.getSnapshot().state).toBe('speaking');
    expect(h.speaker.calls.length).toBe(2);
    expect(h.speaker.calls[1].text).toBe('Hi there.');
  });

  it('Stop during listening ends everything', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    const call1 = h.listener.active!;
    h.engine.stop();
    expect(call1.stopped).toBe(true);
    expect(h.engine.getSnapshot().state).toBe('idle');
    expect(h.engine.getSnapshot().listening ?? null).toBe(null);
  });

  it('Play is a no-op while listening, and Accept only acts while listening', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    h.engine.play();
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.speaker.calls.length).toBe(1);

    const h2 = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    h2.engine.play();
    h2.clock.advance(300); // mid-speech: not listening yet
    h2.engine.accept();
    expect(h2.engine.getSnapshot().state).toBe('speaking'); // ignored
    h2.clock.advance(300); // the unit ends -> listening
    expect(h2.engine.getSnapshot().state).toBe('listening');
    h2.engine.accept();
    h2.clock.advance(400);
    expect(h2.engine.getSnapshot().state).toBe('speaking');
    expect(h2.speaker.calls.length).toBe(2);
  });

  // --- late results ---------------------------------------------------------

  it('late microphone results after Next are ignored', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A_1);
    firstListening(h);
    const call1 = h.listener.active!;
    h.engine.next(); // interrupts listening; the handle is stopped
    call1.handlers.onSpeechStart(); // late, from the previous line
    call1.handlers.onWords(['Hi', 'there']);
    call1.handlers.onSpeechEnd();
    h.clock.advance(15000);
    expect(h.phases).not.toContain('heard'); // nothing the stale handle said counted
    expect(h.engine.getSnapshot().state).toBe('listening'); // the natural path: replayed once
    expect(h.speaker.calls.length).toBe(3);
  });

  it('late microphone results after Pause are ignored', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A_1);
    firstListening(h);
    const call1 = h.listener.active!;
    h.engine.pause();
    call1.handlers.onSpeechStart();
    call1.handlers.onSpeechEnd();
    h.clock.advance(30000);
    expect(h.engine.getSnapshot().state).toBe('paused');
    expect(h.phases).not.toContain('heard');
    expect(h.speaker.calls.length).toBe(1);
  });

  // --- changing settings mid-playback --------------------------------------

  it('changing the gap type during playback applies from the next unit end', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    h.engine.setSettings({ gapType: 'fixed' });
    // The change does not disturb the listening session in progress.
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.listener.calls.length).toBe(1);
    hearCurrent(h);
    expect(h.engine.getSnapshot().state).toBe('speaking'); // sentencePlays 2: next play
    h.clock.advance(600); // that play ends
    expect(h.engine.getSnapshot().state).toBe('gap'); // a timed gap now, not listening
    expect(h.listener.calls.length).toBe(1); // no second listening session
  });

  it('switching from a timed gap to Follow my voice listens from the next unit end', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, { ...EXAMPLE_A_SETTINGS, countdown: 0, gapType: 'fixed' });
    h.engine.play();
    for (let t = 0; t < 5000; t += 50) {
      h.clock.advance(50);
      if (h.engine.getSnapshot().state === 'gap') break;
    }
    expect(h.engine.getSnapshot().state).toBe('gap');
    h.engine.setSettings({ gapType: 'follow' });
    // Wait for the gap already running to end and the next play to start.
    for (let t = 0; t < 10000; t += 50) {
      h.clock.advance(50);
      if (h.engine.getSnapshot().state === 'speaking') break;
    }
    expect(h.engine.getSnapshot().state).toBe('speaking');
    // That play ends: it must listen, not gap.
    for (let t = 0; t < 10000; t += 50) {
      h.clock.advance(50);
      if (h.engine.getSnapshot().state !== 'speaking') break;
    }
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.listener.calls.length).toBe(1);
  });

  it('Shadow mode never listens, whatever the gap type', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, { ...EXAMPLE_A_SETTINGS, mode: 'shadow', gapType: 'follow', countdown: 0 });
    h.engine.play();
    h.clock.advance(30000);
    expect(h.listener.calls.length).toBe(0);
    expect(h.engine.getSnapshot().state).not.toBe('listening');
    expect(h.engine.getSnapshot().listening ?? null).toBe(null);
  });

  // --- microphone problems ---------------------------------------------------

  it('Follow my voice without a microphone errors instead of skipping', () => {
    const clock = new FakeClock();
    const speaker = new FakeSpeaker(clock);
    const engine = new PlaybackEngine(
      parseScript(EXAMPLE_SCRIPT),
      speaker,
      clock,
      { ...EXAMPLE_A_SETTINGS, countdown: 0, gapType: 'follow' },
    );
    engine.play();
    for (let t = 0; t < 5000; t += 50) {
      clock.advance(50);
      if (engine.getSnapshot().state === 'error') break;
    }
    const s = engine.getSnapshot();
    expect(s.state).toBe('error');
    expect(s.error).toContain('timed gap'); // it offers the way out
    expect(speaker.calls.length).toBe(1); // the unit was spoken, not skipped past
  });

  it('a microphone that refuses permission pauses and offers timed gaps', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    h.listener.throwOnListen = 'The microphone was refused.';
    firstListening(h); // reaches the unit end; listen() throws
    const s = h.engine.getSnapshot();
    expect(s.state).toBe('paused');
    expect(s.error).toContain('timed gap');
    expect(s.error).toContain('The microphone was refused.');
    // Resume re-speaks the unit; it does not skip ahead.
    h.engine.resume();
    expect(h.engine.getSnapshot().state).toBe('speaking');
  });

  it('a microphone lost mid-session pauses and offers timed gaps', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    const call1 = h.listener.active!;
    call1.handlers.onDeviceLost('The microphone was unplugged.');
    const s = h.engine.getSnapshot();
    expect(s.state).toBe('paused');
    expect(call1.stopped).toBe(true);
    expect(s.error).toContain('timed gap');
    expect(s.listening ?? null).toBe(null);
  });

  it('a listening error pauses the same way', () => {
    const h = setupFollow(EXAMPLE_SCRIPT, FOLLOW_A);
    firstListening(h);
    const call1 = h.listener.active!;
    call1.handlers.onError('The microphone module failed.');
    expect(h.engine.getSnapshot().state).toBe('paused');
    expect(call1.stopped).toBe(true);
    expect(h.engine.getSnapshot().error).toContain('timed gap');
  });

  // --- the end of the script --------------------------------------------------

  it('the last line of the script finishes only after it is heard', () => {
    const h = setupFollow(SINGLE_SCRIPT, FOLLOW_A_1);
    firstListening(h);
    // It never moves on by itself: two replays, then it waits for the user.
    h.clock.advance(60000);
    expect(h.engine.getSnapshot().state).toBe('listening');
    expect(h.listener.calls.length).toBe(3);
    expect(h.engine.getSnapshot().listening?.phase).toBe('try-again');
    h.engine.accept();
    expect(h.engine.getSnapshot().listening?.phase).toBe('heard');
    h.clock.advance(400);
    expect(h.engine.getSnapshot().state).toBe('finished');
  });
});

// ---------------------------------------------------------------------------
// Back across chapters
// ---------------------------------------------------------------------------

describe('Back across chapters', () => {
  const BACK_SETTINGS = {
    ...EXAMPLE_A_SETTINGS,
    countdown: 0,
    sentencePlays: 1,
    paragraphPlays: 1,
    chapterPlays: 1,
  };

  function firstSentenceOf(chapter: number) {
    const h = setup(
      `# Short
Only sentence.

# Long
First here. Second here. Third here.`,
      BACK_SETTINGS,
    );
    h.engine.jumpToChapter(chapter);
    h.engine.play();
    expect(h.engine.getSnapshot().state).toBe('speaking');
    return h;
  }

  it('goes to the last sentence of a shorter previous chapter', () => {
    const h = firstSentenceOf(1);
    expect(h.engine.getSnapshot().position).toMatchObject({
      chapter: 1,
      paragraph: 0,
      sentence: 0,
    });
    h.engine.back();
    expect(h.engine.getSnapshot().position).toMatchObject({
      chapter: 0,
      chapterPlay: 1,
      paragraph: 0,
      paragraphPlay: 1,
      sentence: 0,
      sentencePlay: 1,
      item: 0,
    });
    expect(h.speaker.calls[h.speaker.calls.length - 1].text).toBe('Only sentence.');
  });

  it('goes to the last sentence of a longer previous chapter', () => {
    const h = setup(
      `# Long
A one. B two. C three.

# Short
D four.`,
      BACK_SETTINGS,
    );
    h.engine.jumpToChapter(1);
    h.engine.play();
    expect(h.engine.getSnapshot().position).toMatchObject({
      chapter: 1,
      paragraph: 0,
      sentence: 0,
    });
    h.engine.back();
    expect(h.engine.getSnapshot().position).toMatchObject({
      chapter: 0,
      chapterPlay: 1,
      paragraph: 0,
      paragraphPlay: 1,
      sentence: 2,
      sentencePlay: 1,
      item: 0,
    });
    expect(h.speaker.calls[h.speaker.calls.length - 1].text).toBe('C three.');
  });
});

// ---------------------------------------------------------------------------
// Cue me: speak only the opening words
// ---------------------------------------------------------------------------

describe('Cue me', () => {
  const CUE = { ...EXAMPLE_A_SETTINGS, sentencePlays: 1, countdown: 0, cueWords: 2 };

  it('speaks only the opening words but shows, and leaves time for, the whole line', () => {
    const h = setup(EXAMPLE_SCRIPT, CUE);
    h.engine.play();
    h.clock.advance(1600); // "Hi there." is too short to cut: 0.6 s + 1.0 s gap
    expect(speaks(h).map((c) => c.text)).toEqual(['Hi there.', 'Today I']);
    expect(h.engine.getSnapshot().currentText).toBe('Today I tested three tools,');
    h.clock.advance(600);
    // The same 1.95 s gap as when all five words are spoken.
    expect(h.engine.getSnapshot()).toMatchObject({ state: 'gap', remainingMs: 1950 });
  });

  it('Repeat reads the whole line, and the next line is a cue again', () => {
    const h = setup(EXAMPLE_SCRIPT, CUE);
    h.engine.play();
    h.clock.advance(1700);
    h.engine.repeat();
    h.clock.advance(3500);
    expect(speaks(h).map((c) => c.text).slice(-2)).toEqual(['Today I tested three tools,', 'and one']);
  });

  it('a missed line is replayed in full, and the whole line is expected', () => {
    const h = setupFollow('# A\nToday I tested three tools.', { ...FOLLOW_A_1, cueWords: 2 });
    firstListening(h);
    expect(h.listener.active?.expected).toBe('Today I tested three tools.');
    h.clock.advance(8000); // said nothing
    expect(h.speaker.calls.map((c) => c.text)).toEqual(['Today I', 'Today I tested three tools.']);
  });

  it('has no effect in Shadow', () => {
    const h = setup(EXAMPLE_SCRIPT, { ...CUE, mode: 'shadow' });
    h.engine.play();
    h.clock.advance(1000);
    expect(speaks(h)[1].text).toContain('surprised me.');
  });
});
