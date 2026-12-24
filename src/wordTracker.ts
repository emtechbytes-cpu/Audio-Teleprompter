/**
 * Which word is the voice on? Most on-device voices report each word as they
 * reach it; some never do. The tracker uses real reports when they come and
 * otherwise estimates from the speaking rate, so the highlight always moves.
 * Display only: nothing here affects playback.
 */
import { countWords, normalizeLineEndings } from './parser';
import { heardFlags, normalizeWords } from './wordMatch';

/** Average pace used only when a voice reports nothing. */
const FALLBACK_MS_PER_CHAR = 62;
/** How long to wait for the first report before estimating. */
const REPORT_WAIT_MS = 700;

export interface Token {
  text: string;
  /** Index among counted words, or -1 for a token that is only punctuation. */
  word: number;
}

/** Split a line for display. Joining the texts with spaces gives it back. */
export function tokenise(text: string): Token[] {
  let word = 0;
  return normalizeLineEndings(text)
    .split(/\s+/)
    .filter((token) => token !== '')
    .map((token) => ({ text: token, word: countWords(token) > 0 ? word++ : -1 }));
}

/** Number of words completed or started at a character position. */
function wordIndexAt(text: string, charIndex: number): number {
  // The word containing charIndex: count the words that end at or before it.
  const before = text.slice(0, charIndex);
  const midWord = /\S$/.test(before) && /^\S/.test(text.slice(charIndex));
  return Math.max(0, countWords(before) - (midWord && countWords(before.split(/\s+/).pop() ?? '') > 0 ? 1 : 0));
}

export class WordTracker {
  private text = '';
  private startedAt = 0;
  private speed = 1;
  /** Exact length of a recording; null for a live voice. */
  private durationMs: number | null = null;
  private reported: number | null = null;
  private active = false;
  private lastWord = -1;
  private lastWordAt = 0;

  start(text: string, speed: number, now: number, durationMs?: number): void {
    this.text = text;
    this.durationMs = durationMs ?? null;
    this.speed = Math.max(0.1, speed);
    this.startedAt = now;
    this.reported = null;
    this.active = true;
    this.lastWord = -1;
    this.lastWordAt = now;
  }

  report(charIndex: number): void {
    if (this.active) this.reported = charIndex;
  }

  end(): void {
    this.active = false;
  }

  /** Index of the word being spoken now, within this item; null when silent. */
  current(now: number): number | null {
    if (!this.active) return null;
    if (this.reported !== null && (this.reported > 0 || now - this.startedAt < REPORT_WAIT_MS)) {
      return wordIndexAt(this.text, this.reported);
    }
    const elapsed = now - this.startedAt;
    const char = Math.floor(
      this.durationMs === null
        ? (elapsed * this.speed) / FALLBACK_MS_PER_CHAR
        : (elapsed / Math.max(1, this.durationMs)) * this.text.length,
    );
    return wordIndexAt(this.text, Math.min(char, Math.max(0, this.text.length - 1)));
  }

  /**
   * 0 to 1, for the signal strip: jumps on each new word and falls away. The
   * browser does not let a page measure its own speech output, so the strip
   * shows the rhythm of the words, not their loudness.
   */
  energy(now: number): number {
    const word = this.current(now);
    if (word === null) return 0;
    if (word !== this.lastWord) {
      this.lastWord = word;
      this.lastWordAt = now;
    }
    return 0.18 + 0.72 * Math.exp(-(now - this.lastWordAt) / 170);
  }
}

/**
 * Which tokens of a line the recogniser has heard so far. Words are compared
 * the way the engine compares them, so "3" and "three" agree.
 */
export function heardTokens(line: string, tokens: Token[], heardWords: string[]): boolean[] {
  if (heardWords.length === 0) return tokens.map(() => false);
  const flags = heardFlags(line, heardWords.join(' '));
  const counts = tokens.map((token) => normalizeWords(token.text).length);
  // Token by token must add up to the whole line, or the flags do not line up.
  if (counts.reduce((sum, n) => sum + n, 0) !== flags.length) return tokens.map(() => false);
  let at = 0;
  return counts.map((count) => {
    const own = flags.slice(at, at + count);
    at += count;
    return own.length > 0 && own.every(Boolean);
  });
}
