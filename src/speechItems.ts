/**
 * Speech items: the pieces of text sent to the voice in one go
 * (SPEC section 5).
 *
 * - Echo with unit = Phrase: each phrase is a speech item. Sentences at or
 *   under the longest-phrase limit are a single phrase.
 * - All other cases: each sentence is one speech item. Only sentences over
 *   30 words are split, using the same rules with a limit of 30, because
 *   browser voices can cut off long text.
 *
 * Splitting rules for a sentence over the limit (SPEC section 5):
 * 1. Split after , ; : and dashes when followed by a space. Never split
 *    inside a number such as 1,000 (its comma is not followed by a space,
 *    so it is never a split point).
 * 2. Join neighbouring pieces, left to right, while the result stays within
 *    the limit. (Greedy joining is maximal: no two neighbouring result
 *    pieces could be merged within the limit, which is as close to
 *    "avoid pieces under 3 words where possible" as the rule gets.)
 * 3. While a piece is still over the limit, split it before the joining
 *    word nearest its middle (and, but, or, so, because, which, that, when,
 *    while, if), considering only joining words that leave at least 3 words
 *    on each side; if there are none, split at the word boundary nearest
 *    the middle. Repeat until every piece fits. Each split produces two
 *    strictly smaller pieces, so this always terminates — a piece that
 *    starts with "and" and has no other joining word falls through to the
 *    middle split.
 *
 * Joining the returned pieces with a single space gives back the sentence.
 * Input is expected to be whitespace-normalised (as the parser produces).
 *
 * Pure TypeScript: no React, no browser APIs.
 */

import type { Sentence } from './parser';
import { countWords } from './parser';

export type PromptMode = 'echo' | 'shadow';
export type PauseUnit = 'phrase' | 'sentence' | 'paragraph';

export interface SpeechItemSettings {
  mode: PromptMode;
  unit: PauseUnit;
  /** Longest phrase in words. SPEC range is 5 to 20; values are clamped. */
  longestPhrase: number;
}

export const DEFAULT_SPEECH_ITEM_SETTINGS: SpeechItemSettings = {
  mode: 'echo',
  unit: 'phrase',
  longestPhrase: 10,
};

const MIN_PHRASE_WORDS = 5;
const MAX_PHRASE_WORDS = 20;
const LONG_SENTENCE_WORDS = 30;
/** A joining-word cut must leave at least this many words on each side. */
const MIN_SIDE_WORDS = 3;

/** Words that may start a new piece when splitting an over-long piece. */
const JOINING_WORDS = new Set([
  'and', 'but', 'or', 'so', 'because', 'which', 'that', 'when', 'while', 'if',
]);

/**
 * A break may follow this token when another token follows it
 * (i.e. when it is followed by a space). Covers , ; : and dash characters
 * (hyphen and the Unicode dash range U+2010..U+2015, plus the minus sign).
 */
const SPLIT_AFTER_RE = /[,:;\u2010-\u2015\u2212]$/;

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function tokenize(text: string): string[] {
  return text.split(/\s+/).filter((t) => t !== '');
}

function countTokens(tokens: string[]): number {
  let n = 0;
  for (const t of tokens) {
    if (WORD_CHAR_RE.test(t)) n += 1;
  }
  return n;
}

/**
 * Index of the joining word nearest the middle of the token list, or -1
 * when there is none that leaves at least MIN_SIDE_WORDS on each side.
 */
function joiningWordIndex(tokens: string[]): number {
  const n = tokens.length;
  let best = -1;
  let bestDistance = Infinity;
  for (let i = MIN_SIDE_WORDS; i <= n - MIN_SIDE_WORDS; i++) {
    const word = tokens[i].toLowerCase().replace(/[^\p{L}]/gu, '');
    if (!JOINING_WORDS.has(word)) continue;
    const distance = Math.abs(i - n / 2);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

/** Splits tokens until every piece is within the limit. Always terminates. */
function splitToFit(tokens: string[], limit: number): string[][] {
  if (countTokens(tokens) <= limit) return [tokens];
  const n = tokens.length;
  // n > limit >= MIN_PHRASE_WORDS implies n >= 6, so both cut choices
  // (joining word or middle) leave strictly smaller, non-empty pieces.
  let cut = joiningWordIndex(tokens);
  if (cut === -1) cut = Math.round(n / 2);
  cut = Math.min(Math.max(cut, 1), n - 1);
  return [
    ...splitToFit(tokens.slice(0, cut), limit),
    ...splitToFit(tokens.slice(cut), limit),
  ];
}

/** Rule 1: break after , ; : and dashes when followed by another token. */
function splitAtPunctuation(tokens: string[]): string[][] {
  const pieces: string[][] = [];
  let current: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    current.push(tokens[i]);
    if (SPLIT_AFTER_RE.test(tokens[i]) && i < tokens.length - 1) {
      pieces.push(current);
      current = [];
    }
  }
  if (current.length > 0) pieces.push(current);
  return pieces;
}

/** Rule 2: join neighbouring pieces left to right while within the limit. */
function joinPieces(pieces: string[][], limit: number): string[][] {
  const out: string[][] = [];
  let current: string[] | null = null;
  for (const piece of pieces) {
    if (current === null) {
      current = piece.slice();
      continue;
    }
    if (countTokens([...current, ...piece]) <= limit) {
      current.push(...piece);
    } else {
      out.push(current);
      current = piece.slice();
    }
  }
  if (current !== null) out.push(current);
  return out;
}

/**
 * Splits sentence text into pieces of at most `limit` words (SPEC section
 * 5). Joining the result with single spaces reproduces `text` exactly; no
 * text is lost, duplicated or reordered.
 */
export function splitSentenceToPieces(text: string, limit: number): string[] {
  const tokens = tokenize(text);
  if (tokens.length === 0) return [];
  if (countTokens(tokens) <= limit) return [text];
  const result: string[] = [];
  for (const piece of joinPieces(splitAtPunctuation(tokens), limit)) {
    for (const sub of splitToFit(piece, limit)) {
      result.push(sub.join(' '));
    }
  }
  return result;
}

/**
 * The speech items for one sentence under the given settings (SPEC
 * section 5). A sentence with nothing to speak produces no items.
 */
export function sentenceSpeechItems(
  sentence: Pick<Sentence, 'spokenText'>,
  settings: SpeechItemSettings = DEFAULT_SPEECH_ITEM_SETTINGS,
): string[] {
  const text = sentence.spokenText.trim();
  if (text === '') return [];
  if (settings.mode === 'echo' && settings.unit === 'phrase') {
    const limit = Math.min(
      Math.max(settings.longestPhrase, MIN_PHRASE_WORDS),
      MAX_PHRASE_WORDS,
    );
    return splitSentenceToPieces(text, limit);
  }
  // Shadow mode, or Echo with unit = Sentence/Paragraph: one item per
  // sentence, split only past 30 words.
  if (countWords(text) <= LONG_SENTENCE_WORDS) return [text];
  return splitSentenceToPieces(text, LONG_SENTENCE_WORDS);
}