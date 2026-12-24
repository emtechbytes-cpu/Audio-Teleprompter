/**
 * Plays a pocket track and answers the earbuds and the lock screen.
 *
 * Two rules come from how iPhones behave:
 *  - The audio element is the only truth. Its own time and events drive
 *    everything, because timers stop when the phone is locked and calls or
 *    removed earbuds pause it without asking.
 *  - Pause does not really pause. A Home Screen app that has been silent for
 *    a few seconds is put to sleep and cannot be resumed from the lock screen
 *    or the earbuds, so a pause plays the quiet end of the track in a loop.
 */
import type { PocketPart, PocketTrack } from './pocketTrack';
import { partAt } from './pocketTrack';

/** After this long the quiet loop really stops, to save the battery. */
export const HOLD_LIMIT_MS = 20 * 60_000;
/** "Previous" within this time of a line's start goes to the line before. */
const PREVIOUS_WINDOW_SECONDS = 1.5;

export type AudioLike = Pick<
  HTMLAudioElement,
  'currentTime' | 'paused' | 'play' | 'pause' | 'addEventListener' | 'removeEventListener'
>;

/** The parts of navigator.mediaSession this app uses. */
export interface MediaSessionLike {
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  setActionHandler(action: MediaSessionAction, handler: (() => void) | null): void;
}

export type PocketMode = 'ready' | 'running' | 'held' | 'finished';

export interface PocketView {
  mode: PocketMode;
  part: PocketPart;
  /** Index into track.turns. */
  turn: number;
  /** Index into track.lines. */
  line: number;
  /** Real time left in, and length of, the current part. */
  remainingMs: number;
  totalMs: number;
}

export interface PocketPlayerDeps {
  audio: AudioLike;
  track: PocketTrack;
  now(): number;
  onChange(): void;
  /** Playing was refused or failed. */
  onProblem(message: string): void;
  mediaSession: MediaSessionLike | null;
  describe(line: number): MediaMetadata | null;
}

/**
 * Only these four. Registering the seek actions makes iPhones show 10-second
 * skip buttons instead of next and previous.
 */
const ACTIONS = ['play', 'pause', 'nexttrack', 'previoustrack'] as const;

export class PocketPlayer {
  private mode: PocketMode = 'ready';
  private turn = 0;
  /** In the countdown; the line after it is `turn`. */
  private counting = false;
  private heldAt = 0;
  private shownLine = -1;
  private readonly off: Array<() => void> = [];

  constructor(private readonly deps: PocketPlayerDeps) {
    const listen = (type: string, fn: () => void): void => {
      deps.audio.addEventListener(type, fn);
      this.off.push(() => deps.audio.removeEventListener(type, fn));
    };
    listen('timeupdate', () => this.tick());
    listen('pause', () => this.onPaused());
    listen('ended', () => this.onEnded());
    listen('error', () => {
      if (this.mode === 'ready') return;
      this.hold(false);
      deps.onProblem('The sound could not be played. Go back and open Pocket mode again.');
    });
    const session = deps.mediaSession;
    if (session !== null) {
      const handlers: Record<(typeof ACTIONS)[number], () => void> = {
        play: () => this.toggle(),
        pause: () => this.toggle(),
        nexttrack: () => this.next(),
        previoustrack: () => this.previous(),
      };
      for (const action of ACTIONS) {
        try {
          session.setActionHandler(action, handlers[action]);
        } catch {
          // An older browser without this action: its button does nothing.
        }
      }
    }
  }

  view(): PocketView {
    const { track, audio } = this.deps;
    // While held the track is in its quiet loop, but the place is the line.
    const live = this.mode === 'running';
    const time = live ? audio.currentTime : (track.turns[this.turn]?.start ?? 0);
    const part = this.counting && !live ? track.parts[0] : partAt(track, time);
    return {
      mode: this.mode,
      part,
      turn: this.turn,
      line: track.turns[this.turn]?.line ?? 0,
      remainingMs: Math.max(0, ((part.end - time) / track.speed) * 1000),
      totalMs: ((part.end - part.start) / track.speed) * 1000,
    };
  }

  /** Must be called from a tap: that is what lets the page make sound. */
  start(turn = 0): void {
    this.turn = Math.max(0, Math.min(this.deps.track.turns.length - 1, turn));
    this.counting = this.deps.track.bodyStart > 0;
    this.run(this.counting ? 0 : this.deps.track.turns[this.turn].start);
  }

  /** One press of the earbuds, whatever the phone believes is going on. */
  toggle(): void {
    if (this.mode === 'running' && !this.deps.audio.paused) this.hold(true);
    else if (this.mode === 'finished') this.start(0);
    else if (this.mode !== 'ready') this.resume();
  }

