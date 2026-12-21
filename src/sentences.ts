/**
 * Sentence segmentation for a single line of script text.
 *
 * SPEC section 2: "Sentence: a normal sentence." The parser calls this per
 * line (a single line break also ends a sentence), so this only deals with
 * punctuation inside one line.
 *
 * Intl.Segmenter (granularity: "sentence") does the first pass. Observed
 * behaviour on Node 24 / V8 that needs corrections:
 *
 * - It breaks after abbreviations and initials even when the sentence
 *   continues ("Dr. Smith", "Mr. Jones and Dr. Brown", "J. K. Rowling").
 *   -> merge when the previous piece ends with a title (Dr., Mr., ...) or a
 *      single-letter initial (J.).
 * - It breaks after an ellipsis before a capital word ("Well... I guess
 *   so."). -> merge: in scripts an ellipsis is a trailing thought, not a
 *   full stop.
 * - It breaks inside quoted speech when the next word is lowercase
 *   ('"Stop!" he yelled.'). -> merge when the next piece starts lowercase.
 * - It does NOT break before lowercase words after a plain full stop
 *   ("U.S. is", "e.g. apples"), and it does not break inside "3.5",
 *   "$3.50", "1,000", "www.example.com" or "https://example.com/a.b".
 *   No correction needed for those.
 *
 * Known limitation (deliberate): a dotted acronym before a proper noun
 * ("The U.S. Congress met") is split. Merging those unconditionally would
 * wrongly join "I love the U.S. It is big." into one sentence, and
 * "a.m./p.m." before a capital ("...at 9 a.m. Please come.") is a true
 * boundary that must stay split.
 *
 * A regex fallback keeps the parser working where Intl.Segmenter is
 * missing; the same corrections apply on top of it.
 */

/** Honorifics and titles that are almost never the end of a sentence. */
const TITLES = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'rev', 'hon',
  'gen', 'lt', 'col', 'maj', 'capt', 'sgt', 'cpl', 'pvt', 'fr',
]);

const INITIAL_RE = /^[A-Z]\.$/;
const ELLIPSIS_RE = /(?:\.\.\.|…)$/;
const LOWERCASE_START_RE = /^[a-z]/;

function lastToken(segment: string): string {
  const tokens = segment.trim().split(/\s+/);
  return tokens[tokens.length - 1] ?? '';
}

function isTitle(token: string): boolean {
  if (!token.endsWith('.')) return false;
  return TITLES.has(token.slice(0, -1).toLowerCase());
}

/** True when the boundary between two raw segments is a false break. */
function shouldMerge(previous: string, next: string): boolean {
  const prev = previous.trimEnd();
  const nxt = next.trimStart();
  if (nxt === '') return false;
  // A new sentence essentially always starts with a capital, a digit or a
  // quote; a lowercase start means the sentence continues.
  if (LOWERCASE_START_RE.test(nxt)) return true;
  // An ellipsis trails off; it does not end the sentence.
  if (ELLIPSIS_RE.test(prev)) return true;
  const last = lastToken(prev);
  // "Dr. Smith", "Mr. Jones", "Prof. Brown", ...
  if (isTitle(last)) return true;
  // "J. K. Rowling", "John Q. Public", ...
  if (INITIAL_RE.test(last)) return true;
  return false;
}

const segmenterCache = new Map<string, Intl.Segmenter | null>();

function getSegmenter(locale: string): Intl.Segmenter | null {
  if (segmenterCache.has(locale)) return segmenterCache.get(locale) ?? null;
  let segmenter: Intl.Segmenter | null = null;
  try {
    segmenter = new Intl.Segmenter(locale, { granularity: 'sentence' });
  } catch {
    // Unknown locale or no Intl.Segmenter at all; the caller falls back.
    segmenter = null;
  }
  segmenterCache.set(locale, segmenter);
  return segmenter;
}

/** Splits after . ! ? … (with optional closing quotes/brackets) + space. */
function fallbackSegments(line: string): string[] {
  return line.split(/(?<=[.!?…]+["'”’)\]]*)\s+/);
}

function rawSegments(line: string, locale: string): string[] {
  let segmenter = getSegmenter(locale);
  if (segmenter === null && locale !== 'en') segmenter = getSegmenter('en');
  if (segmenter !== null) {
    return Array.from(segmenter.segment(line), (s) => s.segment);
  }
  return fallbackSegments(line);
}

/**
 * Splits one line of text into its sentences. The returned pieces are
 * trimmed; joining them with single spaces reproduces the line modulo
 * whitespace. Pure TypeScript: no React, no browser APIs.
 */
export function splitLineIntoSentences(line: string, locale = 'en'): string[] {
  const segments = rawSegments(line, locale);
  const out: string[] = [];
  let i = 0;
  while (i < segments.length) {
    let acc = segments[i];
    i += 1;
    // Merging can expose further mergeable boundaries ("J." + "K." +
    // "Rowling ..."), so keep merging while the next boundary is false.
    while (i < segments.length && shouldMerge(acc, segments[i])) {
      acc += segments[i];
      i += 1;
    }
    out.push(acc);
  }
  return out.map((s) => s.trim()).filter((s) => s !== '');
}