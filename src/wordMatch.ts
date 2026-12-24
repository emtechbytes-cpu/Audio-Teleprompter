/**
 * Word matching for "Follow my voice" -> "Check my words".
 *
 * A plain function, as the brief asks: expected text + heard text +
 * strictness -> matched or not, and which words. No React, no browser APIs,
 * no engine imports, so it can be tested on its own.
 *
 * Rules (from the prompt):
 * - Capitals and punctuation are ignored.
 * - "three" and "3", "it's" and "it is" count as equal.
 * - Near matches count, because names and accents are often misheard.
 * - Words must be heard in order. Extra words (stumbles, restarts, background
 *   chatter) are tolerated: a restarted line counts on the second attempt,
 *   because the whole line appears in order somewhere in what was heard.
 * - Relaxed 50%, Normal 70% (default), Strict 90% of the words must be heard.
 * - At least one of the last two words must also be heard, so a half-finished
 *   line does not pass.
 * - Lines of 1 to 3 words: at most one missed word, and always at least one
 *   match.
 */

export type Strictness = 'relaxed' | 'normal' | 'strict';

/** The share of words that must be heard, per strictness. */
export const STRICTNESS_FRACTION: Record<Strictness, number> = {
  relaxed: 0.5,
  normal: 0.7,
  strict: 0.9,
};

export interface WordMatchResult {
  /** True when the line counts as heard. */
  matched: boolean;
  /** The expected words that were heard, in order (original spelling). */
  matchedWords: string[];
  /** The expected words that were missed, in order (original spelling). */
  missedWords: string[];
  matchedCount: number;
  expectedCount: number;
  /** matchedCount / expectedCount; 0 when the expected line is empty. */
  fraction: number;
}

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

/** Common contractions, expanded so "it's" equals "it is". */
const CONTRACTIONS: Record<string, string> = {
  "ain't": 'is not',
  "aren't": 'are not',
  "can't": 'cannot',
  "couldn't": 'could not',
  "didn't": 'did not',
  "doesn't": 'does not',
  "don't": 'do not',
  "hadn't": 'had not',
  "hasn't": 'has not',
  "haven't": 'have not',
  "he'll": 'he will',
  "he's": 'he is',
  "how's": 'how is',
  "i'll": 'i will',
  "i'm": 'i am',
  "i've": 'i have',
  "isn't": 'is not',
  "it'll": 'it will',
  "it's": 'it is',
  "let's": 'let us',
  "mayn't": 'may not',
  "mightn't": 'might not',
  "mustn't": 'must not',
  "she'll": 'she will',
  "she's": 'she is',
  "shouldn't": 'should not',
  "that's": 'that is',
  "there's": 'there is',
  "they'll": 'they will',
  "they're": 'they are',
  "they've": 'they have',
  "wasn't": 'was not',
  "we'll": 'we will',
  "we're": 'we are',
  "we've": 'we have',
  "weren't": 'were not',
  "what's": 'what is',
  "where's": 'where is',
  "who's": 'who is',
  "won't": 'will not',
  "wouldn't": 'would not',
  "you'll": 'you will',
  "you're": 'you are',
  "you've": 'you have',
};

/** Number words turned into digits, so "three" equals "3". 0 to 30. */
const NUMBER_WORDS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', thirteen: '13', fourteen: '14',
  fifteen: '15', sixteen: '16', seventeen: '17', eighteen: '18',
  nineteen: '19', twenty: '20', thirty: '30',
};

/** One normalised word and the original word it came from (for reporting). */
interface NormWord {
  /** The form used for matching (digits, expanded contractions, no punct). */
  norm: string;
  /** The original surface word, lowercased, for showing the user. */
  src: string;
}

/**
 * Normalises text into the word list used for matching: lower case, the same
 * quote characters, contractions expanded, number words turned into digits,
 * punctuation and hyphens removed, split on whitespace. Each entry remembers
 * the original word it came from so the result can report real words.
 */
