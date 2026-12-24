/**
 * Pocket mode: the whole session as ONE sound file.
 *
 * A locked iPhone stops a page's timers and its sound effects, but it keeps
 * playing a single audio element, exactly like a podcast. So everything the
 * prompter would do (voice, gaps, pauses, countdown, cues) is worked out
 * beforehand and written into one track.
 *
 * The timing is not a copy of the engine's rules: the real engine is run with
 * a pretend clock and a pretend voice that takes as long as each recording.
 *
 * Track time is the time at normal speed. The player sets playbackRate to the
 * reading speed, so silent parts are written `speed` times longer to come out
 * at their real length.
 */
import type { Chapter } from './parser';
import type { Clock, EngineSnapshot, PlaybackSettings, Position, Speaker } from './engine';
import { PlaybackEngine } from './engine';
import type { Line } from './lines';
import { buildLines, lineIndexAt } from './lines';
import {
  BEEP_HZ,
  BEEP_PEAK,
  BEEP_SECONDS,
  CUE_NOTES,
  CUE_PEAK,
  HUM_GAIN,
  HUM_HZ,
} from './tone';
import { readWav, wavHeader } from './wav';

/** Long enough for any video; keeps the file a size a phone can hold. */
export const MAX_TRACK_BYTES = 120_000_000;
/** The quiet stretch at the end that plays, round and round, during a pause. */
export const HOLD_SECONDS = 60;
/** Quiet after the countdown, so jumping to another line never clips it. */
export const COUNTDOWN_TAIL_SECONDS = 0.3;

export type StepKind = 'speak' | 'gap' | 'pause';

export interface PocketStep {
  kind: StepKind;
  /** Index into the script's lines. */
  line: number;
  /** What the voice says; empty for silence. */
  spoken: string;
  /** Real length, at the chosen speed. */
  ms: number;
  /** Changes with every play of a line, so repeats can be told apart. */
  play: string;
}

export interface PocketPlan extends Numbering {
  lines: Line[];
  steps: PocketStep[];
}

/** Line numbers as the script's own list shows them: one per sentence. */
interface Numbering {
  /** For each entry of `lines`. */
  numbers: number[];
  total: number;
}

function numberLines(chapters: Chapter[], lines: Line[]): Numbering {
  let total = 0;
  const starts = chapters.map((chapter) =>
    chapter.paragraphs.map((paragraph) =>
      paragraph.sentences.map((sentence) => (sentence.hasSpeech ? ++total : total)),
    ),
  );
  return {
    numbers: lines.map((l) => starts[l.chapter]?.[l.paragraph]?.[l.sentence] ?? 1),
    total,
  };
}

/** Pretend time: timers run in order, at once. */
function createPretendClock(): Clock & { runNext(): boolean } {
  let now = 0;
  let lastId = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      timers.set(++lastId, { at: now + Math.max(0, ms), fn });
      return lastId;
    },
    clearTimeout: (id) => void timers.delete(id),
    runNext() {
      let next: number | null = null;
      for (const [id, timer] of timers) {
        if (next === null || timer.at < (timers.get(next)?.at ?? 0)) next = id;
      }
      if (next === null) return false;
      const timer = timers.get(next);
      timers.delete(next);
      if (timer === undefined) return false;
      now = timer.at;
      timer.fn();
      return true;
    },
  };
}

const playOf = (p: Position): string => `${p.chapterPlay}/${p.paragraphPlay}/${p.sentencePlay}`;

/**
 * What the engine would do from the first line to the last, without the
 * countdown. "Follow my voice" needs a microphone, so it becomes a timed gap.
 */
export function planSession(
  chapters: Chapter[],
  settings: PlaybackSettings,
  clipMs: (text: string) => number | undefined,
  maxMs = Number.POSITIVE_INFINITY,
): PocketPlan {
  const own: PlaybackSettings = {
    ...settings,
    countdown: 0,
    gapType: settings.gapType === 'follow' ? 'match' : settings.gapType,
  };
  const lines = buildLines(chapters, own);
  const clock = createPretendClock();
  let spoken = '';
  const speaker: Speaker = {
    speak(text, options, events) {
      const ms = clipMs(text);
      if (ms === undefined) throw new Error(`There is no recording of “${text}”.`);
      spoken = text;
      const start = clock.setTimeout(() => events.onStart(), 0);
      const end = clock.setTimeout(() => events.onEnd(), ms / options.speed);
      return {
        cancel() {
          clock.clearTimeout(start);
          clock.clearTimeout(end);
        },
      };
    },
  };
  const engine = new PlaybackEngine(chapters, speaker, clock, own);
  const steps: PocketStep[] = [];
  const KINDS: Partial<Record<EngineSnapshot['state'], StepKind>> = {
    speaking: 'speak',
    gap: 'gap',
    boundaryPause: 'pause',
  };
  engine.play();
  for (;;) {
    const { state, position, error } = engine.getSnapshot();
    if (state === 'error') throw new Error(error ?? 'This script could not be laid out.');
    const kind = KINDS[state];
    if (kind === undefined || position === null) break;
    const from = clock.now();
    const text = spoken;
    if (!clock.runNext()) break;
    const ms = clock.now() - from;
    if (ms <= 0) continue;
    steps.push({
      kind,
      line: lineIndexAt(lines, position, own),
      spoken: kind === 'speak' ? text : '',
      ms,
      play: playOf(position),
    });
    if (clock.now() > maxMs) throw new Error(TOO_LONG_TEXT);
  }
  engine.dispose();
  return { lines, steps, ...numberLines(chapters, lines) };
}

