import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSettings, Speaker } from './engine';
import { DEFAULT_SETTINGS, PlaybackEngine } from './engine';
import { parseScript } from './parser';
import type { AudioLike, MediaSessionLike } from './pocketPlayer';
import { HOLD_LIMIT_MS, PocketPlayer } from './pocketPlayer';
import type { PocketTrack } from './pocketTrack';
import { buildPocketTrack, partAt } from './pocketTrack';
import { readWav, writeWav } from './wav';

const RATE = 24000;
const SCRIPT = `# One
Hello there, my friend. This second sentence is a little longer than the first, so it splits.

[look up]
A new paragraph starts here.

# Two
The last chapter has one line.`;

/** Longer text, longer recording; never the same length twice in a script. */
const msOf = (text: string): number => 300 + text.length * 41;

function clipWav(text: string, rate = RATE): ArrayBuffer {
  const samples = new Float32Array(Math.round((msOf(text) / 1000) * rate));
  return writeWav(samples.fill(0.25), rate);
}

const settingsOf = (patch: Partial<PlaybackSettings>): PlaybackSettings => ({
  ...DEFAULT_SETTINGS,
  ...patch,
});

function build(patch: Partial<PlaybackSettings> = {}, extra: { cues?: boolean; hum?: boolean } = {}) {
  const settings = settingsOf(patch);
  return buildPocketTrack(
    parseScript(SCRIPT),
    settings,
    {
      speed: settings.speed,
      countdown: settings.countdown,
      cues: extra.cues ?? true,
      hum: extra.hum ?? true,
    },
    { clipMs: msOf, clipAudio: async (text) => clipWav(text) },
  );
}

/** What a real session does, in real time: when each piece of speech starts. */
function liveStarts(patch: Partial<PlaybackSettings>): { starts: number[]; end: number } {
  const starts: number[] = [];
  const speaker: Speaker = {
    speak(text, { speed }, events) {
      let end = 0;
      const start = window_.setTimeout(() => {
        starts.push(Date.now());
        events.onStart();
        end = window_.setTimeout(events.onEnd, msOf(text) / speed);
      }, 0);
      return {
        cancel() {
          clearTimeout(start);
          clearTimeout(end);
        },
      };
    },
  };
  const engine = new PlaybackEngine(
    parseScript(SCRIPT),
    speaker,
    { now: () => Date.now(), setTimeout: window_.setTimeout, clearTimeout: (id) => clearTimeout(id) },
    settingsOf(patch),
  );
  const zero = Date.now();
  engine.play();
  while (engine.getSnapshot().state !== 'finished') vi.advanceTimersToNextTimer();
  return { starts: starts.map((t) => t - zero), end: Date.now() - zero };
}
const window_ = {
  setTimeout: (fn: () => void, ms: number): number => setTimeout(fn, ms) as unknown as number,
};