  /** Carry on from the start of the line it stopped in. */
  resume(): void {
    if (this.counting) this.start(this.turn);
    else this.goTo(this.turn);
  }

  /** Say the current line again. */
  repeat(): void {
    if (this.mode === 'ready' || this.counting) return;
    this.goTo(this.turn);
  }

  /** The next line, leaving out repeats of this one. */
  next(): void {
    if (this.mode === 'ready' || this.mode === 'finished' || this.counting) return;
    const { track } = this.deps;
    const line = track.turns[this.turn].line;
    const target = track.turns.findIndex((t, i) => i > this.turn && t.line !== line);
    if (target === -1) this.run(track.bodyEnd);
    else this.goTo(target);
  }

  /** The line again; or the line before, when this one has only just begun. */
  previous(): void {
    if (this.mode === 'ready' || this.counting) return;
    const { track, audio } = this.deps;
    const into = (audio.currentTime - track.turns[this.turn].start) / track.speed;
    const justBegan = this.mode === 'running' && into < PREVIOUS_WINDOW_SECONDS;
    if (justBegan) this.back();
    else this.goTo(this.turn);
  }

  /** The first play of the line before. */
  back(): void {
    if (this.mode === 'ready' || this.counting) return;
    const { turns } = this.deps.track;
    const line = turns[this.turn].line;
    let target = this.turn;
    while (target > 0 && turns[target].line === line) target -= 1;
    const before = turns[target].line;
    while (target > 0 && turns[target - 1].line === before) target -= 1;
    this.goTo(target);
  }

  /** Read the element's time and act on it. */
  tick(): void {
    const { audio, track, now } = this.deps;
    const time = audio.currentTime;
    if (this.mode === 'running') {
      if (this.counting && time >= track.bodyStart) {
        this.counting = false;
        // Starting part-way: the countdown sits in front of line 1.
        if (this.turn > 0) {
          this.goTo(this.turn);
          return;
        }
      }
      if (time >= track.holdStart) {
        this.mode = 'finished';
        this.heldAt = now();
      } else if (!this.counting) {
        const { turn } = partAt(track, time);
        if (turn >= 0) this.turn = turn;
      }
    } else if (this.mode === 'held' || this.mode === 'finished') {
      if (now() - this.heldAt > HOLD_LIMIT_MS) {
        if (!audio.paused) audio.pause();
      } else if (time > track.holdEnd - 5) {
        audio.currentTime = track.holdStart + 0.5;
      }
    }
    this.changed();
  }

  dispose(): void {
    for (const off of this.off) off();
    this.deps.audio.pause();
    const session = this.deps.mediaSession;
    if (session === null) return;
    for (const action of ACTIONS) {
      try {
        session.setActionHandler(action, null);
      } catch {
        // As above.
      }
    }
    session.metadata = null;
    session.playbackState = 'none';
  }

  private goTo(turn: number): void {
    this.turn = turn;
    this.counting = false;
    this.run(this.deps.track.turns[turn].start);
  }

  private run(time: number): void {
    const { audio } = this.deps;
    this.mode = 'running';
    audio.currentTime = time;
    this.play();
    this.changed();
  }

  private play(): void {
    const { audio, onProblem } = this.deps;
    if (!audio.paused) return;
    audio.play().catch((error: unknown) => {
      // A newer play or pause took over; that one reports for itself.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      // Refused during a call, say. It is already showing as paused.
      if (this.mode !== 'running') return;
      this.hold(false);
      onProblem('The phone did not allow the sound to start. Tap Resume.');
    });
  }

  private hold(keepPlaying: boolean): void {
    const { audio, track, now } = this.deps;
    this.mode = 'held';
    this.heldAt = now();
    audio.currentTime = track.holdStart;
    if (keepPlaying) this.play();
    this.changed();
  }

  /** The phone stopped the sound itself: a call, or earbuds taken out. */
  private onPaused(): void {
    if (this.mode !== 'running') return;
    // Nothing is read out until the user asks, even if the phone starts the
    // sound again by itself. The quiet part plays on, so that asking works.
    this.hold(true);
  }

  /** Only reached if the page was too busy to loop the quiet part in time. */
  private onEnded(): void {
    if (this.mode === 'ready') return;
    if (this.mode === 'running') this.mode = 'finished';
    this.deps.audio.currentTime = this.deps.track.holdStart;
    this.play();
    this.changed();
  }

  private changed(): void {
    const { mediaSession, describe, track } = this.deps;
    const line = track.turns[this.turn]?.line ?? 0;
    if (mediaSession !== null) {
      if (line !== this.shownLine) {
        this.shownLine = line;
        mediaSession.metadata = describe(line);
      }
      mediaSession.playbackState = this.mode === 'running' ? 'playing' : 'paused';
    }
    this.deps.onChange();
  }
}
