/**
 * Which word is the voice on? Recordings do not say when each word is spoken,
 * so the words are spread over the exact length of the recording. Display
 * only: nothing here affects playback.
 */
import { countWords, normalizeLineEndings } from './parser';
import { heardFlags, normalizeWords } from './wordMatch';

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
  private durationMs = 1;
  private active = false;
  private lastWord = -1;
  private lastWordAt = 0;

  start(text: string, now: number, durationMs: number): void {
    this.text = text;
    this.durationMs = Math.max(1, durationMs);
    this.startedAt = now;
    this.active = true;
    this.lastWord = -1;
    this.lastWordAt = now;
  }

  end(): void {
    this.active = false;
  }

  /** Index of the word being spoken now, within this item; null when silent. */
  current(now: number): number | null {
    if (!this.active) return null;
    const char = Math.floor(((now - this.startedAt) / this.durationMs) * this.text.length);
    return wordIndexAt(this.text, Math.min(char, Math.max(0, this.text.length - 1)));
  }

  /**
   * 0 to 1, for the signal strip: jumps on each new word and falls away. It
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
