/**
 * Script parser: script text -> chapters -> paragraphs -> sentences.
 *
 * Implements SPEC sections 2 and the structure rules:
 * - A chapter starts at a line beginning with one or more "#" characters
 *   and a space; the rest of that line is its title (displayed, never
 *   spoken). Text before the first heading is a chapter titled "Start";
 *   with no headings at all the whole script is one chapter "Script".
 * - A paragraph is a run of non-blank lines; one or more blank lines
 *   (empty or whitespace-only) separate paragraphs.
 * - A single line break ends a sentence; within a line, sentences are found
 *   with Intl.Segmenter plus corrections (see sentences.ts).
 * - [Direction] text is kept in display text, removed from spoken text and
 *   never counted as words. A sentence/paragraph/chapter with nothing
 *   speakable has hasSpeech === false (playback skips it; that is for a
 *   later prompt to use).
 *
 * Ids are positional and deterministic (ch-1, ch-1-p-2, ch-1-p-2-s-3):
 * the same script always parses to the same ids.
 *
 * Pure TypeScript: no React, no browser APIs (SPEC section 9).
 */

import { splitLineIntoSentences } from './sentences';

export interface Sentence {
  /** Stable id, unique within one parse of one script. */
  id: string;
  /** The user's original text (directions and punctuation kept), trimmed. */
  displayText: string;
  /** displayText with directions removed and whitespace normalised. */
  spokenText: string;
  /** Words in spokenText; pure-punctuation tokens do not count. */
  wordCount: number;
  /** False when there is nothing to speak (e.g. a direction-only line). */
  hasSpeech: boolean;
}

export interface Paragraph {
  id: string;
  /** Its lines joined with "\n". */
  displayText: string;
  /** Its sentences' spoken text joined with " ". */
  spokenText: string;
  /** Sum of its sentences' word counts. */
  wordCount: number;
  hasSpeech: boolean;
  sentences: Sentence[];
}

export interface Chapter {
  id: string;
  /** Heading text without the leading "#"s, or "Start" / "Script". */
  title: string;
  /** Its paragraphs joined with "\n\n". */
  displayText: string;
  /** Its paragraphs' spoken text joined with " ". */
  spokenText: string;
  /** Sum of its paragraphs' word counts. */
  wordCount: number;
  hasSpeech: boolean;
  paragraphs: Paragraph[];
}

export interface ParseOptions {
  /** Locale used for sentence segmentation. Defaults to "en". */
  locale?: string;
}

/** [direction] text: a bracketed run that is displayed but never spoken. */
const DIRECTION_RE = /\[[^[\]]*\]/g;
/** A heading line: one or more "#" followed by a space (or tab). */
const HEADING_RE = /^#+[ \t]+/;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function removeDirections(text: string): string {
  // A direction before punctuation ("there [wave].") must not leave a gap.
  return text.replace(/\s*\[[^[\]]*\](?=[.,;:!?])/g, '').replace(DIRECTION_RE, ' ');
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Words = whitespace-separated tokens containing a letter or a digit. */
export function countWords(text: string): number {
  let count = 0;
  for (const token of text.split(/\s+/)) {
    if (token !== '' && WORD_CHAR_RE.test(token)) count += 1;
  }
  return count;
}

function buildSentence(displayText: string, id: string): Sentence {
  const spokenText = collapseWhitespace(removeDirections(displayText));
  const wordCount = countWords(spokenText);
  return { id, displayText, spokenText, wordCount, hasSpeech: wordCount > 0 };
}

function buildParagraph(lines: string[], locale: string, id: string): Paragraph {
  const sentences: Sentence[] = [];
  for (const line of lines) {
    for (const segment of splitLineIntoSentences(line, locale)) {
      sentences.push(buildSentence(segment, `${id}-s${sentences.length + 1}`));
    }
  }
  const spokenText = sentences
    .map((s) => s.spokenText)
    .filter((t) => t !== '')
    .join(' ');
  const wordCount = sentences.reduce((sum, s) => sum + s.wordCount, 0);
  return {
    id,
    displayText: lines.join('\n'),
    spokenText,
    wordCount,
    hasSpeech: wordCount > 0,
    sentences,
  };
}

function buildChapter(
  title: string,
  lines: string[],
  locale: string,
  id: string,
): Chapter {
  const paragraphs: Paragraph[] = [];
  let run: string[] = [];
  const flush = (): void => {
    if (run.length > 0) {
      paragraphs.push(buildParagraph(run, locale, `${id}-p${paragraphs.length + 1}`));
      run = [];
    }
  };
  for (const rawLine of lines) {
    if (rawLine.trim() === '') {
      flush();
    } else {
      run.push(rawLine.trim());
    }
  }
  flush();

  const displayText = paragraphs.map((p) => p.displayText).join('\n\n');
  const spokenText = paragraphs
    .map((p) => p.spokenText)
    .filter((t) => t !== '')
    .join(' ');
  const wordCount = paragraphs.reduce((sum, p) => sum + p.wordCount, 0);
  return {
    id,
    title,
    displayText,
    spokenText,
    wordCount,
    hasSpeech: wordCount > 0,
    paragraphs,
  };
}

function hasContent(lines: string[]): boolean {
  return lines.some((l) => l.trim() !== '');
}

/**
 * Parses script text into chapters. Never throws on odd input: empty or
 * whitespace-only scripts produce an empty chapter list.
 */
export function parseScript(text: string, options: ParseOptions = {}): Chapter[] {
  const locale = options.locale ?? 'en';
  const lines = normalizeLineEndings(text).split('\n');

  interface RawChapter {
    title: string;
    lines: string[];
  }
  const rawChapters: RawChapter[] = [];
  const preamble: string[] = [];
  let current: RawChapter | null = null;
  let sawHeading = false;

  for (const rawLine of lines) {
    const match = HEADING_RE.exec(rawLine);
    if (match !== null) {
      sawHeading = true;
      current = { title: rawLine.slice(match[0].length).trim(), lines: [] };
      rawChapters.push(current);
    } else if (current !== null) {
      current.lines.push(rawLine);
    } else {
      preamble.push(rawLine);
    }
  }

  if (!sawHeading) {
    // With no headings, the whole script is one chapter titled "Script".
    // An empty script has no chapters at all.
    if (!hasContent(lines)) return [];
    rawChapters.push({ title: 'Script', lines });
  } else if (hasContent(preamble)) {
    // Text before the first heading is a chapter titled "Start".
    rawChapters.unshift({ title: 'Start', lines: preamble });
  }

  return rawChapters.map((c, i) => buildChapter(c.title, c.lines, locale, `ch-${i + 1}`));
}