function normalizeWithSource(text: string): NormWord[] {
  const lowered = text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'") // curly apostrophes/quotes
    .replace(/[\u201c\u201d]/g, '"');
  const out: NormWord[] = [];
  for (const raw of lowered.split(/\s+/)) {
    if (raw === '') continue;
    // Surface form: keep letters, digits, apostrophes and hyphens.
    const src = raw.replace(/[^a-z0-9'-]/g, '');
    if (src === '') continue;
    // A token may be a contraction ("it's" -> "it is"); expand it.
    const expanded = CONTRACTIONS[src] ?? src.replace(/'s\b/g, ' is').replace(/'/g, '');
    for (const word of expanded.split(/\s+/)) {
      // Drop punctuation except letters and digits; hyphens become spaces so
      // "twenty-one" matches "twenty one" on both sides.
      const cleaned = word.replace(/[^a-z0-9]+/g, ' ').trim();
      if (cleaned === '') continue;
      for (const piece of cleaned.split(/\s+/)) {
        if (piece === '') continue;
        out.push({ norm: NUMBER_WORDS[piece] ?? piece, src });
      }
    }
  }
  return out;
}

/** The normalised words used for matching (digits, expanded contractions). */
export function normalizeWords(text: string): string[] {
  return normalizeWithSource(text).map((w) => w.norm);
}

// ---------------------------------------------------------------------------
// Near matches
// ---------------------------------------------------------------------------

/** Levenshtein edit distance; bails out when the lengths alone decide it. */
function editDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > max) return max + 1; // cannot come back under the limit
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[b.length];
}

/**
 * True when two normalised words count as the same word. Short words must be
 * exact ("in" is never "on", "the" is never "then"); longer words allow one or
 * two edits, because names and accents are often misheard.
 */
export function wordsClose(a: string, b: string): boolean {
  if (a === b) return true;
  // The shorter word decides: a 2-letter word is never a near match for
  // anything, so function words and short content words stay exact.
  if (Math.min(a.length, b.length) < 4) return false;
  const longest = Math.max(a.length, b.length);
  const maxDist = longest >= 9 ? 2 : 1;
  return editDistance(a, b, maxDist) <= maxDist;
}

// ---------------------------------------------------------------------------
// Ordered matching
// ---------------------------------------------------------------------------

/**
 * The indices of the expected words heard, in order, choosing the alignment
 * that hears the most expected words. Words may be near matches. Heard words
 * that match nothing are skipped, so restarts and stumbles are tolerated.
 */
function matchExpectedIndices(expected: string[], heard: string[]): number[] {
  const n = expected.length;
  const m = Math.min(heard.length, 400); // bound the table on long streams
  // dp[i][j]: most expected words heard from expected[i..] against heard[j..]
  const dp: number[][] = [];
  for (let i = 0; i <= n; i++) dp.push(new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = wordsClose(expected[i], heard[j])
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const matched: number[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (wordsClose(expected[i], heard[j])) {
      matched.push(i);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return matched;
}

/**
 * The plain function the brief asks for: expected text + heard text +
 * strictness -> matched or not, and which words.
 */
export function matchLine(
  expectedText: string,
  heardText: string,
  strictness: Strictness = 'normal',
): WordMatchResult {
  const expectedPairs = normalizeWithSource(expectedText);
  const expected = expectedPairs.map((w) => w.norm);
  const heard = normalizeWords(heardText);
  const n = expected.length;
  if (n === 0) {
    // Defensive: the engine only listens for units that have text.
    return {
      matched: false,
      matchedWords: [],
      missedWords: [],
      matchedCount: 0,
      expectedCount: 0,
      fraction: 0,
    };
  }
  const heardIdx = matchExpectedIndices(expected, heard);
  const matchedCount = heardIdx.length;
  const fraction = matchedCount / n;
  const heardSet = new Set(heardIdx);

  const matchedWords: string[] = [];
  const missedWords: string[] = [];
  const seenMatched = new Set<string>();
  const seenMissed = new Set<string>();
  for (let i = 0; i < n; i++) {
    const src = expectedPairs[i].src;
    if (heardSet.has(i)) {
      if (!seenMatched.has(src)) {
        seenMatched.add(src);
        matchedWords.push(src);
      }
    } else if (!seenMissed.has(src)) {
      seenMissed.add(src);
      missedWords.push(src);
    }
  }

  let matched: boolean;
  if (n <= 3) {
    // Short lines: at most one missed word, and always at least one match.
    matched = matchedCount >= 1 && n - matchedCount <= 1;
  } else {
    const needLastTwo = heardSet.has(n - 1) || heardSet.has(n - 2);
    matched = fraction >= STRICTNESS_FRACTION[strictness] && needLastTwo;
  }
  return { matched, matchedWords, missedWords, matchedCount, expectedCount: n, fraction };
}

/**
 * For the on-screen highlight: one flag per normalised word of the expected
 * text, true when it was heard. Unlike matchedWords, repeated words ("the
 * ... the") each get their own flag.
 */
export function heardFlags(expectedText: string, heardText: string): boolean[] {
  const expected = normalizeWords(expectedText);
  const heard = new Set(matchExpectedIndices(expected, normalizeWords(heardText)));
  return expected.map((_, i) => heard.has(i));
}