export const TOO_LONG_TEXT =
  'This script is too long for Pocket mode. Split it into shorter scripts, or use fewer repeats.';

// ---------------------------------------------------------------------------
// The track
// ---------------------------------------------------------------------------

export type PartKind = 'countdown' | StepKind | 'end' | 'hold';

export interface PocketPart {
  kind: PartKind;
  /** Which turn it belongs to; -1 for the countdown, the end and the hold. */
  turn: number;
  /** Seconds in the track. */
  start: number;
  end: number;
}

/** One play of one line: the voice and the silence that belongs to it. */
export interface PocketTurn {
  line: number;
  start: number;
}

export interface PocketTrack extends Numbering {
  lines: Line[];
  speed: number;
  parts: PocketPart[];
  turns: PocketTurn[];
  /** Where the first line starts, after the countdown. */
  bodyStart: number;
  /** Where the last line's silence ends. */
  bodyEnd: number;
  holdStart: number;
  holdEnd: number;
}

export interface TrackOptions {
  speed: number;
  /** Seconds of countdown. */
  countdown: number;
  /** "Your turn" and "done" sounds. */
  cues: boolean;
  /** The quiet tone that keeps earbuds awake. */
  hum: boolean;
}

export interface ClipSound {
  samples: Float32Array;
  rate: number;
}

const toInt = (value: number): number =>
  Math.round(Math.max(-1, Math.min(1, value)) * 0x7fff);

function resample({ samples, rate }: ClipSound, to: number): Float32Array {
  if (rate === to) return samples;
  const out = new Float32Array(Math.max(1, Math.round((samples.length * to) / rate)));
  for (let i = 0; i < out.length; i++) {
    const at = (i * rate) / to;
    const left = Math.min(samples.length - 1, Math.floor(at));
    const right = Math.min(samples.length - 1, left + 1);
    out[i] = samples[left] + (samples[right] - samples[left]) * (at - left);
  }
  return out;
}

type Shape = (phase: number) => number;
const sine: Shape = (phase) => Math.sin(2 * Math.PI * phase);
const triangle: Shape = (phase) => 1 - 4 * Math.abs(((phase + 0.25) % 1) - 0.5);

/**
 * Writes the track piece by piece. Silence reuses one second of hum instead
 * of filling memory with copies of it.
 */
class TrackWriter {
  readonly chunks: Int16Array<ArrayBuffer>[] = [];
  length = 0;
  private readonly humTable: Int16Array<ArrayBuffer>;

  constructor(
    readonly rate: number,
    hum: boolean,
  ) {
    // A whole number of waves fits in a second, so the end meets the start.
    this.humTable = new Int16Array(rate);
    if (hum) {
      for (let i = 0; i < rate; i++) this.humTable[i] = toInt(HUM_GAIN * sine((i * HUM_HZ) / rate));
    }
  }

  get seconds(): number {
    return this.length / this.rate;
  }

  sound(samples: Float32Array): void {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const hum = this.humTable[(this.length + i) % this.rate];
      out[i] = Math.max(-0x8000, Math.min(0x7fff, toInt(samples[i]) + hum));
    }
    this.push(out);
  }

  quiet(seconds: number): void {
    let left = Math.round(seconds * this.rate);
    while (left > 0) {
      const from = this.length % this.rate;
      const piece = this.humTable.subarray(from, Math.min(this.rate, from + left));
      this.push(piece);
      left -= piece.length;
    }
  }

  private push(chunk: Int16Array<ArrayBuffer>): void {
    this.chunks.push(chunk);
    this.length += chunk.length;
    if (this.length * 2 > MAX_TRACK_BYTES) throw new Error(TOO_LONG_TEXT);
  }
}

interface Note {
  hz: number;
  at: number;
  length: number;
  peak: number;
  shape: Shape;
}

const BEEP: Note[] = [{ hz: BEEP_HZ, at: 0, length: BEEP_SECONDS, peak: BEEP_PEAK, shape: sine }];
const cueNotes = (kind: 'turn' | 'done'): Note[] =>
  CUE_NOTES[kind].map(([hz, at, length]) => ({ hz, at, length, peak: CUE_PEAK, shape: triangle }));