describe('the pocket track keeps the same time as a live session', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const cases: Array<[string, Partial<PlaybackSettings>]> = [
    ['phrases with matched gaps', {}],
    ['whole sentences, fast', { unit: 'sentence', speed: 1.5 }],
    ['paragraphs, slow', { unit: 'paragraph', speed: 0.7 }],
    ['fixed gaps', { gapType: 'fixed', fixedGap: 2.5, speed: 1.2 }],
    ['every kind of repeat', { sentencePlays: 2, paragraphPlays: 2, chapterPlays: 2, unit: 'sentence' }],
    ['long pauses', { paragraphPause: 6, chapterPause: 9 }],
    ['speaking along', { mode: 'shadow', sentencePlays: 2 }],
    ['cue words', { cueWords: 2, unit: 'sentence' }],
    ['no countdown', { countdown: 0 }],
  ];
  it.each(cases)('%s', async (_name, patch) => {
    const live = liveStarts(patch);
    vi.useRealTimers();
    const { track } = await build(patch);
    const { speed } = track;
    // The track has a short quiet tail after the countdown that a live
    // session does not have, so both are measured from the first line.
    const spoken = track.parts
      .filter((p) => p.kind === 'speak')
      .map((p) => ((p.start - track.bodyStart) / speed) * 1000);
    expect(spoken).toHaveLength(live.starts.length);
    // The pretend timers of the test never run in under 1 ms, so the live
    // session falls behind by that much with every piece.
    const slack = (pieces: number): number => 2 + 1.1 * pieces;
    spoken.forEach((at, i) => {
      expect(Math.abs(at - (live.starts[i] - live.starts[0]))).toBeLessThan(slack(i));
    });
    const length = ((track.bodyEnd - track.bodyStart) / speed) * 1000;
    expect(Math.abs(length - (live.end - live.starts[0]))).toBeLessThan(slack(spoken.length));
  });

  it('counts every play of a line as its own turn', async () => {
    vi.useRealTimers();
    const once = await build({ unit: 'sentence' });
    const twice = await build({ unit: 'sentence', sentencePlays: 2 });
    expect(once.track.turns).toHaveLength(4);
    expect(once.track.turns.map((t) => t.line)).toEqual([0, 1, 2, 3]);
    expect(twice.track.turns.map((t) => t.line)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it('turns Follow my voice into a timed gap', async () => {
    vi.useRealTimers();
    const follow = await build({ gapType: 'follow' });
    const match = await build({ gapType: 'match' });
    expect(follow.track.parts).toEqual(match.track.parts);
  });
});

describe('the sound itself', () => {
  it('is a readable file that is as long as its parts', async () => {
    const { track, blob } = await build();
    const { samples, rate } = readWav(await blob.arrayBuffer());
    expect(rate).toBe(RATE);
    expect(samples.length / rate).toBeCloseTo(track.holdEnd, 3);
    track.parts.forEach((part, i) => {
      expect(part.start).toBeCloseTo(i === 0 ? 0 : track.parts[i - 1].end, 6);
    });
  });

  it('holds the voice where a part says so, and near silence in the gaps', async () => {
    const { track, blob } = await build({}, { cues: false });
    const { samples } = readWav(await blob.arrayBuffer());
    const peak = (from: number, to: number): number =>
      samples.slice(Math.ceil(from * RATE) + 1, Math.floor(to * RATE) - 1).reduce((m, s) => Math.max(m, Math.abs(s)), 0);
    for (const part of track.parts) {
      const loudest = peak(part.start, part.end);
      if (part.kind === 'speak') expect(loudest).toBeGreaterThan(0.24);
      else if (part.kind !== 'countdown') expect(loudest).toBeLessThan(0.005);
    }
    // The hum runs through the gaps without a jump where pieces meet.
    const gap = track.parts.find((p) => p.kind === 'gap');
    const from = Math.ceil((gap?.start ?? 0) * RATE) + 1;
    for (let i = from; i < from + RATE; i++) {
      expect(Math.abs(samples[i + 1] - samples[i])).toBeLessThan(0.0004);
    }
  });

  it('is completely silent between lines when the earbud tone is off', async () => {
    const { track, blob } = await build({}, { cues: false, hum: false });
    const { samples } = readWav(await blob.arrayBuffer());
    const hold = samples.slice(Math.ceil(track.holdStart * RATE), -1);
    expect(hold.every((s) => s === 0)).toBe(true);
  });

  it('plays a cue at the start of your turn', async () => {
    const { track, blob } = await build();
    const { samples } = readWav(await blob.arrayBuffer());
    const gap = track.parts.find((p) => p.kind === 'gap');
    const at = Math.round((gap?.start ?? 0) * RATE);
    const loud = samples.slice(at, at + 1500).reduce((m, s) => Math.max(m, Math.abs(s)), 0);
    expect(loud).toBeGreaterThan(0.03);
    expect(loud).toBeLessThan(0.06);
  });

  it('copes with recordings of different kinds', async () => {
    const settings = settingsOf({ unit: 'sentence' });
    const { track } = await buildPocketTrack(
      parseScript(SCRIPT),
      settings,
      { speed: 1, countdown: 0, cues: false, hum: false },
      {
        clipMs: msOf,
        clipAudio: async (text) => clipWav(text, text.startsWith('A new') ? 48000 : RATE),
      },
    );
    const part = track.parts.filter((p) => p.kind === 'speak')[2];
    expect((part.end - part.start) * 1000).toBeCloseTo(msOf('A new paragraph starts here.'), 0);
  });

  it('refuses a session too long for a phone, instead of filling its memory', async () => {
    const huge = parseScript(Array.from({ length: 700 }, (_, i) => `This is line number ${i}.`).join('\n\n'));
    const settings = settingsOf({ paragraphPlays: 10 });
    await expect(
      buildPocketTrack(
        huge,
        settings,
        { speed: 1, countdown: 3, cues: true, hum: true },
        { clipMs: msOf, clipAudio: async (text) => clipWav(text) },
      ),
    ).rejects.toThrow('too long for Pocket mode');
  });
});

// ---------------------------------------------------------------------------

class FakeAudio implements AudioLike {
  currentTime = 0;
  paused = true;
  refuse: Error | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: unknown): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)?.add(fn as () => void);
  }
  removeEventListener(type: string, fn: unknown): void {
    this.listeners.get(type)?.delete(fn as () => void);
  }
  fire(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
  play(): Promise<void> {
    if (this.refuse !== null) return Promise.reject(this.refuse);
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.fire('pause');
  }
  /** Let it play on, as an iPhone reports it: four times a second. */
  run(seconds: number, speed = 1): void {
    for (let t = 0; t < seconds; t += 0.25) {
      if (this.paused) return;
      this.currentTime += 0.25 * speed;
      this.fire('timeupdate');
    }
  }
}

