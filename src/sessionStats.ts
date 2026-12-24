/**
 * What happened in a session, for the wrap-up screen: time, lines, and the
 * lines that needed another go. A passive observer of engine snapshots, like
 * the take log; it never calls the engine.
 */
import type { EngineSnapshot } from './engine';
import type { Line } from './lines';

export interface TrickyLine {
  index: number;
  text: string;
  /** Extra times the line was needed, by replay or by asking for it. */
  retries: number;
}

export interface SessionSummary {
  /** Time spent running, without pauses. */
  activeMs: number;
  lines: number;
  words: number;
  retries: number;
  /** Most retries first. */
  tricky: TrickyLine[];
}

export class SessionStats {
  private activeMs = 0;
  private lastTick: number | null = null;
  private readonly seen = new Map<number, Line>();
  private readonly retries = new Map<number, number>();
  private current = -1;
  private replaysNow = 0;

  observe(snapshot: EngineSnapshot, index: number, line: Line | undefined, now: number): void {
    const running =
      snapshot.state === 'speaking' ||
      snapshot.state === 'gap' ||
      snapshot.state === 'listening' ||
      snapshot.state === 'boundaryPause';
    if (this.lastTick !== null) this.activeMs += Math.max(0, now - this.lastTick);
    this.lastTick = running ? now : null;
    if (!running || line === undefined) return;
    if (index !== this.current) {
      this.current = index;
      this.replaysNow = 0;
    }
    this.seen.set(index, line);
    const replays = snapshot.state === 'listening' ? (snapshot.listening?.replays ?? 0) : 0;
    if (replays > this.replaysNow) {
      this.addRetry(index, replays - this.replaysNow);
      this.replaysNow = replays;
    }
  }

  /** The user asked for the current line again. */
  noteRepeat(): void {
    if (this.current < 0) return;
    this.addRetry(this.current, 1);
    this.replaysNow = 0;
  }

  summary(): SessionSummary {
    const tricky = [...this.retries]
      .map(([index, retries]) => ({ index, retries, text: this.seen.get(index)?.text ?? '' }))
      .sort((a, b) => b.retries - a.retries || a.index - b.index);
    let words = 0;
    for (const line of this.seen.values()) words += line.words;
    return {
      activeMs: this.activeMs,
      lines: this.seen.size,
      words,
      retries: tricky.reduce((sum, line) => sum + line.retries, 0),
      tricky,
    };
  }

  private addRetry(index: number, by: number): void {
    this.retries.set(index, (this.retries.get(index) ?? 0) + by);
  }
}