/** Notes as samples. Times stretch with the speed; the pitch does not. */
function renderNotes(notes: Note[], rate: number, speed: number): Float32Array {
  const end = Math.max(...notes.map((n) => n.at + n.length));
  const out = new Float32Array(Math.ceil(end * speed * rate));
  for (const note of notes) {
    const from = Math.round(note.at * speed * rate);
    const count = Math.floor(note.length * speed * rate);
    const rise = 0.01 * rate;
    for (let i = 0; i < count && from + i < out.length; i++) {
      const fall = 1 - i / count;
      out[from + i] +=
        note.peak * Math.min(1, i / rise) * fall * fall * note.shape((i * note.hz) / rate);
    }
  }
  return out;
}

/** A new turn starts when the voice speaks again after silence, or moves on. */
function startsTurn(step: PocketStep, before: PocketStep | undefined): boolean {
  if (step.kind !== 'speak') return false;
  if (before === undefined) return true;
  return before.kind !== 'speak' || before.line !== step.line || before.play !== step.play;
}

export async function renderTrack(
  plan: PocketPlan,
  options: TrackOptions,
  sound: (text: string) => Promise<ClipSound>,
): Promise<{ track: PocketTrack; blob: Blob }> {
  const { speed } = options;
  const first = plan.steps.find((step) => step.kind === 'speak');
  if (first === undefined) throw new Error('There is nothing to read in this script.');
  const { rate } = await sound(first.spoken);
  const out = new TrackWriter(rate, options.hum);
  const parts: PocketPart[] = [];
  const turns: PocketTurn[] = [];
  const part = (kind: PartKind, turn: number, write: () => void): void => {
    const start = out.seconds;
    write();
    if (out.seconds > start) parts.push({ kind, turn, start, end: out.seconds });
  };
  /** Notes, then quiet, `seconds` long in real time. */
  const timed = (seconds: number, notes: Note[] | null): void => {
    const total = Math.round(seconds * speed * rate);
    const heard = notes === null ? null : renderNotes(notes, rate, speed).subarray(0, total);
    if (heard !== null) out.sound(heard);
    out.quiet((total - (heard?.length ?? 0)) / rate);
  };

  const countdown = Math.max(0, options.countdown);
  part('countdown', -1, () => {
    if (countdown === 0) return;
    // One beep as each whole second starts, like the screen's 3, 2, 1.
    if (countdown % 1 > 0) timed(countdown % 1, BEEP);
    for (let second = 0; second < Math.floor(countdown); second++) timed(1, BEEP);
    timed(COUNTDOWN_TAIL_SECONDS, null);
  });

  const bodyStart = out.seconds;
  let before: PocketStep | undefined;
  for (const step of plan.steps) {
    if (startsTurn(step, before)) turns.push({ line: step.line, start: out.seconds });
    before = step;
    if (step.kind === 'speak') {
      const samples = resample(await sound(step.spoken), rate);
      part('speak', turns.length - 1, () => out.sound(samples));
    } else {
      const cue = options.cues && step.kind === 'gap' ? cueNotes('turn') : null;
      part(step.kind, turns.length - 1, () => timed(step.ms / 1000, cue));
    }
  }
  const bodyEnd = out.seconds;
  part('end', -1, () => timed(1, options.cues ? cueNotes('done') : null));
  const holdStart = out.seconds;
  part('hold', -1, () => out.quiet(HOLD_SECONDS));

  return {
    track: {
      lines: plan.lines,
      numbers: plan.numbers,
      total: plan.total,
      speed,
      parts,
      turns,
      bodyStart,
      bodyEnd,
      holdStart,
      holdEnd: out.seconds,
    },
    blob: new Blob([wavHeader(out.length, rate), ...out.chunks], { type: 'audio/wav' }),
  };
}

/** The part playing at `time`. */
export function partAt(track: PocketTrack, time: number): PocketPart {
  let low = 0;
  let high = track.parts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (track.parts[middle].start <= time) low = middle;
    else high = middle - 1;
  }
  return track.parts[low];
}

export interface TrackSources {
  /** Length of a recording at normal speed. */
  clipMs(text: string): number | undefined;
  /** The recording itself. */
  clipAudio(text: string): Promise<ArrayBuffer>;
}

export async function buildPocketTrack(
  chapters: Chapter[],
  settings: PlaybackSettings,
  options: TrackOptions,
  sources: TrackSources,
): Promise<{ track: PocketTrack; blob: Blob }> {
  const plan = planSession(chapters, settings, sources.clipMs, 3 * 3_600_000);
  // Repeats usually follow each other, so remembering one recording is enough;
  // keeping them all would fill a phone's memory on a long script.
  let last: { text: string; sound: ClipSound } | null = null;
  return renderTrack(plan, options, async (text) => {
    if (last === null || last.text !== text) {
      last = { text, sound: readWav(await sources.clipAudio(text)) };
    }
    return last.sound;
  });
}