function fakeSession() {
  const handlers = new Map<string, (() => void) | null>();
  const session: MediaSessionLike = {
    metadata: null,
    playbackState: 'none',
    setActionHandler: (action, handler) => void handlers.set(action, handler),
  };
  return { session, handlers, press: (action: string) => handlers.get(action)?.() };
}

describe('PocketPlayer', () => {
  let track: PocketTrack;
  let audio: FakeAudio;
  let now = 0;
  let problems: string[] = [];
  let media: ReturnType<typeof fakeSession>;
  let player: PocketPlayer;

  async function setUp(patch: Partial<PlaybackSettings> = {}): Promise<void> {
    ({ track } = await build({ unit: 'sentence', ...patch }));
    audio = new FakeAudio();
    media = fakeSession();
    now = 0;
    problems = [];
    player = new PocketPlayer({
      audio,
      track,
      now: () => now,
      onChange: () => undefined,
      onProblem: (message) => problems.push(message),
      mediaSession: media.session,
      describe: (line) => ({ title: `Line ${line}` }) as MediaMetadata,
    });
  }
  const startOf = (turn: number): number => track.turns[turn].start;

  it('counts down, then moves through the lines by itself', async () => {
    await setUp();
    player.start();
    expect(audio.paused).toBe(false);
    expect(player.view().part.kind).toBe('countdown');
    audio.run(track.bodyStart + 0.5);
    expect(player.view()).toMatchObject({ line: 0, part: { kind: 'speak' } });
    audio.run(startOf(1) + 0.5 - audio.currentTime);
    expect(player.view().line).toBe(1);
    expect(media.session.metadata?.title).toBe('Line 1');
  });

  it('starts from a later line after the countdown', async () => {
    await setUp();
    player.start(2);
    expect(audio.currentTime).toBe(0);
    audio.run(track.bodyStart + 0.25);
    expect(player.view().line).toBe(2);
    expect(audio.currentTime).toBeGreaterThanOrEqual(startOf(2));
    expect(audio.currentTime).toBeLessThan(startOf(2) + 1);
  });

  it('pauses into the quiet loop without stopping, and resumes at the start of the line', async () => {
    await setUp();
    player.start();
    audio.run(startOf(1) + 1);
    media.press('pause');
    expect(player.view()).toMatchObject({ mode: 'held', line: 1 });
    expect(audio.paused).toBe(false);
    expect(partAt(track, audio.currentTime).kind).toBe('hold');
    expect(media.session.playbackState).toBe('paused');
    // Five minutes later it is still going round the quiet part.
    audio.run(300);
    now = 300_000;
    expect(audio.paused).toBe(false);
    expect(audio.currentTime).toBeGreaterThanOrEqual(track.holdStart);
    expect(audio.currentTime).toBeLessThan(track.holdEnd);
    // The phone may think it is playing and send "pause" again.
    media.press('pause');
    expect(player.view().mode).toBe('running');
    expect(audio.currentTime).toBe(startOf(1));
  });

  it('lets the phone sleep after a long pause, and still resumes on a tap', async () => {
    await setUp();
    player.start();
    audio.run(startOf(1) + 1);
    player.toggle();
    now = HOLD_LIMIT_MS + 1;
    audio.run(1);
    expect(audio.paused).toBe(true);
    player.toggle();
    expect(audio.paused).toBe(false);
    expect(audio.currentTime).toBe(startOf(1));
  });

  it('stays paused after a call or removed earbuds, until asked', async () => {
    await setUp();
    player.start();
    audio.run(startOf(2) + 0.5);
    audio.pause();
    expect(player.view()).toMatchObject({ mode: 'held', line: 2 });
    expect(partAt(track, audio.currentTime).kind).toBe('hold');
    media.press('play');
    expect(audio.currentTime).toBe(startOf(2));
    expect(audio.paused).toBe(false);
  });

  it('says so when the phone refuses to play', async () => {
    await setUp();
    audio.refuse = new Error('no');
    player.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(player.view().mode).toBe('held');
    expect(problems).toHaveLength(1);
  });

  it('next skips the repeats of a line, previous says it again and then goes back', async () => {
    await setUp({ sentencePlays: 2 });
    player.start();
    audio.run(startOf(0) + 0.25);
    media.press('nexttrack');
    expect(player.view()).toMatchObject({ turn: 2, line: 1 });
    audio.run(3);
    media.press('previoustrack');
    expect(audio.currentTime).toBe(startOf(2));
    media.press('previoustrack');
    expect(player.view()).toMatchObject({ turn: 0, line: 0 });
    // Before the first line there is nothing to go back to.
    media.press('previoustrack');
    expect(audio.currentTime).toBe(startOf(0));
  });

  it('ignores next and previous during the countdown', async () => {
    await setUp();
    player.start();
    audio.run(1);
    const before = audio.currentTime;
    media.press('nexttrack');
    media.press('previoustrack');
    expect(audio.currentTime).toBe(before);
  });

  it('finishes, waits quietly, and one press starts the next take', async () => {
    await setUp();
    player.start();
    audio.run(track.holdStart + 1);
    expect(player.view().mode).toBe('finished');
    expect(audio.paused).toBe(false);
    audio.run(120);
    media.press('pause');
    expect(player.view()).toMatchObject({ mode: 'running', part: { kind: 'countdown' }, turn: 0 });
    expect(audio.currentTime).toBe(0);
  });

  it('next on the last line finishes', async () => {
    await setUp();
    player.start(3);
    audio.run(track.bodyStart + 0.5);
    player.next();
    audio.run(2);
    expect(player.view().mode).toBe('finished');
  });

  it('never registers the seek buttons, and lets go of everything at the end', async () => {
    await setUp();
    expect([...media.handlers.keys()].sort()).toEqual(['nexttrack', 'pause', 'play', 'previoustrack']);
    player.start();
    player.dispose();
    expect(audio.paused).toBe(true);
    expect([...media.handlers.values()].every((h) => h === null)).toBe(true);
    expect(media.session.playbackState).toBe('none');
    audio.fire('timeupdate');
    expect(player.view().mode).toBe('running');
  });
});
